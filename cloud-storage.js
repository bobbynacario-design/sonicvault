'use strict';

// Operator tool only. No Admin credentials or deletion endpoint in the PWA.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const CLOUD = 'dtw4em0ob';
const PROJECT = 'pokerhq-a67e4';
const VAULT = 'sonicvault-bob';
const PREFIX = VAULT + '/audio/';
const COLLECTIONS = [VAULT, VAULT + '-tracks', 'sonicvault-public-tracks', 'sonicvault-public-playlists'];
const DAY = 86400000;

class ReviewError extends Error {}
function check(value, message) {
  if (!value) throw new ReviewError(message);
}

// Match the stable part of the path regardless of version, format, CDN,
// transformation or URL query. Extra matches err on the side of retention.
function collectReferences(value, refs) {
  if (Array.isArray(value)) return value.forEach(item => collectReferences(item, refs));
  if (value && typeof value === 'object') {
    return Object.values(value).forEach(item => collectReferences(item, refs));
  }
  if (typeof value !== 'string') return;
  const text = value.replace(/%[\da-f]{2}/gi, hex => String.fromCharCode(parseInt(hex.slice(1), 16)));
  for (const match of text.matchAll(/sonicvault-bob\/audio\/[a-z0-9_-]+/gi)) refs.add(match[0]);
}

async function readReferences(db) {
  // One consistent snapshot, including deleted tracks, the migration rollback
  // copy, serialized settings, karaoke takes and embedded public snapshots.
  return db.runTransaction(async tx => {
    const refs = new Set();
    let migrated = false;
    for (const name of COLLECTIONS) {
      const snapshot = await tx.get(db.collection(name));
      for (const doc of snapshot.docs) {
        const data = doc.data();
        if (name === VAULT && doc.id === 'tracksMigrationV1') migrated = data.complete === true;
        if (name === VAULT && typeof data.value === 'string') {
          try { collectReferences(JSON.parse(data.value), refs); }
          catch { throw new ReviewError('Unreadable vault document. Resolve it before reviewing storage.'); }
        }
        collectReferences(data, refs);
      }
    }
    check(migrated, 'Vault migration is incomplete or the vault is missing.');
    return refs;
  }, {readOnly:true});
}

function disposition(file, refs, now) {
  if (!file || file.resource_type !== 'video' || file.type !== 'upload' ||
      !/^[a-f0-9]{32}$/.test(file.asset_id) ||
      !/^sonicvault-bob\/audio\/[a-zA-Z0-9_-]+$/.test(file.public_id) ||
      !/^(mp3|wav|flac|aac|ogg|m4a)$/.test(file.format) ||
      !Number.isSafeInteger(file.bytes) || file.bytes <= 0 ||
      !Number.isSafeInteger(file.version) || file.version <= 0 ||
      !Number.isFinite(Date.parse(file.created_at))) return 'excluded';
  if (refs.has(file.public_id)) return 'referenced';
  const lastChange = Math.max(Date.parse(file.created_at), file.version * 1000);
  return lastChange > now - 7 * DAY ? 'recent' : 'candidate';
}

// A receipt detects stale selections. Authentication is provided separately
// by the local Firebase and Cloudinary credentials.
function receipt(file, time) {
  const identity = [CLOUD, PROJECT, file.asset_id, file.public_id, file.version,
    file.created_at, file.bytes, file.format, time];
  const fingerprint = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  return [file.asset_id, time, fingerprint].join('.');
}

async function reviewStorage(api, db, now = Date.now()) {
  const files = [];
  const cursors = new Set();
  let cursor;
  do {
    const page = await api.resources({resource_type:'video', type:'upload', prefix:PREFIX,
      max_results:500, next_cursor:cursor});
    check(Array.isArray(page.resources), 'Incomplete Cloudinary inventory.');
    files.push(...page.resources);
    cursor = page.next_cursor;
    check(!cursor || (typeof cursor === 'string' && !cursors.has(cursor)), 'Invalid inventory cursor.');
    cursors.add(cursor);
  } while (cursor);
  const refs = await readReferences(db);
  const totals = {};
  for (const key of ['referenced','recent','excluded','candidate']) totals[key] = {files:0, bytes:0};
  const candidates = [];
  for (const file of files) {
    const state = disposition(file, refs, now);
    totals[state].files++;
    if (Number.isSafeInteger(file?.bytes) && file.bytes > 0) totals[state].bytes += file.bytes;
    if (state === 'candidate') candidates.push({id:file.public_id, created:file.created_at,
      bytes:file.bytes, format:file.format, receipt:receipt(file, now)});
  }
  return {totals, candidates};
}

async function deleteReviewed(api, db, selection, now = Date.now()) {
  check(/^[a-f0-9]{32}\.\d{13}\.[a-f0-9]{64}$/.test(selection), 'Select one receipt from storage:review.');
  const [id, stamp] = selection.split('.');
  const when = Number(stamp);
  check(when <= now && now - when < DAY, 'Review expired. Run storage:review again.');
  const file = await api.resource_by_asset_id(id);
  check(file.asset_id === id && receipt(file, when) === selection, 'Asset changed. Review again.');
  const refs = await readReferences(db);
  check(disposition(file, refs, when) === 'candidate', 'Asset is protected. Review again.');
  const result = await api.delete_resources_by_asset_ids([id], {invalidate:true});
  check(result.deleted?.[file.public_id] === 'deleted' || result.deleted?.[id] === 'deleted',
    'Deletion was not confirmed. Run a fresh review before taking further action.');
  return file.public_id;
}

async function main(args) {
  const review = args.length === 1 && args[0] === '--review';
  check(review || (args.length === 2 && args[0] === '--delete'), 'Run npm run storage:review first.');
  const env = process.env;
  check(!env.FIRESTORE_EMULATOR_HOST, 'Live storage operations are disabled with an emulator.');
  const cloud = env.CLOUDINARY_CLOUD_NAME || env.SONICVAULT_CLOUDINARY_CLOUD || CLOUD;
  const key = env.CLOUDINARY_API_KEY || env.SONICVAULT_CLOUDINARY_KEY;
  const secret = env.CLOUDINARY_API_SECRET || env.SONICVAULT_CLOUDINARY_SECRET;
  check(cloud === CLOUD && key && secret, 'Configure the watcher credentials for the SonicVault Cloudinary account.');
  const accounts = fs.readdirSync(__dirname).filter(name => name.includes('firebase-adminsdk') && name.endsWith('.json'));
  const filename = fs.existsSync(path.join(__dirname, 'serviceAccount.json')) ? 'serviceAccount.json'
    : accounts.length === 1 && accounts[0];
  check(filename, 'Provide the watcher serviceAccount.json.');
  const account = JSON.parse(fs.readFileSync(path.join(__dirname, filename), 'utf8'));
  check(account.project_id === PROJECT, 'Wrong Firebase project.');
  const cloudinary = require('cloudinary').v2;
  cloudinary.config({cloud_name:CLOUD, api_key:key, api_secret:secret, secure:true});
  const admin = require('firebase-admin');
  const app = admin.initializeApp({projectId:PROJECT, credential:admin.credential.cert(account)});
  try {
    const db = admin.firestore(app);
    if (review) {
      const report = await reviewStorage(cloudinary.api, db);
      console.log('Read-only review of uploaded audio in ' + PREFIX);
      console.table(report.totals);
      if (report.candidates.length) console.log('Check each file and your backups. Sync every device and pause imports before permanent deletion. Commands expire in 24 hours.');
      for (const file of report.candidates) {
        console.log(file.id, file.format, file.created, file.bytes + ' bytes');
        console.log('  npm run storage:cleanup -- ' + file.receipt);
      }
    } else {
      console.log('Deleted', await deleteReviewed(cloudinary.api, db, args[1]));
    }
  } finally { await app.delete(); }
}

module.exports = {reviewStorage, deleteReviewed, readReferences};
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  // Provider errors can contain request headers and credentials.
  console.error(error instanceof ReviewError ? error.message : 'Storage operation failed. Check account access and connectivity, then review again.');
  process.exitCode = 1;
});
