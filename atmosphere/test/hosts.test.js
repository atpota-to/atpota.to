// The census of PDS hosts: paging the relay's list, what moved, and the reading's `hosts`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { biggestOf, sizesOf, statusesOf, tldsOf, createHostWriter, fetchHosts, HostCensus, hostOf, hostRows, isBlueskyHost, isHostname, isQuiet, MAX_PENDING_CENSUSES, STALE_MS, summarizeHosts, TOP_HOSTS, WRITING_MS } from '../src/hosts.js';

const host = (hostname, accounts, status = 'active', seq = 1) => ({ hostname, accounts, status, seq });

test('bluesky hosts are the mushrooms', () => {
  assert.equal(isBlueskyHost('amanita.us-east.host.bsky.network'), true);
  assert.equal(isBlueskyHost('blacksky.app'), false);
  assert.equal(isBlueskyHost('host.bsky.network.evil.example'), false);
});

test('only plain hostnames are repeated', () => {
  assert.equal(isHostname('pds.sprk.so'), true);
  assert.equal(isHostname('localhost'), false);
  assert.equal(isHostname('pds.example.com:2583'), false);
  assert.equal(isHostname('<b>x</b>.com'), false);
});

test('hostOf checks each entry', () => {
  assert.deepEqual(hostOf({ hostname: 'Eurosky.Social', status: 'active', accountCount: 38029, seq: 7 }), { hostname: 'eurosky.social', status: 'active', accounts: 38029, seq: 7 });
  assert.deepEqual(hostOf({ hostname: 'x.dev' }), { hostname: 'x.dev', status: 'unknown', accounts: 0, seq: null });
  assert.equal(hostOf(null), null);
  assert.equal(hostOf({ accountCount: 3 }), null);
});

test('summarizeHosts: counts, accounts, hosting diversity, top hosts', () => {
  const hosts = [
    host('amanita.us-east.host.bsky.network', 9000),
    host('porcini.us-east.host.bsky.network', 9000),
    host('blacksky.app', 1000),
    host('eurosky.social', 1000),
    host('gone.example', 500, 'offline'),
    host('empty.example', 0),
    host('localhost', 5),
  ];
  const s = summarizeHosts(hosts, { measuredAt: '2026-10-22T00:00:00.000Z' });
  assert.equal(s.listed, 7);
  assert.equal(s.active, 6);
  assert.equal(s.bluesky, 2);
  assert.equal(s.independent, 4);
  assert.equal(s.writing, null);
  assert.deepEqual(s.accounts, { bluesky: 18000, independent: 2005 });
  // 2005 of 20005 accounts, spread over about two hosts
  assert.equal(s.diversity.share, 10.02);
  assert.ok(s.diversity.spread > 2 && s.diversity.spread < 2.1);
  assert.equal(s.diversity.index, Math.round(s.diversity.share * Math.sqrt(s.diversity.spread) * 100) / 100);
  assert.deepEqual(s.top, [
    { hostname: 'blacksky.app', accounts: 1000 },
    { hostname: 'eurosky.social', accounts: 1000 },
  ]);
  // without anything seen of the hosts, nobody's too quiet
  assert.deepEqual(s.quiet, []);
  assert.equal(s.quietCount, 0);
});

test('isQuiet: fewer than 1 in 1,000 of the accounts the station knows wrote on an average day', () => {
  // tdpl.io in December 2026: about 20,000 accounts, the relay throttling them, 0 to 2 seen writing a day
  assert.equal(isQuiet(19848, { writers: 0.4, known: 19848 }), true);
  // certified.one: quiet, but people are on it
  assert.equal(isQuiet(15393, { writers: 33, known: 15239 }), false);
  // right at the line counts
  assert.equal(isQuiet(5000, { writers: 5, known: 5000 }), false);
  assert.equal(isQuiet(5000, { writers: 4.9, known: 5000 }), true);
  // judged on the accounts the station knows, when it knows more than the relay counts
  assert.equal(isQuiet(20000, { writers: 30, known: 47000 }), true);
});

test('isQuiet: a host the station knows too little of is not judged', () => {
  // nothing seen: not read yet, or no activity counter at all
  assert.equal(isQuiet(19848, null), false);
  assert.equal(isQuiet(19848, undefined), false);
  // its list of accounts couldn't be read: nobody seen writing means nothing
  assert.equal(isQuiet(45000, { writers: 0, known: 0 }), false);
  assert.equal(isQuiet(45000, { writers: 0, known: 4499 }), false);
  // a tenth of them is enough to go on
  assert.equal(isQuiet(45000, { writers: 0, known: 4500 }), true);
  assert.equal(isQuiet(100, { writers: Number.NaN, known: 100 }), false);
});

test('biggestOf: the hosts with the most accounts, less the quiet ones, which are named', () => {
  const seen = {
    'brid.gy': { writers: 8000, known: 70000 },
    'tdpl.io': { writers: 0.4, known: 47000 },
    'blacksky.app': { writers: 2300, known: 44000 },
    'pds.si46.world': { writers: 0.7, known: 11000 },
    'certified.one': { writers: 33, known: 15000 },
  };
  const hosts = [host('brid.gy', 71636), host('tdpl.io', 19848), host('blacksky.app', 44488), host('pds.si46.world', 10891), host('certified.one', 15393)];
  const { top, quiet, quietCount } = biggestOf(hosts, (h) => seen[h] ?? null);
  assert.deepEqual(top.map((h) => h.hostname), ['brid.gy', 'blacksky.app', 'certified.one']);
  assert.equal(quietCount, 2);
  assert.deepEqual(quiet, [
    { hostname: 'tdpl.io', accounts: 19848, writers: 0.4 },
    { hostname: 'pds.si46.world', accounts: 10891, writers: 0.7 },
  ]);
});

test('biggestOf: the list still fills, and a quiet host past it is not named', () => {
  const hosts = Array.from({ length: 15 }, (_, i) => host(`h${String(i).padStart(2, '0')}.example`, 10000 - i));
  const quietOnes = new Set(['h01.example', 'h03.example', 'h14.example']);
  const { top, quiet } = biggestOf(hosts, (h) => ({ writers: quietOnes.has(h) ? 0 : 500, known: 9000 }));
  assert.equal(top.length, TOP_HOSTS);
  assert.equal(top.at(-1).hostname, 'h11.example');
  // the ones that would have ranked: h14 was never going to
  assert.deepEqual(quiet.map((h) => h.hostname), ['h01.example', 'h03.example']);
});

test('biggestOf: passes over as many quiet hosts as it takes, and names the biggest of them', () => {
  // December 2026: 11 of the hosts ranked 5th to 18th by accounts were quiet
  const hosts = Array.from({ length: 30 }, (_, i) => host(`h${String(i).padStart(2, '0')}.example`, 10000 - i));
  const quietOnes = new Set(hosts.slice(2, 16).map((h) => h.hostname));
  const { top, quiet, quietCount } = biggestOf(hosts, (h) => ({ writers: quietOnes.has(h) ? 0 : 500, known: 9000 }));
  assert.deepEqual(top.map((h) => h.hostname), ['h00.example', 'h01.example', ...hosts.slice(16, 24).map((h) => h.hostname)]);
  assert.equal(quietCount, 14);
  assert.deepEqual(quiet.map((h) => h.hostname), hosts.slice(2, 2 + TOP_HOSTS).map((h) => h.hostname));
  // the two together still hold the ten with the most accounts
  const ten = [...top, ...quiet].sort((a, b) => b.accounts - a.accounts).slice(0, TOP_HOSTS);
  assert.deepEqual(ten.map((h) => h.hostname), hosts.slice(0, TOP_HOSTS).map((h) => h.hostname));
});

test('HostCensus: the biggest hosts go by what the activity saw of them', () => {
  const activity = { seenOn: (h) => (h === 'tdpl.io' ? { writers: 1, known: 40000 } : { writers: 900, known: 40000 }) };
  const c = new HostCensus({ activity });
  c.record([host('a.host.bsky.network', 900000), host('tdpl.io', 19848), host('blacksky.app', 44488)], Date.parse('2026-12-15T02:00:00Z'));
  const s = c.summary(Date.parse('2026-12-15T02:00:00Z'));
  assert.deepEqual(s.top, [{ hostname: 'blacksky.app', accounts: 44488 }]);
  assert.deepEqual(s.quiet, [{ hostname: 'tdpl.io', accounts: 19848, writers: 1 }]);
  assert.equal(s.quietCount, 1);
  // still counted everywhere else: it holds those accounts
  assert.equal(s.accounts.independent, 19848 + 44488);
  assert.equal(s.independent, 2);
});

test('summarizeHosts: nobody independent is 0, not NaN', () => {
  const s = summarizeHosts([host('a.host.bsky.network', 10)], {});
  assert.deepEqual(s.diversity, { index: 0, share: 0, spread: 0 });
  assert.deepEqual(summarizeHosts([], {}).diversity, { index: 0, share: 0, spread: 0 });
});

test('HostCensus: writing is the hosts whose seq moved, within the last hour', () => {
  const c = new HostCensus();
  const t0 = Date.parse('2026-10-22T00:00:00Z');
  assert.equal(c.summary(t0), null);
  c.record([host('a.host.bsky.network', 10, 'active', 1), host('quiet.example', 5, 'active', 1), host('busy.example', 5, 'active', 1)], t0);
  // one census: nothing has had a chance to move yet
  assert.equal(c.summary(t0).writing, null);
  c.record([host('a.host.bsky.network', 10, 'active', 2), host('quiet.example', 5, 'active', 1), host('busy.example', 5, 'active', 9)], t0 + 600_000);
  assert.deepEqual(c.summary(t0 + 600_000).writing, { bluesky: 1, independent: 1, minutes: 10 });
  // an hour and more later, with nothing moving since, busy.example has gone quiet
  c.record([host('a.host.bsky.network', 10, 'active', 3), host('quiet.example', 5, 'active', 1), host('busy.example', 5, 'active', 9)], t0 + 600_000 + WRITING_MS);
  assert.deepEqual(c.summary(t0 + 600_000 + WRITING_MS).writing, { bluesky: 1, independent: 0, minutes: 60 });
  // a census nobody refreshed goes stale
  assert.equal(c.summary(t0 + 600_000 + WRITING_MS + STALE_MS + 1), null);
});

test('fetchHosts pages through the list', async () => {
  const pages = { '': { cursor: '2', hosts: [{ hostname: 'a.example', accountCount: 1, status: 'active', seq: 1 }, { hostname: 'b.example', accountCount: 2, status: 'idle', seq: 1 }] }, 2: { cursor: '3', hosts: [{ hostname: 'c.example', accountCount: 3, status: 'active', seq: 1 }] }, 3: { hosts: [] } };
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url.searchParams.get('cursor') ?? '');
    return new Response(JSON.stringify(pages[url.searchParams.get('cursor') ?? '']));
  };
  const hosts = await fetchHosts(fetchImpl, 'https://relay.example');
  assert.deepEqual(asked, ['', '2', '3']);
  assert.deepEqual(hosts.map((h) => h.hostname), ['a.example', 'b.example', 'c.example']);
});

test('fetchHosts: a failed page fails the census', async () => {
  let n = 0;
  const fetchImpl = async () => (n++ === 0 ? new Response(JSON.stringify({ cursor: '2', hosts: [{ hostname: 'a.example' }] })) : new Response('no', { status: 502 }));
  await assert.rejects(fetchHosts(fetchImpl, 'https://relay.example'), /502/);
});

test('hostRows: a census row, and a day row per active host with a plain hostname', () => {
  const c = new HostCensus();
  assert.equal(hostRows(c), null);
  const t0 = Date.parse('2026-10-22T13:20:00Z');
  c.record([host('a.host.bsky.network', 9000, 'active', 5), host('blacksky.app', 1000, 'active', 7), host('gone.example', 3, 'offline'), host('localhost', 2)], t0);
  const rows = hostRows(c);
  assert.deepEqual(rows.census, {
    t: '2026-10-22T13:20:00.000Z',
    listed: 4,
    active: 3,
    bluesky: 1,
    independent: 2,
    writing_bluesky: null,
    writing_independent: null,
    writing_minutes: null,
    accounts_bluesky: 9000,
    accounts_independent: 1002,
    share: 10.02,
    spread: rows.census.spread,
    // no knot check: they're counted in, and the row says it doesn't know
    knots: null,
  });
  assert.deepEqual(rows.days, [
    { day: '2026-10-22', hostname: 'a.host.bsky.network', bluesky: true, accounts: 9000, seq: 5 },
    { day: '2026-10-22', hostname: 'blacksky.app', bluesky: false, accounts: 1000, seq: 7 },
  ]);
  c.record([host('a.host.bsky.network', 9000, 'active', 6), host('blacksky.app', 1000, 'active', 7)], t0 + 600_000);
  const later = hostRows(c).census;
  assert.equal(later.writing_bluesky, 1);
  assert.equal(later.writing_independent, 0);
  assert.equal(later.writing_minutes, 10);
});

test('createHostWriter: census rows wait while Supabase is down, and go together after', async () => {
  const calls = [];
  let down = true;
  const upsert = async (table, conflict, rows) => {
    if (down) throw new Error('HTTP 503');
    calls.push([table, conflict, rows.length]);
  };
  const w = createHostWriter({ upsert });
  const c = new HostCensus();
  const t0 = Date.parse('2026-10-22T13:20:00Z');
  c.record([host('blacksky.app', 10)], t0);
  await w.write(c);
  assert.equal(w.pending, 1);
  down = false;
  c.record([host('blacksky.app', 11)], t0 + 600_000);
  await w.write(c);
  assert.equal(w.pending, 0);
  assert.deepEqual(calls, [
    ['atmosphere_hosts', 't', 2],
    ['atmosphere_host_day', 'day,hostname', 1],
  ]);
});

test('createHostWriter: keeps at most a day of censuses waiting', async () => {
  const w = createHostWriter({ upsert: async () => { throw new Error('down'); } });
  const c = new HostCensus();
  for (let i = 0; i < MAX_PENDING_CENSUSES + 5; i++) {
    c.record([host('blacksky.app', 10)], Date.parse('2026-10-22T00:00:00Z') + i * 600_000);
    await w.write(c);
  }
  assert.equal(w.pending, MAX_PENDING_CENSUSES);
});

test('knots: left out of every count, said how many, and kept in the day rows', () => {
  const knots = { isKnot: (h) => h.startsWith('knot'), ready: true };
  const c = new HostCensus({ knots });
  c.record([host('a.host.bsky.network', 9000, 'active', 5), host('blacksky.app', 1000, 'active', 7), host('knot1.tangled.sh', 8800, 'active', 3), host('knot.idle.example', 4, 'idle')], Date.parse('2026-10-31T04:00:00Z'));
  const s = c.summary(Date.parse('2026-10-31T04:00:00Z'));
  assert.deepEqual([s.listed, s.active, s.independent, s.knots, s.accounts.independent], [2, 2, 1, 2, 1000]);
  assert.deepEqual(s.top.map((h) => h.hostname), ['blacksky.app']);
  assert.equal(s.statuses.idle, 0);
  const rows = hostRows(c);
  assert.equal(rows.census.knots, 2);
  assert.equal(rows.census.accounts_independent, 1000);
  // the day rows keep them: the trends leave them out by atmosphere_host_kind
  assert.deepEqual(rows.days.map((d) => d.hostname), ['a.host.bsky.network', 'blacksky.app', 'knot1.tangled.sh']);
  // until the check has read what it knew, the row can't say
  knots.ready = false;
  assert.equal(hostRows(c).census.knots, null);
});

test('summarizeHosts: every host by its state, independent ones by size and by top-level domain', () => {
  const hosts = [
    host('a.host.bsky.network', 9000),
    host('solo.example', 1),
    host('empty.example', 0),
    host('blacksky.app', 42366),
    host('eurosky.social', 38029),
    host('club.social', 50),
    host('gone.example', 3, 'offline'),
    host('quiet.example', 3, 'idle'),
    host('bad.example', 3, 'banned'),
    host('odd.example', 3, 'mystery'),
  ];
  const s = summarizeHosts(hosts, {});
  assert.deepEqual(s.statuses, { active: 6, idle: 1, offline: 1, throttled: 0, banned: 1, other: 1 });
  // 0, 1, ≤10, ≤100, ≤1000, ≤10000, more
  assert.deepEqual(s.sizes, [1, 1, 0, 1, 0, 0, 2]);
  assert.equal(s.sizeAccounts.reduce((a, b) => a + b, 0), s.accounts.independent);
  assert.deepEqual(s.tlds, [
    { tld: 'social', hosts: 2, accounts: 38079 },
    { tld: 'example', hosts: 2, accounts: 1 },
    { tld: 'app', hosts: 1, accounts: 42366 },
  ]);
  assert.deepEqual(sizesOf([]), [0, 0, 0, 0, 0, 0, 0]);
  assert.equal(statusesOf([]).active, 0);
  assert.deepEqual(tldsOf([host('localhost', 3)]), []);
});
