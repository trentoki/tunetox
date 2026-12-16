import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { createWorker, seal, unseal } from '../app/integration/soundcloud-worker.mjs';
const origin = 'https://tunetox.example';
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
async function fixture(t, extra = () => null) {
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  for (const name of ['0000_soundcloud_sessions.sql','0001_soundcloud_locks.sql']) sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url),'utf8'));
  const DB = { prepare(sql) { return { bind(...values) { const stmt = sqlite.prepare(sql); return { async first() { return stmt.get(...values) || null; }, async run() { const result = stmt.run(...values); return { meta: { changes: Number(result.changes) } }; } }; } }; } };
  const env = { DB, SESSION_KEY: randomBytes(32).toString('base64url'), APP_ORIGIN: origin };
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, options }); const special = extra(url, options); if (special) return special;
    if (url.endsWith('/oauth/token')) return json({ access_token: 'private-access-token', refresh_token: 'private-refresh-token', expires_in: 3600 });
    if (url.endsWith('/me')) return json({ urn: 'soundcloud:users:7', username: 'Listener' });
    throw Error('Unexpected upstream ' + url);
  };
  // Recreate Worker on each request: no process-local session assumptions.
  const request = (path, options = {}) => createWorker({ '/setup.html': '<h1>App setup</h1>' }, fetcher).fetch(new Request(origin + path, options), env);
  const post = (path, body, cookie = '', requestOrigin = origin) => request(path, { method: 'POST', headers: { Origin: requestOrigin, 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) });
  async function configure() {
    const result = await post('/api/configure', { clientId: 'existing-client-id', clientSecret: 'existing-client-secret' });
    assert.equal(result.status, 200); assert.deepEqual(await result.json(), { ok: true, next: '/auth/soundcloud' });
    return result.headers.get('set-cookie').split(';')[0];
  }
  async function login(cookie) {
    const result = await request('/auth/soundcloud', { headers: { Cookie: cookie } });
    const target = new URL(result.headers.get('location'));
    const callback = '/auth/soundcloud/callback?code=test-code&state=' + target.searchParams.get('state');
    const signedIn = await request(callback, { headers: { Cookie: cookie } }); assert.equal(signedIn.status, 303);
    return { target, callback };
  }
  return { sqlite, env, calls, request, post, configure, login };
}
test('session encryption authenticates ciphertext and never stores plaintext secrets', async t => {
  const f = await fixture(t); const encrypted = await seal({ secret: 'value' }, f.env.SESSION_KEY);
  assert.deepEqual(await unseal(encrypted, f.env.SESSION_KEY), { secret: 'value' });
  await assert.rejects(() => unseal(encrypted, randomBytes(32).toString('base64url')));
  const cookie = await f.configure(), row = f.sqlite.prepare('SELECT * FROM soundcloud_sessions').get();
  assert.ok(!row.value.includes('existing-client-secret')); assert.ok(!row.value.includes('private-access-token')); assert.ok(!cookie.includes('existing-client'));
  assert.deepEqual(await (await f.request('/api/session', { headers: { Cookie: cookie } })).json(), { configured: true, user: null, setupAvailable: true });
  const me = await (await f.request('/api/session')).json(); assert.equal(me.configured, false);
});
test('configure validates on SoundCloud, enforces same-origin, and isolates browser settings', async t => {
  const f = await fixture(t);
  assert.equal((await f.post('/api/configure', { clientId: 'existing-client-id', clientSecret: 'existing-client-secret' }, '', 'https://evil.test')).status, 403);
  assert.equal((await f.post('/api/configure', { clientId: 'x', clientSecret: 'y' })).status, 400);
  const cookie = await f.configure(); const call = f.calls[0]; assert.ok(call.options.headers.Authorization.startsWith('Basic '));
  const auth = await f.request('/auth/soundcloud', { headers: { Cookie: cookie } });
  assert.equal(new URL(auth.headers.get('location')).searchParams.get('client_id'), 'existing-client-id');
  assert.equal((await f.request('/auth/soundcloud')).headers.get('location'), '/setup');
  assert.equal((await f.request('/app/integration/soundcloud-worker.mjs')).status, 404);
});
test('OAuth works across instances, binds state to cookie and consumes it once', async t => {
  const f = await fixture(t), cookie = await f.configure();
  const start = await f.request('/auth/soundcloud', { headers: { Cookie: cookie } }), target = new URL(start.headers.get('location'));
  assert.equal(target.searchParams.get('redirect_uri'), origin + '/auth/soundcloud/callback'); assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
  const callback = '/auth/soundcloud/callback?code=code&state=' + target.searchParams.get('state');
  assert.equal((await f.request(callback)).status, 401);
  assert.equal((await f.request(callback, { headers: { Cookie: cookie } })).status, 303);
  assert.equal((await f.request(callback, { headers: { Cookie: cookie } })).status, 400);
  const session = await (await f.request('/api/session', { headers: { Cookie: cookie } })).json(); assert.deepEqual(session.user, { id: '7', name: 'Listener' });
  assert.ok(!JSON.stringify(session).includes('secret')); assert.ok(!JSON.stringify(session).includes('private-'));
  const tokenCall = f.calls.filter(c => c.url.endsWith('/oauth/token'))[1]; const body = new URLSearchParams(tokenCall.options.body);
  assert.equal(body.get('client_secret'), 'existing-client-secret'); assert.ok(body.get('code_verifier'));
  assert.equal((await f.post('/api/disconnect', {}, cookie)).status, 200);
  const disconnected = await (await f.request('/api/session', { headers: { Cookie: cookie } })).json(); assert.equal(disconnected.user, null); assert.equal(disconnected.configured, true);
});
test('search and owned playlist writes preserve every page and blocked tracks', async t => {
  const writes = [];
  const f = await fixture(t, (url, options) => {
    if (url.includes('/tracks?') && !url.includes('/playlists/')) return json({ collection: [{ urn: 'soundcloud:tracks:42', title: 'Found', permalink_url: 'https://soundcloud.com/a/b', user: { username: 'Artist' } }] });
    if (url.includes('/me/playlists')) return json({ collection: [{ urn: 'soundcloud:playlists:22', title: 'Favorites', track_count: 2, user: { urn: 'soundcloud:users:7' } }] });
    if (url.includes('/playlists/soundcloud%3Aplaylists%3A22/tracks')) {
      if (url.includes('cursor=next')) return json({ collection: [{ urn: 'soundcloud:tracks:2', access: 'blocked' }] });
      assert.equal(new URL(url).searchParams.get('access'), 'playable,preview,blocked');
      return json({ collection: [{ urn: 'soundcloud:tracks:1' }], next_href: 'https://api.soundcloud.com/playlists/soundcloud%3Aplaylists%3A22/tracks?cursor=next' });
    }
    if (url.endsWith('/playlists/soundcloud%3Aplaylists%3A22')) {
      if (options.method === 'PUT') { writes.push(JSON.parse(options.body)); return json({}); }
      return json({ user: { urn: 'soundcloud:users:7' }, track_count: 2 });
    }
    if (url.endsWith('/playlists/soundcloud%3Aplaylists%3A33')) return json({ user: { urn: 'soundcloud:users:9' } });
  });
  assert.equal((await f.request('/api/playlists')).status, 401);
  const cookie = await f.configure(); await f.login(cookie);
  const search = await (await f.request('/api/search?q=test', { headers: { Cookie: cookie } })).json(); assert.equal(search.songs[0].trackId, '42');
  const lists = await (await f.request('/api/playlists', { headers: { Cookie: cookie } })).json(); assert.ok(lists.playlists[0].writable);
  assert.equal((await f.post('/api/playlists/33/songs', { trackId: '3' }, cookie)).status, 403);
  assert.equal((await f.post('/api/playlists/22/songs', { trackId: '3' }, cookie)).status, 200);
  assert.deepEqual(writes[0].playlist.tracks, [{ urn: 'soundcloud:tracks:1' },{ urn: 'soundcloud:tracks:2' },{ urn: 'soundcloud:tracks:3' }]);
  assert.equal((await f.post('/api/playlists/22/songs', { trackId: '2' }, cookie)).status, 200); assert.equal(writes.length, 1);
});
test('refresh rotates expired tokens across instances with database locking', async t => {
  const f = await fixture(t, url => url.includes('/tracks?') ? json({ collection: [] }) : null);
  const cookie = await f.configure();
  const row = f.sqlite.prepare('SELECT * FROM soundcloud_sessions').get(), value = await unseal(row.value, f.env.SESSION_KEY); value.appToken.until = 0;
  f.sqlite.prepare('UPDATE soundcloud_sessions SET value = ? WHERE id = ?').run(await seal(value, f.env.SESSION_KEY), row.id);
  await Promise.all([f.request('/api/search?q=a', { headers: { Cookie: cookie } }),f.request('/api/search?q=b', { headers: { Cookie: cookie } })]);
  assert.equal(f.calls.filter(c => c.url.endsWith('/oauth/token') && c.options.body.includes('grant_type=refresh_token')).length, 1);
});
