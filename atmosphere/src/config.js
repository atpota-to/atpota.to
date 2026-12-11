// config.js
// Everything comes from the environment (the unit's EnvironmentFile, .env).

import path from 'node:path';
import { DEFAULT_FORECAST_URL, DEFAULT_LEDGER_MINUTE } from './forecast-ledger.js';
import { DEFAULT_RELAY } from './hosts.js';
import { extraRelaysOf } from './registry.js';
import { DEFAULT_URLS } from './jetstream.js';

function opt(env, name, fallback) {
  const v = env[name];
  return v && v.trim() ? v.trim() : fallback;
}

function num(env, name, fallback) {
  const v = opt(env, name, '');
  if (!v) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`env ${name} is not a number: ${v}`);
  return n;
}

/** A switch that's on unless it says off. */
const isOff = (v) => /^(off|false|no|0)$/i.test(v);

export function loadConfig(env = process.env) {
  const secret = opt(env, 'WEATHER_SECRET', '');
  if (secret.length < 32) throw new Error('WEATHER_SECRET must be set, at least 32 characters');
  const supabaseUrl = opt(env, 'SUPABASE_URL', '');
  const supabaseKey = opt(env, 'SUPABASE_SERVICE_ROLE_KEY', '');
  const ledgerMinute = num(env, 'FORECAST_LEDGER_MINUTE', DEFAULT_LEDGER_MINUTE);
  if (!Number.isInteger(ledgerMinute) || ledgerMinute < 0 || ledgerMinute > 59) throw new Error(`env FORECAST_LEDGER_MINUTE is not a minute of the hour: ${ledgerMinute}`);
  return {
    jetstreamUrls: opt(env, 'JETSTREAM_URLS', DEFAULT_URLS.join(','))
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    host: opt(env, 'HOST', '127.0.0.1'),
    port: num(env, 'PORT', 8790),
    secret,
    // Without both, the station still answers /v1/now and writes nothing.
    supabase: supabaseUrl && supabaseKey ? { url: supabaseUrl, key: supabaseKey } : null,
    // whose list of PDS hosts to count (hosts.js)
    relayUrl: opt(env, 'RELAY_URL', DEFAULT_RELAY),
    // other relays whose lists of hosts go into the host registry alone, not the census (registry.js)
    extraRelays: extraRelaysOf(opt(env, 'EXTRA_RELAYS', ''), opt(env, 'RELAY_URL', DEFAULT_RELAY)),
    stateFile: opt(env, 'STATE_FILE', 'state.json'),
    // which independent host each account lives on, by a hash of its DID (host-activity.js); beside the state file
    hostDirectoryFile: opt(env, 'HOST_DIRECTORY_FILE', path.join(path.dirname(opt(env, 'STATE_FILE', 'state.json')), 'host-directory.json')),
    maxReplaySeconds: num(env, 'MAX_REPLAY_SECONDS', 1800),
    // the forecast's ledger (forecast-ledger.js): what the weather report's forecast said,
    // once an hour, `minute` past; off with FORECAST_LEDGER=off, and without Supabase
    forecastLedger: isOff(opt(env, 'FORECAST_LEDGER', 'on')) ? null : { url: opt(env, 'FORECAST_URL', DEFAULT_FORECAST_URL), minute: ledgerMinute },
    logLevel: opt(env, 'LOG_LEVEL', 'info'),
  };
}
