// Persistent library state. URLs retain prototype identities; pairs are undirected.
// Browser and Node tests share this module without a build step.
(function (root) {
  const empty = () => ({ version: 2, songs: [], connections: [] });
  function songURL(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || !['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com', 'on.soundcloud.com'].includes(url.hostname)) return null;
      if (url.username || url.password || url.port) return null;
      if (url.hostname !== 'on.soundcloud.com') url.hostname = 'soundcloud.com';
      url.hash = ''; url.search = ''; url.pathname = url.pathname.replace(/\/$/, '');
      if (url.pathname.split('/').filter(Boolean).length < (url.hostname === 'on.soundcloud.com' ? 1 : 2)) return null;
      return url.href;
    } catch { return null; }
  }
  function normalize(input) {
    if (!input || ![1, 2].includes(input.version) || !Array.isArray(input.songs) || !Array.isArray(input.connections)) throw Error('Invalid connections backup');
    const data = empty(), aliases = new Map();
    for (const raw of input.songs) {
      const url = songURL(raw?.url);
      if (!url || typeof raw.title !== 'string') continue;
      aliases.set(raw.id, url);
      if (data.songs.some(song => song.id === url)) continue;
      data.songs.push({ id: url, url, title: raw.title.slice(0, 500), artist: String(raw.artist || '').slice(0, 500),
        trackId: raw.trackId ? String(raw.trackId).slice(0, 120) : null,
        urn: typeof raw.urn === 'string' && /^soundcloud:tracks:\d+$/.test(raw.urn) ? raw.urn : null,
        durationMs: Number.isFinite(raw.durationMs) && raw.durationMs >= 0 ? raw.durationMs : 0 });
    }
    for (const pair of input.connections) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const a = aliases.get(pair[0]), b = aliases.get(pair[1]);
      if (a && b) setLink(data, a, b, true);
    }
    return data;
  }
  function linked(data, a, b) { return a !== b && data.connections.some(pair => pair.includes(a) && pair.includes(b)); }
  function setLink(data, a, b, enabled) {
    if (a === b || !data.songs.some(song => song.id === a) || !data.songs.some(song => song.id === b) || typeof enabled !== 'boolean') return false;
    data.connections = data.connections.filter(pair => !(pair.includes(a) && pair.includes(b)));
    if (enabled) data.connections.push([a, b].sort());
    return true;
  }
  function merge(data, incoming) {
    const valid = normalize(incoming);
    for (const song of valid.songs) {
      const existing = data.songs.find(item => item.id === song.id);
      if (existing) {
        // Older backups have no API metadata; importing them must not erase it.
        for (const [key, value] of Object.entries(song)) if (value || !existing[key]) existing[key] = value;
      } else data.songs.push(song);
    }
    for (const [a, b] of valid.connections) setLink(data, a, b, true);
    return data;
  }
  function storageKey(userId) { return 'tunetox-connections-v2' + (userId ? ':' + userId : ''); }
  function load(storage, userId) {
    const current = storage.getItem(storageKey(userId));
    const legacy = !userId && !current ? storage.getItem('soundcloud-connections-v1') : null;
    return current || legacy ? normalize(JSON.parse(current || legacy)) : empty();
  }
  const model = { empty, songURL, normalize, linked, setLink, merge, storageKey, load };
  // Initialize the existing DOM-component host without fictional deck data.
  root.TuneToxDesign = root.TuneToxDesign || {};
  root.TuneToxConnections = { model };
  if (typeof module !== 'undefined') module.exports = model;
})(globalThis);
