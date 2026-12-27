'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {reviewStorage, deleteReviewed} = require('../cloud-storage');
const {loadDataScripts} = require('./helpers/data-scripts');
loadDataScripts();

const now = Date.parse('2026-12-26T12:00:00Z');
const day = 86400000;
const prefix = 'sonicvault-bob/audio/';
const host = 'https://res.cloudinary.com/dtw4em0ob/video/upload/br_64k/v123/';
const asset = (n, patch) => ({
  resource_type:'video', type:'upload', public_id:prefix + 'song-' + n,
  asset_id:String(n).padStart(32,'0'), format:'mp3', version:(now - 10*day)/1000,
  created_at:new Date(now - 10*day).toISOString(), bytes:100, ...patch
});
const url = n => host + asset(n).public_id + '.mp3?x=1';
function fixture() {
  const deleted = [];
  const file = asset(1);
  const rows = {'sonicvault-bob':{tracksMigrationV1:{complete:true}}};
  const db = {
    collection:name=>name,
    runTransaction:(fn, options)=>{
      assert.equal(options.readOnly,true);
      return fn({get:async name=>({docs:Object.entries(rows[name] || {}).map(([id,data])=>({id,data:()=>data}))})});
    }
  };
  const api = {
    resources:async()=>({resources:[file]}),
    resource_by_asset_id:async id=>{assert.equal(id,file.asset_id); return file;},
    delete_resources_by_asset_ids:async (ids, options)=>{
      deleted.push({ids,options});
      return {deleted:{[file.public_id]:'deleted'}};
    }
  };
  return {file,api,db,deleted,rows};
}

test('read-only, paged inventory retains active and recycled songs, takes, settings, rollback and public snapshots',async()=>{
  const {api,db,deleted,rows}=fixture();
  rows['sonicvault-bob-tracks']={a:{audioURL:url(1),instrumentalURL:url(2)},b:{deletedAt:1,takes:[{url:url(3)}],audioURL:url(4)}};
  rows['sonicvault-bob'].tracks={value:JSON.stringify([{audioURL:url(5)}])};
  rows['sonicvault-bob'].settings={value:JSON.stringify({nested:[encodeURIComponent(url(6))]})};
  rows['sonicvault-public-tracks']={share:{track:{audioURL:url(7)}}};
  rows['sonicvault-public-playlists']={list:{tracks:[{audioURL:url(8)}]},artist:{song:url(9)}};
  api.resources=async options=>{
    assert.equal(options.prefix,prefix);
    assert.equal(options.resource_type,'video');
    assert.equal(options.type,'upload');
    if (!options.next_cursor) return {resources:[1,2,3,4,5].map(n=>asset(n)),next_cursor:'next'};
    assert.equal(options.next_cursor,'next');
    return {resources:[6,7,8,9,10].map(n=>asset(n))};
  };
  const report=await reviewStorage(api,db,now);
  assert.deepEqual(report.totals.referenced,{files:9,bytes:900});
  assert.deepEqual(report.candidates.map(x=>x.id),[prefix+'song-10']);
  assert.deepEqual(deleted,[]);
});

test('recent uploads, replacements, malformed and out-of-scope files are never offered',async()=>{
  const {api,db}=fixture();
  api.resources=async()=>({resources:[
    asset(1,{created_at:new Date(now-day).toISOString()}),asset(2,{version:now/1000}),
    asset(3,{format:'mp4'}),asset(4,{type:'private'}),asset(5,{resource_type:'image'}),
    asset(6,{public_id:'other/song'}),asset(7,{asset_id:''}),asset(8,{public_id:prefix+'nested/audio'}),
    asset(9,{created_at:'invalid'}),asset(10,{version:undefined})
  ]});
  const result=await reviewStorage(api,db,now);
  assert.equal(result.totals.recent.files,2);
  assert.equal(result.totals.excluded.files,8);
  assert.equal(result.candidates.length,0);
});

test('cleanup accepts one fresh receipt, checks identity and deletes only that immutable asset ID',async()=>{
  const {api,db,deleted,file}=fixture();
  const [{receipt}]=(await reviewStorage(api,db,now)).candidates;
  for (const bad of ['',file.asset_id,receipt+' '+receipt]) await assert.rejects(deleteReviewed(api,db,bad,now));
  await assert.rejects(deleteReviewed(api,db,receipt,now+day),/expired/);
  file.version++;
  await assert.rejects(deleteReviewed(api,db,receipt,now+20),/changed/);
  file.version--;
  file.type='private';
  await assert.rejects(deleteReviewed(api,db,receipt,now+20),/protected/);
  file.type='upload';
  assert.deepEqual(deleted,[]);
  assert.equal(await deleteReviewed(api,db,receipt,now+20),file.public_id);
  assert.deepEqual(deleted,[{ids:[file.asset_id],options:{invalidate:true}}]);
});

test('cleanup refuses newly referenced files, incomplete migrations, unreadable records and unavailable databases',async()=>{
  const {api,db,rows,deleted}=fixture();
  const [{receipt}]=(await reviewStorage(api,db,now)).candidates;
  const run=()=>deleteReviewed(api,db,receipt,now+1);
  rows['sonicvault-public-playlists']={page:{tracks:[{audioURL:url(1)}]}};
  await assert.rejects(run(),/protected/);
  delete rows['sonicvault-public-playlists'];
  rows['sonicvault-bob'].tracksMigrationV1.complete=false;
  await assert.rejects(run(),/migration/);
  rows['sonicvault-bob'].settings={value:'{'};
  await assert.rejects(run(),/Unreadable/);
  db.runTransaction=async()=>{throw new Error('unavailable');};
  await assert.rejects(run(),/unavailable/);
  assert.deepEqual(deleted,[]);
});

test('inventory and deletion fail closed on incomplete provider results',async()=>{
  const {api,db}=fixture();
  const [{receipt}]=(await reviewStorage(api,db,now)).candidates;
  api.resources=async()=>({resources:[],next_cursor:'same'});
  await assert.rejects(reviewStorage(api,db,now),/cursor/);
  api.delete_resources_by_asset_ids=async()=>({deleted:{}});
  await assert.rejects(deleteReviewed(api,db,receipt,now),/not confirmed/);
});

test('storage estimates separate bin-only audio without double counting saved karaoke takes',()=>{
  const active=[{audioURL:url(1),fileSize:10,takes:[{url:url(2)}]}];
  const recycled=[{audioURL:url(2),instrumentalURL:url(3),takes:[{url:url(3)}]}];
  assert.deepEqual(cloudAudioUsage(active),{files:2,bytes:10,unknown:1});
  assert.deepEqual(cloudAudioUsage(recycled,active),{files:1,bytes:0,unknown:1});
});
