// A rule Poe proposes with save_guidance is shown under its reply and kept only on
// the operator's yes (src/guidance-proposals.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const ADMIN = 'did:plc:adminadminadminadminadmi';
process.env.ADMIN_DIDS = ADMIN;
process.env.OPERATOR_DM_ENABLED = 'true';

const { db, nowIso } = await import('../src/db.js');
await import('../src/operator-dm.js'); // its tables
const guidance = await import('../src/guidance.js');
const proposals = await import('../src/guidance-proposals.js');

/** An operator DM Poe is answering, and later the operator's next message in the same convo. */
function dm(id, status, receivedAt, convo = 'convo-g') {
  db.prepare(`INSERT INTO operator_dm (message_id, convo_id, operator_did, received_at, status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(id, convo, ADMIN, receivedAt, status, receivedAt);
  return db.prepare('SELECT * FROM operator_dm WHERE message_id = ?').get(id);
}
const sent = (id) => db.prepare(`UPDATE operator_dm SET status = 'sent', updated_at = ? WHERE message_id = ?`).run(nowIso(), id);
const at = (msAgo) => new Date(Date.now() - msAgo).toISOString();

test('a proposed rule is shown under the reply, and a yes keeps it', () => {
  dm('g-ask', 'dispatched', at(60_000));
  const p = proposals.proposeGuidance({ dmId: 'g-ask', operatorDid: ADMIN, text: '  give the headliner   its own heading ', arenas: ['dispatch'] });
  assert.equal(p.proposed, true);
  assert.equal(p.text, 'give the headliner its own heading');
  assert.equal(guidance.listGuidance().active.some((g) => g.text === p.text), false, 'not saved yet');

  const reply = proposals.attachGuidanceProposals('g-ask', 'done, here is what i would keep.');
  assert.match(reply, /^done, here is what i would keep\.\n\nhere's the rule i'd keep, for the dispatch:\n\ngive the headliner its own heading\n\nreply "yes" to keep it/);
  sent('g-ask');

  const yes = dm('g-yes', 'queued', at(0));
  const live = proposals.liveGuidanceProposalsFor(yes);
  assert.equal(live.length, 1);
  const answer = proposals.decideGuidanceProposals(live, 'yes', 'g-yes');
  const kept = guidance.listGuidance().active.find((g) => g.text === 'give the headliner its own heading');
  assert.ok(kept, 'saved on the yes');
  assert.equal(kept.kind, 'rule');
  assert.equal(kept.authorDid, ADMIN);
  assert.equal(kept.sourceUri, 'dm:g-ask');
  assert.equal(answer, `kept, as guidance #${kept.id} for the dispatch.`);
  assert.equal(proposals.decideGuidanceProposals(live, 'yes', 'g-yes'), null, 'a second yes does nothing');
});

test('several rules from one reply are kept or dropped together, and a no drops them', () => {
  dm('g-two', 'dispatched', at(60_000), 'convo-g2');
  proposals.proposeGuidance({ dmId: 'g-two', operatorDid: ADMIN, text: 'lead with the answer', arenas: ['bluesky', 'website'] });
  proposals.proposeGuidance({ dmId: 'g-two', operatorDid: ADMIN, text: 'one emoji at most', arenas: ['weather'] });
  const reply = proposals.attachGuidanceProposals('g-two', 'ok!');
  assert.match(reply, /here are the rules i'd keep:\n\n1\. \(bluesky replies and the website chat\) lead with the answer\n2\. \(weather posts\) one emoji at most/);
  sent('g-two');
  const no = dm('g-no', 'queued', at(0), 'convo-g2');
  const live = proposals.liveGuidanceProposalsFor(no);
  assert.equal(live.length, 2);
  assert.equal(proposals.decideGuidanceProposals(live, 'no', 'g-no'), "ok, i won't keep those.");
  assert.equal(guidance.listGuidance().active.some((g) => g.text === 'lead with the answer'), false);
});

test('a reply that already asks for a yes sets the rules aside and says so', () => {
  dm('g-busy', 'dispatched', at(60_000), 'convo-g3');
  proposals.proposeGuidance({ dmId: 'g-busy', operatorDid: ADMIN, text: 'check the date first', arenas: ['dispatch'] });
  const reply = proposals.attachGuidanceProposals('g-busy', 'here is the post.', { taken: true });
  assert.match(reply, /one thing at a time/);
  assert.equal(db.prepare(`SELECT status FROM guidance_proposal WHERE dm_message_id = 'g-busy'`).get().status, 'superseded');
});

test('a yes after something else was said, or to another convo, keeps nothing', () => {
  dm('g-late', 'dispatched', at(120_000), 'convo-late');
  proposals.proposeGuidance({ dmId: 'g-late', operatorDid: ADMIN, text: 'say the window', arenas: ['weather'] });
  proposals.attachGuidanceProposals('g-late', 'sure');
  sent('g-late');
  dm('g-between', 'sent', at(60_000), 'convo-late');
  assert.deepEqual(proposals.liveGuidanceProposalsFor(dm('g-late-yes', 'queued', at(0), 'convo-late')), []);
  assert.deepEqual(proposals.liveGuidanceProposalsFor(dm('g-elsewhere', 'queued', at(0), 'convo-other')), []);
});

test('the same rule is not proposed twice, and a bad one is refused with the reason', () => {
  dm('g-dup', 'dispatched', at(0), 'convo-g4');
  guidance.addGuidance({ kind: 'rule', text: 'no em dashes', arenas: ['dispatch'] });
  assert.equal(proposals.proposeGuidance({ dmId: 'g-dup', operatorDid: ADMIN, text: 'no em dashes', arenas: ['dispatch'] }).alreadyThere, true);
  assert.throws(() => proposals.proposeGuidance({ dmId: 'g-dup', operatorDid: ADMIN, text: 'x', arenas: ['email'] }), guidance.GuidanceError);
  for (let i = 0; i < proposals.RULES_PER_REPLY; i++) {
    proposals.proposeGuidance({ dmId: 'g-dup', operatorDid: ADMIN, text: `rule ${i}`, arenas: ['dispatch'] });
  }
  assert.throws(() => proposals.proposeGuidance({ dmId: 'g-dup', operatorDid: ADMIN, text: 'one too many', arenas: ['dispatch'] }),
    /at most 5 rules/);
});
