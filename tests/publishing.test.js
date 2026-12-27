const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
require('./helpers/data-scripts').loadDataScripts();
const source = file => fs.readFileSync(path.join(__dirname,'../js',file),'utf8');
const inventory = [
  {kind:'track',id:'a',title:'First',prompt:'private'},
  {kind:'track',id:'b',title:'Second'},
  {kind:'playlist',id:'p',title:'List'},
  {kind:'artist',id:'band',title:'Artist'}
];
const profile = {kind:'artist',id:'band',name:'Our Band',bio:'Hello',songs:['a','b'],mixes:['p'],featured:'b'};

test('artist payload whitelists fields, normalizes the address and keeps references only',()=>{
  const input = {...profile,id:' BAND ',name:' Our Band ',songs:['a','a','b'],audioURL:'private',token:'secret',tracks:inventory};
  assert.deepEqual(artistProfile(input,inventory),profile);
});

test('empty pages, private, cross-kind and unselected featured songs are rejected',()=>{
  for (const patch of [{id:'a/b'},{id:'-band'},{name:' '},{bio:'x'.repeat(601)},{songs:[],mixes:[],featured:''},
    {songs:['private']},{mixes:['band']},{mixes:['a']},{songs:['a']}]) {
    assert.throws(()=>artistProfile({...profile,...patch},inventory));
  }
  const songs = Array.from({length:13},(_,i)=>String(i));
  assert.throws(()=>artistProfile({...profile,songs},songs.map(id=>({id,kind:'track'}))),/12 songs/);
  assert.equal(artistProfile({...profile,songs:[],featured:''},inventory).mixes[0],'p');
});

test('page resolution promotes the featured song, excludes revoked or mismatched links and never follows nested shares',async()=>{
  const calls=[];
  const resolve = async (kind,id)=>{
    calls.push(id);
    if (id==='gone') return null;
    if (id==='malformed') return {kind:'artist',id};
    return {kind,id,audioURL:'play',related:[{id:'other'}]};
  };
  const page = await resolveArtist({...profile,songs:['a','a','bad/id','gone','malformed','b']},resolve);
  assert.deepEqual(calls,['a','gone','malformed','b','p']);
  assert.deepEqual(page.tracks.map(t=>t.id),['b','a']);
  assert.deepEqual(page.playlists.map(p=>p.id),['p']);
  const empty=await resolveArtist(profile,async()=>null);
  assert.deepEqual(empty.tracks,[]);
  assert.deepEqual(empty.playlists,[]);
});

test('artist resolution never substitutes vault tracks or stale data for failed server reads',async()=>{
  await assert.rejects(resolveArtist(profile,async()=>{throw Error('offline');}),/offline/);
});

test('audience rankings separate weekly and lifetime counts, deduplicate songs and ignore unrelated activity',()=>{
  const stats={a:{plays:30,playsWeek:2,hearts:1},b:{plays:5,hearts:8,heartsWeek:1},hidden:{plays:900}};
  const songs=[inventory[0],inventory[1],inventory[0],{id:'new',title:'New'}];
  const weekly=audienceSummary(songs,stats,true,'plays');
  assert.deepEqual([weekly.plays,weekly.hearts,weekly.active,weekly.rows.length],[2,1,2,3]);
  assert.equal(weekly.rows[0].id,'a');
  const all=audienceSummary(songs,stats,false,'hearts');
  assert.deepEqual([all.plays,all.hearts,all.rows[0].id],[35,9,'b']);
  assert.equal(audienceSummary(songs,{a:{plays:-1,hearts:NaN}},false).active,0);
});

function database() {
  const app=source('app.js');
  const docs=new Map();
  const snapshot=(ref)=>({id:ref.split('/')[1],exists:()=>docs.has(ref),data:()=>docs.get(ref)});
  const v={window:{artistHandle,resolveArtist},PUBLIC_PLAYLISTS_PATH:'mixes',PUBLIC_TRACKS_PATH:'songs',db:{},
    doc:(db,path,id)=>path+'/'+id,collection:(db,path)=>path,getDocFromServer:async ref=>snapshot(ref),
    getDoc:async()=>assert.fail('must check server'),
    getDocsFromServer:async path=>Array.from(docs.keys()).filter(k=>k.startsWith(path+'/')).map(snapshot),
    runTransaction:async(db,fn)=>fn({get:async ref=>snapshot(ref),set:(ref,value)=>docs.set(ref,value)})};
  vm.runInNewContext(app.slice(app.indexOf('function getPublicPath'),app.indexOf('function setSyncStatus'))
    +app.slice(app.indexOf('function shareRef'),app.indexOf('async function fbLoadAll')),v);
  return {v,docs};
}

test('artist publishing prevents overwrites, stale edits, address collisions and resurrection after deletion',async()=>{
  const {v,docs}=database();
  const first=await v.fbSaveArtist(profile,null);
  await assert.rejects(v.fbSaveArtist(profile,null));
  const second=await v.fbSaveArtist({...profile,name:'Edited'},first);
  assert.ok(second>first);
  await assert.rejects(v.fbSaveArtist(profile,first));
  docs.delete('mixes/artist-band');
  await assert.rejects(v.fbSaveArtist(profile,second));
  docs.set('mixes/artist-band',{kind:'playlist'});
  await assert.rejects(v.fbSaveArtist(profile,null));
  assert.equal(await v.fbLoadPublicRoute('artist','band'),null);
});

test('server inventory finds orphan links and artist collections, then resolves only live public songs',async()=>{
  const {v,docs}=database();
  docs.set('songs/a',{id:'a',kind:'track',title:'First',audioURL:'play',lyrics:'secret'});
  docs.set('mixes/p',{id:'p',kind:'playlist',name:'List'});
  await v.fbSaveArtist(profile,null);
  const rows=await v.fbListShares();
  assert.deepEqual(Array.from(rows,r=>r.kind).sort(),['artist','playlist','track']);
  assert.ok(!JSON.stringify(rows).includes('secret'));
  assert.equal((await v.fbLoadPublicRoute('artist','band')).tracks.length,1);
  docs.delete('songs/a');
  assert.equal((await v.fbLoadPublicRoute('artist','band')).tracks.length,0);
});

function panel() {
  const elements = {};
  const document={getElementById(id){return elements[id] ||= {hidden:id==='artist-editor',innerHTML:'',setAttribute(){}};}};
  const v={document,console,esc,attr,artistProfile,audienceSummary,
    fbOwnerUser:{uid:'owner'},_coverDemoActive:false,_routeState:{mode:'app'},_followers:{count:3},
    _shareListens:{data:{a:{plays:9,playsWeek:2},b:{plays:12,hearts:2}}},_aiConfig:{endpoint:'test'},
    loadShareListens(){},buildShareURL:(kind,id)=>'https://example.test/'+kind+'/'+id,showToast(){},
    fbListShares:async()=>inventory.map(r=>r.kind==='artist'?{...r,profile:{...profile,songs:['a']}}:r),
    confirm:()=>true,revokeShare:async()=>true,tracks:[{id:'a',shared:true}],playlists:[{id:'p',shared:true}],
    getVaultTrack:id=>v.tracks.find(t=>t.id===id),persistTracks(){},persistPlaylists(){},renderPlaylists(){},
    renderShareListens(){ v.listenRenders=(v.listenRenders||0)+1; },renderTracks(){},renderShareNotify(){},openShareLinkModal:(...args)=>v.modal=args};
  v.window=v;
  vm.runInNewContext(source('features/publishing.js'),v);
  return {v,elements};
}

test('opening Publishing loads inventory once, keeps edits on sync and clears them on sign-out',async()=>{
  const {v,elements}=panel();
  let reads=0;
  v.foldHTML=(key,title,body)=>body;
  v.fbListShares=async()=>{ reads++; return inventory; };
  v.renderPublishingPage(true);
  await Promise.resolve();
  assert.equal(reads,1);
  assert.equal(elements['publishing-panel'].hidden,false);
  const editor=v.document.getElementById('artist-editor');
  editor.hidden=false;
  editor.innerHTML='draft';
  v.renderPublishingPage(false);
  assert.equal(reads,1);
  assert.equal(elements['artist-editor'].innerHTML,'draft');
  assert.match(elements['publishing-stats'].innerHTML,/share-listens/);
  v.fbOwnerUser=null;
  v.renderPublishingPage(false);
  assert.equal(elements['artist-editor'].innerHTML,'');
  assert.equal(elements['publishing-stats'].innerHTML,'');
  assert.equal(elements['publishing-panel'].hidden,true);
  assert.equal(elements['publishing-toggle'].hidden,true);
});

test('publishing is unavailable to visitors, demo sessions and public routes',async()=>{
  for (const patch of [{fbOwnerUser:null},{_coverDemoActive:true},{_routeState:{mode:'artist'}}]) {
    const {v}=panel();
    Object.assign(v,patch);
    await v.togglePublishing();
    assert.equal(v._publishing,null);
  }
});

test('failed inventory reads show retry and closing drops late results',async()=>{
  const {v,elements}=panel();
  v.fbListShares=async()=>{throw Error('offline');};
  await v.togglePublishing();
  assert.match(elements['publishing-links'].innerHTML,/Try again/);
  let resolve;
  v.fbListShares=()=>new Promise(done=>resolve=done);
  const pending=v.refreshPublishing();
  v.resetPublishing();
  resolve(inventory);
  await pending;
  assert.equal(elements['publishing-links'].innerHTML,'');
  assert.equal(v._publishing,null);
});

test('search, type filter and sharing preserve the live row identity without republishing',async()=>{
  const {v,elements}=panel();
  await v.togglePublishing();
  v._publishing.query='sEcOnD';
  v._publishing.filter='track';
  v.renderLinkRows();
  const html=elements['pub-rows'].innerHTML;
  assert.match(html,/Second/);
  assert.doesNotMatch(html,/First|Artist/);
  v.sharePublishingLink(1);
  assert.equal(v.modal[2],'https://example.test/track/b');
  v._publishing.filter='playlist';
  v.renderLinkRows();
  assert.match(elements['pub-rows'].innerHTML,/No matching/);
});

test('dashboard keeps all links and private flags on cancelled or failed revocation',async()=>{
  const {v}=panel();
  await v.togglePublishing();
  v.confirm=()=>false;
  await v.revokePublishingLink(0);
  v.confirm=()=>true;
  v.revokeShare=async()=>false;
  await v.revokePublishingLink(0);
  assert.equal(v._publishing.rows.length,4);
  assert.equal(v.tracks[0].shared,true);
  assert.equal(v._publishing.busy,false);
});

test('confirmed revocations clear only the chosen link, including orphans and artist pages',async()=>{
  const {v}=panel();
  await v.togglePublishing();
  await v.revokePublishingLink(3);
  assert.equal(v.tracks[0].shared,true);
  assert.equal(v.playlists[0].shared,true);
  await v.revokePublishingLink(2);
  assert.equal(v.playlists[0].shared,false);
  await v.revokePublishingLink(1);
  assert.equal(v.tracks[0].shared,true);
  await v.revokePublishingLink(0);
  assert.equal(v.tracks[0].shared,false);
  assert.equal(v._publishing.rows.length,0);
});

test('audience selection scopes tracks, switches periods and reports missing data explicitly',async()=>{
  const {v,elements}=panel();
  await v.togglePublishing();
  const box=elements['publishing-audience'];
  assert.match(box.innerHTML,/Second/);
  v._publishing.artist='band';
  v._publishing.week=false;
  v.renderPublishingAudience();
  assert.match(box.innerHTML,/9<\/strong>Plays/);
  assert.doesNotMatch(box.innerHTML,/Second/);
  v._shareListens.error='Unavailable <error>';
  v.renderPublishingAudience();
  assert.match(box.innerHTML,/Unavailable &lt;error&gt;/);
  assert.doesNotMatch(box.innerHTML,/pub-stats/);
  v._aiConfig=null;
  v._shareListens={};
  v.renderPublishingAudience();
  assert.match(box.innerHTML,/Connect the AI worker/);
});

test('public artist renders escaped bio, song queue, playlist links and an unavailable state',()=>{
  const {v,elements}=panel();
  Object.assign(v,{updatePageChrome(){},getCoverPalette:()=>({}),buildCoverArt:()=>'',publicPlayButton:()=>'',followButtonHTML:()=>'',publicOwnerAction:()=>'',_currentTrack:null,_publicRouteLoading:false,
    fbLoadPublicRoute(){},startPlayback:(...args)=>v.started=args,_routeState:{mode:'artist'}});
  const page={...profile,bio:'<script>',tracks:[inventory[1],inventory[0]],playlists:[{id:'p',name:'Mix'}]};
  v._publicRoutePayload=page;
  v.renderPublicArtistPage(page);
  const root=elements['public-page'];
  assert.match(root.innerHTML,/&lt;script&gt;/);
  assert.match(root.innerHTML,/Featured · Second/);
  assert.match(root.innerHTML,/Open playlist/);
  v.playArtistSong(0);
  assert.deepEqual(v.started,['b',['b','a'],'Our Band']);
  v.renderPublicArtistPage(null);
  assert.match(root.innerHTML,/unavailable/);
  assert.doesNotMatch(root.innerHTML,/Second/);
});

test('publishing a page waits for confirmation, handles failure and offers the updated URL only after success',async()=>{
  const {v,elements}=panel();
  await v.togglePublishing();
  const values={slug:'band',artist:'New name',bio:'Updated',songs:['a'],mixes:[],featured:'a'};
  const alert={};
  const form={querySelector:()=>alert};
  v.FormData=class {
    get(key){return values[key];}
    getAll(key){return values[key];}
  };
  v._publishing.editing={...profile,updated:100};
  elements['artist-editor'].hidden=false;
  v.fbSaveArtist=async()=>{throw Error('stale edit');};
  await v.saveArtistPage(form);
  assert.match(alert.textContent,/stale edit/);
  assert.equal(elements['artist-editor'].hidden,false);
  assert.equal(v.modal,undefined);
  let finish;
  v.fbSaveArtist=(p,previous)=>{
    assert.equal(previous,100);
    assert.equal(p.name,'New name');
    return new Promise(done=>finish=done);
  };
  const save=v.saveArtistPage(form);
  assert.equal(v.modal,undefined);
  finish(101);
  await save;
  assert.equal(elements['artist-editor'].hidden,true);
  assert.equal(v._publishing.rows.filter(r=>r.kind==='artist').length,1);
  assert.equal(v._publishing.rows[0].updated,101);
  assert.equal(v.modal[2],'https://example.test/artist/band');
});

test('GitHub Pages redirect, offline shell and Firebase agree on deep artist URLs',()=>{
  const location=new URL('https://example.test/sonicvault/artist/band');
  let redirected;
  location.replace=url=>{redirected=url;};
  const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
  vm.runInNewContext(read('404.html').split('<script>')[1].split('</script>')[0],{window:{location}});
  assert.equal(redirected,'https://example.test/sonicvault/?sv-route=%2Fartist%2Fband');
  const worker=read('sw.js');
  const ctx={Response,URLSearchParams,window:{location:new URL(redirected)}};
  vm.runInNewContext(worker.match(/function shareRouteRedirect[^]*?\n}/)[0],ctx);
  assert.equal(ctx.shareRouteRedirect(location).headers.get('location'),redirected);
  vm.runInNewContext(source('app.js').match(/function getInitialRouteState[^]*?\n}/)[0],ctx);
  assert.equal(ctx.getInitialRouteState().mode,'artist');
  assert.equal(ctx.getInitialRouteState().id,'band');
});
