// Small same-origin SoundCloud backend. Tokens and the client secret never reach JS.
// Node 22+, no dependencies. Sessions intentionally expire on server restart.
import http from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const API = 'https://api.soundcloud.com';
const AUTH = 'https://secure.soundcloud.com';
const nonce = () => randomBytes(32).toString('base64url');
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
export function createApp({ env = process.env, fetcher = fetch, now = Date.now } = {}) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const origin = new URL(env.APP_ORIGIN || 'http://localhost:3000').origin;
  if (!origin.startsWith('https://') && !['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) throw Error('APP_ORIGIN must use HTTPS outside localhost');
  const redirect = origin + '/auth/soundcloud/callback';
  const ownerId = value => String(value?.id || value?.urn || '').split(':').pop();
  const configured = !!(env.SOUNDCLOUD_CLIENT_ID && env.SOUNDCLOUD_CLIENT_SECRET);
  const sessions = new Map(), pending = new Map(), playlistWrites = new Map();
  let appToken = null, appTokenRequest = null;
  function cookie(res, name, value, age) {
    res.setHeader('Set-Cookie', `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${origin.startsWith('https:') ? '; Secure' : ''}`);
  }
  function session(req) {
    const id = (req.headers.cookie || '').split(';').map(p => p.trim()).find(p => p.startsWith('tt_session='))?.slice(11);
    const value = sessions.get(id);
    if (!value || value.expires <= now()) { sessions.delete(id); return null; }
    return { id, ...value };
  }
  function requireUser(req) { const s = session(req); if (!s) throw new HttpError(401, 'Connect your SoundCloud account first.'); return s; }
  function json(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); }
  function go(res, url) { res.writeHead(302, { Location: url }); res.end(); }
  async function remote(url, options = {}) {
    let response;
    try { response = await fetcher(url, { ...options, signal: AbortSignal.timeout(15000) }); }
    catch { throw new HttpError(502, 'SoundCloud could not be reached. Try again.'); }
    if (!response.ok) {
      const status = response.status;
      throw new HttpError([400, 401, 403, 404, 429].includes(status) ? status : 502,
        status === 429 ? 'SoundCloud rate limit reached. Please try again later.' : status === 401 ? 'SoundCloud session expired. Reconnect your account.' : status === 403 ? 'SoundCloud denied access to this item.' : status === 404 ? 'This SoundCloud item is no longer available.' : 'SoundCloud could not complete this request.');
    }
    if (response.status === 204) return {};
    return response.json();
  }
  async function token(params) {
    if (!configured) throw new HttpError(503, 'SoundCloud is not configured on this server yet.');
    const clientGrant = params.grant_type === 'client_credentials';
    const value = await remote(AUTH + '/oauth/token', { method: 'POST', headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(clientGrant ? { Authorization: 'Basic ' + Buffer.from(env.SOUNDCLOUD_CLIENT_ID + ':' + env.SOUNDCLOUD_CLIENT_SECRET).toString('base64') } : {})
    }, body: new URLSearchParams(clientGrant ? params : { ...params, client_id: env.SOUNDCLOUD_CLIENT_ID, client_secret: env.SOUNDCLOUD_CLIENT_SECRET }).toString() });
    if (!value.access_token) throw new HttpError(502, 'SoundCloud returned an invalid session.');
    return { access: value.access_token, refresh: value.refresh_token, until: now() + Math.max(0, Number(value.expires_in || 3600) * 1000 - 60000) };
  }
  async function access(s) {
    if (s) {
      const live = sessions.get(s.id);
      if (live.token.until > now()) return live.token.access;
      // SoundCloud rotates refresh tokens; only one refresh may consume each token.
      if (!live.refreshing) live.refreshing = token({ grant_type: 'refresh_token', refresh_token: live.token.refresh }).then(value => { live.token = value; }).finally(() => { live.refreshing = null; });
      await live.refreshing; return live.token.access;
    }
    if (appToken?.until > now()) return appToken.access;
    if (!appTokenRequest) appTokenRequest = token(appToken?.refresh ? { grant_type: 'refresh_token', refresh_token: appToken.refresh } : { grant_type: 'client_credentials' }).then(value => { appToken = value; }).finally(() => { appTokenRequest = null; });
    await appTokenRequest; return appToken.access;
  }
  async function api(route, s, options = {}) {
    return remote(API + route, { ...options, headers: { Authorization: 'OAuth ' + await access(s), Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) } });
  }
  // Follow only SoundCloud API pagination; never accept a browser-supplied URL.
  async function all(route, s) {
    const items = []; let next = route;
    for (let page = 0; next; page++) {
      if (page >= 100) throw new HttpError(422, 'This collection is too large to load safely.');
      const result = await api(next, s);
      items.push(...(Array.isArray(result) ? result : result.collection || []));
      if (result.next_href) {
        const url = new URL(result.next_href, API);
        if (url.origin !== API) throw new HttpError(502, 'Unexpected SoundCloud pagination.');
        // Never reuse credentials embedded in a next link.
        url.searchParams.delete('oauth_token'); url.searchParams.delete('client_id');
        next = url.pathname + url.search;
      } else next = null;
    }
    return items;
  }
  const identifier = value => {
    if (!/^(?:\d+|soundcloud:(?:tracks|playlists):\d+)$/.test(String(value))) throw new HttpError(400, 'Invalid SoundCloud identifier.');
    return encodeURIComponent(value);
  };
  function track(t) {
    return { id: t.permalink_url, url: t.permalink_url, title: t.title, artist: t.user?.username || '',
      trackId: String(t.id || t.urn?.split(':').pop() || ''), urn: t.urn || null, durationMs: t.duration || 0 };
  }
  async function body(req) {
    let text = '';
    for await (const chunk of req) { text += chunk; if (text.length > 4096) throw new HttpError(413, 'Request too large.'); }
    try { return JSON.parse(text); } catch { throw new HttpError(400, 'Invalid request.'); }
  }
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' https://w.soundcloud.com; frame-src https://w.soundcloud.com; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https://*.sndcdn.com data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    try {
      const url = new URL(req.url, origin), route = url.pathname;
      // All writes are JSON same-origin requests, including disconnect.
      if (!['GET', 'HEAD'].includes(req.method)) {
        if (req.headers.origin !== origin || !req.headers['content-type']?.startsWith('application/json')) throw new HttpError(403, 'Request must come from this application.');
      }
      // Bound memory and remove expired authentication attempts / sessions.
      for (const [id, value] of pending) if (value.expires <= now()) pending.delete(id);
      for (const [id, value] of sessions) if (value.expires <= now()) sessions.delete(id);
      if (req.method === 'GET' && route === '/api/session') {
        const s = session(req); return json(res, 200, { configured, user: s?.user || null });
      }
      if (req.method === 'GET' && route === '/auth/soundcloud') {
        if (!configured) throw new HttpError(503, 'Configure SoundCloud credentials on the server first.');
        if (pending.size >= 1000) throw new HttpError(503, 'Please try again later.');
        const state = nonce(), verifier = nonce(), browser = nonce();
        pending.set(state, { verifier, browser, expires: now() + 600000 });
        cookie(res, 'tt_oauth', browser, 600);
        const target = new URL(AUTH + '/authorize');
        target.search = new URLSearchParams({ client_id: env.SOUNDCLOUD_CLIENT_ID, redirect_uri: redirect, response_type: 'code', state,
          code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' }).toString();
        return go(res, target.href);
      }
      if (req.method === 'GET' && route === '/auth/soundcloud/callback') {
        const state = url.searchParams.get('state'), attempt = pending.get(state);
        const browser = (req.headers.cookie || '').split(';').map(p => p.trim()).find(p => p.startsWith('tt_oauth='))?.slice(9);
        if (!attempt || attempt.browser !== browser) throw new HttpError(400, 'Sign-in expired or did not originate in this browser. Try connecting again.');
        pending.delete(state); cookie(res, 'tt_oauth', '', 0);
        if (url.searchParams.has('error')) return go(res, '/connections/?auth=cancelled');
        if (!url.searchParams.get('code')) throw new HttpError(400, 'Missing authorization code.');
        const credentials = await token({ grant_type: 'authorization_code', code: url.searchParams.get('code'), redirect_uri: redirect, code_verifier: attempt.verifier });
        const me = await remote(API + '/me', { headers: { Authorization: 'OAuth ' + credentials.access } });
        if (sessions.size >= 1000) throw new HttpError(503, 'Please try again later.');
        const previous = session(req); if (previous) sessions.delete(previous.id);
        const id = nonce(); sessions.set(id, { token: credentials, user: { id: ownerId(me), name: me.username }, expires: now() + 7 * 86400000 });
        cookie(res, 'tt_session', id, 7 * 86400); return go(res, '/connections/');
      }
      if (req.method === 'POST' && route === '/api/disconnect') {
        const s = session(req); if (s) sessions.delete(s.id);
        cookie(res, 'tt_session', '', 0); return json(res, 200, { ok: true });
      }
      if (req.method === 'GET' && route === '/api/search') {
        const q = (url.searchParams.get('q') || '').trim().slice(0, 200);
        if (!q) return json(res, 200, { songs: [] });
        const result = await api('/tracks?' + new URLSearchParams({ q, limit: '50', linked_partitioning: 'true', access: 'playable' }), session(req));
        return json(res, 200, { songs: (result.collection || result).map(track) });
      }
      if (req.method === 'GET' && route === '/api/playlists') {
        const s = requireUser(req), lists = await all('/me/playlists?limit=200&linked_partitioning=true', s);
        return json(res, 200, { playlists: lists.map(p => ({ id: String(p.urn || p.id), title: p.title, count: p.track_count,
          writable: ownerId(p.user) === s.user.id })) });
      }
      const match = route.match(/^\/api\/playlists\/([^/]+)(\/songs)?$/);
      if (match) {
        const s = requireUser(req), id = decodeURIComponent(match[1]), encoded = identifier(id);
        if (req.method === 'GET' && !match[2]) {
          const songs = await all(`/playlists/${encoded}/tracks?limit=200&linked_partitioning=true&access=playable,preview,blocked`, s);
          return json(res, 200, { songs: songs.filter(t => t.permalink_url).map(track) });
        }
        if (req.method === 'POST' && match[2]) {
          const payload = await body(req); identifier(payload.trackId);
          if (!/^(?:\d+|soundcloud:tracks:\d+)$/.test(String(payload.trackId))) throw new HttpError(400, 'Invalid SoundCloud track.');
          // Serialize read/modify/write operations for this playlist within this server.
          const previous = playlistWrites.get(id) || Promise.resolve();
          const write = previous.catch(() => {}).then(async () => {
            const playlist = await api('/playlists/' + encoded, s);
            if (ownerId(playlist.user) !== s.user.id) throw new HttpError(403, 'You can only add to your own SoundCloud playlists.');
            const tracks = await all(`/playlists/${encoded}/tracks?limit=200&linked_partitioning=true&access=playable,preview,blocked`, s);
            const identities = tracks.map(t => t.urn || t.id);
            const target = String(payload.trackId).split(':').pop();
            if (!identities.some(value => String(value).split(':').pop() === target)) {
              // Preserve every existing track; SoundCloud's PUT replaces membership.
              if (Number.isInteger(playlist.track_count) && playlist.track_count !== tracks.length) throw new HttpError(409, 'SoundCloud did not return every playlist track. No changes were made.');
              const members = tracks.map(t => {
                const value = t.urn || (t.id ? 'soundcloud:tracks:' + t.id : '');
                if (!/^soundcloud:tracks:\d+$/.test(value)) throw new HttpError(409, 'A playlist track could not be preserved. No changes were made.');
                return { urn: value };
              });
              members.push({ urn: 'soundcloud:tracks:' + target });
              await api('/playlists/' + encoded, s, { method: 'PUT', body: JSON.stringify({ playlist: { tracks: members } }) });
            }
          });
          playlistWrites.set(id, write);
          try { await write; } finally { if (playlistWrites.get(id) === write) playlistWrites.delete(id); }
          return json(res, 200, { ok: true });
        }
      }
      if (route.startsWith('/api/') || route.startsWith('/auth/')) throw new HttpError(404, 'Not found');
      if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError(405, 'Method not allowed');
      if (route === '/' || route === '/soundcloud-connections/' || route === '/soundcloud-connections/index.html' || route === '/connections') return go(res, '/connections/');
      const file = route === '/connections/' ? 'connections/index.html' : route.slice(1);
      // Serve only public application assets, never secrets, tests, or server code.
      if (file !== 'connections/index.html' && !/^app\/(?:interface\/presentation\/[a-zA-Z0-9/-]+\.(?:js|css)|audio\/soundcloud-player\.js|integration\/connections-app\.js)$/.test(file)) throw new HttpError(404, 'Not found');
      const data = await readFile(path.join(root, file)).catch(() => { throw new HttpError(404, 'Not found'); });
      res.writeHead(200, { 'Content-Type': file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8' });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch (error) { json(res, error.status || 500, { error: error.status ? error.message : 'The request failed. Please try again.' }); }
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  createApp().listen(Number(process.env.PORT || 3000), '0.0.0.0', () => console.log('TuneTox Connections listening on port ' + (process.env.PORT || 3000)));
}
