// The host registry: what goes to atmosphere_host_seen, and when.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { CHUNK, createExtraRelayWatch, createRegistry, extraRelaysOf, REFRESH_MS, relayName } from '../src/registry.js';

const host = (hostname, status = 'active', accounts = 1) => ({ hostname, status, accounts, seq: 1 });
const MAIN = 'https://relay1.us-east.bsky.network';

function recorder({ failOn = () => false } = {}) {
  const calls = [];
  let tries = 0;
  return {
    calls,
    rpc: async (name, args) => {
      if (failOn(tries++)) throw new Error('supabase answered 503');
      calls.push({ name, ...args });
      return args.hosts.length;
    },
  };
}

test('relays are named by hostname, https only', () => {
  assert.equal(relayName(MAIN), 'relay1.us-east.bsky.network');
  assert.equal(relayName('https://relay.example.net/'), 'relay.example.net');
  assert.equal(relayName('http://relay.example.net'), null);
  assert.equal(relayName('not a url'), null);
});

test('EXTRA_RELAYS: https URLs, without the main relay or repeats', () => {
  assert.deepEqual(extraRelaysOf('https://a.example.net, https://a.example.net/,http://b.example.net,https://relay1.us-east.bsky.network,,junk', MAIN), ['https://a.example.net']);
  assert.deepEqual(extraRelaysOf('', MAIN), []);
  assert.deepEqual(extraRelaysOf(undefined, MAIN), []);
  const secret = 'x'.repeat(32);
  assert.deepEqual(loadConfig({ WEATHER_SECRET: secret }).extraRelays, []);
  assert.deepEqual(loadConfig({ WEATHER_SECRET: secret, EXTRA_RELAYS: 'https://a.example.net' }).extraRelays, ['https://a.example.net']);
});

test('the first census sends every plain hostname, with its state and accounts', async () => {
  const r = recorder();
  const reg = createRegistry({ rpc: r.rpc });
  const wrote = await reg.write(MAIN, [host('pds.emo.gay', 'active', 6), host('idle.example.com', 'idle', 0), host('localhost'), host('pds.example.com:2583')], Date.parse('2026-12-11T19:00:00Z'), { main: true });
  assert.equal(wrote, 2);
  assert.equal(r.calls.length, 1);
  assert.deepEqual(r.calls[0], {
    name: 'atmosphere_host_seen',
    seen_at: '2026-12-11T19:00:00.000Z',
    relay: 'relay1.us-east.bsky.network',
    main: true,
    hosts: [
      { hostname: 'pds.emo.gay', status: 'active', accounts: 6 },
      { hostname: 'idle.example.com', status: 'idle', accounts: 0 },
    ],
  });
});

test('after that, only new hosts, changed states and the ones due again', async () => {
  const r = recorder();
  const reg = createRegistry({ rpc: r.rpc });
  const t0 = Date.parse('2026-12-11T19:00:00Z');
  await reg.write(MAIN, [host('a.example.com'), host('b.example.com'), host('c.example.com')], t0, { main: true });
  // ten minutes on: b went idle, d is new, a and c are the same
  await reg.write(MAIN, [host('a.example.com'), host('b.example.com', 'idle'), host('c.example.com'), host('d.example.com')], t0 + 10 * 60_000, { main: true });
  assert.deepEqual(r.calls[1].hosts.map((h) => h.hostname), ['b.example.com', 'd.example.com']);
  // accounts changing alone doesn't send a host before it's due
  assert.equal(await reg.write(MAIN, [host('a.example.com', 'active', 50)], t0 + 20 * 60_000, { main: true }), 0);
  // an hour after it was sent, it goes again
  await reg.write(MAIN, [host('a.example.com', 'active', 50), host('d.example.com')], t0 + REFRESH_MS, { main: true });
  assert.deepEqual(r.calls[2].hosts.map((h) => h.hostname), ['a.example.com']);
});

test('each relay is kept apart', async () => {
  const r = recorder();
  const reg = createRegistry({ rpc: r.rpc });
  const t = Date.parse('2026-12-11T19:00:00Z');
  await reg.write(MAIN, [host('a.example.com')], t, { main: true });
  await reg.write('https://relay.example.net', [host('a.example.com'), host('only.example.org')], t);
  assert.equal(r.calls.length, 2);
  assert.equal(r.calls[1].relay, 'relay.example.net');
  assert.equal(r.calls[1].main, false);
  assert.deepEqual(r.calls[1].hosts.map((h) => h.hostname), ['a.example.com', 'only.example.org']);
});

test('a big list goes a chunk at a time; a chunk that fails stays due', async () => {
  const hosts = Array.from({ length: CHUNK * 2 + 5 }, (_, i) => host(`h${i}.example.com`));
  const r = recorder({ failOn: (n) => n === 1 });
  const warnings = [];
  const reg = createRegistry({ rpc: r.rpc, log: { warn: (msg, f) => warnings.push(f), info() {} } });
  const t = Date.parse('2026-12-11T19:00:00Z');
  assert.equal(await reg.write(MAIN, hosts, t, { main: true }), CHUNK);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].due, CHUNK + 5);
  // the next census sends what didn't go, and nothing that did
  assert.equal(await reg.write(MAIN, hosts, t + 10 * 60_000, { main: true }), CHUNK + 5);
  assert.equal(r.calls.length, 3);
  assert.equal(r.calls[1].hosts[0].hostname, `h${CHUNK}.example.com`);
  assert.equal(r.calls[2].hosts.length, 5);
});

test('a relay that is not an https URL writes nothing', async () => {
  const r = recorder();
  const reg = createRegistry({ rpc: r.rpc });
  assert.equal(await reg.write('http://relay.example.net', [host('a.example.com')], Date.now()), 0);
  assert.equal(r.calls.length, 0);
});

test('other relays are read in turn; one that fails leaves the rest', async () => {
  const pages = {
    'a.example.net': { hosts: [{ hostname: 'only-a.example.org', status: 'active', accountCount: 3, seq: 9 }] },
    'b.example.net': null,
  };
  const fetchImpl = async (url) => {
    const body = pages[new URL(url).hostname];
    return body ? { ok: true, json: async () => body } : { ok: false, status: 502, json: async () => ({}) };
  };
  const written = [];
  const registry = { write: async (relay, hosts, at, opts) => written.push({ relay, hosts, opts }) };
  const warnings = [];
  const watch = createExtraRelayWatch({ relays: ['https://b.example.net', 'https://a.example.net'], registry, fetchImpl, now: () => 0, log: { info() {}, warn: (m, f) => warnings.push(f) } });
  await watch.poll();
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].relay, 'b.example.net');
  assert.equal(written.length, 1);
  assert.equal(written[0].relay, 'https://a.example.net');
  assert.deepEqual(written[0].opts, { main: false });
  assert.deepEqual(written[0].hosts, [{ hostname: 'only-a.example.org', status: 'active', accounts: 3, seq: 9 }]);
});
