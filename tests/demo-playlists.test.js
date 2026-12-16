const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const demo = [{ trackIds: ['demo-cover-0','demo-cover-5','demo-cover-7'] }];
const real = [{ trackIds: ['track-1'] }];

function boot(pending, cached = pending) {
  const store = {
    sv_playlists: JSON.stringify(cached),
    sv_offline_queue: JSON.stringify({ playlists: pending, settings: { volume: 0.5 } })
  };
  const v = vm.createContext({
    store, navigator: { onLine: true }, addEventListener() {}, hydrateTrackCache() {},
    localStorage: {
      getItem: key => store[key], setItem: (key, value) => { store[key] = value; },
      removeItem: key => { delete store[key]; }
    }
  });
  v.window = v;
  for (const name of ['vault','sync']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/features', name + '.js'), 'utf8'), v);
  }
  return v;
}

test('saving a demo playlist never touches local or remote owner playlists', () => {
  const v = boot(real);
  const before = { ...v.store };
  v._coverDemoActive = true;
  v.playlists = demo;
  v.persistPlaylists();
  assert.deepEqual(v.store, before);
  assert.equal(v.playlists, demo);
});

test('demo-only pending replacement is cleared before sign-in, preserving other writes', () => {
  const v = boot(demo);
  assert.deepEqual(JSON.parse(v.store.sv_offline_queue), { settings: { volume: 0.5 } });
  assert.equal(v.store.sv_playlists, undefined);
  assert.equal(v.playlists.length, 0);
  assert.equal(v.svHasPendingWrite('playlists'), false);
  assert.equal(boot(demo, real).store.sv_playlists, JSON.stringify(real));
});

test('real, empty and mixed playlist queues are preserved', () => {
  for (const pending of [real, [], [...demo, ...real], [{ trackIds: [] }]]) {
    const v = boot(pending);
    assert.deepEqual(JSON.parse(v.store.sv_offline_queue).playlists, pending);
    assert.equal(v.store.sv_playlists, JSON.stringify(pending));
  }
});
