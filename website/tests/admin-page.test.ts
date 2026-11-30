// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Auth, Session, StartResult } from '../src/blog/auth.js';
import { ADMIN_COPY, AdminApi, init, OUTCOME_CLIP, POE_ADMIN_LXM, type Outcomes, type Overview } from '../src/scripts/admin.js';

const DID = 'did:plc:adminadminadminadminadmi';
const NOW = Date.parse('2026-11-02T12:00:00Z');
const TOKEN = 'aaa.bbb.ccc';
// Relative to the website folder, where vitest runs.
const PAGE = readFileSync('admin/index.html', 'utf8');
const main = () => PAGE.slice(PAGE.indexOf('<main'), PAGE.indexOf('</main>') + '</main>'.length);

function fakeSession(): Session & { asked: URL[] } {
  const asked: URL[] = [];
  return {
    did: DID, pds: 'https://pds.example', asked,
    fetch: vi.fn(async (path: string) => {
      asked.push(new URL(path, 'https://pds.example'));
      return Response.json({ token: TOKEN });
    }),
    signOut: vi.fn(async () => undefined),
  };
}

function auth(session: Session | null, eager = true): Auth {
  const result: StartResult = { session, callback: false, error: null };
  return { mode: 'site', eager, start: vi.fn(async () => result), warm: () => undefined, prepare: vi.fn(), go: vi.fn() };
}

const OVERVIEW: Overview = {
  me: { did: DID, handle: 'dame.is' },
  admins: [DID],
  state: { stage: 4, posting: true, killSwitch: false, nap: { active: false, until: null }, dms: true,
    activity: { replies24h: 3, replies7d: 20, matched24h: { posted: 3 } }, dispatch: { drafts: 'on', draft: null },
    memory: { people: 2, digest: { enabled: true, last: null } },
    recent: [{ postedAt: '2026-11-02T10:00:00Z', author: 'someone.example', asked: 'what is a pds?', reply: '<b>a home</b> for your data', replyUrl: 'https://bsky.app/profile/x/post/y' }] },
  guidance: { active: [{ id: 9, kind: 'rule', text: 'give the headliner its own heading', arenas: ['dispatch'], authorDid: DID,
    addedAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z', removedAt: null, published: null }], retired: [] },
  people: { people: [
    { did: 'did:plc:cccccccccccccccccccccccc', notes: 2, heldBack: 0, updatedAt: '2026-11-01T00:00:00Z', published: true, publishNote: null },
    { did: 'did:plc:ffffffffffffffffffffffff', handle: 'friend.example', notes: 1, heldBack: 0, updatedAt: '2026-11-01T00:00:00Z', published: true, publishNote: null },
  ] },
  memory: { slots: [
    { slot: 'life', scope: 'poe-life', about: "Poe's journal", notes: [{ index: 4, text: '[2026-11-01] <img src=x onerror=alert(1)> saw a storm' }], characters: 40,
      archive: [{ month: '2026-09', notes: ['[2026-09-01] old note'], summary: 'a month of launches' }] },
    { slot: 'operator-notes', scope: DID, about: 'one operator', notes: [{ index: 0, text: 'likes short answers' }], characters: 19 },
  ] },
};

// Made up, like every post in these tests: the repo is public.
const OTHER_ADMIN = 'did:plc:otheradminotheradminother';
const LONG = `${'tell me everything about lexicons and records and repos. '.repeat(8)}the very end`;
const OUTCOMES: Outcomes = {
  days: 7, kind: null, gate: null, total: 4,
  counts: { gated: { substance: 1 }, refused: {}, declined: {}, fallback: { markdown: 1 }, weather: { no_card: 1 } },
  verdicts: {
    gated: ['should_have_answered', 'good_call'], refused: ['should_have_answered', 'good_call'], declined: ['should_have_answered', 'good_call'],
    fallback: ['should_have_answered', 'good_call'], weather: ['should_have_posted', 'good_skip'],
  },
  rows: [
    { kind: 'gated', id: 11, at: '2026-11-02T11:00:00Z', gate: 'substance', detail: 'no question', draft: null, said: null, labels: [],
      author: { did: 'did:plc:dddddddddddddddddddddddd', handle: 'someone.example' }, reason: 'mention',
      text: '<img src=x onerror=alert(1)> lol', next: 'gated_out', url: 'https://bsky.app/profile/did:plc:dddddddddddddddddddddddd/post/1' },
    { kind: 'fallback', id: 12, at: '2026-11-02T10:00:00Z', gate: 'markdown', detail: 'a heading', draft: LONG, said: 'oopsie! could you ask me again?',
      labels: [{ by: OTHER_ADMIN, verdict: 'should_have_answered', note: null, labeledAt: '2026-11-02T10:30:00Z' }],
      author: { did: 'did:plc:eeeeeeeeeeeeeeeeeeeeeeee', handle: null }, reason: 'mention', text: 'explain atproto', next: 'posted',
      url: 'https://bsky.app/profile/did:plc:eeeeeeeeeeeeeeeeeeeeeeee/post/2', replyUrl: 'https://bsky.app/profile/poe/post/3' },
    { kind: 'weather', id: 13, at: '2026-11-02T09:00:00Z', gate: 'no_card', detail: 'card 404', draft: 'a mixed sky today', said: null, labels: [],
      moment: 'mixed', subject: '2026-11-02T09', status: 'rejected', page: null, trigger: { diversity: 6.2 }, tagAccounts: ['app.example'] },
  ],
};

function site(answer: (url: string, init: RequestInit) => Response = (url) => Response.json(url.includes('view=outcomes') ? OUTCOMES : OVERVIEW)) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return answer(String(input), init);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

async function mount(a: Auth | null, fetchImpl: typeof fetch = site().fetchImpl, confirm = () => true) {
  document.body.innerHTML = main();
  await init({ auth: a, fetchImpl, now: () => NOW, confirm });
  const root = document.querySelector<HTMLElement>('[data-admin-page]')!;
  return { root, $: <T extends HTMLElement>(s: string) => root.querySelector<T>(s)!, $$: (s: string) => [...root.querySelectorAll<HTMLElement>(s)] };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  document.body.innerHTML = '';
});

describe('admin page', () => {
  it('says it only works on atpota.to where there is no sign-in, and asks a signed-out reader to sign in', async () => {
    expect((await mount(null)).root.dataset.state).toBe('unavailable');
    const { root, $ } = await mount(auth(null, false));
    expect(root.dataset.state).toBe('signed-out');
    expect($('[data-admin-signin]').hidden).toBe(false);
    expect($('[data-admin-body]').hidden).toBe(true);
  });

  it('asks the PDS for a short-lived token for the admin method, and reuses it', async () => {
    const session = fakeSession();
    const { fetchImpl, calls } = site();
    const api = new AdminApi(session, fetchImpl, () => NOW);
    await api.get({ view: 'overview' });
    await api.get({ view: 'digest' });
    expect(session.asked).toHaveLength(1);
    expect(session.asked[0]!.searchParams.get('lxm')).toBe(POE_ADMIN_LXM);
    expect(session.asked[0]!.searchParams.get('aud')).toBe('did:web:atpota.to');
    expect(Number(session.asked[0]!.searchParams.get('exp'))).toBe(NOW / 1000 + 300);
    expect(new Headers(calls[0]!.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('tells a signed-in reader who is not an admin that the page is not for them', async () => {
    const { fetchImpl } = site(() => new Response(JSON.stringify({ error: { message: 'no' } }), { status: 403 }));
    const { root, $ } = await mount(auth(fakeSession()), fetchImpl);
    expect(root.dataset.state).toBe('refused');
    expect($('[data-admin-lede]').textContent).toBe(ADMIN_COPY.refused);
    expect($('[data-admin-body]').hidden).toBe(true);
  });

  it('shows the state, every memory, guidance, people and replies, as text only', async () => {
    const { root, $, $$ } = await mount(auth(fakeSession()));
    expect(root.dataset.state).toBe('ready');
    expect($('[data-admin-lede]').textContent).toBe(ADMIN_COPY.ready('@dame.is'));
    expect($('[data-admin-state-body]').textContent).toContain('awake and posting');
    const slots = $$('.admin-slot');
    expect(slots.map((s) => s.dataset.slot)).toEqual(['life', 'operator-notes']);
    expect(slots[0]!.textContent).toContain('<img src=x onerror=alert(1)> saw a storm');
    expect(root.querySelector('img')).toBeNull();
    expect(slots[0]!.textContent).toContain('a month of launches');
    expect($('[data-panel="guidance"]').textContent).toContain('give the headliner its own heading');
    expect($('[data-panel="people"]').textContent).toContain('did:plc:cccccccccccccccccccccccc');
    expect($('[data-panel="people"]').textContent).toContain('@friend.example');
    expect($('[data-panel="replies"]').textContent).toContain('<b>a home</b> for your data');
    expect(root.querySelector('b')).toBeNull();
  });

  it('switches sections with the tabs', async () => {
    const { $ } = await mount(auth(fakeSession()));
    $<HTMLButtonElement>('[data-tab="guidance"]').click();
    expect($('[data-panel="guidance"]').hidden).toBe(false);
    expect($('[data-panel="memory"]').hidden).toBe(true);
    expect($('[data-tab="guidance"]').getAttribute('aria-pressed')).toBe('true');
  });

  it('removes a note only after asking, and edits one keeping its place', async () => {
    const { fetchImpl, calls } = site((url, init) => (init.method === 'POST' ? Response.json({}) : Response.json(OVERVIEW)));
    let answer = false;
    const { $$ } = await mount(auth(fakeSession()), fetchImpl, () => answer);
    const note = $$('.admin-slot')[1]!.querySelector<HTMLElement>('.admin-note')!;
    const remove = [...note.querySelectorAll('button')].find((b) => b.textContent === 'remove')!;
    remove.click();
    await flush();
    expect(calls.some((c) => c.init.method === 'POST')).toBe(false);
    answer = true;
    remove.click();
    await flush();
    const sent = calls.filter((c) => c.init.method === 'POST').map((c) => JSON.parse(String(c.init.body)));
    expect(sent).toEqual([{ target: 'memory', call: { action: 'remove', slot: 'operator-notes', did: DID, index: 0 } }]);

    const fresh = document.querySelectorAll<HTMLElement>('.admin-slot')[0]!.querySelector<HTMLElement>('.admin-note')!;
    [...fresh.querySelectorAll('button')].find((b) => b.textContent === 'edit')!.click();
    const input = fresh.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(input.value).toBe('<img src=x onerror=alert(1)> saw a storm');
    input.value = 'saw a big storm';
    [...fresh.querySelectorAll('button')].find((b) => b.textContent === 'save')!.click();
    await flush();
    const edits = calls.filter((c) => c.init.method === 'POST').map((c) => JSON.parse(String(c.init.body)));
    expect(edits.at(-1)).toEqual({ target: 'memory', call: { action: 'edit', slot: 'life', index: 4, text: 'saw a big storm' } });
  });

  it("loads what poe didn't say when its tab opens: handles, counts, text only, clipped with a way to see it all", async () => {
    const { fetchImpl, calls } = site();
    const { root, $ } = await mount(auth(fakeSession()), fetchImpl);
    expect(calls.some((c) => c.url.includes('view=outcomes'))).toBe(false);
    $<HTMLButtonElement>('[data-tab="outcomes"]').click();
    await flush();
    const panel = $('[data-panel="outcomes"]');
    expect(panel.hidden).toBe(false);
    expect(calls.filter((c) => c.url.includes('view=outcomes')).map((c) => c.url)).toEqual(['/api/admin?view=outcomes&days=7']);

    const rows = [...panel.querySelectorAll<HTMLElement>('.admin-outcome')];
    expect(rows.map((r) => r.dataset.kind)).toEqual(['gated', 'fallback', 'weather']);
    expect(rows[0]!.textContent).toContain('@someone.example');
    expect(rows[0]!.textContent).toContain('<img src=x onerror=alert(1)> lol');
    expect(root.querySelector('img')).toBeNull();
    expect(rows[1]!.textContent).toContain('did:plc:eeeeeeeeeeeeeeeeeeeeeeee');
    expect(rows[2]!.textContent).toContain('diversity 6.2');
    expect(rows[2]!.textContent).toContain('@app.example');
    expect(panel.querySelector('.admin-outcome-counts')!.textContent).toContain('mentions a gate dropped1: substance 1');

    const draft = rows[1]!.querySelector<HTMLElement>('.admin-outcome__draft .admin-clip__text')!;
    expect(draft.textContent).not.toContain('the very end');
    expect([...draft.textContent!].length).toBe(OUTCOME_CLIP + 1);
    const more = rows[1]!.querySelector<HTMLButtonElement>('.admin-outcome__draft button')!;
    more.click();
    expect(draft.textContent).toBe(LONG);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    more.click();
    expect(draft.textContent).not.toContain('the very end');

    // Opening the tab again doesn't fetch again; a filter does.
    $<HTMLButtonElement>('[data-tab="memory"]').click();
    $<HTMLButtonElement>('[data-tab="outcomes"]').click();
    await flush();
    expect(calls.filter((c) => c.url.includes('view=outcomes'))).toHaveLength(1);
    const kind = panel.querySelector<HTMLSelectElement>('select[name="kind"]')!;
    kind.value = 'weather';
    kind.dispatchEvent(new Event('change'));
    await flush();
    expect(calls.at(-1)!.url).toBe('/api/admin?view=outcomes&days=7&kind=weather');
    const gate = panel.querySelector<HTMLSelectElement>('select[name="gate"]')!;
    expect([...gate.options].map((o) => o.textContent)).toEqual(['any gate', 'no_card (1)']);
    gate.value = 'no_card';
    gate.dispatchEvent(new Event('change'));
    await flush();
    expect(calls.at(-1)!.url).toBe('/api/admin?view=outcomes&days=7&kind=weather&gate=no_card');
  });

  it('taps a verdict, shows it as yours, and takes it off with a second tap', async () => {
    let labels: unknown[] = [{ by: DID, verdict: 'good_call', note: null, labeledAt: '2026-11-02T12:00:00Z' }];
    const { fetchImpl, calls } = site((url, init) => {
      if (init.method !== 'POST') return Response.json(url.includes('view=outcomes') ? OUTCOMES : OVERVIEW);
      return Response.json({ labels: JSON.parse(String(init.body)).verdict ? labels : [] });
    });
    const { $ } = await mount(auth(fakeSession()), fetchImpl);
    $<HTMLButtonElement>('[data-tab="outcomes"]').click();
    await flush();
    const [gated, fallback, weather] = [...$('[data-panel="outcomes"]').querySelectorAll<HTMLElement>('.admin-outcome')];
    expect([...weather!.querySelectorAll('.admin-verdict')].map((b) => b.textContent)).toEqual(['should have posted', 'good skip']);
    expect(fallback!.textContent).toContain('another admin: should have answered');

    const good = gated!.querySelector<HTMLButtonElement>('[data-verdict="good_call"]')!;
    expect(good.getAttribute('aria-pressed')).toBe('false');
    good.click();
    await flush();
    const posts = () => calls.filter((c) => c.init.method === 'POST').map((c) => JSON.parse(String(c.init.body)));
    expect(posts()).toEqual([{ target: 'label', kind: 'gated', refId: 11, verdict: 'good_call' }]);
    expect(good.getAttribute('aria-pressed')).toBe('true');
    expect($('[data-admin-status]').textContent).toBe('marked good call.');

    good.click();
    await flush();
    expect(posts().at(-1)).toEqual({ target: 'label', kind: 'gated', refId: 11, verdict: null });
    expect(good.getAttribute('aria-pressed')).toBe('false');

    labels = [{ by: DID, verdict: 'should_have_posted', note: null, labeledAt: '2026-11-02T12:01:00Z' }];
    weather!.querySelector<HTMLButtonElement>('[data-verdict="should_have_posted"]')!.click();
    await flush();
    expect(posts().at(-1)).toEqual({ target: 'label', kind: 'weather', refId: 13, verdict: 'should_have_posted' });
    expect(weather!.querySelector('[data-verdict="should_have_posted"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it("lists who poe won't answer when its tab opens, and answers someone again only after asking", async () => {
    let people = [
      { did: 'did:plc:ffffffffffffffffffffffff', handle: 'quiet.example', reason: 'opt_out', detail: 'stop phrase: shut up', addedAt: '2026-11-20T10:00:00Z' },
      { did: 'did:plc:gggggggggggggggggggggggg', handle: null, reason: 'manual', detail: '<b>spam</b>', addedAt: '2026-11-10T10:00:00Z' },
    ];
    const { fetchImpl, calls } = site((url, init) => {
      if (init.method === 'POST') {
        people = people.filter((p) => p.did !== JSON.parse(String(init.body)).did);
        return Response.json({ removed: true, people });
      }
      return Response.json(url.includes('view=denylist') ? { people } : url.includes('view=outcomes') ? OUTCOMES : OVERVIEW);
    });
    let asked = '';
    const { $ } = await mount(auth(fakeSession()), fetchImpl, ((q: string) => { asked = q; return asked.includes('@quiet.example'); }) as never);
    expect(calls.some((c) => c.url.includes('view=denylist'))).toBe(false);
    $<HTMLButtonElement>('[data-tab="denylist"]').click();
    await flush();
    const panel = $('[data-panel="denylist"]');
    expect(panel.textContent).toContain("poe won't answer 2 people");
    expect(panel.textContent).toContain('@quiet.example · opted out (stop phrase: shut up)');
    expect(panel.textContent).toContain('blocked (<b>spam</b>)');
    expect(panel.querySelector('b')).toBeNull();

    const [quiet, blocked] = [...panel.querySelectorAll<HTMLElement>('.admin-person')];
    blocked!.querySelector('button')!.click();
    await flush();
    expect(calls.filter((c) => c.init.method === 'POST')).toHaveLength(0);
    quiet!.querySelector('button')!.click();
    await flush();
    expect(calls.filter((c) => c.init.method === 'POST').map((c) => JSON.parse(String(c.init.body))))
      .toEqual([{ target: 'undeny', did: 'did:plc:ffffffffffffffffffffffff' }]);
    expect($('[data-admin-status]').textContent).toBe('poe will answer @quiet.example again.');
    expect($('[data-panel="denylist"]').textContent).toContain("poe won't answer 1 person");
  });

  it('adds guidance for the arenas ticked', async () => {
    const { fetchImpl, calls } = site((url, init) => (init.method === 'POST' ? Response.json({ id: 10 }) : Response.json(OVERVIEW)));
    const { $ } = await mount(auth(fakeSession()), fetchImpl);
    const form = $('[data-panel="guidance"]').querySelector<HTMLFormElement>('form')!;
    form.querySelector<HTMLTextAreaElement>('textarea')!.value = 'check the code before framing an argument';
    form.querySelector<HTMLInputElement>('input[value="bluesky"]')!.checked = true;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    const sent = calls.filter((c) => c.init.method === 'POST').map((c) => JSON.parse(String(c.init.body)));
    expect(sent).toEqual([{ target: 'guidance', action: 'add', kind: 'rule', text: 'check the code before framing an argument', arenas: ['bluesky', 'dispatch'] }]);
  });
});
