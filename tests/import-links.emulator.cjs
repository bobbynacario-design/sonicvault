// Run with npm run test:links. Only use disposable emulator documents.
'use strict';
const assert = require('node:assert/strict');
const {Firestore} = require('firebase-admin/firestore');
const {saveWatcherRecording} = require('../watcher-import');
const {loadDataScripts} = require('./helpers/data-scripts');
loadDataScripts();

async function main() {
  const host = process.env.FIRESTORE_EMULATOR_HOST || '';
  assert.match(host,/^(localhost|127\.0\.0\.1):\d+$/);
  const db = new Firestore({projectId:'demo-shared-rules'});
  try {
    const vault = db.collection('test-import-vault');
    const tracks = db.collection('test-import-tracks');
    const draft = {id:'lab',title:'Example',lyrics:Array.from({length:8},(_,i)=>'Test line number ' + i).join('\n')};
    const project = newSongProject('p',draft.title,'',1);
    projectDraft(project,draft,2);
    await vault.doc('projects').set({value:JSON.stringify([project])});
    await vault.doc('settings').set({value:JSON.stringify({songLab:{drafts:[draft]}})});
    const save = id => saveWatcherRecording(db,vault,tracks.doc(id),{...draft,id,importedAt:3});
    const read = async () => JSON.parse((await vault.doc('projects').get()).data().value)[0];
    await Promise.all([save('take1'),save('take2')]);
    const linked = await read();
    assert.deepEqual(linked.takes.slice().sort(),['take1','take2']);
    assert.equal(linked.events.length,3);
    assert.equal((await tracks.doc('take1').get()).data().importLink.labId,'lab');
    assert.equal((await tracks.doc('take2').get()).data().importLink.revision,1);
    console.log('Passed concurrent watcher imports and draft references');
    // A recording which already exists must also roll back the project update.
    await tracks.doc('existing').create({id:'existing',title:'Edited'});
    await assert.rejects(save('existing'),e=>e.code===6);
    assert.deepEqual(await read(),linked);
    assert.equal((await tracks.doc('existing').get()).data().title,'Edited');
    console.log('Passed duplicate rollback');
    linked.drafts=[];
    await vault.doc('projects').set({value:JSON.stringify([linked])});
    await vault.doc('settings').set({value:'{}'});
    await save('take3');
    assert.equal((await read()).takes.length,3);
    assert.equal((await tracks.doc('take3').get()).data().importLink.projectId,'p');
    console.log('Passed existing recording lookup');
    // Exercise the same read-only transaction used by the local storage
    // review. This test only talks to the disposable Firestore emulator.
    const {readReferences}=require('../cloud-storage');
    const url=id=>'https://res.cloudinary.com/test/video/upload/v1/sonicvault-bob/audio/'+id+'.mp3';
    await db.doc('sonicvault-bob/tracksMigrationV1').set({complete:true});
    await db.doc('sonicvault-bob/settings').set({value:JSON.stringify({audio:url('setting')})});
    await db.doc('sonicvault-bob-tracks/bin').set({deletedAt:5,takes:[{url:url('take')}]});
    await db.doc('sonicvault-public-tracks/shared').set({track:{audioURL:url('shared')}});
    await db.doc('sonicvault-public-playlists/list').set({tracks:[{audioURL:url('list')}]});
    const refs=await readReferences(db);
    for (const id of ['setting','take','shared','list']) assert.ok(refs.has('sonicvault-bob/audio/'+id));
    console.log('Passed cloud audio protection across private and public documents');
  } finally {
    await db.terminate();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
