const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function device() {
  const pl = { id: 'p', name: 'Mix' };
  const files = new Map();
  const songs = ['a','b'].map(id => ({ id, audioURL: 'https://example.org/' + id }));
  const state = { playlists: { p: true }, files: Object.fromEntries(songs.map(t => [t.audioURL, 10])) };
  const cache = {
    match: async key => files.get(key),
    put: async (key, value) => files.set(key, value),
    delete: async key => files.delete(key)
  };
  const v = vm.createContext({
    pl, songs, files, cache, downloads: [], messages: [], Response,
    navigator: { onLine: true, serviceWorker: {} }, caches: { open: async () => cache },
    addEventListener() {}, document: { getElementById: () => null },
    localStorage: { getItem: () => JSON.stringify(state), setItem: (_, val) => { v.saved = JSON.parse(val); } },
    console: { warn() {} }, renderPlaylists() {}, showToast: msg => v.messages.push(msg),
    getPlaylistById: () => pl, getPlaylistTracks: () => songs,
    jsq: JSON.stringify, formatFileSize: String, icon: () => '',
    fetch: async url => { v.downloads.push(url); return new Response('audio'); },
    clearTimeout() {}, setTimeout: callback => { v.topUp = callback; }
  });
  v.window = v;
  for (const name of ['offline','playlists']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/features', name + '.js'), 'utf8'), v);
  }
  v.renderPlaylists = () => {};
  return v;
}

test('startup verifies stored sizes and downloads only missing audio, including later eviction', async () => {
  const v = device();
  v.files.set(v.songs[0].audioURL, new Response('song', { headers: { 'Content-Length': '4' } }));
  assert.equal(v.playlistBadges(v.pl), '');
  v.scheduleOfflineTopUp();
  await v.topUp();
  assert.deepEqual(v.downloads, ['https://example.org/b?sv-offline=1']);
  assert.equal(v.offlineProgress(v.pl).bytes, 9);
  assert.match(v.playlistBadges(v.pl), /Offline/);
  v.files.delete(v.songs[0].audioURL);
  await v.topUp();
  assert.equal(v.downloads.length, 2);
  assert.equal(v.files.size, 2);
  assert.equal(v.messages.length, 0);
});

test('disconnected checks remove stale entries and offer repair on reconnect', async () => {
  const v = device();
  v.navigator.onLine = false;
  await v.savePlaylistOffline('p', true);
  assert.deepEqual(v.saved.files, {});
  assert.equal(v.downloads.length, 0);
  assert.match(v.offlineControlsInner(v.pl), /Save the rest/);
  v.navigator.onLine = true;
  await v.savePlaylistOffline('p');
  assert.match(v.offlineControlsInner(v.pl), /Offline on this device/);
});

for (const operation of ['open','match']) {
  test('cache ' + operation + ' failure releases the lock and allows a retry', async () => {
    const v = device();
    const obj = operation === 'open' ? v.caches : v.cache;
    const original = obj[operation];
    obj[operation] = async () => { throw Error('blocked'); };
    await v.savePlaylistOffline('p');
    assert.equal(v._offlineRun, null);
    assert.match(v.offlineControlsInner(v.pl), /Retry/);
    assert.equal(v.playlistBadges(v.pl), '');
    obj[operation] = original;
    await v.savePlaylistOffline('p');
    assert.match(v.messages.at(-1), /ready offline/);
    assert.equal(v.files.size, 2);
  });
}

test('quota failures keep successful files and retry only the missing song', async () => {
  const v = device();
  const put = v.cache.put;
  v.cache.put = async (key, value) => {
    if (key.endsWith('/b')) throw Error('quota');
    await put(key, value);
  };
  await v.savePlaylistOffline('p');
  assert.equal(v._offlineRun, null);
  assert.equal(v.playlistBadges(v.pl), '');
  assert.match(v.messages.at(-1), /1 of 2/);
  v.cache.put = put;
  await v.savePlaylistOffline('p');
  assert.equal(v.downloads.length, 3);
  assert.equal(v.files.size, 2);
});

test('connection loss during download never reports a complete playlist', async () => {
  const v = device();
  v.fetch = async () => { v.navigator.onLine = false; return new Response('audio'); };
  await v.savePlaylistOffline('p');
  assert.match(v.messages.at(-1), /1 of 2/);
  assert.equal(v._offlineRun, null);
});

test('empty cached audio is repaired even with a stale positive stored size', async () => {
  const v = device();
  v.files.set(v.songs[0].audioURL, new Response(''));
  await v.savePlaylistOffline('p');
  assert.equal(v.downloads.length, 2);
  assert.equal(v.offlineProgress(v.pl).bytes, 10);
});

test('failed removal keeps the offline preference and can be retried', async () => {
  const v = device();
  await v.savePlaylistOffline('p');
  const open = v.caches.open;
  v.caches.open = async () => { throw Error('blocked'); };
  await v.removePlaylistOffline('p');
  assert.equal(v.isPlaylistOffline('p'), true);
  assert.match(v.messages.at(-1), /try again/);
  v.caches.open = open;
  await v.removePlaylistOffline('p');
  assert.equal(v.files.size, 0);
  assert.equal(v.isPlaylistOffline('p'), false);
});
