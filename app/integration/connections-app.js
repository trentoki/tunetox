// Integration owns one player and one library session. DOM components stay shared
// with TuneTox; persistence and official playback have separate focused modules.
(async () => {
  const model = TuneToxConnections.model, ui = TuneToxDesign.components;
  const $ = id => document.getElementById(id);
  const announce = text => { $('status').textContent = text; };
  document.querySelector('main').inert = true; document.querySelector('footer').inert = true;
  let user = null, data = model.empty(), selected = null, managing = null;
  let view = 'songs', results = null, playlists = [], playlist = null, playlistSongs = [];
  let requestNumber = 0, searchNumber = 0, writableStorage = true;
  const player = TuneToxConnections.createPlayer($('player'), {
    play: $('play'), pause: $('pause'), seek: $('seek'), volume: $('volume'), time: $('time')
  }, announce);
  async function api(route, options = {}) {
    const response = await fetch(route, { credentials: 'same-origin', ...options,
      headers: options.body ? { 'Content-Type': 'application/json' } : {} });
    let value;
    try { value = await response.json(); } catch { throw Error('SoundCloud account features require the TuneTox server. See setup instructions.'); }
    if (!response.ok) throw Error(value.error || 'The request failed.');
    return value;
  }
  function action(fn) { return async (...args) => { try { await fn(...args); } catch (error) { announce(error.message); } }; }
  function load() {
    writableStorage = true;
    try { data = model.load(localStorage, user?.id); }
    catch { data = model.empty(); writableStorage = false; announce('Saved data could not be read. It has been left untouched. Export new connections before leaving.'); }
    $('storage-note').textContent = user ? 'Connections for ' + user.name + ' are saved in this browser, separate from other accounts. Export for backup or transfer.' : 'Device connections are saved in this browser. Export for backup or transfer.';
    $('copy-guest').hidden = !user;
  }
  function save() {
    if (!writableStorage) { announce('Storage unavailable or unreadable — export connections before leaving.'); return; }
    try { localStorage.setItem(model.storageKey(user?.id), JSON.stringify(data)); announce('Connections saved on this device.'); }
    catch { announce('Storage unavailable — export connections before leaving.'); }
  }
  function remember(song) {
    const clean = model.normalize({ version: 2, songs: [song], connections: [] }).songs[0];
    if (!clean) throw Error('This track has no supported SoundCloud URL.');
    const existing = data.songs.find(item => item.id === clean.id);
    if (existing) Object.assign(existing, clean); else data.songs.push(clean);
    return existing || clean;
  }
  function select(song) {
    song = remember(song); selected = song.id; save();
    $('now-playing').textContent = song.title;
    $('track-link').hidden = false; $('track-link').href = song.url;
    player.load(song); render();
  }
  function duration(ms) { return Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0'); }
  function songRow(song) {
    const row = ui.songRow({ ...song, color: '#62e8e0', bpm: '', key: '', duration: '' }, selected === song.id, () => select(song));
    row.draggable = false;
    row.querySelector('.song-select').setAttribute('aria-label', 'Open ' + song.title + ' by ' + song.artist);
    row.querySelector('.song-meta').replaceChildren(ui.element('small', '', duration(song.durationMs || 0)));
    return row;
  }
  function playlistRow(item) {
    const row = ui.playlistRow({ ...item, songIds: [], icon: '♫' }, playlist?.id === item.id, () => openPlaylist(item));
    row.setAttribute('aria-label', 'Open playlist ' + item.title);
    row.querySelector('small').textContent = (item.count ?? '') + ' songs';
    return row;
  }
  const matches = song => (song.title + ' ' + (song.artist || '')).toLowerCase().includes($('filter').value.toLowerCase().trim());
  function render() {
    document.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
    $('back').hidden = !playlist && !results;
    $('filter').placeholder = view === 'playlists' ? 'Filter playlists' : 'Filter songs / artists';
    $('library-heading').textContent = view === 'playlists' ? 'SoundCloud Playlists' : view === 'links' ? 'Links · ' + (data.songs.find(s => s.id === selected)?.title || 'select a song') : playlist?.title || (results ? 'SoundCloud results' : 'All Songs');
    const list = $('library-list'), scroll = list.scrollTop;
    list.replaceChildren();
    if (view === 'playlists') {
      list.append(...playlists.filter(matches).map(playlistRow));
      if (!playlists.length) list.append(ui.element('p', 'empty-list', user ? 'No playlists loaded. Open Playlists to refresh.' : 'Connect SoundCloud to access your playlists.'));
    } else {
      const songs = view === 'links' ? data.songs.filter(s => selected && model.linked(data, selected, s.id)) : playlist ? playlistSongs : results || data.songs;
      list.append(...songs.filter(matches).map(songRow));
      if (!list.childElementCount) list.append(ui.element('p', 'empty-list', view === 'links' ? 'No connections yet. Use Manage on a song to connect it to another.' : 'No songs here. Search SoundCloud to begin.'));
    }
    list.scrollTop = scroll; renderManage();
  }
  async function refreshPlaylists() {
    if (!user) return;
    const value = await api('/api/playlists'); playlists = value.playlists; render();
  }
  async function openPlaylist(item) {
    const current = ++requestNumber;
    announce('Loading ' + item.title + '…');
    try {
      const value = await api('/api/playlists/' + encodeURIComponent(item.id));
      if (current !== requestNumber) return;
      playlist = item; playlistSongs = value.songs; results = null; view = 'songs'; $('filter').value = ''; render();
      $('library-list').scrollTop = 0; announce('Loaded ' + item.title + '.');
    } catch (error) { if (current === requestNumber) announce(error.message); }
  }
  function renderManage() {
    const source = data.songs.find(s => s.id === managing);
    $('manage').hidden = !source;
    if (!source) return;
    $('manage-source').textContent = source.title + (source.artist ? ' · ' + source.artist : '');
    const candidates = new Map([...data.songs, ...(results || []), ...playlistSongs].map(s => [s.id, s]));
    $('link-choices').replaceChildren();
    for (const song of candidates.values()) {
      if (song.id === source.id) continue;
      const label = ui.element('label', 'management-choice'), input = ui.element('input'); input.type = 'checkbox';
      input.checked = model.linked(data, source.id, song.id); input.setAttribute('aria-label', 'Connect ' + song.title + ' with ' + source.title);
      input.onchange = action(() => { remember(song); model.setLink(data, source.id, song.id, input.checked); save(); render(); });
      label.append(input, ui.element('span', '', song.title + (song.artist ? ' · ' + song.artist : ''))); $('link-choices').append(label);
    }
    if (!$('link-choices').childElementCount) $('link-choices').textContent = 'Search or open another song to make it available for linking.';
    $('playlist-choices').replaceChildren();
    if (!user) $('playlist-choices').textContent = 'Connect SoundCloud to add songs to your playlists.';
    else if (!source.urn && !/^\d+$/.test(source.trackId || '')) $('playlist-choices').textContent = 'Find this prototype song in SoundCloud search and open it to enable playlist additions.';
    else {
      const owned = playlists.filter(p => p.writable);
      for (const item of owned) {
        const add = ui.button('', 'Add to ' + item.title, 'Add ' + source.title + ' to ' + item.title, action(async () => {
          add.disabled = true;
          try {
            await api('/api/playlists/' + encodeURIComponent(item.id) + '/songs', { method: 'POST', body: JSON.stringify({ trackId: source.urn || source.trackId }) });
            announce('Added ' + source.title + ' to ' + item.title + ' on SoundCloud.');
            if (playlist?.id === item.id) { playlistSongs = (await api('/api/playlists/' + encodeURIComponent(item.id))).songs; render(); }
          } finally { add.disabled = false; }
        }));
        $('playlist-choices').append(add);
      }
      if (!owned.length) $('playlist-choices').textContent = 'No writable playlists. Create a playlist on SoundCloud, then reopen Playlists to refresh.';
    }
  }
  document.querySelectorAll('[data-view]').forEach(button => button.onclick = action(async () => {
    requestNumber++; searchNumber++; view = button.dataset.view; results = null; playlist = null; $('filter').value = ''; render();
    announce(view === 'playlists' ? 'Your SoundCloud playlists.' : view === 'links' ? 'Personal connections for the selected song.' : 'Your saved songs.');
    if (view === 'playlists') await refreshPlaylists();
  }));
  $('back').onclick = () => { requestNumber++; searchNumber++; playlist = null; results = null; view = 'songs'; $('filter').value = ''; render(); announce('Your saved songs.'); };
  $('filter').oninput = render;
  $('add-song').onsubmit = action(event => {
    event.preventDefault(); const url = model.songURL($('song-url').value.trim());
    if (!url) throw Error('Enter an HTTPS SoundCloud song link.');
    const existing = data.songs.find(song => song.id === url);
    select(existing || { id: url, url, title: $('song-title').value.trim() || decodeURIComponent(new URL(url).pathname.split('/').pop()).replace(/-/g, ' '), artist: '' });
    $('add-song').reset();
  });
  $('sample-song').onclick = () => select({ id: 'https://soundcloud.com/forss/flickermood', url: 'https://soundcloud.com/forss/flickermood', title: 'Flickermood', artist: 'Forss' });

  $('search-form').onsubmit = action(async event => {
    event.preventDefault(); const query = $('search').value.trim(); if (!query) return;
    const current = ++searchNumber; requestNumber++;
    announce('Searching SoundCloud…');
    const value = await api('/api/search?q=' + encodeURIComponent(query));
    if (current !== searchNumber) return;
    results = value.songs.filter(s => model.songURL(s.url)); playlist = null; view = 'songs'; $('filter').value = ''; render();
    $('library-list').scrollTop = 0; announce(results.length + ' SoundCloud results. Open a song to save it to your library.');
  });
  $('library-list').addEventListener('manage-song', action(async event => {
    const song = [...data.songs, ...(results || []), ...playlistSongs].find(s => s.id === event.detail);
    if (!song) return;
    managing = remember(song).id; save(); renderManage();
    $('manage').scrollIntoView({ behavior: 'smooth', block: 'start' }); $('manage-close').focus({ preventScroll: true });
    if (user && !playlists.length) await refreshPlaylists();
  }));
  $('manage-close').onclick = () => { managing = null; renderManage(); $('library-list').focus(); };
  $('export').onclick = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const link = ui.element('a'); link.href = url; link.download = 'tunetox-connections.json'; document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  $('import').onchange = action(async () => {
    const file = $('import').files[0]; if (!file) return;
    try {
      if (file.size > 5 * 1024 * 1024) throw Error('Choose a connections backup smaller than 5 MB.');
      const incoming = model.normalize(JSON.parse(await file.text())); model.merge(data, incoming); save(); render();
    } finally { $('import').value = ''; }
  });
  $('copy-guest').onclick = action(() => { model.merge(data, model.load(localStorage, null)); save(); render(); });
  $('disconnect').onclick = action(async () => {
    await api('/api/disconnect', { method: 'POST', body: '{}' });
    // Reload to discard any in-flight requests and clear private account UI/player.
    location.assign('/connections/');
  });
  load(); render();
  try {
    const session = await api('/api/session'); user = session.user;
    $('identity').textContent = user ? 'SoundCloud · ' + user.name : session.configured ? 'SoundCloud ready' : 'SoundCloud setup required';
    $('connect').hidden = !!user || (!session.configured && !session.setupAvailable);
    if (session.setupAvailable && !session.configured) $('connect').href = '/setup'; $('disconnect').hidden = !user;
    if (user) { load(); render(); await refreshPlaylists(); }
    if (!session.configured) { $('search').disabled = true; $('search-submit').disabled = true; announce('Paste a SoundCloud link or try the sample song. SoundCloud account features are not connected yet.'); }
    if (new URLSearchParams(location.search).get('auth') === 'cancelled') announce('SoundCloud connection cancelled. You can try again.');
  } catch (error) { $('identity').textContent = 'SoundCloud unavailable'; $('connect').hidden = true; announce(error.message); }
  finally { document.querySelector('main').inert = false; document.querySelector('footer').inert = false; }
})();
