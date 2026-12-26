// registry.js
// A lasting record of every PDS host the station has seen listed, whatever its state:
// atmosphere_host_registry (atmosphere/sql/atmosphere_host_registry.sql), one row per
// hostname with when it was first and last seen, the relay's state for it and its accounts,
// the first and last days it was active, and which relays list it.
//
// The census (hosts.js) only keeps active hosts, a day at a time (atmosphere_host_day), so a
// host that's idle, offline or throttled never made it into Supabase, and one that went
// quiet left no mark that it had been there. On 2026-12-11 the relay listed 7,232 hosts and
// called 2,572 of them active.
//
// After each census the station's whole list goes through atmosphere_host_seen, which only
// ever widens a row's dates (a retried write can't walk one back). A host is sent when it's
// new to this process, when its state changed, or when it hasn't been sent for REFRESH_MS,
// so a quiet hour costs a few dozen rows, not 7,000 every ten minutes, and last_seen is never
// more than about an hour behind. After a restart everything goes once, a thousand at a
// time. A chunk that fails stays due and goes with the next census.
//
// Other relays (EXTRA_RELAYS) can list hosts the station's own doesn't. Each is read every
// EXTRA_POLL_MS for the record alone: their hosts are added and their relays noted, but they
// never touch the census, the counts or the trends, and they don't change the state the
// station's own relay gives a host it lists (`main`).

import { fetchHosts, isHostname } from './hosts.js';

/** A host still listed in the same state is sent again after this long. */
export const REFRESH_MS = 60 * 60_000;
/** Hosts sent in one call. */
export const CHUNK = 1000;
/** How often the other relays are read. */
export const EXTRA_POLL_MS = 6 * 60 * 60_000;

/** A relay's URL as the registry names it: its hostname, or null if it isn't an https URL. */
export function relayName(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && isHostname(u.hostname) ? u.hostname : null;
  } catch {
    return null;
  }
}

/** EXTRA_RELAYS as https URLs, without the station's own relay or repeats; others are dropped. */
export function extraRelaysOf(value, mainRelay) {
  const main = relayName(mainRelay);
  const out = new Map();
  for (const s of (value ?? '').split(',')) {
    const name = relayName(s.trim());
    if (name && name !== main && !out.has(name)) out.set(name, `https://${name}`);
  }
  return [...out.values()];
}

/** `rpc(name, args)`: supabase.js. */
export function createRegistry({ rpc, log, refreshMs = REFRESH_MS }) {
  /** relay name -> hostname -> { status, at }: what was last sent. */
  const sent = new Map();
  return {
    /** How many hosts it has sent for `relay` (for tests and logs). */
    known(relay) {
      return sent.get(relayName(relay))?.size ?? 0;
    },
    /**
     * One relay's list, read at `atMs`. `main`: the relay the station counts by. Answers how
     * many hosts it wrote; never throws.
     */
    async write(relay, hosts, atMs, { main = false } = {}) {
      const name = relayName(relay);
      if (!name || !Array.isArray(hosts)) return 0;
      let last = sent.get(name);
      if (!last) sent.set(name, (last = new Map()));
      const due = hosts.filter((h) => {
        if (!isHostname(h.hostname)) return false;
        const was = last.get(h.hostname);
        return !was || was.status !== h.status || atMs - was.at >= refreshMs;
      });
      const seenAt = new Date(atMs).toISOString();
      let wrote = 0;
      for (let i = 0; i < due.length; i += CHUNK) {
        const chunk = due.slice(i, i + CHUNK);
        try {
          await rpc('atmosphere_host_seen', {
            seen_at: seenAt,
            relay: name,
            main,
            hosts: chunk.map((h) => ({ hostname: h.hostname, status: h.status, accounts: h.accounts })),
          });
        } catch (err) {
          log?.warn('could not write the host registry', { relay: name, err: err?.message ?? String(err), due: due.length - wrote });
          return wrote;
        }
        for (const h of chunk) last.set(h.hostname, { status: h.status, at: atMs });
        wrote += chunk.length;
      }
      if (wrote) log?.info('host registry written', { relay: name, listed: hosts.length, wrote });
      return wrote;
    },
  };
}

/** Reads each other relay's list every EXTRA_POLL_MS into the registry, one at a time; one that fails is tried again next time. */
export function createExtraRelayWatch({ relays, registry, log, fetchImpl = (u, i) => fetch(u, i), now = () => Date.now(), pollMs = EXTRA_POLL_MS }) {
  let timer = null;
  let running = false;
  async function poll() {
    if (running) return;
    running = true;
    try {
      for (const relay of relays) {
        try {
          const hosts = await fetchHosts(fetchImpl, relay);
          log?.info('other relay listed', { relay: relayName(relay), listed: hosts.length });
          await registry.write(relay, hosts, now(), { main: false });
        } catch (err) {
          log?.warn('could not read another relay', { relay: relayName(relay), err: err?.message ?? String(err) });
        }
      }
    } finally {
      running = false;
    }
  }
  return {
    poll,
    start() {
      if (!relays.length) return;
      void poll();
      timer = setInterval(poll, pollMs);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
