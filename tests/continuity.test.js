const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
require('./helpers/data-scripts').loadDataScripts();
const source = file => fs.readFileSync(path.join(__dirname,'..','js',file),'utf8');
const tracks = [{id:'a',audioURL:'private'}, {id:'b',audioData:'private'}, {id:'c'}];
const mark = {at:1000,id:'a',ids:['a','b'],position:62,shuffle:true,order:['b','a'],
  label:'Mix',rate:1.5,repeat:'one',seed:'b'};

test('handoff filters unavailable recordings and retains both orders without private media', () => {
  assert.deepEqual(playableSession({...mark,ids:['a','a','c','deleted','b'],order:['b','c','a'],
    audioURL:'private',lyrics:'private'},tracks),mark);
  assert.equal(playableSession({...mark,id:'c'},tracks),null);
  assert.equal(playableSession({...mark,at:-1},tracks),null);
});

test('invalid modes, broken shuffle and missing radio seed fall back safely', () => {
  assert.deepEqual(playableSession({...mark,ids:['b'],order:['b'],position:Infinity,rate:9,repeat:'x',seed:'c'},tracks),
    {...mark,shuffle:false,order:[],position:0,rate:1,repeat:'off',seed:''});
  assert.equal(resumeSecond(118,120),0);
  assert.equal(resumeSecond(500,120),0);
  assert.equal(resumeSecond(62,120),62);
});

function player(store={},online=true) {
  const events = {}, writes = [], starts = [];
  function listen(key,fn) { events[key] = fn; }
  const v = {playableSession,resumeSecond,tracks,writes,starts,events,store,now:1000,
    Date:{now:()=>v.now},_currentTrack:tracks[0],_isPlaying:true,_coverDemoActive:false,
    _routeState:{mode:'app'},_activeView:'library',fbOwnerUser:{uid:'owner'},
    onPlayerEvent:listen,_audio:{readyState:1,currentTime:62,duration:120,addEventListener:listen},
    document:{addEventListener:listen},addEventListener:listen,navigator:{onLine:online},
    localStorage:{setItem:(k,x)=>store[k]=x,removeItem:k=>delete store[k]},
    load:(k,d)=>JSON.parse(store['sv_'+k] || 'null') || d,
    getVaultTrack:id=>tracks.find(t=>t.id===id),_playQueueIds:mark.ids,_playQueueLabel:'Mix',
    _shuffleMode:true,_shuffleOrder:mark.order,_repeatMode:'one',_playbackRate:1.5,
    _radio:{seedId:'b'},radioActive:()=>true,updatePlayerModeUI(){},renderLibraryHome(){},
    fbSavePlayback:async m=>{writes.push(m);return null;},startPlayback:(...args)=>starts.push(args)};
  v.window = v;
  vm.runInNewContext(source('features/continuity.js'),v);
  v.selectPlaybackOwner('owner');
  v.beginPlaybackSource(tracks[0],null);
  return v;
}

test('playback throttles ticks, persists seeks and pauses immediately and deduplicates page hide', () => {
  const v = player();
  v.events.playing();
  assert.deepEqual(v.writes[0],mark);
  v._audio.currentTime++;
  v.now += 19000;
  v.events.timeupdate();
  assert.equal(v.writes.length,1);
  v.now += 1000;
  v.events.timeupdate();
  v._audio.currentTime = 90;
  v.events.seeked();
  v._audio.paused = true;
  v._audio.currentTime = 91;
  v._isPlaying = false;
  v.events.pause();
  v.events.pagehide();
  assert.deepEqual(v.writes.map(x=>x.position),[62,63,90,91]);
  assert.ok(v.writes[3].at > v.writes[2].at);
});

test('offline checkpoints survive reload and retry on reconnect or online startup', async () => {
  const v = player({},false);
  v.events.playing();
  assert.equal(v.writes.length,0);
  const reload = player(v.store,false);
  assert.deepEqual(reload.savedPlayback(),mark);
  reload.navigator.onLine = true;
  reload.events.online();
  assert.deepEqual(reload.writes,[mark]);
  const restart = player({...v.store});
  assert.deepEqual(restart.writes,[mark]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(player(restart.store).writes.length,0);
});

test('demo, public routes and account changes cannot publish or restore owner playback', () => {
  const v = player();
  v._coverDemoActive = true;
  v.events.playing();
  v._coverDemoActive = false;
  v._routeState.mode = 'public';
  v.events.playing();
  assert.equal(v.writes.length,0);
  v._routeState.mode = 'app';
  v.events.playing();
  v.selectPlaybackOwner('');
  assert.equal(v.savedPlayback(),null);
  v.fbOwnerUser = {uid:'other'};
  v.selectPlaybackOwner('other');
  v.events.pagehide();
  assert.equal(v.savedPlayback(),null);
  assert.equal(v.writes.length,1);
});

test('remote sessions never autoplay or seek, and stale ticks and page hide cannot steal a handoff', () => {
  const v = player();
  v.events.playing();
  const remote = {...mark,id:'b',at:2000,position:30};
  v.receivePlayback(remote);
  v.receivePlayback(mark);
  v.now += 30000;
  v._audio.currentTime = 95;
  v.events.timeupdate();
  v._isPlaying = false;
  v.events.pagehide();
  assert.equal(v.writes.length,1);
  assert.equal(v.starts.length,0);
  assert.equal(v._audio.currentTime,95);
  v.resumePlayback();
  assert.deepEqual(v.starts,[['b',remote.ids,'Mix',remote]]);
});

test('resume restores player modes and waits for matching metadata before saving', () => {
  const v = player();
  v._audio.readyState = 0;
  v._audio.currentTime = 0;
  v.beginPlaybackSource(tracks[0],mark);
  v.events.seeked();
  assert.equal(v.writes.length,0);
  v._audio.readyState = 1;
  v.events.loadedmetadata();
  v.events.playing();
  assert.deepEqual(v.writes,[mark]);
  v.beginPlaybackSource(tracks[0],mark);
  v._currentTrack = tracks[1];
  v.beginPlaybackSource(tracks[1],null);
  v._audio.currentTime = 0;
  v.events.loadedmetadata();
  assert.equal(v._audio.currentTime,0);
});

test('Firestore transaction refuses stale uploads and checks the owner again after the read',async () => {
  const app = source('app.js');
  let remote = mark;
  const writes = [];
  const tx = {get:async()=>({exists:()=>true,data:()=>remote}),set:(ref,m)=>writes.push([ref,m])};
  const ctx = {window:{fbOwnerUser:{uid:'owner'}},db:{},USER_PATH:'vault',
    doc:(db,p,k)=>p+'/'+k,runTransaction:(db,fn)=>fn(tx)};
  vm.runInNewContext(app.slice(app.indexOf('window.fbSavePlayback ='),app.indexOf('window.fbStartPrivateSync =')),ctx);
  const save = ctx.window.fbSavePlayback;
  assert.equal(await save({...mark,at:10},'owner'),remote);
  const newer = {...mark,at:2000};
  const pending = save(newer,'owner');
  ctx.window.fbOwnerUser = null;
  await pending;
  assert.equal(writes.length,0);
  ctx.window.fbOwnerUser = {uid:'owner'};
  await save(newer,'owner');
  assert.deepEqual(writes,[['vault/playback',newer]]);
});

test('auto-advance respects a remote handoff until the listener explicitly starts playback', () => {
  const v = player();
  v.events.playing();
  v.receivePlayback({...mark,at:2000});
  v._currentTrack = tracks[1];
  v.beginPlaybackSource(tracks[1],null,true);
  v.events.playing();
  assert.equal(v.writes.length,1);
  v.claimPlaybackSource(tracks[1]);
  v.events.playing();
  assert.equal(v.writes[1].id,'b');
  assert.ok(v.writes[1].at > 2000);
});
