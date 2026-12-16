// Run with an installed Playwright, or PLAYWRIGHT_MODULE=/path/to/playwright.
// SoundCloud responses and the widget are mocked; live audio requires device testing.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const a = { id: 'https://soundcloud.com/artist/first', url: 'https://soundcloud.com/artist/first', title: 'First', artist: 'Artist', trackId: '1', durationMs: 120000 };
const b = { id: 'https://soundcloud.com/artist/second', url: 'https://soundcloud.com/artist/second', title: 'Second', artist: 'Artist', trackId: '2', durationMs: 90000 };
const widgetScript = `window.__audio=[]; window.SC={Widget:Object.assign(function(){return {bind(event,fn){if(event==='ready')setTimeout(fn,1)},getDuration(fn){fn(120000)},setVolume(v){window.__audio.push(['volume',v])},play(){window.__audio.push(['play'])},pause(){window.__audio.push(['pause'])},seekTo(v){window.__audio.push(['seek',v])}}},{Events:{READY:'ready',PLAY_PROGRESS:'progress',FINISH:'finish',ERROR:'error'}})};`;
test('mobile library, bidirectional links, official widget integration, playlists and backups', async t => {
  const { createApp } = await import('../app/integration/soundcloud-server.mjs');
  const server = createApp({ env: {} }); await new Promise(resolve => server.listen(0, '0.0.0.0', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let signedIn = false, writes = [], delayed = false;
  await page.route('https://w.soundcloud.com/player/api.js', route => route.fulfill({ contentType: 'text/javascript', body: widgetScript }));
  await page.route('https://w.soundcloud.com/player/?**', route => route.fulfill({ contentType: 'text/html', body: '<p>SoundCloud widget test double</p>' }));
  await page.route(base + '/api/**', async route => {
    const url = new URL(route.request().url()); let data;
    if (url.pathname === '/api/session') data = { configured: true, user: signedIn ? { id: '7', name: 'Listener' } : null };
    else if (url.pathname === '/api/search') { if (delayed) await new Promise(resolve => setTimeout(resolve, 100)); data = { songs: [a, b] }; }
    else if (url.pathname === '/api/playlists') data = { playlists: [{ id: '22', title: 'Favorites', count: 1, writable: true }] };
    else if (url.pathname.endsWith('/songs')) { writes.push(JSON.parse(route.request().postData())); data = { ok: true }; }
    else data = { songs: [b] };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
  });
  await context.addInitScript(({ a, b }) => {
    if (window.top === window && !localStorage.getItem('seeded')) { localStorage.setItem('soundcloud-connections-v1', JSON.stringify({ version: 1, songs: [a, b], connections: [[a.id, b.id]] })); localStorage.setItem('seeded', 'yes'); }
  }, { a, b });
  await page.goto(base + '/connections/'); await page.getByText('SoundCloud ready', { exact: true }).waitFor();
  assert.equal(await page.locator('.song-row').count(), 2);
  await page.getByRole('button', { name: 'Open First by Artist', exact: true }).click();
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await page.locator('#seek').fill('0.5'); await page.locator('#volume').fill('0.4');
  const calls = await page.evaluate(() => window.__audio);
  assert.ok(calls.some(c => c[0] === 'play')); assert.ok(calls.some(c => c[0] === 'pause')); assert.ok(calls.some(c => c[0] === 'seek' && c[1] === 60000)); assert.ok(calls.some(c => c[0] === 'volume' && c[1] === 40));
  assert.ok((await page.locator('#player iframe').getAttribute('src')).startsWith('https://w.soundcloud.com/player/?'));
  await page.getByRole('button', { name: 'Links', exact: true }).click(); assert.equal(await page.locator('.song-row').count(), 1);
  await page.getByRole('button', { name: 'Open Second by Artist', exact: true }).click();
  assert.equal(await page.locator('.song-row .song-info strong').textContent(), 'First');
  await page.getByRole('button', { name: 'Songs', exact: true }).click();
  await page.getByRole('button', { name: 'Manage First', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Connect Second with First' }).uncheck();
  await page.getByRole('button', { name: 'Done', exact: true }).click(); await page.reload();
  await page.getByRole('button', { name: 'Open First by Artist', exact: true }).click(); await page.getByRole('button', { name: 'Links', exact: true }).click(); assert.equal(await page.locator('.song-row').count(), 0);
  const legacy = await page.evaluate(() => JSON.parse(localStorage.getItem('soundcloud-connections-v1'))); assert.equal(legacy.connections.length, 1);
  // Mobile and desktop layouts retain the same library and player; no overflow.
  for (const viewport of [{ width: 320, height: 568 }, { width: 844, height: 390 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(viewport); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  signedIn = true; await page.reload(); await page.getByText('SoundCloud · Listener', { exact: true }).waitFor();
  assert.equal(await page.locator('.song-row').count(), 0); // No silent sharing from guest/account data.
  await page.getByRole('button', { name: 'Copy device connections to this account' }).click(); assert.equal(await page.locator('.song-row').count(), 2);
  await page.getByRole('button', { name: 'Playlists', exact: true }).click(); await page.getByRole('button', { name: 'Open playlist Favorites' }).click();
  await page.getByRole('button', { name: 'Open Second by Artist', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Manage Second', exact: true }).click(); await page.getByRole('button', { name: 'Add Second to Favorites', exact: true }).click();
  await page.getByText('Added Second to Favorites on SoundCloud.', { exact: true }).waitFor(); assert.deepEqual(writes, [{ trackId: '2' }]);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByLabel('Search SoundCloud', { exact: true }).fill('artist'); await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByText('SoundCloud results', { exact: true }).waitFor(); assert.equal(await page.locator('.song-row').count(), 2);
  const downloadPromise = page.waitForEvent('download'); await page.getByRole('button', { name: 'Export connections' }).click(); const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), 'tunetox-connections.json');
  await page.locator('#import').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ version: 1, songs: [a, b], connections: [[a.id, b.id]] })) });
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('tunetox-connections-v2:7')).connections.length === 1);
  // Navigation invalidates outstanding search results.
  delayed = true; await page.getByRole('button', { name: 'Search', exact: true }).click(); await page.getByRole('button', { name: 'Playlists', exact: true }).click();
  await page.waitForTimeout(180); assert.equal(await page.locator('#library-heading').textContent(), 'SoundCloud Playlists');
  await page.getByRole('button', { name: 'Songs', exact: true }).click();
  await page.getByRole('button', { name: 'Open First by Artist', exact: true }).click();
  await page.screenshot({ path: process.env.CONNECTIONS_SCREENSHOT || '/tmp/tunetox-connections-iphone.png', fullPage: true });
  await page.getByRole('button', { name: 'Try sample song', exact: true }).click();
  await page.getByRole('heading', { name: 'Flickermood', exact: true }).waitFor();
  await page.getByLabel('Paste a SoundCloud song link', { exact: true }).fill('https://soundcloud.com/artist/third');
  await page.getByLabel('Song title (optional)', { exact: true }).fill('Third');
  await page.getByRole('button', { name: 'Add song', exact: true }).click();
  await page.getByRole('heading', { name: 'Third', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Manage Third', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Connect Flickermood with Third', exact: true }).check();
  await page.reload();
  await page.getByRole('button', { name: 'Open Third by ', exact: true }).click();
  await page.getByRole('button', { name: 'Links', exact: true }).click();
  await page.getByRole('button', { name: 'Open Flickermood by Forss', exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
