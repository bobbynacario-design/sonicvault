const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/data-scripts').loadDataScripts();

const now = new Date(2026, 11, 20, 12);
const today = localDayKey(now);
function song(id, fields = {}) {
  return { id, title:id, audioURL:'https://example.org/' + id, ...fields };
}
function picks(list, mode='personal', current='', history=[]) {
  return discoveryPicks(list,history,current,mode,now);
}
function ids(list) { return list.map(item => item.track.id); }

test('personalised discovery ranks an unheard style match above unrelated or recent songs',()=>{
  const jazz = song('seed',{genre:'Jazz',plays:8,playDays:{[today]:8}});
  const list = [song('other'),song('fresh',{genre:'jazz'}),jazz];
  const result = picks(list,'personal','',['seed']);
  assert.deepEqual(ids(result),['fresh','other','seed']);
  assert.match(result[0].reason,/seed/);
  assert.equal(list[0].id,'other');
});

test('repeated skips, missing audio and the current recording are excluded',()=>{
  const list = [song('skip',{skipDays:{[today]:4},playDays:{[today]:5}}),
    song('active'),song('no-audio',{audioURL:''}),song('local',{audioURL:'',audioData:'data:audio/mp3,test'})];
  assert.deepEqual(ids(picks(list,'personal','active')),['local']);
});

test('unplayed considers play days and recent history even without lifetime counts',()=>{
  const list = [song('played',{plays:1}),song('logged',{playDays:{[today]:1}}),song('recent'),song('new')];
  assert.deepEqual(ids(picks(list,'unplayed','',['recent'])),['new']);
});

test('rediscover uses the inclusive 30-day boundary and oldest known plays first',()=>{
  function dated(id, day) { return song(id,{plays:2,playDays:{[day]:1}}); }
  const list = [dated('just','2026-11-21'),dated('boundary','2026-11-20'),dated('old','2024-02-01'),
    song('unknown',{plays:1}),dated('recent','2025-03-03')];
  assert.deepEqual(ids(picks(list,'rediscover','',['recent'])),['old','boundary']);
});

test('alternate takes share listening evidence and the chosen take represents the song once',()=>{
  const lyrics = 'The lights over the bay are shining through the trees again tonight. '.repeat(4);
  const list = [song('first',{lyrics,plays:5}),song('preferred',{lyrics,versionPick:true})];
  assert.deepEqual(ids(picks(list)),['preferred']);
  assert.deepEqual(picks(list,'unplayed'),[]);
  assert.deepEqual(picks(list,'personal','first'),[]);
});

test('empty libraries and small pools need no listening history or AI connections',()=>{
  assert.deepEqual(picks([]),[]);
  assert.equal(picks([song('new')])[0].reason,'Not played yet');
});
