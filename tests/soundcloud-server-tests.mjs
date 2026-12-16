import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app/integration/soundcloud-server.mjs';
const origin = 'http://localhost:3000';
const credentials = { APP_ORIGIN: origin, SOUNDCLOUD_CLIENT_ID: 'test-client', SOUNDCLOUD_CLIENT_SECRET: 'test-secret' };
const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
async function setup(t, fetcher, env = credentials, now) {
  const server = createApp({ env, fetcher, now }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (route, options) => fetch(base + route, { redirect: 'manual', ...options });
  async function login() {
    const start = await request('/auth/soundcloud'), target = new URL(start.headers.get('location'));
    assert.equal(target.origin, 'https://secure.soundcloud.com'); assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
    const cookie = start.headers.get('set-cookie').split(';')[0];
    const callback = await request('/auth/soundcloud/callback?code=test-code&state=' + target.searchParams.get('state'), { headers: { Cookie: cookie } });
    assert.equal(callback.status, 302); return callback.headers.get('set-cookie').split(';')[0];
  }
  return { request, login };
}
const defaultFetch = async (url, options) => {
  if (url.endsWith('/oauth/token')) return reply({ access_token: 'private-access', refresh_token: 'private-refresh', expires_in: 3600 });
  if (url.endsWith('/me')) return reply({ id: 7, urn: 'soundcloud:users:7', username: 'Listener' });
  throw Error('Unexpected upstream: ' + url);
};
test('missing config is explicit; server source, secrets and traversal are never served', async t => {
  const { request } = await setup(t, defaultFetch, {});
  assert.deepEqual(await (await request('/api/session')).json(), { configured: false, user: null });
  assert.equal((await request('/auth/soundcloud')).status, 503);
  for (const route of ['/.env', '/app/integration/soundcloud-server.mjs', '/tests/connections-state-tests.cjs', '/app/interface/presentation/../../../.env']) assert.equal((await request(route)).status, 404);
  assert.equal((await request('/')).headers.get('location'), '/connections/');
  const page = await request('/connections/'); assert.equal(page.status, 200); assert.ok(page.headers.get('content-security-policy').includes('frame-src https://w.soundcloud.com'));
});
test('OAuth binds state to browser, rejects replay and keeps tokens HttpOnly', async t => {
  const calls = [], { request } = await setup(t, async (url, options) => { calls.push({ url, options }); return defaultFetch(url, options); });
  const start = await request('/auth/soundcloud'), location = new URL(start.headers.get('location'));
  const route = '/auth/soundcloud/callback?code=test-code&state=' + location.searchParams.get('state');
  assert.equal((await request(route)).status, 400); assert.equal(calls.length, 0);
  const response = await request(route, { headers: { Cookie: start.headers.get('set-cookie').split(';')[0] } });
  assert.equal(response.status, 302); const cookie = response.headers.get('set-cookie'); assert.ok(cookie.includes('HttpOnly')); assert.ok(cookie.includes('SameSite=Lax'));
  const session = await (await request('/api/session', { headers: { Cookie: cookie.split(';')[0] } })).json();
  assert.deepEqual(session.user, { id: '7', name: 'Listener' }); assert.ok(!JSON.stringify(session).includes('private-'));
  const params = new URLSearchParams(calls[0].options.body); assert.ok(params.get('code_verifier')); assert.equal(params.get('redirect_uri'), origin + '/auth/soundcloud/callback'); assert.equal(params.get('client_secret'), 'test-secret');
  assert.equal((await request(route, { headers: { Cookie: start.headers.get('set-cookie') } })).status, 400);
});
test('authentication, ownership and CSRF protect playlist writes; all pages are preserved', async t => {
  const writes = [];
  const { request, login } = await setup(t, async (url, options) => {
    if (url.includes('/playlists/22/tracks')) return reply(url.includes('cursor=next') ? { collection: [{ urn: 'soundcloud:tracks:2' }] } : { collection: [{ urn: 'soundcloud:tracks:1' }], next_href: 'https://api.soundcloud.com/playlists/22/tracks?cursor=next' });
    if (url.endsWith('/playlists/22')) {
      if (options.method === 'PUT') { writes.push(JSON.parse(options.body)); return reply({}); }
      return reply({ user: { id: 7 } });
    }
    if (url.endsWith('/playlists/33')) return reply({ user: { id: 9 } });
    return defaultFetch(url, options);
  });
  const write = (id, cookie, requestOrigin = origin, trackId = 'soundcloud:tracks:3') => request('/api/playlists/' + id + '/songs', {
    method: 'POST', headers: { Origin: requestOrigin, 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ trackId }) });
  assert.equal((await request('/api/playlists')).status, 401);
  assert.equal((await write(22, '')).status, 401);
  const cookie = await login(); assert.equal((await write(22, cookie, 'https://evil.test')).status, 403);
  assert.equal((await write(33, cookie)).status, 403); assert.equal(writes.length, 0);
  assert.equal((await write(22, cookie)).status, 200);
  assert.deepEqual(writes[0].playlist.tracks, [{ urn: 'soundcloud:tracks:1' }, { urn: 'soundcloud:tracks:2' }, { urn: 'soundcloud:tracks:3' }]);
  assert.equal((await write(22, cookie, origin, 'soundcloud:tracks:1')).status, 200); assert.equal(writes.length, 1);
  assert.equal((await write(22, cookie, origin, 'https://evil.test')).status, 400);
});
test('search escapes query, uses official API and returns no tokens; rate limits are visible', async t => {
  const { request } = await setup(t, async (url, options) => {
    if (url.includes('/tracks?')) {
      const q = new URL(url).searchParams.get('q');
      if (q === 'limit') return reply({}, 429);
      assert.equal(q, 'a&b'); assert.equal(options.headers.Authorization, 'OAuth private-access');
      return reply({ collection: [{ id: 42, urn: 'soundcloud:tracks:42', title: 'Song', permalink_url: 'https://soundcloud.com/a/b', user: { username: 'Artist' }, duration: 1234 }] });
    }
    return defaultFetch(url, options);
  });
  const songs = await (await request('/api/search?q=a%26b')).json(); assert.equal(songs.songs[0].trackId, '42'); assert.ok(!JSON.stringify(songs).includes('private-'));
  const limited = await request('/api/search?q=limit'); assert.equal(limited.status, 429); assert.match((await limited.json()).error, /rate limit/);
});
test('pagination refuses off-provider URLs', async t => {
  const { request, login } = await setup(t, async (url, options) => {
    if (url.includes('/me/playlists')) return reply({ collection: [], next_href: 'https://evil.test/steal' });
    return defaultFetch(url, options);
  });
  assert.equal((await request('/api/playlists', { headers: { Cookie: await login() } })).status, 502);
});
test('refresh tokens rotate once across concurrent requests; disconnect clears session', async t => {
  let time = 100000, refreshes = 0;
  const { request, login } = await setup(t, async (url, options) => {
    if (url.endsWith('/oauth/token') && options.body.includes('refresh_token')) { refreshes++; return reply({ access_token: 'rotated', refresh_token: 'next', expires_in: 3600 }); }
    if (url.includes('/me/playlists')) return reply([]);
    return defaultFetch(url, options);
  }, credentials, () => time);
  const cookie = await login(); time += 3600000;
  await Promise.all([request('/api/playlists', { headers: { Cookie: cookie } }), request('/api/playlists', { headers: { Cookie: cookie } })]);
  assert.equal(refreshes, 1);
  assert.equal((await request('/api/disconnect', { method: 'POST', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }, body: '{}' })).status, 200);
  assert.equal((await request('/api/playlists', { headers: { Cookie: cookie } })).status, 401);
});
test('playlist writes include blocked tracks and abort if any membership is missing', async t => {
  let writes = 0;
  const { request, login } = await setup(t, async (url, options) => {
    if (url.includes('/playlists/22/tracks')) {
      assert.equal(new URL(url).searchParams.get('access'), 'playable,preview,blocked');
      return reply({ collection: [{ urn: 'soundcloud:tracks:1', access: 'blocked' }] });
    }
    if (url.endsWith('/playlists/22')) {
      if (options.method === 'PUT') writes++;
      return reply({ user: { urn: 'soundcloud:users:7' }, track_count: 2 });
    }
    return defaultFetch(url, options);
  });
  const response = await request('/api/playlists/22/songs', { method: 'POST', headers: { Cookie: await login(), Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ trackId: '2' }) });
  assert.equal(response.status, 409); assert.equal(writes, 0);
});
test('application access tokens are reused and refreshed instead of repeatedly minted', async t => {
  let time = 1000, clientGrants = 0, refreshGrants = 0;
  const { request } = await setup(t, async (url, options) => {
    if (url.endsWith('/oauth/token')) {
      const body = new URLSearchParams(options.body);
      if (body.get('grant_type') === 'client_credentials') { clientGrants++; assert.ok(options.headers.Authorization.startsWith('Basic ')); }
      else { refreshGrants++; assert.equal(body.get('refresh_token'), 'private-refresh'); assert.equal(body.get('client_secret'), 'test-secret'); }
      return reply({ access_token: 'private-access', refresh_token: 'private-refresh', expires_in: 3600 });
    }
    if (url.includes('/tracks?')) return reply({ collection: [] });
    return defaultFetch(url, options);
  }, credentials, () => time);
  await request('/api/search?q=one'); await request('/api/search?q=two'); time += 3600000;
  await Promise.all([request('/api/search?q=three'), request('/api/search?q=four')]);
  assert.equal(clientGrants, 1); assert.equal(refreshGrants, 1);
});
