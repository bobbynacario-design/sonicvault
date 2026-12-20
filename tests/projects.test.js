const test = require('node:test');
const assert = require('node:assert/strict');
const {loadDataScripts} = require('./helpers/data-scripts');
loadDataScripts();

function song() { return newSongProject('p',' First light ',' summer ',1); }
function library() {
  return [{id:'a',title:'First',audioURL:'https://example.org/a'},
    {id:'b',title:'Other title',audioURL:'https://example.org/b'}];
}

test('an idea keeps its original prompt through successive Song Lab and manual revisions',()=>{
  const p = song();
  assert.equal(projectState(p,[]).stage,'Idea');
  const d = {id:'lab',title:'First',style:'Guitar',lyrics:'Morning'};
  assert.ok(projectDraft(p,d,2));
  d.lyrics = 'Evening';
  assert.ok(projectDraft(p,d,3));
  assert.equal(p.drafts[1].lyrics,'Morning');
  assert.equal(p.drafts[1].from,'lab');
  assert.equal(p.idea,'summer');
  assert.equal(p.drafts[0].lyrics,'Evening');
  assert.equal(projectState(p,[]).stage,'Draft');
  assert.deepEqual(p.events.map(e=>e.at),[3,2]);
  assert.ok(projectDraft(p,p.drafts[1],4));
  assert.equal(p.drafts.length,3);
});

test('empty and identical draft snapshots do not create milestones',()=>{
  const p = song();
  assert.equal(projectDraft(p,{lyrics:' '},1),false);
  projectDraft(p,{style:'Acoustic'},2);
  assert.equal(projectDraft(p,{style:' Acoustic '},3),false);
  assert.equal(p.updated,2);
  assert.equal(p.events.length,1);
});

test('recording links deduplicate IDs, preserve order and avoid copying private audio',()=>{
  const p=song(), list=library();
  projectTakes(p,list,['b','absent','a','b'],2);
  assert.deepEqual(p.takes,['b','a']);
  assert.deepEqual(projectRecordings(p,list),[list[1],list[0]]);
  assert.equal(projectState(p,list).stage,'Compare takes');
  assert.equal(projectMaster(p,{id:'x'},3),false);
  assert.equal(JSON.stringify(p).includes('example.org'),false);
  assert.equal(projectTakes(p,list,['b','a'],3),false);
});

test('changing or unlinking a master resets approvals and leaves vault tracks intact',()=>{
  const p=song(), list=library(), before=structuredClone(list);
  projectTakes(p,list,['a','b'],2);
  projectMaster(p,list[0],3);
  p.checks.mix=true;
  assert.equal(projectMaster(p,list[0],4),false);
  assert.equal(p.checks.mix,true);
  projectMaster(p,list[1],5);
  assert.deepEqual(p.checks,{});
  p.checks.rights=true;
  projectTakes(p,list,['a'],6);
  assert.equal(p.master,'');
  assert.deepEqual(p.checks,{});
  assert.deepEqual(list,before);
});

test('unavailable masters cannot be published and a restored recording resolves by ID',()=>{
  const p=song(), list=library();
  projectTakes(p,list,['a','b'],2);
  projectMaster(p,list[0],3);
  assert.equal(projectPublication(p,list,4),false);
  for(const [key] of PROJECT_CHECKS) p.checks[key]=true;
  assert.equal(projectPublication(p,[list[1]],5),false);
  assert.equal(projectPublication(p,[{id:'a'}],6),false);
  assert.equal(p.master,'a');
  assert.equal(projectState(p,list).stage,'Ready');
  assert.ok(projectPublication(p,list,7));
  assert.equal(projectState(p,list).stage,'Published');
  assert.equal(projectMaster(p,list[1],8),false);
  assert.equal(projectTakes(p,list,['a'],9),false);
  assert.ok(projectPublication(p,[],10));
  assert.equal(p.published,0);
  assert.equal(list[0].shared,undefined);
});

test('project validation rejects broken references, duplicate IDs and malformed history',()=>{
  const p=song();
  assert.equal(validSongProjects([p]),true);
  for(const value of [null,{},[p,p],[null],[{...p,master:'missing'}],[{...p,drafts:[null]}],
    [{...p,events:[{}]}],[{...p,checks:[]}],[{...p,takes:[{}]}]]) {
    assert.equal(validSongProjects(value),false);
  }
});
