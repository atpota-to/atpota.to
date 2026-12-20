import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicPage, siteOpens } from '../src/public-web.js';
import { publicPage as fromDispatchDrafts } from '../src/dispatch-drafts.js';

test('publicPage is the same check wherever it is imported from', () => {
  assert.equal(fromDispatchDrafts, publicPage);
});

test('a site is there if it answers, a bot wall included; not found, a server error or a private address is not', async () => {
  // Each URL answers with a status, and a redirect with where it goes.
  const web = (answers) => {
    const asked = [];
    const fetcher = async (url, init) => {
      asked.push(url);
      assert.equal(init.redirect, 'manual', 'redirects are followed by hand, so each hop is checked');
      const [status, location] = answers[url] ?? [599];
      return new Response(null, { status, headers: location ? { location } : {} });
    };
    return { asked, fetcher };
  };
  for (const [status, there] of [[200, true], [204, true], [401, true], [403, true], [429, true],
    [400, false], [404, false], [410, false], [500, false], [503, false]]) {
    const { fetcher } = web({ 'https://rpg.actor': [status] });
    assert.equal(await siteOpens('https://rpg.actor', { fetcher }), there, `HTTP ${status}`);
  }

  const hops = web({ 'https://mu.social': [301, 'https://www.mu.social/'], 'https://www.mu.social/': [200] });
  assert.equal(await siteOpens('https://mu.social', { fetcher: hops.fetcher }), true);
  assert.deepEqual(hops.asked, ['https://mu.social', 'https://www.mu.social/']);

  const inward = web({ 'https://sneaky.example': [302, 'http://localhost/admin'] });
  assert.equal(await siteOpens('https://sneaky.example', { fetcher: inward.fetcher }), false);
  assert.deepEqual(inward.asked, ['https://sneaky.example'], 'never follows a redirect to a private address');

  const loop = web({ 'https://a.example': [302, 'https://b.example/'], 'https://b.example/': [302, 'https://a.example/'],
    'https://a.example/': [302, 'https://b.example/'] });
  assert.equal(await siteOpens('https://a.example', { fetcher: loop.fetcher }), false);
  assert.equal(loop.asked.length, 4, 'three redirects at most');
});
