const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '../js', name + '.js'), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));
const copy = value => JSON.parse(JSON.stringify(value));

function device(store = {}, online = true) {
  const controls = {}, events = {}, calls = [], timers = new Set();
  const el = id => controls[id] ||= {
    classList:{ contains:() => !!controls[id].open, toggle() {} },
    setAttribute(name, value) { this[name] = value; },
    querySelector:el, getBoundingClientRect:() => ({height:60})
  };
  const v = vm.createContext({
    store, el, calls, events, timers, navigator:{onLine:online}, console:{error(){}},
    document:{getElementById:el, documentElement:{style:{setProperty(){}}}},
    addEventListener:(event, fn) => { events[event] = fn; },
    localStorage:{
      getItem:key => store[key],
      setItem(key, value) { store[key] = value; },
      removeItem(key) { delete store[key]; }
    },
    setTimeout(fn, delay) { const item = {fn,delay}; timers.add(item); return item; },
    clearTimeout(item) { timers.delete(item); },
    openModal:id => { el(id).open = true; },
    closeModal:id => { el(id).open = false; },
    _routeState:{mode:'app'}, _coverDemoActive:false, fbOwnerUser:{uid:'owner'},
    tracks:[], deletedTracks:[], playlists:[], applyVaultPlaylists:list => { v.playlists=list; },
    fbSave:async (key,value) => { calls.push([key,copy(value)]); return true; },
    fbSaveTrack:async track => { calls.push(['set',copy(track)]); return true; },
    fbDeleteTrack:async id => { calls.push(['delete',id]); return true; }
  });
  v.window = v;
  for (const name of ['data/util','data/tracks','features/sync','features/sync-status']) {
    vm.runInContext(read(name),v,{filename:name});
  }
  v.openSyncDetails();
  return v;
}

test('offline queue shows private labels and reconnect drains each change once', async () => {
  const v = device({},false);
  v.save('settings',{secret:'hidden value'});
  v.save('projects',[{prompt:'private prompt'}]);
  v.save('playlists',[]);
  v.queueTrackOp('set','a',{id:'a',title:'<First>',audioData:'private audio'});
  v.queueTrackOp('set','b',{id:'b',title:'Second',deletedAt:10});
  v.queueTrackOp('delete','c',null);
  const html = v.el('sync-items').innerHTML;
  assert.match(html,/Vault settings/);
  assert.match(html,/Song projects/);
  assert.match(html,/Playlists/);
  assert.match(html,/Save song · &lt;First&gt;/);
  assert.match(html,/Move to recycle bin · Second/);
  assert.match(html,/Delete song · c/);
  assert.doesNotMatch(html,/hidden value|private prompt|private audio/);
  assert.match(v.el('sync-summary').textContent,/Offline.*6 waiting/);
  assert.equal(v.el('sync-retry-all').disabled,true);
  assert.equal(v.el('sync-banner').hidden,false);
  v.retrySyncNow();
  assert.equal(v.calls.length,0);
  v.events.online();
  v.retrySyncNow();
  await settle();
  assert.equal(v.calls.length,6);
  assert.equal(v.calls[3][1].audioData,undefined);
  assert.deepEqual(v.calls[5],['delete','c']);
  assert.equal(v.el('sync-banner').hidden,true);
  assert.match(v.el('sync-summary').textContent,/No pending changes.*Last confirmed save/);
  assert.equal(v.el('sync-items').innerHTML,'');
  assert.deepEqual(JSON.parse(v.store.sv_offline_queue),{});
  const next = device(v.store);
  assert.match(next.el('sync-summary').textContent,/Last confirmed save/);
});

test('a successful operation never masks an unrelated failure, including after restart', async () => {
  const v = device();
  v.fbSave = async key => {
    if (key === 'projects') return true;
    throw Object.assign(Error('private server text'),{code:'permission-denied'});
  };
  v.save('settings',{volume:0.2});
  v.save('projects',[]);
  v.save('playlists',[]);
  await settle();
  v.svSyncSignal = {status:'ok',message:'Synced'};
  v.renderSyncPill();
  assert.equal(v.el('sync-status').textContent,'2 failed');
  assert.match(v.el('sync-items').innerHTML,/Access denied/);
  assert.doesNotMatch(v.store.sv_sync_info,/private server text|volume/);
  assert.equal(v.timers.size,1);
  const next = device(v.store);
  assert.match(next.el('sync-items').innerHTML,/1 attempt · Last try/);
  assert.match(next.el('sync-summary').textContent,/2 failed/);
  next.retrySyncNow('playlists');
  await settle();
  assert.deepEqual(next.calls,[['playlists',[]]]);
  assert.equal(next.svHasPendingWrite('settings'),true);
  assert.match(next.el('sync-summary').textContent,/1 failed/);
  next.retrySyncNow();
  await settle();
  assert.deepEqual(next.calls[1],['settings',{volume:0.2}]);
  assert.equal(next.el('sync-banner').hidden,true);
});

for (const outcome of [true,false]) {
  test('superseded ' + (outcome ? 'success' : 'failure') + ' cannot erase or mark the latest snapshot', async () => {
    const v = device();
    const releases = [];
    v.fbSave = (key,value) => new Promise(resolve => {
      v.calls.push(value);
      releases.push(resolve);
    });
    const settings = {nested:{level:1}};
    v.save('settings',settings);
    settings.nested.level = 2;
    v.save('settings',settings);
    settings.nested.level = 3;
    v.save('settings',settings);
    v.retrySyncNow('settings');
    v.retrySyncNow();
    await settle();
    assert.equal(v.calls.length,1);
    assert.equal(v.calls[0].nested.level,1);
    assert.equal(v.el('sync-retry-all').disabled,true);
    releases[0](outcome);
    await settle();
    assert.equal(v.calls.length,2);
    assert.equal(v.calls[1].nested.level,3);
    assert.equal(v.svHasPendingWrite('settings'),true);
    assert.equal(v.syncCounts().failed,0);
    releases[1](true);
    await settle();
    assert.deepEqual(JSON.parse(v.store.sv_offline_queue),{});
    assert.equal(v.timers.size,0);
  });
}

test('a delete during a pending upload cannot be undone by a late acknowledgement', async () => {
  const v = device();
  let finish;
  v.fbSaveTrack = () => new Promise(resolve => { finish=resolve; });
  v.queueTrackOp('set','a',{id:'a',title:'Track'});
  v.queueTrackOp('delete','a',null);
  v.events.offline();
  finish(true);
  await settle();
  assert.equal(v.calls.length,0);
  assert.equal(v._offlineQueue['track:a'].op,'delete');
  assert.equal(v.syncCounts().active,0);
  v.events.online();
  await settle();
  assert.deepEqual(v.calls,[['delete','a']]);
  assert.equal(v._trackShadow.a,undefined);
});

test('automatic retry handles thrown errors and false results without duplicating timers', async () => {
  const v = device();
  const save = v.fbSave;
  v.fbSave = key => {
    if (key === 'projects') throw Error('disconnected');
    return false;
  };
  v.save('projects',[]);
  v.save('settings',{});
  await settle();
  assert.equal(v.syncCounts().failed,2);
  assert.equal(v.timers.size,1);
  const timer = [...v.timers][0];
  assert.equal(timer.delay,30000);
  v.timers.delete(timer);
  v.fbSave = save;
  timer.fn();
  await settle();
  assert.equal(v.calls.length,2);
  assert.equal(v.timers.size,0);
  assert.equal(v.syncCounts().total,0);
});

test('legacy queue and invalid optional retry history recover without losing pending data', async () => {
  const v = device({sv_offline_queue:JSON.stringify({tracks:[{id:'a',title:'Legacy'}]}),sv_sync_info:'not json'});
  assert.match(v.el('sync-items').innerHTML,/Legacy/);
  v.svFlushQueue();
  await settle();
  assert.deepEqual(v.calls,[['set',{id:'a',title:'Legacy'}]]);
  assert.equal(v.syncCounts().total,0);
});

test('account changes clear private details and invalidate in-flight completions', async () => {
  const v = device();
  let finish;
  v.fbSaveTrack = () => new Promise(resolve => { finish=resolve; });
  v.queueTrackOp('set','x',{id:'x',title:'Private'});
  v.resetSyncSession();
  v.fbOwnerUser = null;
  v.renderSyncBanner();
  finish(true);
  await settle();
  assert.equal(v.el('sync-items').innerHTML,'');
  assert.equal(v.el('modal-sync').open,false);
  assert.equal(v.el('sync-banner').hidden,true);
  assert.equal(v.svHasPendingWrite('track:x'),true);
  assert.equal(v.syncCounts().active,0);
  v.retrySyncNow();
  assert.equal(v.syncCounts().active,0);
});

test('private queue is hidden on public routes, in demo, and without owner access', () => {
  const v = device({},false);
  v.save('projects',[]);
  for (const patch of [{_routeState:{mode:'track'}},{_routeState:{mode:'app'},_coverDemoActive:true},
    {_coverDemoActive:false,fbOwnerUser:null},{fbOwnerUser:{email:'other'},isVaultOwnerEmail:()=>false}]) {
    Object.assign(v,patch);
    v.renderSyncBanner();
    v.openSyncDetails();
    assert.equal(v.el('sync-status').disabled,true);
    assert.equal(v.el('sync-banner').hidden,true);
    assert.equal(v.el('modal-sync').open,false);
  }
});

test('queue storage failure warns even offline and retries local persistence without a cloud write', () => {
  const v = device({},false);
  const set = v.localStorage.setItem;
  v.localStorage.setItem = (k,x) => { if(k === 'sv_offline_queue') throw Error('quota'); set(k,x); };
  v.save('settings',{volume:1});
  assert.match(v.el('sync-hint').textContent,/Keep this tab open/);
  assert.equal(v.el('sync-retry-all').disabled,false);
  v.localStorage.setItem = set;
  v.retrySyncNow();
  assert.equal(JSON.parse(v.store.sv_offline_queue).settings.volume,1);
  assert.equal(v.calls.length,0);
  assert.doesNotMatch(v.el('sync-hint').textContent,/Keep this tab open/);
});

for (const [code,message,expected] of [
  ['unauthenticated','',/sign-in expired/], ['resource-exhausted','',/quota/],
  ['invalid-argument','',/rejected this data/], ['firestore/unavailable','',/temporarily unavailable/],
  ['deadline-exceeded','',/timed out/], ['invalid-argument','document is too large',/too large/]
]) {
  test('failed change explains ' + (message || code) + ' without exposing the original error', async () => {
    const v = device();
    v.fbDeleteTrack = async () => { throw Object.assign(Error(message + ' private'),{code}); };
    v.queueTrackOp('delete','t',null);
    await settle();
    assert.match(v.el('sync-items').innerHTML,expected);
    assert.doesNotMatch(v.el('sync-items').innerHTML,/private/);
  });
}

test('a full local library cache cannot prevent a cloud save or hide a device failure', async () => {
  const v = device();
  const original = v.localStorage.setItem;
  v.localStorage.setItem = () => { throw Error('quota'); };
  v.save('settings',{volume:0.6});
  await settle();
  assert.deepEqual(v.calls,[['settings',{volume:0.6}]]);
  assert.equal(v.syncCounts().total,0);
  assert.equal(v.el('sync-status').textContent,'Storage error');
  assert.equal(v.el('sync-retry-all').textContent,'Retry device save');
  v.localStorage.setItem = original;
  v.retrySyncNow();
  assert.deepEqual(JSON.parse(v.store.sv_settings),{volume:0.6});
  assert.deepEqual(JSON.parse(v.store.sv_offline_queue),{});
  assert.equal(v.calls.length,1);
  assert.equal(v.el('sync-banner').hidden,true);
});

test('a pending save restores the newest settings after a failed device cache write and reload', async () => {
  const v = device({sv_settings:'{"volume":0.1}'}, false);
  const original = v.localStorage.setItem;
  v.localStorage.setItem = (k,x) => {
    if (k === 'sv_settings') throw Error('quota');
    original(k,x);
  };
  v.save('settings',{volume:0.5});
  v.save('settings',{volume:0.7});
  assert.equal(JSON.parse(v.store.sv_settings).volume,0.1);
  const next = device(v.store);
  assert.equal(next.appSettings.volume,0.7);
  next.appSettings.volume = 0.9; // An unsaved edit must not change the queued snapshot.
  next.svFlushQueue();
  await settle();
  assert.deepEqual(next.calls,[['settings',{volume:0.7}]]);
  assert.equal(JSON.parse(next.store.sv_settings).volume,0.7);
});

test('the Firebase adapters propagate failed writes and never replace a failed count with Synced', async () => {
  const v = device();
  const app = read('app');
  const adapters = app.slice(app.indexOf('function setSyncStatus'),app.indexOf('// The old document remains'));
  let blocked = true;
  Object.assign(v,{db:{},USER_PATH:'owner',TRACKS_PATH:'songs',doc:()=>({}),
    setDoc:async () => { if(blocked) throw Object.assign(Error('denied'),{code:'permission-denied'}); },
    deleteDoc:async () => { throw Object.assign(Error('offline'),{code:'unavailable'}); }});
  vm.runInContext(adapters,v);
  v.save('settings',{});
  v.queueTrackOp('set','x',{id:'x',title:'Song'});
  v.queueTrackOp('delete','y',null);
  await settle();
  assert.equal(v.syncCounts().failed,3);
  assert.equal(v._syncDetails['track:y'].reason,'unavailable');
  assert.equal(v._syncDetails['track:x'].reason,'permission-denied');
  blocked=false;
  v.retrySyncNow('settings');
  await settle();
  assert.equal(v.el('sync-status').textContent,'2 failed');
  assert.equal(v.el('sync-status').className,'status-pill sync-error');
});

test('reconnect and repeated retries do not resend another change that is still saving', async () => {
  const v = device();
  let finish;
  v.fbSave = key => {
    v.calls.push(key);
    return key === 'playlists' ? new Promise(resolve=>{finish=resolve;}) : false;
  };
  v.save('playlists',[]);
  v.save('settings',{});
  await settle();
  v.events.offline();
  v.events.online();
  v.retrySyncNow();
  await settle();
  assert.deepEqual(v.calls,['playlists','settings','settings']);
  assert.match(v.el('sync-summary').textContent,/1 failed · 0 waiting · 1 saving/);
  assert.match(v.el('sync-items').innerHTML,/2 attempts/);
  finish(true);
  await settle();
  assert.equal(v.syncCounts().failed,1);
});

test('a restored playlist stays separate from the editor and cached project fallback', async () => {
  const v = device({},false);
  const original = v.localStorage.setItem;
  v.localStorage.setItem = (key, value) => {
    if (key === 'sv_playlists' || key === 'sv_projects') throw Error('full');
    original(key, value);
  };
  v.save('playlists',[{id:'x',name:'Queued playlist'}]);
  v.save('projects',[{id:'draft'}]);
  const next = device(v.store);
  next.playlists[0].name = 'Unsaved';
  assert.equal(JSON.parse(next.store.sv_playlists)[0].name,'Queued playlist');
  assert.equal(JSON.parse(next.store.sv_projects)[0].id,'draft');
  next._syncCacheRetries.set('projects',next.store.sv_projects);
  next.validSongProjects = Array.isArray;
  vm.runInContext(read('features/projects'),next);
  next.songProjects[0].id = 'changed';
  next.retrySyncNow();
  await settle();
  assert.deepEqual(next.calls,[['playlists',[{id:'x',name:'Queued playlist'}]],['projects',[{id:'draft'}]]]);
});

test('offline owner hint permits review only while authentication is unresolved', () => {
  const v = device({sv_owner_hint:'1'},false);
  v.fbOwnerUser = null;
  v._signInAuth = 'unknown';
  v.save('projects',[]);
  v.openSyncDetails();
  assert.equal(v.el('modal-sync').open,true);
  assert.equal(v.el('sync-retry-all').disabled,true);
  v._signInAuth = 'signed-out';
  v.renderSyncBanner();
  assert.equal(v.el('modal-sync').open,false);
  assert.equal(v.el('sync-items').innerHTML,'');
});
