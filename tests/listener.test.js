const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {loadDataScripts} = require('./helpers/data-scripts');
loadDataScripts();

function loadFeature(ctx,name) {
  const filename = path.join(__dirname,'../js/features',name+'.js');
  vm.runInContext(fs.readFileSync(filename,'utf8'),ctx,{filename});
}

test('monthly totals use calendar boundaries, distinct days, and capped skip estimates',()=>{
  const tracks=[
    {id:'a',duration:120,genre:'Pop',playDays:{'2024-02-29':3,'2024-02-30':8,'2024-03-01':1},skipDays:{'2024-02-29':1}},
    {id:'b',duration:60,genre:'Rock',playDays:{'2024-02-01':1,'2024-02-29':1},skipDays:{'2024-02-01':14}},
    {id:'never',plays:100}
  ];
  const m=monthRecap(tracks,'2024-02');
  assert.deepEqual([m.plays,m.seconds,m.skips,m.days,m.genre],[5,330,2,2,'Pop']);
  assert.deepEqual(m.rows.map(r=>r.track.id),['a','b']);
  assert.deepEqual(listeningMonths(tracks,new Date(2024,3,1)),['2024-04','2024-03','2024-02']);
  assert.equal(monthRecap(tracks,'2024-01').plays,0);
});

test('session breaks, replay order, repeated songs, removed recordings and history bound',()=>{
  const row=(id,min)=>({id,at:min*60000});
  const list=[row('a',62),row('a',32),row('gone',50),row('b',30),row('a',1)];
  const sessions=listeningSessions([{id:'a'},{id:'b'}],list);
  assert.equal(sessions.length,2);
  assert.deepEqual(sessions[1].ids,['a','b']);
  assert.equal(sessions[1].starts,3);
  assert.equal(appendListeningStart(Array(510).fill(row('a',1)),'b',500).length,500);
  assert.equal(appendListeningStart(null,'b',500)[0].id,'b');
});

function vault() {
  const tracks=[
    {id:'a',title:'A',genre:'Jazz',plays:3,rating:4,favorite:true},
    {id:'b',title:'B',genre:'Rock',plays:1,rating:5},
    {id:'c',title:'C',genre:'Jazz',plays:7,rating:2}
  ];
  const ctx=vm.createContext({tracks,playlists:[{id:'lp',format:'album',trackIds:['a','c']}],
    _routeState:{mode:'app'},_activeView:'workspace',_currentTrack:null,_coverDemoActive:false,
    getVaultTrack:id=>tracks.find(t=>t.id===id),document:{getElementById:()=>null},
    persistTracks(){ctx.writes++;},writes:0,showToast(){},renderTracks(){},onPlayerEvent(){},
    getRealPeaksForTrack:()=>[],getLyricSync:()=>null,publicTranslationOf:()=>null});
  ctx.window=ctx;
  loadDataScripts(ctx);
  for(const name of ['listener','playlists','manage','share']) loadFeature(ctx,name);
  return ctx;
}

test('ratings toggle and clear, reject invalid changes, and stay private',()=>{
  const v=vault();
  v.rateRecording('a',0);
  v.rateRecording('a',4);
  assert.equal(v.tracks[0].rating,undefined);
  assert.equal(v.tracks[0].favorite,false);
  v.rateRecording('a',6);
  v.rateRecording('c',5);
  v.rateRecording('c',0);
  assert.equal(v.favoriteTracks()[0].id,'c');
  const snapshot=v.makeTrackSnapshot(v.tracks[2],true);
  assert.equal(snapshot.favorite,undefined);
  assert.equal(snapshot.rating,undefined);
  v._routeState.mode='track';
  v.rateRecording('c',1);
  assert.equal(v.writes,4);
  assert.equal(v.tracks[2].rating,5);
});

test('live smart rules combine album membership, ratings, favorite status and plays',()=>{
  const v=vault(),ids=rules=>v.matchSmartTracks(v.tracks,rules).map(t=>t.id);
  assert.deepEqual(ids({collection:'lp',minRating:'4',favorite:'yes'}),['a']);
  assert.deepEqual(ids({collection:'lp',minRating:'5',match:'any',order:'stars'}),['b','a','c']);
  assert.deepEqual(ids({favorite:'no',minPlays:'1',maxPlays:'7',order:'plays'}),['c','b']);
  v.playlists[0].trackIds=['b'];
  assert.deepEqual(ids({collection:'lp',minRating:4}),['b']);
  v.playlists[0].rules={collection:'lp'};
  assert.deepEqual(ids({collection:'lp'}),[]);
  assert.equal(v.playlistFormat(v.playlists[0]),'smart');
  assert.equal(v.playlistFormat({}),'playlist');
});

test('ordering and match mode alone cannot save an unrestricted smart playlist',()=>{
  const v=vault();
  v.document.getElementById=()=>({value:'Name'});
  v.document.querySelectorAll=()=>[{name:'match',value:'any'},{name:'order',value:'stars'}];
  v.saveSmartPlaylist();
  assert.equal(v.playlists.length,1);
});

test('album order and collection type survive editing and a serialized reload',()=>{
  const v=vault();
  const fields={'pl-edit-format':'collection','pl-edit-name':'Sampler','pl-edit-desc':'Description'};
  v.document.getElementById=id=>({value:fields[id]});
  v.document.querySelector=()=>null;
  v.getPlaylistById=()=>v.playlists[0];
  v.persistPlaylists=()=>{v.saved=JSON.stringify(v.playlists);};
  v.viewPlaylist=v.renderPlaylists=()=>{};
  v.savePlaylistEdits('lp');
  const [copy]=JSON.parse(v.saved);
  assert.equal(v.playlistFormat(copy),'collection');
  assert.deepEqual(copy.trackIds,['a','c']);
  assert.equal(copy.name,'Sampler');
});

// A mix has no playlist behind it, and four or more songs get a cover grid.
function playlistPage() {
  const v=vault(),els={},{tracks,playlists}=v;
  const stored={sv_tracks:JSON.stringify(tracks),sv_playlists:JSON.stringify(playlists)};
  v.localStorage={getItem:key=>stored[key] || null};
  v.hydrateTrackCache=()=>{};
  v.getPublicTrackPool=v.getPublicPlaylistList=()=>[];
  for(const name of ['vault','listening']) loadFeature(v,name);
  for(let i=0;i<5;i++) v.tracks.push({id:'m'+i,title:'Mix '+i,genre:'Synthwave',mood:'Calm',lyrics:'la',plays:0});
  v.document.getElementById=id=>els[id] || (els[id]={style:{},innerHTML:'',hidden:false,value:'',textContent:''});
  v.buildCoverArt=t=>'<i data-cover="'+t.id+'"></i>';
  v.icon=()=>'';
  v.projectButton=()=>'';
  v.playlists.push({id:'big',name:'Big album',format:'album',trackIds:['a','b','c','m0','m1']});
  return {v,els};
}

test('the Playlists page draws automatic mixes of four or more songs, then the saved lists',()=>{
  const {v,els}=playlistPage();
  v.renderPlaylists();
  const mix=v.getSmartMixes().find(m=>m.id==='smart:genre:Synthwave');
  assert.equal(mix.trackIds.length,5);
  const card=v.buildSmartMixCard(mix);
  assert.match(card,/is-quad/);
  assert.equal(card.match(/data-cover/g).length,4);
  assert.match(els['smart-mix-grid'].innerHTML,/All Synthwave/);
  assert.equal(els['smart-mix-card'].style.display,'');
  assert.match(els['collection-filters'].innerHTML,/Albums/);
  assert.match(els['playlist-grid'].innerHTML,/Big album/);
  // An album of any length keeps its first cover.
  assert.equal(v.buildPlaylistArt(v.playlists[1]).match(/data-cover/g).length,1);
});

test('saving a smart playlist beside automatic mixes closes the window and saves once',()=>{
  const {v,els}=playlistPage();
  const closed=[];
  v.document.getElementById('smart-name').value='Synths';
  v.document.querySelectorAll=()=>[{name:'genre',value:'Synthwave'}];
  v.persistPlaylists=()=>{};
  v.closeModal=id=>closed.push(id);
  v.viewPlaylist=()=>{};
  v.saveSmartPlaylist();
  assert.deepEqual(closed,['modal-smart']);
  assert.equal(v.playlists.filter(pl=>pl.name==='Synths').length,1);
  assert.match(els['playlist-grid'].innerHTML,/Synths/);
});

function player() {
  class Audio extends EventTarget {
    constructor() {
      super(); Object.assign(this,{currentTime:0,duration:90,volume:1,paused:true,readyState:4,loads:0,playbackRate:1});
    }
    play(){this.paused=false;return Promise.resolve();}
    pause(){this.paused=true;}
    load(){this.loads++;}
    removeAttribute(){this.src='';}
    emit(type){this.dispatchEvent(new Event(type));}
  }
  const tracks=['a','b','c'].map(id=>({id,title:id,audioURL:id+'.wav',duration:90}));
  let tick=null;
  const ctx=vm.createContext({tracks,Audio,_routeState:{mode:'app'},_activeView:'library',_coverDemoActive:false,
    document:{querySelectorAll:()=>[],getElementById:()=>({querySelector:()=>null,classList:{toggle(){}},setAttribute(){}})},
    localStorage:{getItem:()=>null,setItem(){}},appSettings:{},_queueRevision:0,
    getTrackById:id=>tracks.find(t=>t.id===id),getVaultTrack:id=>tracks.find(t=>t.id===id),
    getVersionGroup:()=>null,beginPlaybackSource(){},persistTracks(){},ensureWaveformForTrack(){},
    updateMediaSession(){},savePlaybackPosition(){},renderTracks(){},save(){},showToast(){},syncPlayerLiveState(){},
    topUpRadio(){},stopTakePreview(){},setInterval(fn){tick=fn;return 1;},clearInterval(){tick=null;},
    tick:()=>tick(),console});
  ctx.window=ctx;
  loadDataScripts(ctx);
  loadFeature(ctx,'player');
  loadFeature(ctx,'playback-extras');
  ctx.updateNowPlaying=ctx.updateMobileNavPulse=()=>{};
  ctx._playerPrefs={transition:'4',level:false};
  ctx.startPlayback('a',['a','b','c'],'test');
  ctx._audio.currentTime=87;
  return ctx;
}

test('crossfade hands off once, ignores old end events, preserves level and excludes skips',async()=>{
  const v=player(),old=v._audio;
  v.smoothTransitionTick();
  const next=v._prepared.audio;
  assert.equal(next.volume,0);
  await Promise.resolve();
  assert.equal(v._currentTrack.id,'b');
  assert.equal(v._audio,next);
  assert.equal(old.paused,false);
  assert.equal(v.tracks[0].skipDays,undefined);
  assert.equal(v.tracks[1].plays,1);
  old.emit('ended');
  assert.equal(v._currentTrack.id,'b');
  old.ended=true;
  v.tick();
  assert.equal(old.paused,true);
  assert.equal(next.volume,1);
  assert.equal(v.appSettings.listeningLog.length,2);
  next.emit('ended');
  assert.equal(v._currentTrack.id,'c');
});

test('gapless mode reuses prepared media and does not start it before the boundary',()=>{
  const v=player();
  v._playerPrefs.transition='gapless';
  v.smoothTransitionTick();
  const next=v._prepared.audio;
  assert.equal(next.paused,true);
  v._audio.emit('ended');
  assert.equal(v._audio,next);
  assert.equal(next.loads,1);
  assert.equal(next.paused,false);
  assert.equal(v._currentTrack.id,'b');
});

test('stale next selections, paused audio and seeking cancel pending crossfades',async()=>{
  for(const change of [v=>{v._playQueueIds=['a','c'];},v=>v._audio.pause(),v=>v._audio.emit('seeking')]) {
    const v=player();
    v.smoothTransitionTick();
    const next=v._prepared.audio;
    change(v);
    await Promise.resolve();
    assert.equal(v._currentTrack.id,'a');
    assert.equal(next.paused,true);
    assert.equal(v.tracks[1].plays,undefined);
  }
});

test('repeat one, sleep at song end, and disabled transitions do not start a preload',()=>{
  const v=player();
  v._repeatMode='one';v.smoothTransitionTick();assert.equal(v._prepared,null);
  v._repeatMode='off';v._sleep.mode='track';v.smoothTransitionTick();assert.equal(v._prepared,null);
  v._sleep.mode='off';v._playerPrefs.transition='off';v.smoothTransitionTick();assert.equal(v._prepared,null);
  v._playerPrefs={smooth:true};
  assert.equal(v.transitionMode(),'4');
  v._volumeControllable=false;
  assert.equal(v.transitionMode(),'gapless');
});

test('pause during overlap stops both songs and restores volume',async()=>{
  const v=player(),old=v._audio;
  v.smoothTransitionTick();
  await Promise.resolve();
  v._audio.pause();
  v._audio.emit('pause');
  assert.equal(old.paused,true);
  assert.equal(v._audio.volume,1);
  assert.equal(v._overlap,null);
});

test('private play history excludes public routes and session handoffs',()=>{
  const v=player();
  v._routeState.mode='track';
  v.startPlayback('b',['a','b','c'],'test');
  v._routeState.mode='app';
  v.startPlayback('c',['a','b','c'],'test',{position:30});
  assert.equal(v.appSettings.listeningLog.length,1);
  assert.equal(v.tracks[2].plays,undefined);
});

test('gapless handoff falls back to the original audio element on a browser policy rejection',async()=>{
  const v=player(), old=v._audio;
  v._playerPrefs.transition='gapless';
  v.smoothTransitionTick();
  const blocked=v._prepared.audio;
  blocked.play=()=>Promise.reject(new DOMException('Gesture required','NotAllowedError'));
  old.emit('ended');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(v._audio,old);
  assert.equal(old.src,'b.wav');
  assert.equal(old.paused,false);
  assert.equal(blocked.src,'');
  assert.equal(v.tracks[1].plays,1);
  assert.equal(v.appSettings.listeningLog.length,2);
});

test('a blocked crossfade continues the outgoing song until its normal end',async()=>{
  const v=player(),old=v._audio;
  old.currentTime=70;
  v.smoothTransitionTick();
  v._prepared.audio.play=()=>Promise.reject(new Error('denied'));
  old.currentTime=88;
  v.smoothTransitionTick();
  await Promise.resolve();
  assert.equal(v._currentTrack.id,'a');
  assert.equal(old.volume,1);
  old.emit('ended');
  assert.equal(v._audio,old);
  assert.equal(v._currentTrack.id,'b');
  assert.equal(v.tracks[1].plays,1);
});
