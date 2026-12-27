const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {loadDataScripts} = require('./helpers/data-scripts');
const {saveWatcherRecording} = require('../watcher-import');
loadDataScripts();

const words = Array.from({length:8},(_,i) => 'Original fixture line number ' + i).join('\n');
const song = {id:'take',title:'Lantern (2)',lyrics:words};
const draft = {id:'lab',title:'Lantern',lyrics:words};
function project(id='one',source=draft) {
  const p = newSongProject(id,'Lantern','',1);
  if (source) projectDraft(p,source,2);
  return p;
}

test('exact match preserves revision, linked source, master and approvals across repeated imports',()=>{
  const p = project();
  projectDraft(p,{lyrics:'A different revision'},3);
  p.takes = ['master'];
  p.master = 'master';
  p.checks = {mix:true};
  const input = {...song,lyrics:'[Verse]\n' + words.toUpperCase().replaceAll('\n','!\r\n')};
  const plan = planImportLink(input,[p],[draft],4);
  assert.equal(plan.link.labId,'lab');
  assert.equal(plan.link.revision,1);
  assert.equal(plan.link.score,3);
  const next = plan.projects[0];
  assert.deepEqual(next.takes,['master','take']);
  assert.equal(next.master,'master');
  assert.deepEqual(next.checks,{mix:true});
  assert.match(next.events[0].text,/Auto-linked.*Draft 1/);
  assert.deepEqual(p.takes,['master']);
  assert.equal(planImportLink(input,plan.projects,[draft],5),null);
  assert.ok(validSongProjects(plan.projects));
});

test('Song Lab pronunciation variants link back to the original revision and survive later lyric edits',()=>{
  const lab = {...draft,sung:words.replaceAll('fixture','respelling')};
  const input = {...song,lyrics:lab.sung};
  const plan = planImportLink(input,[project()],[lab],5);
  assert.equal(plan.link.projectId,'one');
  assert.equal(plan.link.labId,'lab');
  const standalone = planImportLink(input,[],[lab],5);
  assert.equal(standalone.projects,undefined);
  const edited = {...input,lyrics:'Edited',importLink:standalone.link};
  assert.equal(songLabMadeAs(lab,[song,edited]),edited);
  assert.equal(songLabMadeAs(lab,[{...song,importLink:{status:'dismissed'}}]),null);
});

test('strong line overlap allows a changed line but rejects repeated hooks, fragments and different scripts',()=>{
  const modified = {...song,lyrics:words.replace('number 1','changed')};
  assert.equal(planImportLink(modified,[project()],[],5).link.score,2);
  for (const lyrics of ['','[Chorus]','tiny','Hello\n'.repeat(20),words.split('\n').slice(0,6).join('\n')]) {
    assert.equal(planImportLink({...song,lyrics},[project()],[],5),null);
  }
  const repeated = 'Repeated hook words\n'.repeat(20);
  assert.equal(planImportLink({...song,lyrics:repeated},[],[{...draft,lyrics:repeated}],5),null);
  const unicode = words.replaceAll('fixture','東京');
  assert.equal(planImportLink({...song,lyrics:unicode},[],[{...draft,lyrics:unicode}],5).link.labId,'lab');
  assert.equal(planImportLink({...song,lyrics:unicode},[],[{...draft,lyrics:unicode.replaceAll('東京','大阪')}],5),null);
});

test('a single exact draft wins over a near match, while equal contenders require review',()=>{
  const near = project('near',{lyrics:words.replace('number 1','changed')});
  const a = project(), b = project('two');
  assert.equal(planImportLink(song,[near,a],[],5).link.projectId,'one');
  const plan = planImportLink(song,[a,b],[draft],5);
  assert.deepEqual(plan,{link:{status:'review'}});
  assert.deepEqual(a.takes,[]);
  const choices = importLinkChoices(song,[a,b],[draft]);
  const reviewed = {...song,importLink:plan.link};
  assert.equal(planImportLink(reviewed,[a,b],[draft],6,choices[1]).link.projectId,'two');
  b.published = 7;
  assert.equal(planImportLink(reviewed,[a,b],[draft],8,choices[1]),null);
  assert.equal(planImportLink(song,[b],[],8),null);
  assert.equal(planImportLink(song,[],[draft,{...draft,id:'other'}],8).link.status,'review');
});

test('a copied matching revision and a standalone lab draft can identify the same work',()=>{
  const p = project('one',{lyrics:words});
  const plan = planImportLink(song,[p],[draft],5);
  assert.equal(plan.link.projectId,'one');
  assert.equal(plan.link.labId,'lab');
  assert.equal(plan.link.revision,1);
  projectDraft(p,{lyrics:'Another revision'},6);
  assert.equal(p.drafts[p.drafts.length-plan.link.revision].lyrics,words);
});

test('title alone never attaches a take, but corroborating prompt or existing take can',()=>{
  const p = project('one',null);
  p.idea = 'A long, specific production prompt for Lantern';
  assert.equal(planImportLink(song,[p],[],5),null);
  assert.equal(planImportLink({...song,prompt:p.idea},[p],[],5).link.score,1);
  p.takes = ['prior'];
  const prior = {...song,id:'prior'};
  assert.equal(planImportLink(song,[p],[],5,null,[prior]).link.projectId,'one');
  assert.equal(planImportLink(song,[p],[],5,null,[{...prior,deletedAt:5}]),null);
  assert.equal(planImportLink({...song,title:'Other'},[p],[],5,null,[prior]),null);
});

function browser(projects=[project()]) {
  const ctx = vm.createContext({
    window:null, _activeView:'workspace', _songWorkspace:{id:song.id},
    fbOwnerUser:{uid:'owner'}, _routeState:{mode:'app'}, _coverDemoActive:false,
    tracks:[{...song}], projects, writes:0, commits:0, songLabDrafts:()=>[draft],
    projectList:()=>ctx.projects, commitProjects:next=>{ctx.projects=next;ctx.commits++;return true;},
    persistTracks:()=>ctx.writes++, getVaultTrack:id=>ctx.tracks.find(t=>t.id===id),
    showToast(){}, renderTracks(){}, renderSongWorkspace(){}, projectButton:label=>ctx.esc(label)
  });
  ctx.window=ctx;
  loadDataScripts(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/features/import-links.js'),'utf8'),ctx);
  return ctx;
}

test('batch linking saves both takes once, supports undo and never relinks on retry',()=>{
  const v = browser();
  v.tracks.push({...song,id:'second'});
  assert.match(v.importLinkPreview(song),/Lantern · Draft 1/);
  v.persistImportedTracks(v.tracks);
  assert.equal(v.commits,1);
  assert.equal(v.writes,1);
  assert.deepEqual(v.projects[0].takes,['take','second']);
  assert.match(v.recordingLinkHTML(v.tracks[0]),/Auto-linked/);
  v.resolveRecordingLink('take',null);
  v.persistImportedTracks(v.tracks);
  assert.deepEqual(Array.from(v.projects[0].takes),['second']);
  assert.equal(v.tracks[0].importLink.status,'dismissed');
  assert.equal(v.commits,2);
});

test('manual review is explicit, revalidates the selection and protects master approvals on cancel',()=>{
  const v = browser([project(),project('two')]);
  v.persistImportedTracks(v.tracks);
  assert.equal(v.commits,0);
  assert.match(v.recordingLinkHTML(v.tracks[0]),/Choose a match/);
  const choice = v.importLinkChoices(song,v.projects,[draft])[1];
  v.resolveRecordingLink('take',choice);
  assert.equal(v.projects[1].takes[0],'take');
  assert.equal(v.tracks[0].importLink.manual,true);
  v.projects[1].master = 'take';
  v.projects[1].checks = {art:true};
  v.confirm = ()=>false;
  v.resolveRecordingLink('take',null);
  assert.equal(v.projects[1].checks.art,true);
  assert.equal(v.tracks[0].importLink.status,'linked');
});

test('unavailable storage cannot create a dangling project take or discard the recording',()=>{
  const v = browser();
  v.persistTracks = ()=>{throw Error('quota');};
  assert.throws(()=>v.persistImportedTracks(v.tracks),/quota/);
  assert.equal(v.tracks[0].importLink,undefined);
  assert.equal(v.commits,0);
  v.persistTracks = ()=>{};
  v.commitProjects = ()=>false;
  v.persistImportedTracks(v.tracks);
  assert.equal(v.tracks[0].importLink.status,'review');
  assert.equal(v.projects[0].takes.length,0);
});

test('demo, public, booting and signed-out sessions cannot create private associations',()=>{
  for(const patch of [{_coverDemoActive:true},{_routeState:{mode:'track'}},{svBootPending:true},{fbOwnerUser:null}]) {
    const v = Object.assign(browser(),patch);
    assert.equal(v.importLinkPreview(song),'');
    v.persistImportedTracks(v.tracks);
    assert.equal(v.commits,0);
    assert.equal(v.tracks[0].importLink,undefined);
  }
});

test('watcher transaction retries use fresh project state and never mutate the upload',async()=>{
  const p = project();
  const ref = {parent:{doc:id=>id}}, vault = {doc:id=>id};
  const attempts = [];
  function run(callback) {
    const writes = [];
    attempts.push(writes);
    return callback({
      getAll:async()=>[[p],{songLab:{drafts:[draft]}}].map(value=>({exists:true,data:()=>({value:JSON.stringify(value)})})),
      set:(key,data)=>writes.push([key,JSON.parse(data.value)]),
      create:(key,data)=>writes.push([key,data])
    });
  }
  const db = {runTransaction:async cb=>{await run(cb);p.published=10;return run(cb);}};
  const result = await saveWatcherRecording(db,vault,ref,song);
  assert.deepEqual(attempts[0][0][1][0].takes,['take']);
  assert.equal(attempts[0][1][1].importLink.projectId,'one');
  assert.equal(attempts[1].length,1);
  assert.equal(result.importLink.projectId,'');
  assert.equal(song.importLink,undefined);
});

test('watcher recordings awaiting file tags get just one chance when lyrics arrive',async()=>{
  const v = browser();
  let saved;
  const ref = {create:async t=>{saved=t;}};
  await saveWatcherRecording({},null,ref,{...song,lyrics:''});
  assert.equal(saved.importLink.status,'waiting');
  saved.lyrics=words;
  v.tracks=[saved];
  v.persistImportedTracks(v.tracks);
  v.persistImportedTracks(v.tracks);
  assert.equal(v.commits,1);
  assert.equal(saved.importLink.projectId,'one');
});

test('manual membership edits clear stale project references and preserve independent draft links',()=>{
  const v = browser();
  v.deletedTracks = [];
  v.persistImportedTracks(v.tracks);
  const p = v.projects[0];
  v.reconcileImportMembership(p,null);
  assert.equal(v.tracks[0].importLink.projectId,'');
  assert.equal(v.tracks[0].importLink.labId,draft.id);
  v.tracks[0].importLink = {status:'review'};
  v.reconcileImportMembership(null,p);
  assert.equal(v.tracks[0].importLink.status,'dismissed');
});

test('public track and playlist snapshots omit all private import references',()=>{
  const v = browser();
  v.persistImportedTracks(v.tracks);
  v.onPlayerEvent = ()=>{};
  v._audio = {addEventListener(){}};
  v.getRealPeaksForTrack = ()=>[];
  v.getLyricSync = ()=>null;
  v.publicTranslationOf = ()=>null;
  v.getPlaylistTracks = ()=>v.tracks;
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/features/share.js'),'utf8'),v);
  assert.ok(v.tracks[0].importLink);
  assert.equal(v.makeTrackSnapshot(v.tracks[0],true).importLink,undefined);
  assert.equal(v.makePlaylistSnapshot({id:'playlist'}).tracks[0].importLink,undefined);
});
