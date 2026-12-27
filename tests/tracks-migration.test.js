const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../js/app.js'), 'utf8');
const functions = source.slice(source.indexOf('function cleanTrackForWrite'), source.indexOf('let _privateUnsubs'));

function server(count = 1) {
  const docs = new Map([['owner/tracks', { value: JSON.stringify(
    Array.from({ length: count }, (_, i) => ({ id: String(i), audioData: 'private' }))
  ) }]]);
  const v = vm.createContext({
    docs, db: {}, USER_PATH: 'owner', TRACKS_PATH: 'songs', prompts: 0,
    doc: (_, group, key) => group + '/' + key, collection: (_, group) => group,
    getDocFromServer: async key => ({ exists: () => docs.has(key), data: () => docs.get(key) }),
    getDocsFromServer: async group => {
      const rows = [...docs].filter(([k]) => k.startsWith(group + '/')).map(([,value]) => ({ data: () => value }));
      return { empty: !rows.length, forEach: fn => rows.forEach(fn) };
    },
    setDoc: async (key, val) => docs.set(key, val),
    writeBatch() {
      const writes = new Map();
      return {
        set: (key, val) => writes.set(key, val),
        async commit() {
          if (++v.commits === v.failAt) throw Error('interrupted');
          writes.forEach((val, key) => docs.set(key, val));
        }
      };
    },
    commits: 0, confirm() { v.prompts++; return true; },
    subscribeTracks() {}, setSyncStatus() {}
  });
  v.window = v;
  vm.runInContext(functions, v);
  return v;
}

test('deleting all migrated songs never imports the rollback copy again', async () => {
  const v = server();
  const first = await v.loadTracksFromServer();
  assert.equal(first.list.length, 1);
  assert.equal(first.list[0].audioData, undefined);
  v.docs.delete('songs/0');
  assert.equal((await v.loadTracksFromServer()).list.length, 0);
  assert.equal(v.prompts, 1);
  assert.ok(v.docs.has('owner/tracks'));
});

test('existing per-track vaults get a marker without restoring older songs', async () => {
  const v = server();
  v.docs.set('songs/new', { id: 'new' });
  assert.equal((await v.loadTracksFromServer()).list[0].id, 'new');
  v.docs.delete('songs/new');
  assert.equal((await v.loadTracksFromServer()).list.length, 0);
  assert.equal(v.prompts, 0);
});

test('an owner can keep an unmarked empty vault empty', async () => {
  const v = server();
  v.confirm = () => { v.prompts++; return false; };
  for (let i = 0; i < 2; i++) assert.equal((await v.loadTracksFromServer()).list.length, 0);
  assert.equal(v.prompts, 1);
  assert.ok(v.docs.has('owner/tracks'));
});

test('interrupted migration resumes without overwriting the first batch', async () => {
  const v = server(401);
  v.failAt = 2;
  await assert.rejects(v.loadTracksFromServer(), /interrupted/);
  assert.equal(v.docs.get('owner/tracksMigrationV1').offset, 400);
  v.docs.get('songs/0').title = 'edited';
  assert.equal((await v.loadTracksFromServer()).list.length, 401);
  assert.equal(v.docs.get('songs/0').title, 'edited');
  assert.equal(v.prompts, 1);
  assert.equal(v.docs.get('owner/tracksMigrationV1').complete, true);
});

test('server errors never substitute the stale backup for the current vault', async () => {
  const v = server();
  await v.loadTracksFromServer();
  v.getDocsFromServer = async () => { throw Error('unavailable'); };
  await assert.rejects(v.loadTracksFromServer(), /unavailable/);
});

test('an edit queued while the project read is in flight takes precedence over the old snapshot', async () => {
  const v = server(0);
  const cache = {};
  let pending = false;
  v.localStorage = { setItem: (k, val) => { cache[k] = val; } };
  v.settleBoot = () => {};
  v.validSongProjects = Array.isArray;
  v.svHasPendingWrite = key => key === 'projects' && pending;
  v.docs.set('owner/projects', { value: JSON.stringify([{title:'First'}]) });
  v.getDoc = v.getDocFromServer;
  await v.fbLoadAll();
  assert.equal(v.songProjects[0].title,'First');
  assert.equal(JSON.parse(cache.sv_projects)[0].title,'First');
  v.getDoc = async key => {
    const snapshot = await v.getDocFromServer(key);
    if (key === 'owner/projects') {
      pending = true;
      v.songProjects = [{title:'New edit'}];
      cache.sv_projects = JSON.stringify(v.songProjects);
    }
    return snapshot;
  };
  await v.fbLoadAll();
  assert.equal(v.songProjects[0].title,'New edit');
  assert.equal(JSON.parse(cache.sv_projects)[0].title,'New edit');
});

test('startup begins all metadata reads together and ignores responses after sign-out',async()=>{
  const v=server(0);
  const keys=[];
  const complete=[];
  v.fbOwnerUser={uid:'owner'};
  v.getDoc=key=>new Promise(resolve=>{
    keys.push(key);
    complete.push(()=>resolve({exists:()=>true,data:()=>({value:'{}'})}));
  });
  const pending=v.fbLoadAll();
  assert.deepEqual(keys,['owner/playlists','owner/settings','owner/projects']);
  v.fbOwnerUser=null;
  complete.forEach(fn=>fn());
  await pending;
  assert.equal(v.appSettings,undefined);
  assert.equal(v.svVaultSettingsLoaded,undefined);
  assert.equal(v.prompts,0);
});
