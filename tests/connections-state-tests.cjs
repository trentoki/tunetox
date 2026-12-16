const { test } = require('node:test');
const assert = require('node:assert/strict');
const m = require('../app/interface/presentation/connections-state.js');
const a = 'https://soundcloud.com/artist/first', b = 'https://soundcloud.com/artist/second';
const original = { version: 1, songs: [{ id: a, url: a, title: 'First' }, { id: b, url: b, title: 'Second' }], connections: [[a, b]] };
test('prototype migration preserves songs, canonical identities and undirected connections', () => {
  const data = m.normalize(original); assert.equal(data.version, 2); assert.equal(data.songs.length, 2);
  assert.ok(m.linked(data, a, b)); assert.ok(m.linked(data, b, a)); assert.equal(m.linked(data, a, a), false);
  assert.ok(m.setLink(data, b, a, false)); assert.equal(data.connections.length, 0);
  m.setLink(data, a, b, true); m.setLink(data, b, a, true); assert.equal(data.connections.length, 1);
  assert.equal(m.setLink(data, a, a, true), false); assert.equal(m.setLink(data, a, 'missing', true), false);
});
test('migration reads old storage without changing it; account data remains separate', () => {
  const saved = JSON.stringify(original), map = new Map([['soundcloud-connections-v1', saved]]);
  const storage = { getItem: key => map.get(key) || null };
  assert.equal(m.load(storage).songs.length, 2); assert.equal(map.get('soundcloud-connections-v1'), saved);
  assert.equal(m.load(storage, '123').songs.length, 0);
  map.set(m.storageKey('123'), JSON.stringify(m.normalize(original)));
  assert.equal(m.load(storage, '123').connections.length, 1); assert.equal(m.load(storage, '456').songs.length, 0);
});
test('validation rejects unsafe URLs, corrupted versions and dangling/self links', () => {
  for (const url of ['javascript:alert(1)', 'http://soundcloud.com/a/b', 'https://evil.test/a/b', 'https://soundcloud.com.evil.test/a/b', 'https://user:pass@soundcloud.com/a/b', 'https://soundcloud.com:444/a/b', 'https://soundcloud.com/a']) assert.equal(m.songURL(url), null);
  assert.equal(m.songURL('https://www.soundcloud.com/artist/first/?si=x#foo'), a);
  assert.throws(() => m.normalize({ songs: [] })); assert.throws(() => m.normalize(null));
  const data = m.normalize({ ...original, connections: [[a, a], [a, 'missing'], [b, a], [a, b]] });
  assert.equal(data.connections.length, 1);
});
test('backup merge keeps existing songs and links and deduplicates imports', () => {
  const data = m.normalize(original), input = { version: 2, songs: [{ id: 'alias', url: a, title: 'Updated', trackId: '42', urn: 'soundcloud:tracks:42' }], connections: [] };
  m.merge(data, input); m.merge(data, input); assert.equal(data.songs.length, 2); assert.equal(data.connections.length, 1);
  assert.equal(data.songs.find(s => s.id === a).trackId, '42');
  m.merge(data, original); assert.equal(data.songs.find(s => s.id === a).trackId, '42');
  assert.ok(m.linked(m.normalize(JSON.parse(JSON.stringify(data))), b, a));
});
