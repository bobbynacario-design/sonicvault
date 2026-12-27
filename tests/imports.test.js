const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
require('./helpers/data-scripts').loadDataScripts();

function draft(id, size=100) {
  return {id,title:id,lyrics:'original lyrics',file:{name:id+'.mp3',size,type:'audio/mpeg',lastModified:1},
    objectURL:'blob:'+id,status:'pending',progress:0,error:''};
}

function studio(...items) {
  const events={}, els={}, calls=[], saved=[], released=[], messages=[];
  const v={events,els,calls,saved,released,messages,tracks:[],navigator:{onLine:true},
    document:{getElementById:id=>els[id]||null},addEventListener:(name,fn)=>events[name]=fn,
    fbOwnerUser:{uid:'fixture'},_routeState:{mode:'app'},_coverDemoActive:false,
    projectList:()=>[],songLabDrafts:()=>[],planImportLink,importLinkChoices,
    importSummary,importBlocker,importFailure,hasLyrics,formatFileSize,esc,attr,findVaultCopy,
    URL:class extends URL { static revokeObjectURL(x){ released.push(x); } },
    AbortController,FormData:class {append(){}},refreshAll(){},showToast:s=>messages.push(s),
    getVaultTrack:id=>v.tracks.find(t=>t.id===id),persistTracks(){},hasPendingTrackWrite:()=>false};
  v.window=v;
  vm.createContext(v);
  for(const file of ['import-links','imports','upload']) vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/features/'+file+'.js'),'utf8'),v);
  v._pendingUploads=items;
  v.realAdd=v.addTracksToVault;
  v.realTrack=v.trackFromUploadDraft;
  v.trackFromUploadDraft=(item,url)=>({title:item.title,lyrics:item.lyrics,audioURL:url,id:'t-1',plays:0,shared:false});
  v.addTracksToVault=list=>{v.tracks.push(...list);saved.push(...list);};
  v.send=async file=>'https://example.test/'+file.name;
  v.realUpload=v.uploadToCloudinary;
  v.uploadToCloudinary=async(file,progress,signal)=>{calls.push(file.name);return v.send(file,progress,signal);};
  return v;
}

test('progress is weighted by bytes and waits for host and vault confirmation',()=>{
  const a=draft('a',900),b=draft('b',100);
  a.status='uploading';a.progress=50;
  assert.equal(importSummary([a,b],[]).percent,45);
  a.progress=100;
  assert.equal(importSummary([a],[{size:100}]).percent,99);
  assert.equal(importSummary([b],[{size:900}]).percent,90);
  assert.equal(importSummary([],[{size:1000}]).percent,100);
  assert.equal(importSummary([],[]).percent,0);
});

test('missing titles, lyrics and unfinished metadata do not block other ready drafts',async()=>{
  const a=draft('a'),b=draft('b'),c=draft('c'),d=draft('d');
  a.lyrics='  '; b.title=' '; c.aiStatus='generating';
  const v=studio(a,b,c,d);
  assert.equal(importSummary(v._pendingUploads,[]).blocked,3);
  await v.saveAllUploads();
  assert.deepEqual(v.calls,['d.mp3']);
  assert.equal(v._pendingUploads.length,3);
  await v.saveAllUploads();
  assert.equal(v._uploadFocusId,'a');
  assert.match(v.messages.at(-1),/lyrics/);
  assert.deepEqual(v.released,['blob:d']);
});

test('per-file and batch retry keep edits, skip successes and leave unrelated pending files alone',async()=>{
  const a=draft('a'),b=draft('b'),c=draft('c');
  const v=studio(a,b,c);
  const send=v.send;
  v.send=async file=>{
    if(file===c.file) assert.equal(v.tracks.length,1);
    if(file!==b.file) throw Error('Temporary problem');
    return send(file);
  };
  await v.saveAllUploads();
  assert.equal(v._isSavingUploads,false);
  assert.equal(a.status,'error');
  assert.equal(a.error,'Temporary problem');
  assert.deepEqual(v.released,['blob:b']);
  v._pendingUploads.push(draft('d'));
  v.updateUploadDraftField('a','lyrics','revised');
  v.send=send;
  await v.retryUploads('a');
  assert.equal(v.tracks[1].lyrics,'revised');
  assert.equal(c.status,'error');
  await v.retryUploads();
  assert.deepEqual(v.calls,['a.mp3','b.mp3','c.mp3','a.mp3','c.mp3']);
  assert.equal(new Set(v.tracks.map(t=>t.id)).size,3);
  assert.equal(v._pendingUploads[0].id,'d');
  assert.equal(v._importSaved.length,3);
  assert.ok(v._importSaved.every(row=>!row.file && !row.objectURL));
});

test('a confirmed audio URL survives a vault failure and retry never uploads the same file twice',async()=>{
  for(const inserted of [false,true]){
    const a=draft('a'),v=studio(a);
    const add=v.addTracksToVault;
    v.addTracksToVault=list=>{if(inserted) add(list);throw Error('storage');};
    await v.saveAllUploads();
    assert.equal(a.status,'error');
    assert.match(a.error,/Audio uploaded/);
    assert.equal(v.released.length,0);
    v.addTracksToVault=add;
    await v.retryUploads();
    assert.deepEqual(v.calls,['a.mp3']);
    assert.equal(v.tracks.length,1);
    assert.equal(v.tracks[0].audioURL,'https://example.test/a.mp3');
    assert.equal(v._pendingUploads.length,0);
  }
});

function hold(v) {
  let started;
  const ready=new Promise(resolve=>started=resolve);
  v.send=(file,progress,signal)=>new Promise((resolve,reject)=>{
    progress(25);
    signal.addEventListener('abort',()=>reject(Error('stop')));
    started();
  });
  return ready;
}

test('stop aborts the active request, retains the draft and prevents overlapping saves',async()=>{
  const a=draft('a'),b=draft('b'),v=studio(a,b);
  const ready=hold(v);
  const run=v.saveAllUploads();
  await ready;
  assert.equal(a.progress,25);
  await v.saveAllUploads();
  await v.retryUploads();
  v.removePendingUpload('a');
  v.cancelUpload();
  v.stopImports(false);
  await run;
  assert.deepEqual(v.calls,['a.mp3']);
  assert.equal(v._pendingUploads.length,2);
  assert.equal(a.status,'pending');
  assert.equal(v._importJob,null);
  assert.equal(v._isSavingUploads,false);
  assert.equal(v.released.length,0);
});

test('offline interruption preserves previous successes and reconnect waits for an explicit retry',async()=>{
  const a=draft('a'),b=draft('b'),v=studio(a,b);
  const send=v.send;
  const ready=hold(v),wait=v.send;
  v.send=(file,...rest)=>file===a.file?send(file):wait(file,...rest);
  const run=v.saveAllUploads();
  await ready;
  assert.equal(v.tracks.length,1);
  v.navigator.onLine=false;
  v.events.offline();
  await run;
  await v.saveAllUploads();
  v.navigator.onLine=true;
  v.events.online();
  assert.equal(v.calls.length,2);
  v.send=send;
  await v.saveAllUploads();
  assert.deepEqual(v.calls,['a.mp3','b.mp3','b.mp3']);
  assert.equal(v._importSaved.length,2);
});

test('sign-out aborts work and releases all file references and session results', async()=>{
  const v=studio(draft('a'),draft('b'));
  const ready=hold(v),run=v.saveAllUploads();
  await ready;
  v.resetImportSession();
  v.fbOwnerUser=null;
  await run;
  assert.equal(v._pendingUploads.length,0);
  assert.equal(v._importSaved.length,0);
  assert.deepEqual(v.released,['blob:a','blob:b']);
  assert.equal(v.tracks.length,0);
});

test('visitor, demo, booting and signed-out sessions never send a file',async()=>{
  for(const props of [{fbOwnerUser:null},{_routeState:{mode:'track'}},{svBootPending:true},{_coverDemoActive:true}]){
    const v=Object.assign(studio(draft('a')),props);
    await v.saveAllUploads();
    assert.equal(v.calls.length,0);
  }
});

test('Cloudinary rejects malformed, missing and insecure success links and reports actionable HTTP errors',async()=>{
  for (const [status,body,expected] of [
    [200,'{',/valid audio link/],[200,'{}',/valid audio link/],[200,'{"secure_url":"http://invalid"}',/valid audio link/],
    [401,'',/denied/],[413,'',/too large/],[415,'',/rejected/],[429,'',/limit/],[503,'',/unavailable/]
  ]) {
    const v=studio();
    v.XMLHttpRequest=class extends EventTarget {
      upload=new EventTarget();
      open(){}
      send(){this.status=status;this.responseText=body;this.dispatchEvent(new Event('load'));}
    };
    await assert.rejects(v.realUpload({}),expected);
  }
});

test('transport handles timeouts, network errors, cancellation and late progress without leaking callbacks',async()=>{
  const v=studio();
  let req;
  v.XMLHttpRequest=class extends EventTarget {
    upload=new EventTarget();
    open(){}
    send(){req=this;}
    abort(){this.aborted=true;this.dispatchEvent(new Event('abort'));}
  };
  for (const kind of ['error','timeout']){
    const pending=v.realUpload({});
    assert.ok(req.timeout>0);
    req.dispatchEvent(new Event(kind));
    await assert.rejects(pending,kind==='error'?/Network/:/timed out/);
  }
  const controller=new AbortController(),ticks=[];
  const pending=v.realUpload({},n=>ticks.push(n),controller.signal);
  const progress=()=>req.upload.dispatchEvent(Object.assign(new Event('progress'),{lengthComputable:true,loaded:30,total:60}));
  progress();
  controller.abort();
  progress();
  await assert.rejects(pending,/stopped/);
  assert.equal(req.aborted,true);
  assert.deepEqual(ticks,[50]);
  const normal=v.realUpload({});
  req.status=200;
  req.responseText=JSON.stringify({secure_url:'https://res.cloudinary.com/test.mp3'});
  req.dispatchEvent(new Event('load'));
  assert.equal(await normal,'https://res.cloudinary.com/test.mp3');
});

test('selection reports duplicate, invalid, empty, oversized and existing files with escaped names',()=>{
  const v=studio(draft('a'));
  v.tracks.push({fileName:'b.mp3',fileSize:100,title:'B'});
  v.els['import-results']={};
  v.handleFileUpload([draft('a').file,draft('b').file,draft('empty',0).file,
    draft('huge',101*1024*1024).file,{name:'<bad>',size:1,type:'text/plain'}]);
  assert.equal(v._importSkipped.length,5);
  assert.match(v.els['import-results'].innerHTML,/&lt;bad&gt;/);
  assert.match(v.els['import-results'].innerHTML,/Already in vault/);
  assert.equal(v._pendingUploads.length,1);
  v.dismissImportResults();
  assert.equal(v._importSkipped.length,0);
  assert.equal(v._pendingUploads.length,1);
});

test('saved files awaiting sync are separate from transfer failures and do not upload again',async()=>{
  const v=studio(draft('a'));
  await v.saveAllUploads();
  const span={};
  v.els['import-sync']={querySelector:()=>span};
  v.hasPendingTrackWrite=id=>id===v.tracks[0].id;
  v.renderImportSync();
  assert.equal(v.els['import-sync'].hidden,false);
  assert.match(span.textContent,/1 saved locally/);
  await v.retryUploads();
  assert.equal(v.calls.length,1);
  v.hasPendingTrackWrite=()=>false;
  v.renderImportSync();
  assert.equal(v.els['import-sync'].hidden,true);
});

test('leaving the page warns only while drafts are held in the tab',async()=>{
  const v=studio(draft('a'));
  let warnings=0;
  const event={preventDefault(){warnings++;}};
  v.events.beforeunload(event);
  await v.saveAllUploads();
  v.events.beforeunload(event);
  assert.equal(warnings,1);
});

test('editing a text field does not replace its queue row or consume the next click',()=>{
  const a=draft('a'),v=studio(a);
  const editor={},row={};
  function element(map){return {querySelector:key=>map[key] ||= {}};}
  v.els['import-row-a']=element(row);
  v.els['upload-item-editor']=element(editor);
  v.renderUploadQueue=()=>assert.fail('row rebuilt');
  v.renderUploadEditor=()=>assert.fail('editor rebuilt');
  v.updateUploadDraftField('a','title','Edited',true);
  assert.equal(row['.upload-queue-title-input'].value,'Edited');
  assert.equal(editor['.section-title'].textContent,'Edited');
  v.updateUploadDraftField('a','lyrics','',true);
  assert.equal(row['.upload-queue-alert'].hidden,false);
  assert.equal(editor['.lyrics-status'].hidden,false);
  assert.equal(editor['.upload-queue-status'].textContent,'Add lyrics');
  v.updateUploadDraftField('a','lyrics','New text',true);
  assert.equal(row['.upload-queue-alert'].hidden,true);
  assert.equal(editor['.upload-queue-status'].textContent,'Ready to save');
  assert.equal(a.lyrics,'New text');
});

test('batch progress caps at 99 until the server replies, shows eligible retry count and hides on dismissal',()=>{
  const a=draft('a'),v=studio(a);
  for (const id of ['upload-progress','upload-progress-copy','upload-progress-bar','upload-progress-meter','upload-progress-pct',
    'upload-progress-size','upload-progress-stats','import-retry','import-stop','import-view','import-dismiss','import-session-note']){
    v.els[id]={style:{},setAttribute(k,x){this[k]=x;}};
  }
  a.status='uploading';
  a.progress=100;
  v._isSavingUploads=true;
  v.renderUploadProgress();
  assert.equal(v.els['upload-progress-meter']['aria-valuenow'],99);
  assert.match(v.els['upload-progress-copy'].textContent,/confirmation/);
  assert.equal(v.els['import-stop'].hidden,false);
  a.status='error';
  v._isSavingUploads=false;
  v.renderUploadProgress();
  assert.equal(v.els['import-retry'].disabled,false);
  assert.equal(v.els['import-retry'].textContent,'Retry failed (1)');
  v.navigator.onLine=false;
  v.renderUploadProgress();
  assert.equal(v.els['import-retry'].disabled,true);
  v._pendingUploads=[];
  v._importSaved=[{size:100}];
  v.renderUploadProgress();
  assert.equal(v.els['upload-progress-pct'].textContent,'100%');
  v.dismissImportResults();
  v.renderUploadProgress();
  assert.equal(v.els['upload-progress'].style.display,'none');
});

test('newly queued files wait for the next save and are not processed by a retry',async()=>{
  const a=draft('a'),b=draft('b'),v=studio(a);
  a.status='error';
  v._uploadFocusId=a.id;
  const send=v.send;
  v.send=async file=>{v._pendingUploads.push(b);return send(file);};
  await v.retryUploads();
  assert.deepEqual(v.calls,['a.mp3']);
  assert.equal(v._pendingUploads[0],b);
  assert.equal(v._uploadFocusId,b.id);
});

test('late transfer completion after owner change cannot add tracks to another vault',async()=>{
  const v=studio(draft('a'));
  v.send=async()=>{v.fbOwnerUser={uid:'other'};return 'https://example.test/a';};
  await v.saveAllUploads();
  assert.equal(v.tracks.length,0);
  assert.equal(v._importSaved.length,0);
});

test('upload preview, failed vault save and retry use the same recording and link exactly once',async()=>{
  const item=draft('audio');
  item.lyrics=Array.from({length:8},(_,i)=>'Original fixture line number '+i).join('\n');
  const p=newSongProject('p','Project <one>','',1);
  projectDraft(p,item,2);
  const v=studio(item);
  const projects=[p];
  let commits=0,writes=0;
  Object.assign(v,{getCoverStyle,getTrackLyrics,isMeasuredLoudness,sanitizeMetadataArray,importLinkDescription,
    getWaveformCache:()=>({}),saveWaveformCache(){},projectList:()=>projects,
    addTracksToVault:v.realAdd,trackFromUploadDraft:v.realTrack,
    commitProjects(next){projects[0]=next[0];commits++;return true;},
    persistTracks(){if(++writes===1)throw Error('storage');},
    projectButton:label=>label});
  v.els['import-results']={innerHTML:''};
  assert.match(v.importLinkHintHTML(item),/Project &lt;one&gt; · Draft 1/);
  await v.saveAllUploads();
  assert.equal(item.status,'error');
  assert.equal(commits,0);
  await v.retryUploads();
  assert.equal(commits,1);
  assert.equal(v.tracks.length,1);
  assert.equal(v.calls.length,1);
  assert.deepEqual(projects[0].takes,[v.tracks[0].id]);
  assert.equal(v.tracks[0].importLink.revision,1);
  assert.match(v.els['import-results'].innerHTML,/Auto-linked to Project &lt;one&gt; · Draft 1/);
});
