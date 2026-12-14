// The service key: the new sb_secret_ key first, the legacy JWT as a fallback, and the
// headers each one needs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, serviceKeyOf } from '../src/supabase.js';
import { loadConfig } from '../src/config.js';

test('a new secret key goes in apikey only, never as a Bearer token', () => {
  assert.deepEqual(authHeaders('sb_secret_abc'), { apikey: 'sb_secret_abc' });
});

test('a legacy JWT key also goes as a Bearer token', () => {
  assert.deepEqual(authHeaders('eyJhbGciOi.x.y'), { apikey: 'eyJhbGciOi.x.y', authorization: 'Bearer eyJhbGciOi.x.y' });
});

test('SUPABASE_SECRET_KEY wins over the legacy SUPABASE_SERVICE_ROLE_KEY, which still works alone', () => {
  assert.equal(serviceKeyOf({ SUPABASE_SECRET_KEY: ' sb_secret_a ', SUPABASE_SERVICE_ROLE_KEY: 'eyJold' }), 'sb_secret_a');
  assert.equal(serviceKeyOf({ SUPABASE_SERVICE_ROLE_KEY: 'eyJold' }), 'eyJold');
  assert.equal(serviceKeyOf({ SUPABASE_SECRET_KEY: '  ', SUPABASE_SERVICE_ROLE_KEY: 'eyJold' }), 'eyJold');
  assert.equal(serviceKeyOf({}), '');
});

test('the station config takes the new key first', () => {
  const base = { WEATHER_SECRET: 'x'.repeat(32), SUPABASE_URL: 'https://example.supabase.co' };
  assert.equal(loadConfig({ ...base, SUPABASE_SECRET_KEY: 'sb_secret_a', SUPABASE_SERVICE_ROLE_KEY: 'eyJold' }).supabase.key, 'sb_secret_a');
  assert.equal(loadConfig({ ...base, SUPABASE_SERVICE_ROLE_KEY: 'eyJold' }).supabase.key, 'eyJold');
});
