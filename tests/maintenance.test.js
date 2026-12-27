const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
require('./helpers/data-scripts').loadDataScripts();

const url='https://res.cloudinary.com/demo/video/upload/sample.mp3';
const song={id:'a',title:'First',genre:'Pop',mood:'Warm',source:'Original',fileSize:5,audioURL:url,lyrics:'hello'};
const other={...song,id:'b',title:'Second',fileSize:10,audioURL:url+'?v=2',lyrics:''};
const audio=()=>new Response('music',{headers:{'Content-Type':'audio/mpeg'}});

test('health finds duplicate candidates without modifying the library and lists missing fields',()=>{
  const copy={...song,id:'b',mood:'  ',source:null};
  const report=healthReport([song,copy],t=>t===song,new Map());
  assert.equal(report.duplicates.length,1);
  assert.equal(report.artwork[0].track,copy);
  assert.equal(report.metadata[0].note,'Missing mood, source');
  assert.equal(report.unchecked,2);
  assert.equal(copy.source,null);
});

test('lyrics gaps exclude recordings identified as instrumental',()=>{
  const list=[other,{...other,id:'c',aiVocalStyle:'Instrumental'},{...other,id:'d',instrumental:true}];
  assert.deepEqual(healthReport(list,()=>true,new Map()).lyrics.map(r=>r.track.id),['b']);
});

test('reports no source, missing instrumental and network uncertainty separately, ignoring stale checks',()=>{
  const list=[{...song,instrumentalURL:'https://example.org/accompaniment'},other,{id:'x'}];
  const checks=new Map([[url,'ok'],[list[0].instrumentalURL,'HTTP 404'],[other.audioURL,'unknown']]);
  const result=healthReport(list,()=>true,checks);
  assert.equal(result.unavailable.length,2);
  assert.match(result.unavailable[0].note,/Instrumental.*404/);
  assert.equal(result.uncertain[0].track,other);
  assert.equal(result.unchecked,0);
  assert.equal(healthReport([{...other,audioURL:url+'changed'}],()=>true,checks).unchecked,1);
});

test('Cloudinary estimate counts distinct sources including the bin and flags unknown sizes',()=>{
  const list=[song,{...song,id:'d',fileSize:0,instrumentalURL:other.audioURL},
    {...other,id:'e',deletedAt:1,audioURL:url+'?deleted'},
    {audioURL:'https://res.cloudinary.com.example.org/file',fileSize:987}];
  assert.deepEqual(cloudAudioUsage(list),{files:3,bytes:15,unknown:1});
});

function browser() {
  const nodes={};
  for (const key of ['file','report','status','confirm','export','repair']) nodes['restore-'+key]={innerHTML:'',textContent:''};
  const store=new Map();
  const v={window:null,document:{getElementById:id=>nodes[id]},nodes,
    localStorage:{setItem:(k,x)=>store.set(k,x),getItem:k=>store.get(k)},store,
    tracks:[{...song}],playlists:[],deletedTracks:[],deletedPlaylists:[],projectList:()=>[{id:'project'}],
    Blob,File,backupPreview,sameBackupValue,openModal:id=>{v.open=id;},closeModal:()=>{v.open=null;},
    BACKUP_FORMAT,validateBackup,readVaultZipMetadata,validSongProjects:()=>true,stripVaultSecrets,appSettings:{artistName:'Example',aiWorker:{token:'SECRET'}},
    vaultAudioArchive,vaultAudioFiles,vaultCoverFiles,healthReport,
    songCoversWaiting:()=>v.waiting||[],syncSongCovers:async()=>{v.coverSyncs=(v.coverSyncs||0)+1;},getSongCoverIndex:()=>v.covers||{},
    ART_CACHE_NAME:'art',caches:{open:async()=>({match:async key=>v.kept&&v.kept[key]})},
    cloudAudioUsage,trackHasArt:()=>true,
    _routeState:{mode:'app'},_coverDemoActive:false,fbOwnerUser:{uid:'owner'},navigator:{onLine:true},
    _aiConfig:null,getPendingWriteKeys:()=>[],summarizeCosts,costInt:n=>String(n),fmtUsd,
    esc,attr,jsq:s=>"'"+s+"'",icon:()=>'',formatFileSize,backupStamp,AbortController,fetch:async()=>audio(),audioResponseStatus,
    setTimeout,clearTimeout,downloads:[],messages:[],showToast:msg=>v.messages.push(msg)};
  v.window=v;
  vm.createContext(v);
  for(const file of ['folds','backup','maintenance','restore-preview']) vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/features',file+'.js'),'utf8'),v);
  v.downloadBlob=(...args)=>v.downloads.push(args);
  return v;
}

test('audio checks request a small uncached range without credentials, distinguish host errors and reject empty files',async()=>{
  const v=browser();
  const signal=new AbortController().signal;
  for(const [response,expected] of [
    [audio(),'ok'],[new Response('m',{status:206,headers:{'Content-Type':'audio/mpeg'}}),'ok'],
    [new Response(null,{status:410}),'HTTP 410'],[new Response(null,{status:403}),'unknown'],
    [new Response(null,{status:503}),'unknown'],[new Response('login page'),'unexpected file type'],
    [new Response('',{headers:{'Content-Type':'audio/mp3'}}),'empty file']
  ]){
    let args;
    v.fetch=async(src,opt)=>{args=opt;return response;};
    assert.equal(await v.checkAudioSource(url,signal),expected);
    assert.equal(args.headers.Range,'bytes=0-63');
    assert.equal(args.cache,'no-store');
    assert.equal(args.credentials,'omit');
  }
  v.fetch=async()=>{throw Error('offline');};
  assert.equal(await v.checkAudioSource(url,signal),'unknown');
});

test('batch check deduplicates sources, limits concurrency and cancels without labelling interrupted songs broken',async()=>{
  const v=browser();
  v.tracks=[song,{...song,id:'copy'},other];
  let calls=0;
  v.fetch=async()=>{calls++;return audio();};
  await v.toggleAudioCheck();
  assert.equal(calls,2);
  assert.equal(v._healthChecks.size,2);
  v.tracks=Array.from({length:10},(_,i)=>({...song,id:String(i),audioURL:url+i}));
  calls=0;
  v.fetch=(src,{signal})=>new Promise((_,reject)=>{calls++;signal.addEventListener('abort',()=>reject(Error('cancelled')));});
  const running=v.toggleAudioCheck();
  assert.equal(calls,3);
  await v.toggleAudioCheck();
  await running;
  assert.equal(v._healthChecks.size,0);
  assert.equal(v._healthScan,null);
});

test('maintenance shows pending writes, AI costs, confirmed public links and failure states',async()=>{
  const v=browser();
  v.nodes['maintenance-status']={};
  v.getPendingWriteKeys=()=>['settings','track:a'];
  v._aiConfig={endpoint:'test'};
  v._costs={data:{today:'2026-12-21',rows:[{feature:'lyrics',day:'2026-12-21',model:'test',calls:7}]}};
  v.fbListShares=async()=>[{kind:'artist'},{kind:'playlist'},{kind:'track'}];
  await v.checkHealthShares();
  const html=()=>v.nodes['maintenance-status'].innerHTML;
  assert.match(html(),/2 pending/);
  assert.match(html(),/retrySyncNow/);
  assert.match(html(),/openSyncDetails/);
  assert.match(html(),/7 calls overall/);
  assert.match(html(),/3 live/);
  v.fbListShares=async()=>{throw Error('offline');};
  v._costs.error='unavailable';
  await v.checkHealthShares();
  assert.match(html(),/Could not verify/);
  assert.match(html(),/Usage unavailable/);
});

test('backup ZIP contains a restorable snapshot, recycled tracks, projects and separately indexed instrumentals',async()=>{
  const v=browser();
  v.tracks[0].instrumentalURL='https://example.com/music.wav';
  v.deletedTracks.push({...song,id:'deleted',deletedAt:123});
  v.playlists.push({id:'p',trackIds:['a']});
  const calls=[];
  v.fetch=async src=>{calls.push(src);return src===url?audio():new Response('stem',{headers:{'Content-Type':'audio/wav'}});};
  await v.exportAudioBackup();
  assert.deepEqual(calls,[url,v.tracks[0].instrumentalURL]);
  const [name,type,blob]=v.downloads[0];
  assert.match(name,/^sonicvault-audio-.*\.zip$/);
  assert.equal(type,'application/zip');
  const entries=await readZipEntries(blob);
  assert.deepEqual(entries.map(e=>e.name),['vault.json','001 - First.mp3','002 - First (instrumental).wav','audio-index.json']);
  const texts=await Promise.all(entries.map(async e=>(await e.read()).text()));
  const backup=JSON.parse(texts[0]);
  assert.equal(validateBackup(backup),'');
  assert.equal(backup.tracks[1].deletedAt,123);
  assert.equal(backup.playlists[0].id,'p');
  assert.equal(backup.projects[0].id,'project');
  assert.ok(!texts.join('').includes('SECRET'));
  assert.deepEqual(texts.slice(1,3),['music','stem']);
  const index=JSON.parse(texts[3]);
  assert.deepEqual(index[0].uses,[{id:'a',role:'recording'},{id:'deleted',role:'recording'}]);
  assert.equal(index[1].uses[0].role,'instrumental');
  assert.equal(index[1].path,'audio/'+entries[2].name);
  assert.ok(v.store.get('sv_export_owner_zip'));
});

test('backup handles inline recordings, Unicode and unsafe titles without arbitrary paths',async()=>{
  const item={id:'inline',title:'../Café',audioData:'data:audio/mpeg;base64,bXVzaWM='};
  const archive=await vaultAudioArchive({tracks:[item]},async f=>(await fetch(f.url)).blob());
  const files=await readZipEntries(archive);
  assert.equal(await (await files[1].read()).text(),'music');
  const index=JSON.parse(await (await files[2].read()).text());
  assert.equal(index[0].path.split('/').length,2);
  assert.match(index[0].path,/Café.mp3$/);
});

test('rejects unsupported, missing and oversized recordings without a partial archive',async()=>{
  const read=()=>assert.fail('should not download');
  for(const bad of [{},{audioURL:'javascript:foo'}, {...song,instrumentalURL:'file:///test',audioURL:''}]) {
    await assert.rejects(vaultAudioArchive({tracks:[bad]},read),/Missing recording/);
  }
  await assert.rejects(vaultAudioArchive({tracks:[{...song,fileSize:0xffffffff}]},read),/4 GB/);
  await assert.rejects(vaultAudioArchive({tracks:[]},read),/No recordings/);
});

test('failure on a later song preserves previous export dates, releases the lock and allows retry',async()=>{
  const v=browser();
  v.tracks.push(other);
  v.store.set('sv_export_owner_zip','2026-01-01');
  for (const r of [new Response('x',{status:206}),new Response('login'),new Response(null,{status:404}),
    new Response('cut',{headers:{'Content-Type':'audio/mpeg','Content-Length':'900'}}),new Response('',{headers:{'Content-Type':'audio/mpeg'}})]){
    v.fetch=async src=>src===url?audio():r;
    await v.exportAudioBackup();
    assert.equal(v.downloads.length,0);
    assert.match(v.messages.at(-1),/Second/);
    assert.equal(v.store.get('sv_export_owner_zip'),'2026-01-01');
    assert.equal(v._vaultZip,null);
  }
  v.fetch=async()=>audio();
  await v.exportAudioBackup();
  assert.equal(v.downloads.length,1);
});

test('cancelling a backup blocks simultaneous exports and leaves no success marker',async()=>{
  const v=browser();
  let start;
  const ready=new Promise(resolve=>start=resolve);
  v.fetch=(src,{signal})=>new Promise((_,reject)=>{start();signal.addEventListener('abort',()=>reject(Error('aborted')));});
  const pending=v.exportAudioBackup();
  await ready;
  const job=v._vaultZip;
  await v.exportAudioBackup();
  assert.equal(v._vaultZip,job);
  job.controller.abort();
  await pending;
  assert.equal(v.downloads.length,0);
  assert.equal(v.store.size,0);
  assert.match(v.messages.at(-1),/cancelled/);
});

test('private backup dates are scoped by owner and separate JSON from ZIP',async()=>{
  const v=browser();
  v.exportVault();
  assert.ok(v.store.get('sv_export_owner_json'));
  assert.equal(v.lastBackup('zip'),'None recorded');
  v.fbOwnerUser.uid='other';
  assert.equal(v.lastBackup('json'),'None recorded');
});

test('public, signed-out and demo sessions cannot start scans or full backups',async()=>{
  for(const patch of [{fbOwnerUser:null},{_routeState:{mode:'artist'}},{_coverDemoActive:true}]){
    const v=Object.assign(browser(),patch);
    let calls=0;
    v.fetch=v.fbListShares=async()=>{calls++;return audio();};
    await v.toggleAudioCheck();
    await v.exportAudioBackup();
    await v.checkHealthShares();
    assert.equal(calls,0);
    assert.equal(v.downloads.length,0);
  }
});

test('direct ZIP restore reads vault.json only, validates its CRC and rejects damage',async()=>{
  const snapshot={app:'sonicvault',tracks:[song],playlists:[],format:1};
  const zip=await vaultAudioArchive(snapshot,async()=>new Blob([new Uint8Array(1024*64)],{type:'audio/mpeg'}));
  const reads=[];
  const file={size:zip.size,slice:(...args)=>{const part=zip.slice(...args);reads.push(part.size);return part;}};
  assert.deepEqual(await readVaultZipMetadata(file),snapshot);
  assert.ok(reads.every(size=>size<1024));
  const bytes=new Uint8Array(await zip.arrayBuffer());
  bytes[65]^=1;
  await assert.rejects(readVaultZipMetadata(new Blob([bytes])));
  await assert.rejects(readVaultZipMetadata(zip.slice(0,-2)));
  const playlist=await playlistArchive([song],()=>new Blob(['audio']));
  await assert.rejects(readVaultZipMetadata(playlist));
});

test('ZIP and JSON restore require confirmation and warn about original links, invalid projects never apply',async()=>{
  const v=browser();
  const snapshot=v.buildVaultBackup();
  let prompt='', applied=[];
  v.confirm=msg=>{prompt=msg;return false;};
  v.applyBackup=data=>applied.push(data);
  const zip=await vaultAudioArchive(snapshot,async()=>new Blob(['audio']));
  await v.restoreVault([zip]);
  assert.equal(prompt,'');
  assert.equal(v.open,'modal-restore');
  assert.match(v.nodes['restore-report'].innerHTML,/audio file verified/);
  v.confirmRestorePreview();
  assert.match(prompt,/original audio links/);
  assert.equal(applied.length,0);
  v.confirm=()=>true;
  await v.restoreVault([zip]);
  v.confirmRestorePreview();
  await v.restoreVault([new Blob([JSON.stringify(snapshot)])]);
  v.confirmRestorePreview();
  assert.equal(applied.length,2);
  assert.equal(applied[0].tracks[0].id,'a');
  assert.equal(applied[1].tracks[0].id,'a');
  v.validSongProjects=()=>false;
  await v.restoreVault([zip]);
  await v.restoreVault([zip.slice(0,-20,'application/zip')]);
  assert.equal(applied.length,2);
});

test('account changes abort pending backup or restore with no cross-owner effects',async()=>{
  const v=browser();
  const snapshot=JSON.stringify(v.buildVaultBackup());
  v.confirm=()=>assert.fail('no restore prompt');
  await v.restoreVault([{text:async()=>{v.fbOwnerUser.uid='next';return snapshot;}}]);
  v.fetch=async()=>{v.fbOwnerUser.uid='another';return audio();};
  await v.exportAudioBackup();
  assert.equal(v.downloads.length,0);
  assert.equal(v.store.size,0);
});

test('health categories render escaped song names, edit actions, artwork tools and toggle closed',()=>{
  const v=browser();
  v.nodes['library-health']={};
  v.tracks[0].title='<other>';
  v.trackHasArt=()=>false;
  v.selectHealthCategory('artwork');
  assert.match(v.nodes['library-health'].innerHTML,/openReleaseCover/);
  assert.match(v.nodes['library-health'].innerHTML,/&lt;other&gt;/);
  assert.match(v.nodes['library-health'].innerHTML,/class="fold-sum">1 missing artwork/);
  v.tracks[0].genre='';
  v.selectHealthCategory('metadata');
  assert.match(v.nodes['library-health'].innerHTML,/openEditTrack/);
  assert.match(v.nodes['library-health'].innerHTML,/Missing genre/);
  v.selectHealthCategory('metadata');
  assert.doesNotMatch(v.nodes['library-health'].innerHTML,/openEditTrack/);
  v.fbOwnerUser=null;
  v.renderLibraryHealth();
  assert.equal(v.nodes['library-health'].hidden,true);
  assert.equal(v.nodes['library-health'].innerHTML,'');
});

test('restore rejects invalid or duplicate records before asking to replace the vault',async()=>{
  const v=browser();
  v.confirm=()=>assert.fail('invalid records should not reach the prompt');
  for(const patch of [{tracks:[null]},{tracks:[song,song]},{playlists:[{}]}]) {
    await v.restoreVault([new Blob([JSON.stringify({...v.buildVaultBackup(),...patch})])]);
    assert.match(v.messages.at(-1),/Invalid or duplicate/);
  }
});

test('ZIP export waits for the initial vault sync',async()=>{
  const v=browser();
  v.svBootPending=true;
  await v.exportAudioBackup();
  assert.equal(v.downloads.length,0);
  assert.match(v.messages.at(-1),/loading/);
});

test('full ZIP verification checks recordings in chunks, shared URLs and instrumentals',async()=>{
  const snapshot={app:'sonicvault',tracks:[song,{...song,id:'other',deletedAt:42,instrumentalURL:url+'?inst'}],playlists:[]};
  const large=new Blob([new Uint8Array(1024*1024+51), 'tail']);
  const zip=await vaultAudioArchive(snapshot,async()=>large);
  const steps=[];
  const original=Blob.prototype.arrayBuffer;
  const sizes=[];
  try {
    Blob.prototype.arrayBuffer=function(){sizes.push(this.size);return original.call(this);};
    assert.deepEqual(await readVaultZipMetadata(zip,{verifyAudio:true,progress:(i,total)=>steps.push([i,total])}),snapshot);
  } finally { Blob.prototype.arrayBuffer=original; }
  assert.ok(sizes.every(n=>n<=1024*1024));
  assert.deepEqual(steps,[[1,2],[2,2]]);
  const corrupt=new Uint8Array(await zip.arrayBuffer());
  corrupt[1024*1024+30]^=1;
  assert.deepEqual(await readVaultZipMetadata(new Blob([corrupt])),snapshot);
  await assert.rejects(readVaultZipMetadata(new Blob([corrupt]),{verifyAudio:true}),/Damaged audio/);
  const controller=new AbortController();
  await assert.rejects(readVaultZipMetadata(zip,{verifyAudio:true,signal:controller.signal,progress:()=>controller.abort()}),{name:'AbortError'});
});

test('ZIP verification rejects a mismatched index, unsafe path, and forged central directory',async()=>{
  const snapshot={app:'sonicvault',tracks:[song],playlists:[]};
  async function archive(path,patch) {
    const index=[{path,bytes:5,uses:[{id:song.id,role:'recording'}],...patch}];
    const entries=[['vault.json',JSON.stringify(snapshot)],[path,'music'],['audio-index.json',JSON.stringify(index)]];
    return storedArchive(3,async i=>({name:entries[i][0],blob:new Blob([entries[i][1]])}));
  }
  const valid=await archive('audio/song.wav',{});
  assert.deepEqual(await readVaultZipMetadata(valid,{verifyAudio:true}),snapshot);
  for(const bad of [await archive('audio/../song.wav',{}),await archive('audio/song.wav',{bytes:6}),
    await archive('audio/song.wav',{uses:[{id:'different',role:'recording'}]})]){
    await assert.rejects(readVaultZipMetadata(bad,{verifyAudio:true}));
  }
  const bytes=new Uint8Array(await valid.arrayBuffer());
  const start=new DataView(bytes.buffer).getUint32(bytes.length-6,true);
  bytes[start+56+42]^=1;
  await assert.rejects(readVaultZipMetadata(new Blob([bytes]),{verifyAudio:true}));
});

test('preview is read-only, escapes names, hides secrets, explains legacy backups, and clears on cancel',async()=>{
  const v=browser();
  v.tracks[0].title='<old>';
  const snapshot={tracks:[{id:'other',title:'<new>'}],playlists:[{id:'x',name:'<list>',trackIds:['gone']}],counts:{tracks:5}};
  const before=JSON.stringify(v.buildVaultBackup().tracks);
  v.confirm=()=>assert.fail('selecting a file must not request replacement');
  v.applyBackup=()=>assert.fail('selecting a file must not apply');
  await v.restoreVault([new Blob([JSON.stringify(snapshot)])]);
  const html=v.nodes['restore-report'].innerHTML;
  assert.match(html,/&lt;new&gt;/);
  assert.match(html,/&lt;old&gt;/);
  assert.match(html,/&lt;list&gt;/);
  assert.doesNotMatch(html,/SECRET|<new>|<old>|<list>/);
  assert.match(html,/summary counts differ/);
  assert.match(html,/no recording source/);
  assert.match(html,/Missing references/);
  assert.match(html,/Existing projects will be kept/);
  assert.match(html,/Current settings will be kept/);
  assert.match(html,/without going to the recycle bin/);
  assert.equal(JSON.stringify(v.tracks),before);
  assert.equal(v.store.size,0);
  assert.equal(v.downloads.length,0);
  v.exportVault();
  assert.equal(v.downloads.length,1);
  assert.equal(JSON.parse(v.downloads[0][2]).tracks[0].title,'<old>');
  v.cancelRestorePreview();
  assert.equal(v._restorePreview,null);
  assert.equal(v.nodes['restore-report'].innerHTML,'');
  assert.equal(v.open,null);
});

test('cloud loading, queue and device storage problems allow preview and prevent replacement',async()=>{
  const v=browser();
  let applied=0,confirmed=0;
  v.applyBackup=()=>applied++;
  v.confirm=()=>{confirmed++;return true;};
  await v.restoreVault([new Blob([JSON.stringify(v.buildVaultBackup())])]);
  for(const [key,value] of [['svBootPending',true],['_trackCacheReady',false],['_tracksFromServer',false],
    ['getPendingWriteKeys',()=>['projects']],['syncStorageProblem',()=>true]]){
    const original=v[key];
    v[key]=value;
    v.refreshRestoreActions();
    assert.equal(v.nodes['restore-confirm'].disabled,true);
    v.confirmRestorePreview();
    assert.equal(confirmed,0);
    assert.equal(applied,0);
    v[key]=original;
  }
  v.refreshRestoreActions();
  assert.equal(v.nodes['restore-confirm'].disabled,false);
  v.confirmRestorePreview();
  v.confirmRestorePreview();
  assert.equal(confirmed,1);
  assert.equal(applied,1);
});

test('a later edit refreshes the comparison and requires a new decision',async()=>{
  const v=browser();
  let prompts=0,applied=0;
  v.confirm=()=>{prompts++;return true;};
  v.applyBackup=()=>applied++;
  await v.restoreVault([new Blob([JSON.stringify(v.buildVaultBackup())])]);
  v.tracks.push(other);
  v.confirmRestorePreview();
  assert.equal(prompts,0);
  assert.match(v.nodes['restore-status'].textContent,/vault changed/);
  assert.match(v.nodes['restore-report'].innerHTML,/Second/);
  assert.equal(applied,0);
  v.confirmRestorePreview();
  assert.equal(applied,1);
});

test('stale file reads and dismissed previews cannot repopulate private content',async()=>{
  const v=browser();
  let finish;
  const first=v.restoreVault([{name:'first',text:()=>new Promise(resolve=>{finish=resolve;})}]);
  const snapshot=JSON.stringify(v.buildVaultBackup());
  await v.restoreVault([{name:'new',text:async()=>snapshot}]);
  finish('invalid');
  await first;
  assert.equal(v.nodes['restore-file'].textContent,'new');
  assert.equal(v.messages.length,0);
  const pending=v.restoreVault([{name:'cancelled',text:()=>new Promise(resolve=>{finish=resolve;})}]);
  const signal=v._restorePreview.controller.signal;
  v.cancelRestorePreview();
  finish(snapshot);
  await pending;
  assert.equal(signal.aborted,true);
  assert.equal(v.nodes['restore-report'].innerHTML,'');
  assert.equal(v._restorePreview,null);
});

test('switching accounts, demo and share routes invalidate an existing preview',async()=>{
  for(const patch of [{fbOwnerUser:{uid:'next'}},{_routeState:{mode:'artist'}},{_coverDemoActive:true},{fbOwnerUser:null}]){
    const v=browser();
    v.confirm=()=>assert.fail('wrong owner');
    await v.restoreVault([new Blob([JSON.stringify(v.buildVaultBackup())])]);
    Object.assign(v,patch);
    v.confirmRestorePreview();
    assert.equal(v._restorePreview,null);
    assert.equal(v.nodes['restore-file'].textContent,'');
    assert.equal(v.open,null);
  }
});

test('oversized projects, damaged recordings and unreadable files never expose a restore action',async()=>{
  const v=browser();
  const snapshot=v.buildVaultBackup();
  const zip=await vaultAudioArchive(snapshot,async()=>new Blob(['audio-marker']));
  const damaged=Buffer.from(await zip.arrayBuffer());
  damaged[damaged.indexOf('audio-marker')]^=1;
  v.confirm=()=>assert.fail('invalid backup');
  for (const file of [new Blob(['oops']),new Blob([damaged],{type:'application/zip'}),
    new Blob([JSON.stringify({...snapshot,projects:[{id:'p',lyrics:'a'.repeat(950001)}]})])]){
    await v.restoreVault([file]);
    assert.equal(v.nodes['restore-confirm'].hidden,true);
    assert.equal(v.nodes['restore-report'].innerHTML,'');
    v.confirmRestorePreview();
  }
  assert.match(v.messages[1],/Damaged audio/);
  assert.match(v.messages.at(-1),/storage limit/);
});

test('audio repair is opt-in, targets verified files once and stages every use before applying',async()=>{
  const v=browser();
  const snapshot=v.buildVaultBackup();
  snapshot.tracks=[
    {...song,instrumentalURL:other.audioURL},
    {...other,audioURL:url,deletedAt:1},
    {...other,id:'c',instrumentalURL:url},
    {...other,id:'d',audioURL:url+'-offline'},
    {...other,id:'e',audioURL:'https://example.org/skip.mp3'}
  ];
  const zip=await vaultAudioArchive(snapshot,async file=>new Blob([file.url],{type:'audio/mpeg'}));
  let applied,uploads=0,checks=0;
  v.applyBackup=data=>{applied=data;};
  v.checkAudioSource=async src=>{
    checks++;
    assert.ok(src.startsWith(url));
    return src===url?'HTTP 404':src===other.audioURL?'ok':'unknown';
  };
  v.uploadToCloudinary=async file=>{
    uploads++;
    assert.equal(await file.text(),url);
    assert.match(file.name,/\.mp3$/);
    return url+'-new';
  };
  await v.restoreVault([zip]);
  assert.equal(checks,0);
  assert.equal(v.nodes['restore-repair'].hidden,false);
  v.confirm=()=>false;
  await v.repairRestoreAudio();
  assert.equal(uploads,0);
  assert.equal(checks,3);
  v.confirm=()=>true;
  await v.repairRestoreAudio();
  assert.equal(uploads,1);
  assert.equal(applied,undefined);
  assert.equal(v.tracks[0].audioURL,url);
  assert.match(v.nodes['restore-report'].innerHTML,/1 repaired · 0 missing · 2 unverified/);
  v.confirmRestorePreview();
  assert.equal(applied.tracks[0].audioURL,url+'-new');
  assert.equal(applied.tracks[1].audioURL,url+'-new');
  assert.equal(applied.tracks[2].instrumentalURL,url+'-new');
  assert.equal(applied.tracks[0].instrumentalURL,other.audioURL);
  assert.equal(applied.tracks[3].audioURL,url+'-offline');
  assert.equal(applied.tracks[4].audioURL,'https://example.org/skip.mp3');
});

test('failed instrumental repair retries only the missing file and keeps the previous upload',async()=>{
  const v=browser();
  v.tracks[0].instrumentalURL=other.audioURL;
  const zip=await vaultAudioArchive(v.buildVaultBackup(),async f=>new Blob([f.url]));
  await v.restoreVault([zip]);
  v.confirm=()=>true;
  v.checkAudioSource=async()=> 'HTTP 410';
  const uploads=[];
  v.uploadToCloudinary=async file=>{
    uploads.push(await file.text());
    if (uploads.length===2) throw Error('network');
    return url+uploads.length;
  };
  await v.repairRestoreAudio();
  assert.match(v.nodes['restore-report'].innerHTML,/1 repaired · 1 missing/);
  await v.repairRestoreAudio();
  assert.deepEqual(uploads,[url,other.audioURL,other.audioURL]);
  assert.equal(v._restorePreview.data.tracks[0].audioURL,url+'1');
  assert.equal(v._restorePreview.data.tracks[0].instrumentalURL,url+'3');
});

test('repair blocks concurrent replacement and stops on close or owner change',async()=>{
  for (const close of [true,false]) {
    const v=browser();
    const zip=await vaultAudioArchive(v.buildVaultBackup(),async()=>new Blob(['audio']));
    await v.restoreVault([zip]);
    let finish;
    v.checkAudioSource=()=>new Promise(resolve=>{finish=resolve;});
    v.confirm=()=>assert.fail('no confirmation allowed');
    v.uploadToCloudinary=()=>assert.fail('no upload allowed');
    const repair=v.repairRestoreAudio();
    assert.equal(v.nodes['restore-confirm'].disabled,true);
    v.confirmRestorePreview();
    await v.repairRestoreAudio();
    if (close) v.cancelRestorePreview();
    else v.fbOwnerUser.uid='changed';
    finish('HTTP 404');
    await repair;
    assert.equal(v._restorePreview,null);
    assert.equal(v.nodes['restore-report'].innerHTML,'');
  }
});

test('closing during an upload aborts the request and ignores late success',async()=>{
  const v=browser();
  v.tracks.push({...other});
  const zip=await vaultAudioArchive(v.buildVaultBackup(),async()=>new Blob(['audio']));
  await v.restoreVault([zip]);
  const job=v._restorePreview;
  let resolveUpload, started, count=0;
  const start=new Promise(resolve=>{started=resolve;});
  v.confirm=()=>true;
  v.checkAudioSource=async()=> 'HTTP 404';
  v.uploadToCloudinary=(file,progress,signal)=>{
    count++;
    started(signal);
    return new Promise(resolve=>{resolveUpload=resolve;});
  };
  const repair=v.repairRestoreAudio();
  const signal=await start;
  v.cancelRestorePreview();
  assert.equal(signal.aborted,true);
  resolveUpload(url+'-late');
  await repair;
  assert.equal(count,1);
  assert.equal(job.data.tracks[0].audioURL,url);
  assert.equal(v._restorePreview,null);
  assert.equal(v.nodes['restore-report'].innerHTML,'');
});

// ── Covers in the audio ZIP ──
const coverURL='https://res.cloudinary.com/dtw4em0ob/image/upload/v1/sonicvault-bob/audio/cov.jpg';
const picture=(text='picture')=>new Response(text,{headers:{'Content-Type':'image/jpeg'}});
const covered=()=>[{...song,coverURL,coverAt:5},{...other,coverURL,coverAt:5},{...other,id:'c',title:'Plain',audioURL:url+'?v=3'}];

test('the audio ZIP holds each chosen cover once, at full size, and passes its own check on restore',async()=>{
  const v=browser();
  v.tracks=covered();
  const asked=[];
  v.fetch=async src=>{asked.push(src);return src===coverURL?picture():audio();};
  await v.exportAudioBackup();
  assert.equal(v.coverSyncs,undefined,'nothing waiting, nothing to send');
  assert.deepEqual(asked.filter(src=>src===coverURL),[coverURL],'the original address, not the small copy');
  const zip=v.downloads[0][2];
  const text=await zip.text();
  assert.match(text,/covers\/001 - First\.jpg/);
  assert.match(text,/"role": "cover"/);
  const seen=[];
  const data=await readVaultZipMetadata(zip,{verifyAudio:true,progress:(i,n)=>seen.push(i+'/'+n)});
  assert.equal(data.tracks[0].coverURL,coverURL);
  assert.deepEqual(seen,['1/4','2/4','3/4','4/4']);
  await v.restoreVault([new File([zip],'vault.zip')]);
  assert.match(v.nodes['restore-report'].innerHTML,/3 audio files and 1 cover verified/);
});

test('a damaged cover is caught, and a ZIP from before covers were bundled is still accepted',async()=>{
  const snapshot={app:'sonicvault',tracks:covered(),playlists:[]};
  const zip=await vaultAudioArchive(snapshot,async file=>(file.cover?picture('good cover'):audio()).blob());
  const bytes=new Uint8Array(await zip.arrayBuffer());
  const at=Buffer.from(bytes).indexOf('good cover');
  bytes[at]^=1;
  await assert.rejects(readVaultZipMetadata(new Blob([bytes]),{verifyAudio:true}),/Damaged cover in the ZIP/);
  const files=vaultAudioFiles(snapshot.tracks);
  const blobs=await Promise.all(files.map(()=>audio().blob()));
  const names=files.map((f,i)=>'audio/'+playlistZipName({title:f.title,audioURL:f.url,fileName:f.fileName},i,'audio/mpeg'));
  const json=d=>new Blob([JSON.stringify(d)]);
  const older=await storedArchive(files.length+2,async i=>i===0?{name:'vault.json',blob:json(snapshot)}
    :i>files.length?{name:'audio-index.json',blob:json(files.map((f,n)=>({path:names[n],bytes:blobs[n].size,uses:f.uses})))}
    :{name:names[i-1],blob:blobs[i-1]});
  assert.equal((await readVaultZipMetadata(older,{verifyAudio:true})).tracks.length,3);
  const v=browser();
  await v.restoreVault([new File([older],'vault.zip')]);
  assert.match(v.nodes['restore-report'].innerHTML,/3 audio files verified/,'no claim about covers it does not hold');
});

test('when the picture host fails, a backup uses the copy on this device, else says which cover is missing',async()=>{
  const v=browser();
  v.tracks=covered();
  v.fetch=async src=>src===coverURL?new Response('gone',{status:503}):audio();
  await v.exportAudioBackup();
  assert.equal(v.downloads.length,0);
  assert.match(v.messages.at(-1),/No ZIP created.*cover of “First”/);
  v.covers={a:{key:'k',src:coverURL}};
  v.kept={k:picture('kept copy')};
  await v.exportAudioBackup();
  assert.match(await v.downloads[0][2].text(),/kept copy/);
  v.covers={a:{key:'k',src:coverURL+'x'}};
  await v.exportAudioBackup();
  assert.equal(v.downloads.length,1,'a copy of some other cover is never used');
});

test('covers still waiting are sent before a backup, and cancelling does not wait for them',async()=>{
  const v=browser();
  v.waiting=[song];
  v.syncSongCovers=async()=>{v.waiting=[];v.tracks=covered();};
  v.fetch=async src=>src===coverURL?picture():audio();
  await v.exportAudioBackup();
  assert.match(await v.downloads[0][2].text(),/covers\/001/);
  assert.doesNotMatch(v.messages.at(-1),/online yet/);
  v.waiting=[song];
  v.syncSongCovers=()=>new Promise(()=>{});
  const pending=v.exportAudioBackup();
  v._vaultZip.controller.abort();
  await pending;
  assert.equal(v.downloads.length,1);
  assert.match(v.messages.at(-1),/cancelled/);
});

test('both backups say when a cover is not online yet',async()=>{
  const v=browser();
  v.exportVault();
  assert.match(v.messages.at(-1),/\)\.$/);
  v.waiting=[song];
  v.exportVault();
  assert.match(v.messages.at(-1),/One cover isn’t online yet, so it’s not in this backup/);
  v.waiting=[song,other];
  await v.exportAudioBackup();
  assert.match(v.messages.at(-1),/2 covers aren’t online yet/);
});

test('Backup shows linked cloud usage only to the owner and clears private totals on sign-out',()=>{
  const v=browser();
  v._activeView='backup';
  v.syncOwnerReady=()=>true;
  v.deletedTracks=[song,other];
  const root=v.nodes['cloud-storage']={};
  const summary=v.nodes['cloud-storage-summary']={};
  v.renderBackupPanel();
  assert.equal(root.hidden,false);
  assert.match(summary.textContent,/Active songs · 1 link .*Recycle bin only · 1 link/);
  for (const state of [{_coverDemoActive:true},{_coverDemoActive:false,fbOwnerUser:null}]) {
    Object.assign(v,state);
    summary.textContent='private';
    v.renderCloudStorage();
    assert.equal(root.hidden,true);
    assert.equal(summary.textContent,'');
  }
});
