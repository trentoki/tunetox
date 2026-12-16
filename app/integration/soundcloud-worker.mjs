// Hosted counterpart of soundcloud-server.mjs, using Web APIs and encrypted D1
// sessions so requests can move between Worker instances. No build dependencies.
const API = 'https://api.soundcloud.com', AUTH = 'https://secure.soundcloud.com';
const encoder = new TextEncoder(), decoder = new TextDecoder();
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const nonce = () => b64(crypto.getRandomValues(new Uint8Array(32)));
const digest = async text => b64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))));
class Failure extends Error { constructor(status, message) { super(message); this.status = status; } }
export async function seal(value, secret) {
  const key = await crypto.subtle.importKey('raw', unb64(secret), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(value))));
  return b64(iv) + '.' + b64(ciphertext);
}
export async function unseal(value, secret) {
  const [iv, ciphertext] = value.split('.');
  const key = await crypto.subtle.importKey('raw', unb64(secret), 'AES-GCM', false, ['decrypt']);
  return JSON.parse(decoder.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ciphertext))));
}
export function createWorker(assets = {}, fetcher = fetch) {
  return { async fetch(request, env) {
    const origin = env.APP_ORIGIN || new URL(request.url).origin;
    const url = new URL(request.url), route = url.pathname, now = Date.now();
    const headers = new Headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' https://w.soundcloud.com; frame-src https://w.soundcloud.com; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https://*.sndcdn.com data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" });
    const response = (body, status = 200, type = 'application/json') => { headers.set('Content-Type', type); return new Response(type === 'application/json' ? JSON.stringify(body) : body, { status, headers }); };
    const redirect = target => { headers.set('Location', target); return new Response(null, { status: 303, headers }); };
    const setCookie = value => headers.append('Set-Cookie', `tt_hosted=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`);
    async function remote(target, options = {}) {
      let result;
      try { result = await fetcher(target, { ...options, signal: AbortSignal.timeout(15000) }); }
      catch { throw new Failure(502, 'SoundCloud could not be reached. Please try again.'); }
      if (!result.ok) throw new Failure([400,401,403,404,429].includes(result.status) ? result.status : 502,
        result.status === 401 ? 'SoundCloud did not accept these app settings or the session expired. Check the existing Client ID and Client Secret.' : result.status === 429 ? 'SoundCloud rate limit reached. Try again later.' : result.status === 403 ? 'SoundCloud denied access to this item.' : 'SoundCloud could not complete this request.');
      return result.status === 204 ? {} : result.json();
    }
    async function token(credentials, params) {
      const clientGrant = params.grant_type === 'client_credentials';
      const result = await remote(AUTH + '/oauth/token', { method: 'POST', headers: {
        'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json',
        ...(clientGrant ? { Authorization: 'Basic ' + btoa(credentials.id + ':' + credentials.secret) } : {})
      }, body: new URLSearchParams(clientGrant ? params : { ...params, client_id: credentials.id, client_secret: credentials.secret }).toString() });
      if (!result.access_token) throw new Failure(502, 'SoundCloud returned an invalid session.');
      return { access: result.access_token, refresh: result.refresh_token, until: Date.now() + Number(result.expires_in || 3600) * 1000 - 60000 };
    }
    let current = null;
    async function readSession(id) {
      const row = await env.DB.prepare('SELECT value, version FROM soundcloud_sessions WHERE id = ? AND expires > ?').bind(id, Date.now()).first();
      return row ? { id, version: row.version, value: await unseal(row.value, env.SESSION_KEY) } : null;
    }
    async function getSession(required = false) {
      if (!current) {
        const cookie = (request.headers.get('Cookie') || '').split(';').map(p => p.trim()).find(p => p.startsWith('tt_hosted='))?.slice(10);
        if (cookie && /^[A-Za-z0-9_-]{43}$/.test(cookie)) current = await readSession(await digest(cookie));
      }
      if (!current && required) throw new Failure(401, 'Connect your registered SoundCloud app first.');
      return current;
    }
    async function saveSession(session) {
      const result = await env.DB.prepare('UPDATE soundcloud_sessions SET value = ?, version = version + 1, expires = ? WHERE id = ? AND version = ?').bind(await seal(session.value, env.SESSION_KEY), Date.now() + 30 * 86400000, session.id, session.version).run();
      if (!result.meta.changes) throw new Failure(409, 'The session changed. Please retry.');
      session.version++; current = session;
    }
    async function access(session) {
      const field = session.value.user ? 'oauthToken' : 'appToken';
      if (session.value[field]?.until > Date.now()) return session.value[field].access;
      for (let attempt = 0; attempt < 25; attempt++) {
        const locked = await env.DB.prepare('UPDATE soundcloud_sessions SET lease_until = ? WHERE id = ? AND lease_until < ?').bind(Date.now() + 30000, session.id, Date.now()).run();
        if (locked.meta.changes) {
          try {
            const fresh = await readSession(session.id);
            if (!fresh) throw new Failure(401, 'Please connect SoundCloud again.');
            if (fresh.value[field]?.until <= Date.now() || !fresh.value[field]) {
              const previous = fresh.value[field];
              fresh.value[field] = await token(fresh.value.credentials, previous?.refresh ? { grant_type: 'refresh_token', refresh_token: previous.refresh } : { grant_type: 'client_credentials' });
              await saveSession(fresh);
            }
            return fresh.value[field].access;
          } finally { await env.DB.prepare('UPDATE soundcloud_sessions SET lease_until = 0 WHERE id = ?').bind(session.id).run(); }
        }
        await new Promise(resolve => setTimeout(resolve, 100));
        const fresh = await readSession(session.id);
        if (fresh?.value[field]?.until > Date.now()) return fresh.value[field].access;
      }
      throw new Failure(409, 'SoundCloud is reconnecting. Please retry.');
    }
    async function api(path, session, options = {}) {
      return remote(API + path, { ...options, headers: { Authorization: 'OAuth ' + await access(session), Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) } });
    }
    async function all(path, session) {
      const items = []; let next = path;
      for (let page = 0; next; page++) {
        if (page >= 100) throw new Failure(422, 'This collection is too large to load safely.');
        const result = await api(next, session); items.push(...(Array.isArray(result) ? result : result.collection || []));
        if (result.next_href) {
          const target = new URL(result.next_href, API);
          if (target.origin !== API) throw new Failure(502, 'Unexpected SoundCloud pagination.');
          target.searchParams.delete('oauth_token'); target.searchParams.delete('client_id'); next = target.pathname + target.search;
        } else next = null;
      }
      return items;
    }
    const owner = user => String(user?.id || user?.urn || '').split(':').pop();
    const track = t => ({ id: t.permalink_url, url: t.permalink_url, title: t.title, artist: t.user?.username || '', trackId: String(t.id || t.urn?.split(':').pop() || ''), urn: t.urn || null, durationMs: t.duration || 0 });
    const identifier = (id, kind) => { if (!new RegExp('^(?:\\d+|soundcloud:' + kind + ':\\d+)$').test(String(id))) throw new Failure(400, 'Invalid SoundCloud identifier.'); return encodeURIComponent(String(id).startsWith('soundcloud:') ? id : 'soundcloud:' + kind + ':' + id); };
    async function requireUser() { const s = await getSession(true); if (!s.value.user) throw new Failure(401, 'Connect your SoundCloud account first.'); return s; }
    try {
      if (!['GET','HEAD'].includes(request.method) && request.headers.get('Origin') !== origin) throw new Failure(403, 'Request must come from this application.');
      if (request.method === 'GET' && route === '/api/session') {
        const s = await getSession(); return response({ configured: !!s?.value.credentials, user: s?.value.user || null, setupAvailable: true });
      }
      if (request.method === 'GET' && route === '/setup') return response(assets['/setup.html'], 200, 'text/html; charset=utf-8');
      if (request.method === 'POST' && route === '/api/configure') {
        if (!request.headers.get('Content-Type')?.startsWith('application/json')) throw new Failure(415, 'Use the app settings form.');
        if (Number(request.headers.get('Content-Length') || 0) > 4096) throw new Failure(413, 'Request too large.');
        const text = await request.text(); if (text.length > 4096) throw new Failure(413, 'Request too large.');
        const input = JSON.parse(text), credentials = { id: String(input.clientId || '').trim(), secret: String(input.clientSecret || '').trim() };
        if (!/^[A-Za-z0-9_-]{8,200}$/.test(credentials.id) || !/^[\x21-\x7E]{8,500}$/.test(credentials.secret)) throw new Failure(400, 'Copy the Client ID and Client Secret from your existing SoundCloud app.');
        const appToken = await token(credentials, { grant_type: 'client_credentials' });
        const old = await getSession();
        const cookie = nonce(), id = await digest(cookie);
        await env.DB.prepare('INSERT INTO soundcloud_sessions (id, value, expires, version, lease_until) VALUES (?, ?, ?, 0, 0)').bind(id, await seal({ credentials, appToken, user: null }, env.SESSION_KEY), now + 30 * 86400000).run();
        if (old) await env.DB.prepare('DELETE FROM soundcloud_sessions WHERE id = ?').bind(old.id).run();
        setCookie(cookie); return response({ ok: true, next: '/auth/soundcloud' });
      }
      if (request.method === 'GET' && route === '/auth/soundcloud') {
        const s = await getSession(); if (!s?.value.credentials) return redirect('/setup');
        const verifier = nonce(), state = nonce(); s.value.pending = { verifier, state, expires: now + 600000 }; await saveSession(s);
        const target = new URL(AUTH + '/authorize'); target.search = new URLSearchParams({ client_id: s.value.credentials.id, redirect_uri: origin + '/auth/soundcloud/callback', response_type: 'code', state, code_challenge: await digest(verifier), code_challenge_method: 'S256' }).toString(); return redirect(target.href);
      }
      if (request.method === 'GET' && route === '/auth/soundcloud/callback') {
        const s = await getSession(true), pending = s.value.pending;
        if (!pending || pending.expires < now || pending.state !== url.searchParams.get('state')) throw new Failure(400, 'Sign-in expired. Please connect again.');
        delete s.value.pending; await saveSession(s); // Atomic version change consumes state before token exchange.
        if (url.searchParams.has('error')) return redirect('/connections/?auth=cancelled');
        if (!url.searchParams.get('code')) throw new Failure(400, 'Missing SoundCloud authorization code.');
        const oauthToken = await token(s.value.credentials, { grant_type: 'authorization_code', code: url.searchParams.get('code'), code_verifier: pending.verifier, redirect_uri: origin + '/auth/soundcloud/callback' });
        const me = await remote(API + '/me', { headers: { Authorization: 'OAuth ' + oauthToken.access } });
        s.value.oauthToken = oauthToken; s.value.user = { id: owner(me), name: me.username }; await saveSession(s);
        return redirect('/connections/');
      }
      if (request.method === 'POST' && route === '/api/disconnect') {
        const s = await getSession(); if (s) { delete s.value.oauthToken; delete s.value.pending; s.value.user = null; await saveSession(s); }
        return response({ ok: true });
      }
      if (request.method === 'GET' && route === '/api/search') {
        const q = (url.searchParams.get('q') || '').trim().slice(0,200); if (!q) return response({ songs: [] });
        const result = await api('/tracks?' + new URLSearchParams({ q, limit: '50', linked_partitioning: 'true', access: 'playable' }), await getSession(true)); return response({ songs: (result.collection || result).filter(t => t.permalink_url).map(track) });
      }
      if (request.method === 'GET' && route === '/api/playlists') {
        const s = await requireUser(), lists = await all('/me/playlists?show_tracks=false&limit=200&linked_partitioning=true', s);
        return response({ playlists: lists.map(p => ({ id: String(p.urn || p.id), title: p.title, count: p.track_count, writable: owner(p.user) === s.value.user.id })) });
      }
      const match = route.match(/^\/api\/playlists\/([^/]+)(\/songs)?$/);
      if (match) {
        const s = await requireUser(), id = decodeURIComponent(match[1]), encoded = identifier(id, 'playlists');
        const tracksPath = `/playlists/${encoded}/tracks?limit=200&linked_partitioning=true&access=playable,preview,blocked`;
        if (request.method === 'GET' && !match[2]) return response({ songs: (await all(tracksPath, s)).filter(t => t.permalink_url).map(track) });
        if (request.method === 'POST' && match[2]) {
          if (!request.headers.get('Content-Type')?.startsWith('application/json')) throw new Failure(415, 'Expected JSON.');
          const text = await request.text(); if (text.length > 4096) throw new Failure(413, 'Request too large.');
          const { trackId } = JSON.parse(text); identifier(trackId, 'tracks');
          // One global lock row per playlist serializes writes across Worker instances.
          const lock = 'playlist:' + id;
          await env.DB.prepare('INSERT OR IGNORE INTO soundcloud_locks (id, expires) VALUES (?, 0)').bind(lock).run();
          const acquired = await env.DB.prepare('UPDATE soundcloud_locks SET expires = ? WHERE id = ? AND expires < ?').bind(Date.now() + 120000, lock, Date.now()).run();
          if (!acquired.meta.changes) throw new Failure(409, 'This playlist is being updated. Please retry.');
          try {
            const playlist = await api('/playlists/' + encoded, s);
            if (owner(playlist.user) !== s.value.user.id) throw new Failure(403, 'You can only add to your own playlists.');
            const tracks = await all(tracksPath, s), target = String(trackId).split(':').pop();
            if (!tracks.some(t => String(t.urn || t.id).split(':').pop() === target)) {
              if (Number.isInteger(playlist.track_count) && playlist.track_count !== tracks.length) throw new Failure(409, 'SoundCloud did not return every playlist track. No changes were made.');
              const members = tracks.map(t => { const urn = t.urn || 'soundcloud:tracks:' + t.id; identifier(urn, 'tracks'); return { urn }; });
              members.push({ urn: 'soundcloud:tracks:' + target }); await api('/playlists/' + encoded, s, { method: 'PUT', body: JSON.stringify({ playlist: { tracks: members } }) });
            }
          } finally { await env.DB.prepare('UPDATE soundcloud_locks SET expires = 0 WHERE id = ?').bind(lock).run(); }
          return response({ ok: true });
        }
      }
      if (!['GET','HEAD'].includes(request.method)) throw new Failure(405, 'Method not allowed.');
      if (route === '/' || route === '/connections' || route === '/soundcloud-connections/') return redirect('/connections/');
      const assetPath = route === '/connections/' ? '/connections/index.html' : route;
      if (Object.hasOwn(assets, assetPath)) return response(request.method === 'HEAD' ? null : assets[assetPath], 200, assetPath.endsWith('.js') ? 'text/javascript' : assetPath.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8');
      throw new Failure(404, 'Not found.');
    } catch (error) {
      if (error instanceof SyntaxError) return response({ error: 'Invalid request.' }, 400);
      return response({ error: error.status ? error.message : 'The request failed. Please try again.' }, error.status || 500);
    }
  } };
}
