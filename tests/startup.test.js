'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const html = read('index.html');
const scripts = source => Array.from(source.matchAll(/<script\b[^>]*src="(js\/[^"]+)"/g), m=>m[1]);
const eager = scripts(html.replace(/<template\b.*?<\/template>/gs, ''));
const templates = [...html.matchAll(/<template data-tool="([^"]+)">(.*?)<\/template>/gs)];

test('startup stays below 1 MB of local scripts with specialist dialogs inert',()=>{
  const bytes=eager.reduce((n,src)=>n+Buffer.byteLength(read(src.split('?')[0])),0);
  assert.ok(bytes < 1000000, bytes + ' bytes at startup');
  assert.ok(eager.length < 100);
  const deferred = templates.flatMap(m=>scripts(m[2]));
  assert.equal(deferred.length,9);
  for (const src of deferred) assert.ok(!eager.includes(src));
});

test('install caches the exact build URLs including never-opened tools and CSS',async()=>{
  const listeners={};
  let installed, pending;
  const app = vm.createContext({
    self:{addEventListener:(name,fn)=>{listeners[name]=fn;},skipWaiting(){}},
    caches:{open:async()=>({addAll:async assets=>{installed=new Set(assets);}})}
  });
  vm.runInContext(read('sw.js'),app);
  listeners.install({waitUntil:promise=>{pending=promise;}});
  await pending;
  for(const url of [...scripts(html),html.match(/href="(styles\/app.css\?v=[^"]+)"/)[1]]) {
    assert.ok(installed.has('./'+url),url);
  }
});

function page() {
  const tags=[], messages=[];
  const app=vm.createContext({
    URL, setTimeout, clearTimeout, _activeView:'library', _currentTrack:{id:'a'},
    location:{pathname:'/sonicvault/track/a'}, _coverDemoActive:false, fbOwnerUser:{uid:'a'},
    document:{
      currentScript:{src:'https://test.local/sonicvault/js/features/tools.js?v=build'},
      querySelectorAll:selector=>templates.filter(m=>selector==='template[data-tool="'+m[1]+'"]').map(m=>({
        content:{querySelectorAll:()=>scripts(m[2]).map(src=>({getAttribute:()=>src}))}
      })),
      createElement:()=>({remove(){}}),head:{appendChild:tag=>tags.push(tag)},addEventListener(){}
    },
    showToast:message=>messages.push(message)
  });
  app.window=app;
  vm.runInContext(read('js/features/tools.js'),app);
  function finish(tag) {
    assert.equal(tag.async,false);
    const url = new URL(tag.src);
    assert.match(url.pathname,/^\/sonicvault\/js\//);
    vm.runInContext(read(url.pathname.slice('/sonicvault/'.length)),app);
    tag.onload();
  }
  return {app,tags,messages,finish};
}

test('first karaoke open resolves from the app root, concurrent opens share one load and subsequent opens reuse it',async()=>{
  const {app,tags,finish}=page();
  let opened=0;
  const first=app.openKaraoke(),second=app.openKaraoke();
  assert.equal(tags.length,5);
  tags.forEach(finish);
  assert.equal(typeof app.startKaraoke,'function');
  assert.equal(typeof app.singerClock,'function');
  assert.equal(typeof app.singRecording,'function');
  app.startKaraoke=()=>opened++;
  await Promise.all([first,second]);
  assert.equal(opened,1);
  await app.openKaraoke();
  assert.equal(tags.length,5);
  assert.equal(opened,2);
});

test('a failed request can retry and navigation or sign-out cancels a pending dialog',async()=>{
  const {app,tags,messages,finish}=page();
  const pending=app.openStoryClip('a');
  tags[0].onerror();
  await pending;
  assert.match(messages[0],/try again/);
  const retry=app.openStoryClip('a');
  finish(tags[1]);
  app._activeView='projects';
  await retry;
  const next=app.openReleaseCover('a');
  finish(tags[2]);
  app.fbOwnerUser=null;
  await next;
  assert.equal(typeof app.startStoryClip,'function');
  assert.equal(typeof app.startReleaseCover,'function');
});

test('comparison and restore preserve the clicked selection across async loading',async()=>{
  const {app,tags,finish}=page();
  const calls=[];
  const selection=[{id:'a'},{id:'b'}];
  const compare=app.openCompareTakes('b',selection,'project');
  finish(tags[0]);
  assert.equal(typeof app.startCompareTakes,'function');
  app.startCompareTakes=(...args)=>calls.push(args);
  await compare;
  const file=new Blob(['{}']);
  const restore=app.previewVaultFile(file);
  finish(tags[1]);
  assert.equal(typeof app.restoreVault,'function');
  app.restoreVault=files=>calls.push(files[0]);
  await restore;
  assert.deepEqual(calls,[['b',selection,'project'],file]);
});

test('boot and remote refresh each render the current route once without building hidden lists',()=>{
  const calls=[];
  const app=vm.createContext({
    location:{pathname:'/'}, navigator:{}, addEventListener(){}, setTimeout(){},
    parseRouteState:()=>({mode:'app'}),loadCachedArt:async()=>{},
    renderRouteAwareView:()=>calls.push('route'),
    updateNowPlaying:skip=>assert.equal(skip,true),
    hydrateAIConfigInputs:()=>calls.push('token field'),
    _publicRoutePayload:null
  });
  app.window=app;
  for(const key of ['pinHeadLinks','applyRedirectedShareRoute','observeChromeHeights','renderSyncBanner',
    'scheduleRetry','scheduleArtSweep','sweepWaveformBackfill','syncAIConfigWithVault','updateAuthButton',
    'scheduleAutoDescribe','scheduleOfflineTopUp','scheduleMeaningIndex','scheduleShareRefresh','scheduleSongCovers']) {
    app[key]=()=>{};
  }
  vm.runInContext(read('js/boot.js'),app);
  app.refreshAll();
  assert.deepEqual(calls,['token field','route','route']);
});
