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
  const store=new Map();
  const v={window:null,document:{getElementById:id=>nodes[id]},nodes,
    localStorage:{setItem:(k,x)=>store.set(k,x),getItem:k=>store.get(k)},store,
    tracks:[{...song}],playlists:[],deletedTracks:[],deletedPlaylists:[],projectList:()=>[{id:'project'}],
    BACKUP_FORMAT,validateBackup,readVaultZipMetadata,validSongProjects:()=>true,stripVaultSecrets,appSettings:{artistName:'Example',aiWorker:{token:'SECRET'}},
    vaultAudioArchive,vaultAudioFiles,healthReport,cloudAudioUsage,trackHasArt:()=>true,
    _routeState:{mode:'app'},_coverDemoActive:false,fbOwnerUser:{uid:'owner'},navigator:{onLine:true},
    _aiConfig:null,getPendingWriteKeys:()=>[],summarizeCosts,costInt:n=>String(n),fmtUsd,
    esc,attr,formatFileSize,backupStamp,AbortController,fetch:async()=>audio(),audioResponseStatus,
    setTimeout,clearTimeout,downloads:[],messages:[],showToast:msg=>v.messages.push(msg)};
  v.window=v;
  vm.createContext(v);
  for(const file of ['backup','maintenance']) vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/features',file+'.js'),'utf8'),v);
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
  assert.match(prompt,/original audio links/);
  assert.equal(applied.length,0);
  v.confirm=()=>true;
  await v.restoreVault([zip]);
  await v.restoreVault([new Blob([JSON.stringify(snapshot)])]);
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
