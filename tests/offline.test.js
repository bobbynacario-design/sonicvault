const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function audio(body = 'audio', headers = {}, status = 200) {
  return new Response(body, { headers: { 'Content-Type': 'audio/mpeg', ...headers }, status });
}

function device() {
  const pl = { id: 'p', name: 'Mix' };
  const files = new Map();
  const songs = ['a','b'].map(id => ({ id, audioURL: 'https://example.org/' + id }));
  const state = { playlists: { p: true }, files: Object.fromEntries(songs.map(t => [t.audioURL, 10])) };
  const panel = { hidden: false };
  const toggle = { setAttribute(k, val) { this[k] = val; } };
  const cache = {
    keys: async () => [...files.keys()].map(url => ({url})),
    match: async key => files.get(key.url || key)?.clone(),
    put: async (key, value) => files.set(key, value),
    delete: async key => files.delete(key)
  };
  const v = vm.createContext({
    pl, songs, files, cache, panel, toggle, URL, AbortController, playlists: [pl],
    fbOwnerUser: { uid:'owner' }, _routeState: { mode:'app' }, _coverDemoActive:false, _trackCacheReady:true,
    confirm: () => true, downloads: [], messages: [], Response,
    navigator: { onLine: true, serviceWorker: {} }, caches: { open: async () => cache },
    addEventListener() {}, document: { getElementById: id => ({ 'offline-storage':panel, 'offline-storage-toggle':toggle })[id] },
    localStorage: { getItem: () => JSON.stringify(state), setItem: (_, val) => { v.saved = JSON.parse(val); } },
    console: { warn() {} }, renderPlaylists() {}, showToast: msg => v.messages.push(msg),
    getPlaylistById: id => v.playlists.find(p => p.id === id), getPlaylistTracks: p => p.tracks || songs,
    esc: s => String(s).replaceAll('<', '&lt;'), jsq: JSON.stringify, formatFileSize: String, icon: () => '',
    fetch: async url => { v.downloads.push(url); return audio(); },
    clearTimeout() {}, setTimeout: (callback, ms) => { if (ms === 20000) v.topUp = callback; else v.timeout = callback; }
  });
  v.window = v;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/data/playlist-zip.js'), 'utf8'), v);
  for (const name of ['offline','offline-storage','playlists']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/features', name + '.js'), 'utf8'), v);
  }
  v.renderPlaylists = v.renderOfflineStorage;
  return v;
}

test('startup verifies stored sizes and downloads only missing audio, including later eviction', async () => {
  const v = device();
  v.files.set(v.songs[0].audioURL, audio('song', { 'Content-Length': '4' }));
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
  v.fetch = async () => { v.navigator.onLine = false; return audio(); };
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

test('offline verification lists unique files once, reports usage and never downloads', async () => {
  const v = device();
  v.songs[1].title = '<lost>';
  v.playlists.push({ id:'q', name:'<Shared>', tracks:[v.songs[0]] });
  v._offline.playlists.q = true;
  v.files.set(v.songs[0].audioURL, audio());
  v.navigator.storage = { estimate: async () => ({usage:30, quota:100}), persisted: async () => false, persist: async () => true };
  v.navigator.onLine = false;
  v.panel.hidden = true;
  await v.toggleOfflineStorage();
  assert.equal(v.toggle['aria-expanded'], 'true');
  assert.match(v.panel.innerHTML, /1 of 2 unique downloads · 5/);
  assert.match(v.panel.innerHTML, /30 of 100 used by this site/);
  assert.match(v.panel.innerHTML, /&lt;Shared>/);
  assert.match(v.panel.innerHTML, /&lt;lost> · Missing/);
  assert.match(v.panel.innerHTML, /Request persistent storage/);
  await v.protectOfflineDownloads();
  assert.match(v.panel.innerHTML, /Persistent storage enabled/);
  await v.verifyDownloads(true);
  assert.match(v.messages.at(-1), /Connect/);
  assert.equal(v.downloads.length, 0);
  assert.equal(v.files.size, 1);
  assert.equal(v.saved.checksums[v.songs[0].audioURL], v.playlistCRC(Buffer.from('audio')));
  v.toggleOfflineStorage();
  assert.equal(v.toggle['aria-expanded'], 'false');
});

test('missing or denied storage estimates and persistence are optional', async () => {
  const v = device();
  const denied = async () => { throw Error('denied'); };
  v.navigator.storage = { estimate:denied, persisted:async () => false, persist:denied };
  await v.verifyDownloads(true);
  await v.protectOfflineDownloads();
  assert.match(v.messages.at(-1), /declined/);
  assert.match(v.panel.innerHTML, /2 of 2 unique/);
  assert.doesNotMatch(v.panel.innerHTML, /used by this site/);
  v.localStorage.setItem = () => { throw Error('quota'); };
  await v.verifyDownloads(false);
  assert.match(v.panel.innerHTML, /Unable to save download details/);
});

for (const [label, make] of [
  ['Empty file', () => audio('')],
  ['Unexpected file type', () => audio('<html>', {'Content-Type':'text/html'})],
  ['Size mismatch', () => audio('bad', {'Content-Length':'5'})],
  ['Partial file', () => audio('bad', {}, 206)],
  ['Partial file', () => audio('bad', {'Content-Range':'bytes 0-2/6'})],
  ['HTTP 404', () => audio('bad', {}, 404)],
  ['Unreadable file', () => ({status:200, headers:audio().headers, blob:async () => { throw Error('read failed'); }})]
]) {
  test('verification flags and repair refuses invalid responses (' + label + ', ' + make().status + ')', async () => {
    const v = device();
    v.cache.match = async key => key.endsWith('/a') ? make() : audio();
    await v.verifyDownloads(false);
    assert.equal(v._offlineIssues.get(v.songs[0].audioURL), label);
    assert.equal(v.downloads.length, 0);
    v.fetch = async () => make();
    await v.verifyDownloads(true);
    assert.equal(v.files.size, 0);
    assert.equal(v.playlistBadges(v.pl), '');
    assert.match(v.panel.innerHTML, /1 of 2 unique/);
    assert.match(v.panel.innerHTML, /Repair all/);
  });
}

test('deep verification detects same-size changes and repair replaces only damaged files', async () => {
  const v = device();
  await v.verifyDownloads(true);
  const url = v.songs[1].audioURL;
  const original = v.saved.checksums[url];
  v.files.set(url, audio('other'));
  await v.verifyDownloads(false);
  assert.match(v.panel.innerHTML, /Checksum mismatch/);
  assert.equal(v.saved.checksums[url], original);
  assert.equal(v.playlistBadges(v.pl), '');
  v.navigator.onLine = false;
  await v.savePlaylistOffline('p', true);
  assert.equal(v.offlineProgress(v.pl).saved, 1);
  v.navigator.onLine = true;
  await v.verifyDownloads(true);
  assert.deepEqual(v.downloads.slice(2), [url + '?sv-offline=1']);
  assert.equal(await v.files.get(url).clone().text(), 'audio');
  assert.match(v.panel.innerHTML, /No problems found/);
  assert.match(v.playlistBadges(v.pl), /Offline/);
});

test('per-playlist repair, shared audio, removal and explicit unused cleanup stay scoped', async () => {
  const v = device();
  const other = {id:'q', name:'Shared', tracks:[v.songs[0]]};
  v.playlists.push(other);
  v._offline.playlists.q = true;
  const unused = 'https://example.org/unused';
  v.files.set(unused, audio('unused'));
  await v.verifyDownloads(true, 'q');
  assert.equal(v.downloads.length, 1);
  assert.equal(v.offlineProgress(v.pl).saved, 1);
  await v.verifyDownloads(true);
  assert.equal(v.downloads.length, 2);
  assert.match(v.panel.innerHTML, /1 unused download \(6\)/);
  await v.removePlaylistOffline('p');
  assert.equal(v.files.size, 2);
  assert.equal(v.offlineProgress(other).saved, 1);
  assert.ok(v.files.has(unused));
  v._offline.playlists.removed = true;
  v.confirm = () => false;
  await v.cleanUnusedDownloads();
  assert.ok(v.files.has(unused));
  assert.ok(v.isPlaylistOffline('removed'));
  v.confirm = () => true;
  v.svBootPending = true;
  await v.cleanUnusedDownloads();
  assert.ok(v.files.has(unused));
  v.svBootPending = false;
  other.tracks.push({audioURL:unused});
  await v.cleanUnusedDownloads();
  assert.ok(v.files.has(unused), 'newly needed files are protected');
  assert.equal(v.isPlaylistOffline('removed'), false);
  other.tracks.pop();
  await v.verifyDownloads(false);
  await v.cleanUnusedDownloads();
  assert.deepEqual([...v.files.keys()], [v.songs[0].audioURL]);
  assert.equal(v.isPlaylistOffline('q'), true);
});

test('stopping repair aborts the active fetch, blocks competing jobs and keeps completed files', async () => {
  const v = device();
  let notify;
  const started = new Promise(resolve => { notify = resolve; });
  const fetch = v.fetch;
  v.fetch = (url, options) => url.includes('/a?') ? fetch(url) : new Promise((resolve, reject) => {
    assert.equal(options.cache, 'no-store');
    options.signal.addEventListener('abort', () => reject(Error('aborted')));
    notify();
  });
  const job = v.verifyDownloads(true);
  await started;
  await v.removePlaylistOffline('p');
  await v.verifyDownloads(true);
  assert.equal(v.isPlaylistOffline('p'), true);
  assert.match(v.panel.innerHTML, /Stop/);
  v.stopSavingOffline();
  await job;
  assert.equal(v.files.size, 1);
  assert.equal(v._offlineRun, null);
  assert.match(v.panel.innerHTML, /Stopped/);
  v.fetch = fetch;
  await v.verifyDownloads(true);
  assert.equal(v.files.size, 2);
});

test('timed-out downloads and quota errors have actionable reasons', async () => {
  const v = device();
  v.fetch = async url => {
    if (url.includes('/a?')) v.timeout();
    return audio();
  };
  v.cache.put = async () => { throw Object.assign(Error('quota'), { name:'QuotaExceededError' }); };
  await v.verifyDownloads(true);
  assert.match(v.panel.innerHTML, /Storage full/);
  assert.match(v.panel.innerHTML, /Download timed out/);
  assert.equal(v.files.size, 0);
});

test('storage manager is private, resets on logout and skips public and demo routes', async () => {
  const v = device();
  for (const state of [{_coverDemoActive:true}, {_coverDemoActive:false, _routeState:{mode:'share'}},
    {_routeState:{mode:'app'}, fbOwnerUser:null}]) {
    Object.assign(v, state);
    v.renderOfflineStorage();
    assert.ok(v.toggle.hidden);
    await v.verifyDownloads(true);
    await v.removePlaylistOffline('p');
    assert.equal(v.isPlaylistOffline('p'), true);
  }
  assert.equal(v.downloads.length, 0);
  v.panel.innerHTML = 'private';
  v.resetOfflineStorage();
  assert.equal(v.panel.innerHTML, '');
  assert.ok(v.panel.hidden);
});

test('cached owner can verify on a cold offline start, signed out users cannot', async () => {
  const v = device();
  v.fbOwnerUser = null;
  v.navigator.onLine = false;
  v._signInAuth = 'unknown';
  v.OWNER_HINT_KEY = 'sv_owner_hint';
  v.localStorage.getItem = () => '1';
  await v.verifyDownloads(false);
  assert.match(v.panel.innerHTML, /2 checked/);
  v._signInAuth = 'signed-out';
  assert.equal(v.offlineOwner(), false);
});

test('cache keys protect equivalent encoded paths and ignore fragments during cleanup', async () => {
  const v = device();
  v.songs[0].audioURL = 'https://example.org/music one?version=2#start';
  v.songs[1].audioURL = 'https://example.org/music%20one?version=2';
  await v.verifyDownloads(true);
  assert.deepEqual(v.downloads, [v.songs[1].audioURL + '&sv-offline=1']);
  await v.verifyDownloads(false);
  assert.match(v.panel.innerHTML, /1 of 1 unique/);
  assert.doesNotMatch(v.panel.innerHTML, /Clean unused/);
  assert.equal(v.offlineProgress(v.pl).saved, 2);
  await v.cleanUnusedDownloads();
  assert.equal(v.files.size, 1);
});

test('an unreadable unused inventory cannot hide healthy downloads or authorize cleanup', async () => {
  const v = device();
  v.cache.keys = async () => { throw Error('unavailable'); };
  await v.verifyDownloads(true);
  assert.equal(v.offlineProgress(v.pl).saved, 2);
  assert.match(v.panel.innerHTML, /Could not list unused downloads/);
  assert.doesNotMatch(v.panel.innerHTML, /Clean unused downloads/);
});

test('first check after reload compares stored checksums and rejects disguised error pages', async () => {
  const v = device();
  await v.verifyDownloads(true);
  v._offlineVerified.clear();
  v.files.set(v.songs[0].audioURL, audio('other'));
  v.files.set(v.songs[1].audioURL, audio('<html>not available</html>'));
  v.navigator.onLine = false;
  await v.savePlaylistOffline('p', true);
  assert.match(v.panel.innerHTML, /Checksum mismatch/);
  assert.match(v.panel.innerHTML, /Unexpected file type/);
  assert.equal(v.offlineProgress(v.pl).saved, 0);
});

test('worker plays kept non-Cloudinary audio ranges and passes uncached files and repair requests through', async () => {
  const listeners = {};
  const url = 'https://example.org/track';
  const calls = [];
  const worker = vm.createContext({
    self:{ addEventListener:(type, handler) => { listeners[type] = handler; }, location:{ origin:'https://example.org' } },
    URL, Response, caches:{ open:async name => {
      assert.equal(name, 'sv-offline-v1');
      return { match:async key => key === url ? audio() : undefined };
    } },
    fetch:async req => { calls.push(req.url); return audio('fresh'); }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../sw.js'), 'utf8'), worker);
  function play(src) {
    let result;
    listeners.fetch({ request:{ method:'GET', destination:'audio', url:src, headers:new Headers({Range:'bytes=1-3'}) },
      respondWith:promise => { result = promise; } });
    return result;
  }
  const response = await play(url);
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('Content-Range'), 'bytes 1-3/5');
  assert.equal(await response.text(), 'udi');
  assert.equal(play(url + '?sv-offline=1'), undefined);
  assert.equal(await (await play(url + '2')).text(), 'fresh');
  assert.deepEqual(calls, [url + '2']);
});

test('cleanup protects playlists restored while the cache opens', async () => {
  const v = device();
  const song = {id:'c', audioURL:'https://example.org/c'};
  v._offline.playlists.restored = true;
  v.files.set(song.audioURL, audio());
  await v.verifyDownloads(false);
  v.caches.open = async () => {
    v.playlists.push({ id:'restored', name:'Restored', tracks:[song] });
    return v.cache;
  };
  await v.cleanUnusedDownloads();
  assert.equal(v.isPlaylistOffline('restored'), true);
  assert.equal(v.files.has(song.audioURL), true);
});

test('removing a playlist waits for hydration and remains retryable after a partial deletion', async () => {
  const v = device();
  await v.verifyDownloads(true);
  v._trackCacheReady = false;
  await v.removePlaylistOffline('p');
  assert.equal(v.files.size, 2);
  v._trackCacheReady = true;
  const remove = v.cache.delete;
  v.cache.delete = async url => {
    if (url === v.songs[1].audioURL) throw Error('blocked');
    return remove(url);
  };
  await v.removePlaylistOffline('p');
  assert.equal(v.files.size, 1);
  assert.equal(v.isPlaylistOffline('p'), true);
  assert.equal(v.offlineProgress(v.pl).saved, 1);
  v.cache.delete = remove;
  await v.removePlaylistOffline('p');
  assert.equal(v.files.size, 0);
  assert.deepEqual(v.saved.checksums, {});
});
