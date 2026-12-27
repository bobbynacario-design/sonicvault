const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function vault() {
  const ctx = vm.createContext({
    tracks: [{ id: 'a', shared: true, plays: 3 }, { id: 'b', plays: 2 }],
    playlists: [{ id: 'p', shared: true, trackIds: ['a'] }],
    onPlayerEvent(){}, _audio: { addEventListener() {} }, document: { addEventListener() {} }, navigator: { onLine: true },
    console: { error() {} }, setTimeout: fn => fn(), confirm: () => true,
    _playQueueIds: [], deletedTracks: [], deletedPlaylists: [], _currentTrack: null, messages: [], writes: [], closed: false,
    getTrackById: id => ctx.tracks.find(t => t.id === id),
    getVaultTrack: id => ctx.getTrackById(id),
    getPlaylistById: id => ctx.playlists.find(p => p.id === id),
    getPlaylistTracks: pl => (pl.trackIds || []).map(id => ctx.getTrackById(id)).filter(Boolean),
    mergedTrackFields: (a,b) => ({ plays: a.plays + b.plays }),
    persistTracks: () => ctx.writes.push('tracks'),
    persistPlaylists: () => ctx.writes.push('playlists'),
    closeModal: () => { ctx.closed = true; },
    showToast: msg => ctx.messages.push(msg),
    refreshAll() {}, invalidateVisualWaveform() {}
  });
  ctx.window = ctx;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/data/covers.js'), 'utf8'), ctx);
  for (const name of ['recycle','share','library','playlists','tidy']) {
    const file = path.join(__dirname, '../js/features', name + '.js');
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  }
  ctx.renderTracks = ctx.renderPlaylists = ctx.viewPlaylist = () => {};
  return ctx;
}

for (const [action, args, kind] of [
  ['deleteTrack', ['a'], 'track'],
  ['deletePlaylistFromDialog', ['p'], 'playlist'],
  ['unshareTrack', ['a'], 'track'],
  ['unsharePlaylist', ['p'], 'playlist'],
  ['mergeTidyDuplicate', ['b', 'a'], 'track']
]) {
  test(action + ' preserves data and link controls after three failed attempts', async () => {
    const v = vault();
    let attempts = 0;
    v.fbUnpublishShare = async () => { attempts++; throw Error('unavailable'); };
    await v[action](...args);
    assert.equal(attempts, 3);
    assert.equal(v.tracks[0].shared, true);
    assert.equal(v.tracks[1].plays, 2);
    assert.equal(v.playlists[0].shared, true);
    assert.deepEqual(v.playlists[0].trackIds, ['a']);
    assert.deepEqual(v.writes, []);
    assert.equal(v.closed, false);
    assert.match(v.messages.at(-1), /may still work/);
  });

  test(action + ' waits for confirmation and handles a transient failure', async () => {
    const v = vault();
    const calls = [];
    let release;
    v.fbUnpublishShare = (type, id) => {
      calls.push([type, id]);
      if (calls.length === 1) return new Promise(resolve => { release = resolve; });
      return true;
    };
    const done = v[action](...args);
    assert.deepEqual(v.writes, []);
    assert.equal(v.tracks[1].plays, 2);
    assert.equal(v.tracks[0].shared, true);
    assert.equal(v.playlists[0].shared, true);
    assert.equal(v.closed, false);
    await v[action](...args);
    assert.equal(calls.length, 1);
    release(false);
    await done;
    const target = [kind, kind === 'track' ? 'a' : 'p'];
    assert.deepEqual(calls, [target, target]);
    assert.ok(v.writes.length);
    if (action === 'unshareTrack') assert.equal(v.tracks[0].shared, false);
    if (action === 'unsharePlaylist') assert.equal(v.playlists[0].shared, false);
    if (action === 'deleteTrack') assert.equal(v.getTrackById('a'), undefined);
    if (action === 'deletePlaylistFromDialog') {
      assert.equal(v.closed, true);
      assert.equal(v.playlists.length, 0);
    }
    if (action === 'mergeTidyDuplicate') {
      assert.equal(v.tracks.length, 1);
      assert.equal(v.tracks[0].plays, 5);
      assert.equal(v.playlists[0].trackIds[0], 'b');
    }
  });
}

test('offline shared deletion is blocked but private deletion still works', async () => {
  const v = vault();
  v.navigator.onLine = false;
  v.fbUnpublishShare = () => assert.fail('offline');
  await v.deleteTrack('a');
  await v.deleteTrack('b');
  assert.deepEqual(v.tracks.map(t => t.id), ['a']);
});

test('automatic refresh cannot republish a link during revocation', async () => {
  const v = vault();
  let release;
  v.fbOwnerUser = {};
  v.svVaultSettingsLoaded = true;
  v.fbPublishShare = () => assert.fail('unexpected publish');
  v.fbUnpublishShare = () => new Promise(resolve => { release = resolve; });
  const pending = v.deleteTrack('a');
  v.refreshSharedTracks();
  release(true);
  await pending;
  assert.equal(v.revokingShares.size, 0);
});

test('a new cover goes out once to the shared playlists that hold the song', async () => {
  const v = vault();
  const cover = 'https://res.cloudinary.com/dtw4em0ob/image/upload/v1/sonicvault-bob/audio/c.jpg';
  const store = {}, sent = [];
  v.localStorage = { getItem: k => store[k] || null, setItem: (k, x) => { store[k] = x; } };
  v.hashString = s => s;
  v.fbOwnerUser = {};
  v.svVaultSettingsLoaded = true;
  v.tracks[0].shared = false;              // the song's own page is not what is tested here
  v.buildPlaylistSharePayload = pl => ({ id: pl.id });
  v.fbPublishShare = async (kind, id) => { sent.push(kind + ':' + id); };
  v.playlists.push({ id: 'private', trackIds: ['a'] }, { id: 'other', shared: true, trackIds: ['b'] });
  const refresh = async () => { v.refreshSharedTracks(); await new Promise(setImmediate); };
  await refresh();
  assert.deepEqual(sent, [], 'playlists without a chosen cover are not resent');
  v.tracks[0].coverURL = cover;
  await refresh();
  await refresh();
  assert.deepEqual(sent, ['playlist:p']);
  v.fbPublishShare = async () => { throw Error('offline'); };
  v.console.warn = () => {};
  v.tracks[0].coverURL = cover.replace('c.jpg', 'd.jpg');
  await refresh();
  v.fbPublishShare = async (kind, id) => { sent.push(kind + ':' + id); };
  await refresh();
  assert.deepEqual(sent, ['playlist:p', 'playlist:p'], 'a failed one is sent again');
});

test('permission denial stops retries and leaves the action available', async () => {
  const v = vault();
  let calls = 0;
  v.fbUnpublishShare = async () => { calls++; throw Object.assign(Error(), { code: 'permission-denied' }); };
  await v.deleteTrack('a');
  assert.equal(calls, 1);
  assert.equal(v.tracks.length, 2);
  v.fbUnpublishShare = async () => true;
  await v.deleteTrack('a');
  assert.equal(v.tracks.length, 1);
});
