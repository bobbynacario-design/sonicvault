'use strict';

const {createHash} = require('node:crypto');
const fs = require('node:fs');
const {planImportLink, importTakeIds} = require('./js/data/import-links');
const {validSongProjects} = require('./js/data/projects');

// Keep the upload outside this transaction. Firestore may repeat the
// callback when another device edits a draft or publishes the project.
function saveWatcherRecording(db, vault, ref, track) {
  if (!String(track.lyrics || '').trim()) {
    const waiting = {...track, importLink:{status:'waiting'}};
    return ref.create(waiting).then(() => waiting);
  }
  return db.runTransaction(async tx => {
    const projectRef = vault.doc('projects');
    const [projectsDoc,settingsDoc] = await tx.getAll(projectRef,vault.doc('settings'));
    let projects, drafts;
    try {
      projects = projectsDoc.exists ? JSON.parse(projectsDoc.data().value) : [];
      const settings = settingsDoc.exists ? JSON.parse(settingsDoc.data().value) : {};
      drafts = settings?.songLab?.drafts || [];
    } catch {
      // Malformed owner documents must never be replaced on import.
      projects = null;
    }
    const valid = validSongProjects(projects);
    const refs = valid ? Array.from(importTakeIds(track,projects), id => ref.parent.doc(id)) : [];
    const takes = refs.length ? (await tx.getAll(...refs)).filter(d => d.exists).map(d => d.data()) : [];
    const now = track.importedAt || Date.now();
    const plan = valid && planImportLink(track,projects,drafts,now,null,takes);
    const saved = {...track};
    if (plan) {
      saved.importLink = plan.link;
      if (plan.projects) {
        const value = JSON.stringify(plan.projects);
        if (Buffer.byteLength(value) <= 950000) tx.set(projectRef,{value,updated:now},{merge:true});
        else saved.importLink = {status:'review'};
      }
    }
    tx.create(ref,saved);
    return saved;
  });
}

async function recordingDigest(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

// Stable IDs let a retry reuse the hosted file after a failed Firestore write.
// Never replace an existing document (including an edited or recycled song).
function watcherImporter(collection, upload, saveRecording) {
  const pending = new Map();

  async function save(id, digest, file, buildTrack) {
    const ref = collection.doc(id);
    const existing = await ref.get();
    if (existing.exists) return {duplicate:true, track:existing.data()};

    // Web imports and old watcher records predate content IDs. Use the
    // vault's existing name/size rule only when there is no digest.
    const matches = await collection.where('fileName', '==', file.name).get();
    for (const doc of matches.docs) {
      const song = doc.data();
      if (!song.recordingDigest && Number(song.fileSize) === file.size) {
        return {duplicate:true, track:song};
      }
    }
    const track = await buildTrack(id);
    const result = await upload(file.path, id);
    if (!result || !result.secure_url) throw Error('Missing hosted recording URL');
    track.audioURL = result.secure_url;
    track.recordingDigest = digest;
    try {
      if (saveRecording) return {duplicate:false, track:await saveRecording(ref,track)};
      await ref.create(track);
      return {duplicate:false, track};
    } catch (error) {
      // A second watcher may have committed this same recording first.
      if (error.code !== 6 && error.code !== 'already-exists') throw error;
      const winner = await ref.get();
      if (!winner.exists) throw error;
      return {duplicate:true, track:winner.data()};
    }
  }

  return async function importRecording(file, buildTrack) {
    const digest = await recordingDigest(file.path);
    const id = 'watch-' + digest;
    if (pending.has(id)) return {duplicate:true, track:(await pending.get(id)).track};
    const work = save(id, digest, file, buildTrack);
    pending.set(id, work);
    try { return await work; }
    finally { pending.delete(id); }
  };
}

module.exports = {watcherImporter,saveWatcherRecording};
