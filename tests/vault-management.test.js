const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const copy = value => JSON.parse(JSON.stringify(value));
function vault() {
  const store = {};
  const v = vm.createContext({
    console, Blob, navigator:{ onLine:false }, _coverDemoActive:false,
    document:{ addEventListener() {}, getElementById:()=>null },
    localStorage:{ getItem:k=>store[k],setItem:(k,x)=>{store[k]=x;} },
    store, addEventListener() {}, hydrateTrackCache() {}, cacheTracks:list=>{v.cached=copy(list);},
    getPublicTrackPool:()=>[], getPublicPlaylistList:()=>[], _currentTrack:null, _playQueueIds:[], _playQueueLabel:"Vault",
    confirm:()=>true, invalidateVisualWaveform() {}, refreshAll() {}, closeModal() {},
    showToast:(message,undo)=>{v.message=message;v.undo=undo;}, syncSharedPlaylist() {}
  });
  v.window = v;
  const run = file => vm.runInContext(fs.readFileSync(path.join(__dirname,'../js',file+'.js'),'utf8'),v,{filename:file});
  for (const data of ['util','tracks','metadata','backup-format','ai-config','projects']) run('data/'+data);
  for (const feature of ['vault','sync','library','playlists','manage','recycle','projects','backup']) run('features/'+feature);
  v.renderTracks = v.renderPlaylists = v.renderSyncBanner = v.scheduleRetry = v.viewPlaylist = () => {};
  v.svApplyRemoteTracks([{id:'a',title:'First',genre:'Jazz',plays:4,created:'2024-01-01'},
    {id:'b',title:'Second',genre:'Folk',plays:0,created:'2024-01-02'}]);
  v.applyVaultPlaylists([{ id:'p', name:'Mix', trackIds:['b','a'] }]);
  return v;
}

test('bin removes a track from playback and playlists, and Undo restores its position privately',async () => {
  const v = vault();
  v._playQueueIds = ['b','a'];
  v.setPlaybackQueue = ids => {v._playQueueIds = ids;};
  v.getTrackById('b').shared = true;
  v.revokeShare = async () => true;
  await v.deleteTrack('b');
  const undo = v.undo;
  assert.equal(v.getTrackById('b'),null);
  assert.deepEqual(copy(v._playQueueIds),['a']);
  assert.deepEqual(copy(v.playlists[0].trackIds),['a']);
  assert.equal(v.deletedTracks[0].shared,false);
  assert.ok(v.cached.find(t=>t.id==='b').deletedAt);
  assert.equal(v._offlineQueue['track:b'].op,'set');
  undo();
  assert.equal(v.getTrackById('b').shared,false);
  assert.equal(v.getTrackById('b').deletedAt,undefined);
  assert.deepEqual(copy(v.playlists[0].trackIds),['b','a']);
  assert.equal(v.deletedTracks.length,0);
  undo();
  assert.equal(v.tracks.length,2);
});

test('undo before acknowledgement supersedes a queued deletion during a stale snapshot',async () => {
  const v = vault();
  v.getTrackById('a').shared = false;
  v.svApplyRemoteTracks(copy(v.tracks));
  await v.deleteTrack('a');
  const stale = copy(v.cached);
  v.undo();
  assert.equal(v._offlineQueue['track:a'].value.deletedAt,undefined);
  v.svApplyRemoteTracks(stale);
  assert.ok(v.getTrackById('a'));
  assert.equal(v.deletedTracks.length,0);
});

test('a queued move survives a stale snapshot, and confirmed purge cannot reappear',async () => {
  const v = vault();
  const stale = copy(v.tracks);
  await v.deleteTrack('a');
  v.svApplyRemoteTracks(stale);
  assert.equal(v.deletedTracks.length,1);
  v.confirm = () => false;
  v.purgeBinItem('track','a');
  assert.equal(v.deletedTracks.length,1);
  v.confirm = () => true;
  v.purgeBinItem('track','a');
  assert.equal(v._offlineQueue['track:a'].op,'delete');
  v.svApplyRemoteTracks(stale);
  assert.equal(v.getTrackById('a'),null);
  assert.equal(v.deletedTracks.length,0);
});

test('a recovered track never silently rejoins a shared playlist',async () => {
  const v = vault();
  v.playlists[0].shared = true;
  await v.deleteTrack('a');
  v.undo();
  assert.deepEqual(copy(v.playlists[0].trackIds),['b']);
  assert.match(v.message,/skipped/);
});

test('playlist deletion keeps the songs and restores rules without republishing',async () => {
  const v = vault();
  v.playlists[0].rules = {genre:'Jazz'};
  v.playlists[0].shared = true;
  v.revokeShare = async () => true;
  await v.deletePlaylist('p');
  assert.equal(v.playlists.length,0);
  assert.equal(v.tracks.length,2);
  assert.ok(JSON.parse(v.store.sv_playlists)[0].deletedAt);
  v.undo();
  assert.equal(v.playlists[0].shared,false);
  assert.equal(v.playlists[0].rules.genre,'Jazz');
  await v.deletePlaylist('p');
  v.purgeBinItem('playlist','p');
  assert.deepEqual(JSON.parse(v.store.sv_playlists),[]);
});

test('backup and restore preserve both bins and private playlist membership',async () => {
  const v = vault();
  await v.deletePlaylist('p');
  await v.deleteTrack('b');
  const next = vault();
  next.applyBackup(copy(v.buildVaultBackup()));
  assert.equal(next.tracks.length,1);
  assert.equal(next.playlists.length,0);
  next.restoreBinItem('track','b');
  next.restoreBinItem('playlist','p');
  assert.deepEqual(copy(next.playlists[0].trackIds),['b','a']);
});

test('smart playlists combine all predicates and update as tracks enter or leave',()=>{
  const v = vault();
  const pl = {id:'s',rules:{genre:'jazz',mood:'calm',source:'suno',energy:'low',tag:'night',query:'river',maxPlays:'0',days:'7'}};
  const t = {id:'c',title:'Over the River',genre:'Jazz',mood:'Calm',source:'Suno',aiEnergy:'Low',
    aiTags:['Night'],aiSource:'local',created:new Date().toISOString()};
  assert.equal(v.getPlaylistTracks(pl).length,0);
  v.tracks.push(t);
  assert.deepEqual(copy(v.playlistSongIds(pl)),['c']);
  for (const [key,value] of Object.entries({genre:'Pop',mood:'Upbeat',source:'Lyria',aiEnergy:'High',aiTags:[],title:'Sun',plays:1,created:'2020-01-01'})) {
    assert.equal(v.matchSmartTracks([{...t,[key]:value}],pl.rules).length,0,key);
  }
});

test('a fixed copy freezes the current order while the smart original remains dynamic',()=>{
  const v = vault();
  const pl = {id:'s',name:'Mix',rules:{maxPlays:'5'},trackIds:[]};
  v.playlists.push(pl);
  v.addTrackToPlaylist('s','b');
  assert.equal(pl.trackIds.length,0);
  v.duplicatePlaylist('s');
  const fixed = v.playlists[0];
  assert.deepEqual(copy(fixed.trackIds),['b','a']);
  assert.equal(fixed.rules,undefined);
  assert.equal(fixed.shared,false);
  v.getTrackById('b').plays = 6;
  assert.deepEqual(copy(v.playlistSongIds(pl)),['a']);
  assert.deepEqual(copy(v.playlistSongIds(fixed)),['b','a']);
});

test('bulk edits only patch selected tracks, deduplicate tags and leave blanks alone',()=>{
  const v = vault();
  const t = v.getTrackById('a');
  t.aiTags = ['Live'];
  const changes = v.bulkChanges(v.tracks,new Set(['a']),{ genre:'  ',mood:' Calm ',tags:'live, Studio,studio' });
  assert.equal(changes.length,1);
  assert.equal(changes[0].track,t);
  assert.deepEqual(copy(changes[0].patch),{mood:'Calm',aiTags:['Live','Studio']});
  assert.equal(t.mood,undefined);
  assert.equal(v.bulkChanges(v.tracks,new Set(['a']),{genre:'Jazz'}).length,0);
});

test('invalid bulk edits do not partially modify the selection',()=>{
  const v = vault();
  v.getTrackById('a').aiTags = Array.from({length:12},(_,i)=>'Tag'+i);
  const before = copy(v.tracks);
  assert.throws(()=>v.bulkChanges(v.tracks,new Set(['a','b']),{tags:'more',genre:'Rock'}),/12/);
  assert.deepEqual(copy(v.tracks),before);
});

test('offline purge after restart queues an explicit delete before any server snapshot', () => {
  const v = vault();
  v._trackShadow = {};
  v.applyVaultTracks([{id:'z', title:'Cached', deletedAt:123}]);
  v.purgeBinItem('track','z');
  assert.equal(JSON.parse(v.store.sv_offline_queue)['track:z'].op,'delete');
  assert.deepEqual(v.cached,[]);
  v.svApplyRemoteTracks([{id:'z', deletedAt:123}]);
  assert.equal(v.deletedTracks.length,0);
});

test('bulk form cancellation leaves data intact and confirmation batches both writes', () => {
  const v = vault();
  v.document.querySelectorAll = () => [{value:'a'},{value:'b'}];
  v.FormData = class { *[Symbol.iterator]() { yield ['genre','Indie']; yield ['tags','warm']; } };
  v.confirm = () => false;
  v.saveBulkEdits();
  assert.equal(v.getTrackById('a').genre,'Jazz');
  assert.deepEqual(Object.keys(v._offlineQueue),[]);
  v.confirm = () => true;
  let saves = 0;
  const write = v.persistOfflineQueue;
  v.persistOfflineQueue = () => { saves++; write(); };
  v.saveBulkEdits();
  assert.equal(saves,1);
  const queued = JSON.parse(v.store.sv_offline_queue);
  for (const key of ['track:a','track:b']) {
    assert.equal(queued[key].value.genre,'Indie');
    assert.deepEqual(queued[key].value.aiTags,['warm']);
  }
});

test('the same rules are saved, edited and resolved again after a reload', () => {
  const v = vault();
  const form = { value:'Quiet' };
  v.document.getElementById = () => form;
  v.document.querySelectorAll = () => [{name:'genre',value:'Jazz'},{name:'tag',value:' '}];
  v.saveSmartPlaylist();
  const id = v.playlists[0].id;
  assert.deepEqual(copy(v.playlistSongIds(v.playlists[0])),['a']);
  v._smartEditId = id;
  v.document.querySelectorAll = () => [{name:'maxPlays',value:'0'}];
  v.saveSmartPlaylist();
  const next = vault();
  next.applyVaultPlaylists(JSON.parse(v.store.sv_playlists));
  assert.equal(next.playlists.length,2);
  assert.deepEqual(copy(next.playlistSongIds(next.getPlaylistById(id))),['b']);
});

test('smart playlists require a name and at least one predicate', () => {
  const v = vault();
  v.document.getElementById = () => ({value:'Mix'});
  v.document.querySelectorAll = () => [];
  v.saveSmartPlaylist();
  assert.equal(v.playlists.length,1);
  assert.match(v.message,/one rule/);
});

test('project backups round-trip draft history and queue one private project list', () => {
  const v = vault();
  const p = v.newSongProject('p','Night','Original prompt',1);
  v.projectDraft(p,{style:'Keys',lyrics:'A lyric'},2);
  v.projectTakes(p,v.tracks,['a'],3);
  v.projectMaster(p,v.getTrackById('a'),4);
  assert.equal(v.commitProjects([p]),true);
  assert.deepEqual(JSON.parse(v.store.sv_projects),copy([p]));
  const data = copy(v.buildVaultBackup());
  const fresh = vault();
  fresh.applyBackup(data);
  assert.deepEqual(copy(fresh.songProjects),copy([p]));
  assert.deepEqual(copy(fresh._offlineQueue.projects),copy([p]));
  assert.equal(fresh.songProjects[0].master,'a');
  assert.equal(fresh.songProjects[0].drafts[0].lyrics,'A lyric');
});

test('older backups preserve current projects and invalid history cannot replace the vault', () => {
  const v = vault();
  const p = v.newSongProject('p','Night','',1);
  v.commitProjects([p]);
  const before = copy(v.buildVaultBackup());
  v.applyBackup({...before,projects:[{}],tracks:[]});
  assert.equal(v.tracks.length,2);
  delete before.projects;
  v.applyBackup(before);
  assert.equal(v.songProjects[0].title,'Night');
});

test('demo project work is memory only and cannot overwrite owner projects', () => {
  const v = vault();
  const p = v.newSongProject('p','Demo','',1);
  v._coverDemoActive = true;
  assert.ok(v.commitProjects([p]));
  assert.equal(v.projectList()[0].title,'Demo');
  assert.equal(v.svHasPendingWrite('projects'),false);
  assert.equal(v.store.sv_projects,undefined);
  v._coverDemoActive = false;
  assert.equal(v.projectList().length,0);
});

test('oversized project edits leave the previously saved state untouched', () => {
  const v = vault();
  const p = v.newSongProject('p','Working copy','',1);
  v.commitProjects([p]);
  v._projectId = p.id;
  const before = v.store.sv_projects;
  assert.equal(v.updateProject(next=>{next.idea='x'.repeat(960000);return true;}),false);
  assert.equal(v.activeProject().idea,'');
  assert.equal(v.store.sv_projects,before);
  assert.match(v.message,/storage is full/);
});

test('a blocked release cannot be marked published even after every manual approval', () => {
  const v = vault();
  const p = v.newSongProject('p','Working copy','',1);
  v.getTrackById('a').audioURL = 'https://example.org/file';
  v.projectTakes(p,v.tracks,['a'],2);
  v.projectMaster(p,v.getTrackById('a'),3);
  for (const [key] of v.PROJECT_CHECKS) p.checks[key] = true;
  v.commitProjects([p]);
  v._projectId = p.id;
  v.projectAudit = () => ({status:'blocked'});
  v.toggleProjectPublication();
  assert.equal(v.activeProject().published,0);
  v.projectAudit = () => ({status:'ready'});
  v.toggleProjectPublication();
  assert.ok(v.activeProject().published);
  assert.deepEqual(Object.keys(v._offlineQueue),['projects']);
});

test('a remote change during project editing prompts a refresh instead of overwriting', () => {
  const v = vault();
  const p = v.newSongProject('p','Current','',1);
  v.commitProjects([p]);
  v._projectId = p.id;
  v._projectEditor = {mode:'edit',demo:false,version:JSON.stringify(p)};
  v.songProjects = [{...p,title:'Remote'}];
  v.submitProjectEditor({});
  assert.equal(v.activeProject().title,'Remote');
  assert.match(v.message,/changed/);
});

test('restore keeps private worker settings and preserves settings omitted from legacy backups',()=>{
  const v=vault();
  v.appSettings={theme:'light',aiWorker:{token:'local'}};
  const data=copy(v.buildVaultBackup());
  delete data.settings;
  v.applyBackup(data);
  assert.deepEqual(copy(v.appSettings),{theme:'light',aiWorker:{token:'local'}});
  assert.equal(v.svHasPendingWrite('settings'),false);
  data.settings={theme:'dark',aiWorker:{token:'untrusted'}};
  v.applyBackup(data);
  assert.deepEqual(copy(v.appSettings),{theme:'dark',aiWorker:{token:'local'}});
});
