const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
require('./helpers/data-scripts').loadDataScripts();

function room(shuffle=false) {
  const ids=['a','b','c','d'];
  const name={value:'Road trip'};
  const v=vm.createContext({
    _playQueueIds:ids.slice(), _shuffleMode:shuffle, _shuffleOrder:shuffle?['c','b','d','a']:[],
    _currentTrack:{id:'b'}, _radio:null, _routeState:{mode:'app'}, playlists:[],
    tracks:ids.map(id=>({id})), saves:0, checkpoints:0,
    getOrderedQueueTracks:()=> (v._shuffleMode?v._shuffleOrder:v._playQueueIds).map(id=>({id})),
    persistPlaylists:()=>v.saves++, savePlaybackPosition:()=>v.checkpoints++,
    showToast:(message,undo)=>{v.message=message;v.undo=undo;},
    document:{querySelectorAll:()=>[],getElementById:id=>id==='queue-name'?name:{}},
    updateNowPlaying(){},renderPlaylists(){},updateExpandedPlayer(){},reorderQueue,trimQueue
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/features/queue.js'),'utf8'),v);
  return v;
}

test('reordering is immutable, bounded and uses the destination index',()=>{
  const ids=['a','b','c'];
  assert.deepEqual(reorderQueue(ids,'a',2),['b','c','a']);
  assert.deepEqual(reorderQueue(ids,'c',0),['c','a','b']);
  for (const i of [-1,3,1.5,NaN]) assert.equal(reorderQueue(ids,'b',i),ids);
  assert.equal(reorderQueue(ids,'missing',0),ids);
  assert.deepEqual(ids,['a','b','c']);
});

test('dragging changes only the audible shuffle order and checkpoints it',()=>{
  const v=room(true);
  const drag={currentTarget:{dataset:{queueId:'a'}},dataTransfer:{setData(){}}};
  v.beginQueueDrag(drag);
  v.finishQueueDrag({currentTarget:{dataset:{queueId:'b'}},preventDefault(){}});
  assert.deepEqual(v._shuffleOrder,['c','a','b','d']);
  assert.deepEqual(v._playQueueIds,['a','b','c','d']);
  assert.equal(v.checkpoints,1);
  assert.equal(v._dragQueueId,'');
});

test('removal cannot drop the current song and Undo restores both orders',()=>{
  const v=room(true);
  v.removeQueuedSong('b');
  assert.equal(v.checkpoints,0);
  v.removeQueuedSong('d');
  assert.deepEqual(v._shuffleOrder,['c','b','a']);
  assert.deepEqual(v._playQueueIds,['a','b','c']);
  v.undo();
  assert.deepEqual(v._shuffleOrder,['c','b','d','a']);
  assert.deepEqual(v._playQueueIds,['a','b','c','d']);
});

test('clear upcoming keeps history, stops radio top-ups and can be undone',()=>{
  const v=room(true);
  v._radio={seedId:'a'};
  v.removeQueuedSong();
  assert.deepEqual(v._playQueueIds,['b','c']);
  assert.deepEqual(v._shuffleOrder,['c','b']);
  assert.equal(v._radio,null);
  v.undo();
  assert.equal(v._radio.seedId,'a');
});

test('stale Undo cannot overwrite newer queue edits or track changes',()=>{
  const v=room();
  v.removeQueuedSong('a');
  const undo=v.undo;
  v.dropQueueSong('d',0);
  undo();
  assert.deepEqual(v._playQueueIds,['d','b','c']);
  v.removeQueuedSong();
  v._currentTrack={id:'d'};
  v.undo();
  assert.deepEqual(v._playQueueIds,['d','b']);
});

test('saving makes an independent private playlist in audible order',()=>{
  const v=room(true);
  v.saveQueuePlaylist();
  assert.equal(v.playlists[0].name,'Road trip');
  assert.equal(v.playlists[0].shared,false);
  v.removeQueuedSong('d');
  assert.deepEqual(v.playlists[0].trackIds,['c','b','d','a']);
  assert.equal(v.saves,1);
});

test('saving rejects public routes and tracks outside the vault',()=>{
  const v=room();
  v._routeState.mode='track';
  v.saveQueuePlaylist();
  v._routeState.mode='app';
  v._playQueueIds.push('public');
  v.saveQueuePlaylist();
  assert.equal(v.saves,0);
  assert.equal(v.playlists.length,0);
});
