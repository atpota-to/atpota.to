// index.js
// atpotato weather station: the whole firehose, counted a second at a time, served as a
// rolling 60-second reading and written to Supabase a minute at a time.
// See README.md, and atmosphere/SPEC.md in atpota-to/atpota.to for the brief.

import { loadConfig } from './config.js';
import { createForecastLedger, LEDGER_TICK_MS } from './forecast-ledger.js';
import { createHostActivity } from './host-activity.js';
import { createHostWatch, createHostWriter, HostCensus } from './hosts.js';
import { createJetstream, REWIND_US } from './jetstream.js';
import { createKnotCheck } from './knots.js';
import { createPlcWatch } from './plc-watch.js';
import { createExtraRelayWatch, createRegistry } from './registry.js';
import { createRepair, REPAIR_EVERY_MS, replayChild } from './repair.js';
import { createLogger } from './logger.js';
import { createServer, health } from './server.js';
import { loadState, resumePoint, saveState } from './state.js';
import { Station } from './station.js';
import { supabaseRest } from './supabase.js';
import { createWriter, supabaseUpsert } from './writer.js';

const config = loadConfig();
const log = createLogger(config.logLevel);
const station = new Station();

const { startMinute, startCursorUs } = resumePoint(loadState(config.stateFile), Date.now(), config.maxReplaySeconds, REWIND_US);
log.info('starting', {
  startMinute: new Date(startMinute * 1000).toISOString(),
  replayFrom: startCursorUs === null ? null : new Date(startCursorUs / 1000).toISOString(),
  writer: config.supabase ? 'supabase' : 'off',
  forecastLedger: config.supabase && config.forecastLedger ? config.forecastLedger.url : 'off',
});

// who's active on each independent PDS host (host-activity.js): every message is looked up in its directory
const rest = config.supabase ? supabaseRest(config.supabase) : null;
const hostActivity = rest ? createHostActivity({ upsert: rest.upsert, getAll: rest.getAll, log, file: config.hostDirectoryFile }) : null;
void hostActivity?.refreshWeek(); // who wrote on each host this past week, before the first census ranks them

const jetstream = createJetstream({ station, log, urls: config.jetstreamUrls, maxReplaySeconds: config.maxReplaySeconds, startCursorUs, observe: hostActivity?.see });

let writer = null;
if (config.supabase) {
  writer = createWriter({
    station,
    log,
    startMinute,
    upsert: supabaseUpsert({ ...config.supabase, log }),
    onWritten: (minute) => {
      try {
        saveState(config.stateFile, { lastWrittenMinute: minute });
      } catch (err) {
        log.error('could not save state', { err });
      }
    },
  });
} else {
  log.warn('minute writer off: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are not both set');
}

// the PDS hosts on the network, from the relay's list of them (hosts.js), kept in Supabase for the trends
// and, after each census, today's identity changes from the PLC directory's log (plc-watch.js)
// and who was active on each host (host-activity.js). Tangled's knots aren't hosts (knots.js): the
// census leaves them out, and asks the hosts that are due what they are once it's written. The
// biggest hosts leave out the ones hardly anyone on writes anything (hosts.js isQuiet)
const hostWriter = rest ? createHostWriter({ upsert: rest.upsert, log }) : null;
// and every host any relay lists, whatever its state, kept with when it was first and last seen (registry.js)
const registry = rest ? createRegistry({ rpc: rest.rpc, log }) : null;
const extraRelays = registry ? createExtraRelayWatch({ relays: config.extraRelays, registry, log }) : null;
const knots = createKnotCheck({ upsert: rest?.upsert ?? null, getAll: rest?.getAll ?? null, log });
void knots.check([]); // read what it knew, before the first census
let plcWatch = null;
const hostWatch = createHostWatch({
  census: new HostCensus({ knots, activity: hostActivity }),
  log,
  relay: config.relayUrl,
  onCensus: async (census) => {
    if (hostWriter) {
      await hostWriter.write(census);
      await registry.write(config.relayUrl, census.hosts, census.at, { main: true });
      plcWatch ??= createPlcWatch({ census, upsert: rest.upsert, log, onEntry: hostActivity.onPlcEntry, livedOn: hostActivity.hostOf });
      await plcWatch.poll();
      await hostActivity.onCensus(census.hosts);
    }
    await knots.check(census.hosts);
  },
});

// the minutes it missed, heard again from Jetstream's lookback once it's healthy (repair.js)
const repair = writer
  ? createRepair({
      healthy: () => health(station, Date.now()).ok,
      writtenBefore: () => writer.next,
      covered: (fromIso, toIso) => rest.getAll(`atmosphere_minute?select=minute,seconds_covered&minute=gte.${encodeURIComponent(fromIso)}&minute=lt.${encodeURIComponent(toIso)}&order=minute`),
      replay: ({ fromSec, toSec, signal }) => replayChild({ fromSec, toSec, signal, log, host: jetstream.state.host ?? config.jetstreamUrls[0] }),
      log,
    })
  : null;

// what the weather report's forecast said, once an hour, so it can be scored against what came (forecast-ledger.js)
const forecastLedger = rest && config.forecastLedger ? createForecastLedger({ upsert: rest.upsert, log, ...config.forecastLedger }) : null;

const server = createServer({ station, secret: config.secret, hosts: hostWatch.census, repair: repair?.status });
server.listen(config.port, config.host, () => log.info('listening', { host: config.host, port: config.port }));

jetstream.start();
hostWatch.start();
extraRelays?.start();

const timers = [
  setInterval(() => writer?.tick().catch((err) => log.error('writer tick failed', { err })), 1000),
  setInterval(() => station.prune(), 10_000),
  setInterval(() => repair?.tick(), 5000),
  setInterval(() => repair?.scan(), REPAIR_EVERY_MS),
  setInterval(() => forecastLedger?.tick().catch((err) => log.error('forecast ledger tick failed', { err })), LEDGER_TICK_MS),
  setInterval(() => {
    const c = station.counts;
    const h = health(station, Date.now());
    log.info('stats', {
      ...h,
      host: jetstream.state.host,
      perSecond: Math.round(c.messages / 60),
      counted: c.counted,
      replayed: c.replayed,
      tooOld: c.tooOld,
      future: c.future,
      badTime: c.badTime,
      unparseable: c.unparseable,
      // records counted in an earlier second than Jetstream stamped (a backlog after a pause)
      movedBack: c.movedBack,
      maxMovedMs: c.maxMovedMs,
      buckets: station.buckets.size,
      pending: writer?.pending ?? null,
      missing: repair?.status.missing ?? null,
      rssMB: Math.round(process.memoryUsage().rss / 1048576),
    });
    for (const k of Object.keys(c)) c[k] = 0;
  }, 60_000),
];

function shutdown(signal) {
  log.info('stopping', { signal });
  timers.forEach(clearInterval);
  jetstream.stop();
  hostWatch.stop();
  extraRelays?.stop();
  server.close();
  // Nothing to flush: unwritten minutes are replayed from Jetstream on the next start.
  setTimeout(() => process.exit(0), 200).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
