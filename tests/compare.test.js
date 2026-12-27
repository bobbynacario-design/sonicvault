const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
require('./helpers/data-scripts').loadDataScripts();

function dialog() {
  const tracks = Array.from({length:7}, (_, i) => ({
    id:'t-' + (100 + i), title:'Demo v' + (i + 1), duration:120,
    audioURL:'track-' + i, lufs:-12 - i, versionPick:i === 4
  }));
  const nodes = {};
  const v = {
    tracks, getVaultTrack:id=>tracks.find(t=>t.id===id), getVersionGroup:()=>tracks,
    matchTakeLoudness, baseSongTitle, primaryVersion, mapTakeTime, esc, fmtTime,
    fmtCompactNumber:String, versionLabel:(t,g)=>'Version ' + (g.indexOf(t)+1),
    document:{addEventListener(){},querySelector:()=>null,getElementById:id=>nodes[id] ||= {style:{}}},
    nodes, _isPlaying:false, _userVolume:1, openModal(){}, setPlayButton(){},
    hasUsableLyricTimes:()=>false, hasLyrics:()=>false, sungCheckSummary:()=>'', buildCoverArt:()=>'',
    volumeControllable:()=>true, isMeasuredLoudness:()=>true, requestAnimationFrame(){}, cancelAnimationFrame(){},
    Audio:class {
      addEventListener() {}
      play() { this.playing=true; return Promise.resolve(); }
      pause() { this.playing=false; }
      removeAttribute() { this.src=''; }
      load() {}
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../js/features/compare.js'),'utf8'),v);
  return v;
}

test('entry from version five selects it, renders the entire group and bounds audio buffers',()=>{
  const v = dialog();
  v.startCompareTakes(v.tracks[4].id);
  const state = v._compare;
  assert.equal(state.active,4);
  assert.match(v.nodes['compare-takes'].innerHTML,/Version 5 .*Selected/);
  assert.match(v.nodes['compare-takes'].innerHTML,/Version 7/);
  assert.equal(state.loaded.length,4);
  const original = state.takes[4].audio;
  original.currentTime=32;
  v.toggleComparePlayback();
  for (const i of [6,0,1,2,3,4]) {
    v.switchCompareTake(i);
    assert.equal(state.takes[i].audio.currentTime,32);
    assert.equal(state.takes[i].audio.playing,true);
    assert.equal(state.takes.filter(t=>t.audio).length,4);
  }
  assert.equal(original.src,'');
  v.closeCompareAudio();
  assert.ok(state.takes.every(t=>!t.audio));
  assert.equal(v._compare,null);
});

test('a hand-picked pair keeps its own order and excludes unselected takes',()=>{
  const v=dialog();
  v.startCompareTakes(v.tracks[6].id,[v.tracks[5],v.tracks[6]]);
  assert.equal(v._compare.active,1);
  assert.equal(v._compare.loaded.length,2);
  assert.equal(v._compare.takes[0].track,v.tracks[5]);
});
