'use strict';

// ─── Config ──────────────────────────────────────────────────────────────────
const WATCH_FOLDER       = process.env.SUNO_WATCH_FOLDER || 'C:\\Users\\BobbyNacario\\Downloads\\Suno';
const FILE_EXTENSIONS    = ['.mp3', '.wav', '.m4a'];
const COLLECTION         = 'sonicvault-bob';
const TRACKS_COLLECTION  = 'sonicvault-bob-tracks';
const DEBOUNCE_MS        = 2000;  // wait for file to finish writing
const SIZE_STABLE_MS     = 1500;  // re-check after this delay to confirm size is stable
const MAX_FILE_SIZE      = 200 * 1024 * 1024;  // 200MB
const CLOUDINARY_CLOUD   = process.env.CLOUDINARY_CLOUD_NAME || process.env.SONICVAULT_CLOUDINARY_CLOUD || 'dtw4em0ob';
const CLOUDINARY_KEY     = process.env.CLOUDINARY_API_KEY || process.env.SONICVAULT_CLOUDINARY_KEY || '';
const CLOUDINARY_SECRET  = process.env.CLOUDINARY_API_SECRET || process.env.SONICVAULT_CLOUDINARY_SECRET || '';
const CLOUDINARY_FOLDER  = 'sonicvault-bob/audio';

// ─── Service account ─────────────────────────────────────────────────────────
// Place your Firebase Admin service account JSON in this folder and name it:
//   serviceAccount.json
// (or the raw downloaded filename — both are .gitignored)
var serviceAccount;
try {
  serviceAccount = require('./serviceAccount.json');
} catch (e) {
  // Try the raw downloaded filename if present
  var fs = require('fs');
  var path = require('path');
  var files = fs.readdirSync(__dirname).filter(function(f) {
    return f.includes('firebase-adminsdk') && f.endsWith('.json');
  });
  if (files.length === 0) {
    console.error('[SonicVault Watcher] ERROR: No service account JSON found.');
    console.error('  Place serviceAccount.json in this folder and run again.');
    process.exit(1);
  }
  serviceAccount = require(path.join(__dirname, files[0]));
  console.log('[SonicVault Watcher] Using service account: ' + files[0]);
}

// ─── Firebase Admin init ─────────────────────────────────────────────────────
var admin = require('firebase-admin');
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});
var db = admin.firestore();

// ─── Cloudinary init ──────────────────────────────────────────────────────────
var cloudinary = require('cloudinary').v2;
if (!CLOUDINARY_KEY || !CLOUDINARY_SECRET) {
  console.error('[SonicVault Watcher] ERROR: Missing Cloudinary credentials.');
  console.error('  Set CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET in your environment and run again.');
  process.exit(1);
}
cloudinary.config({
  cloud_name: CLOUDINARY_CLOUD,
  api_key:    CLOUDINARY_KEY,
  api_secret: CLOUDINARY_SECRET
});

// ─── Helpers ─────────────────────────────────────────────────────────────────
var fs   = require('fs');
var path = require('path');

function timestamp() {
  return '[' + new Date().toLocaleTimeString('en-US', { hour12: false }) + ']';
}

function log(msg) {
  console.log(timestamp() + ' ' + msg);
}

function formatBytes(bytes) {
  return (bytes / 1024 / 1024).toFixed(1) + 'MB';
}

function cleanTitle(filename) {
  var name = path.basename(filename, path.extname(filename));

  // Remove leading 10+ digit numeric IDs (Suno download format)
  name = name.replace(/^\d{10,}[-_]?/, '');

  // Remove common Suno suffixes
  name = name.replace(/\s*[-–]\s*suno\s*ai\s*$/i, '');
  name = name.replace(/\s*[-–]\s*suno\s*$/i, '');
  name = name.replace(/\s*\(suno.*?\)\s*$/i, '');

  // Replace hyphens and underscores with spaces
  name = name.replace(/[-_]+/g, ' ').trim();

  // Title case
  name = name.replace(/\w\S*/g, function(word) {
    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  });

  return name || 'Untitled';
}

function generateWaveform() {
  var waveform = [];
  for (var i = 0; i < 48; i++) {
    waveform.push(Math.round((0.15 + Math.random() * 0.85) * 100) / 100);
  }
  return waveform;
}

function hashString(str) {
  var hash = 0;
  var text = String(str || '');
  for (var i = 0; i < text.length; i++) {
    hash = ((hash << 5) - hash) + text.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

function pickCoverStyle(track) {
  var styles = ['aurora', 'vinyl', 'poster', 'scope', 'prism', 'mono', 'pulse', 'tape'];
  var base = [
    track && track.title,
    track && track.genre,
    track && track.mood,
    track && track.source,
    track && track.fileName
  ].join('|');
  return styles[hashString(base) % styles.length] || 'aurora';
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

// Wait until a file's size stops changing (confirms download finished)
function waitForStableSize(filePath, cb) {
  var size1 = -1;
  try { size1 = fs.statSync(filePath).size; } catch (e) { return cb(new Error('Cannot stat file')); }

  setTimeout(function() {
    var size2 = -1;
    try { size2 = fs.statSync(filePath).size; } catch (e) { return cb(new Error('Cannot stat file')); }

    if (size1 === size2 && size2 > 0) {
      cb(null, size2);
    } else {
      log('File still writing, waiting...');
      waitForStableSize(filePath, cb);
    }
  }, SIZE_STABLE_MS);
}

// The longest lyric sheet in the file's tag. Suno writes the full lyrics
// into every MP3 (USLT); music-metadata 7 leaves them in the native frames
// rather than in metadata.common.
function lyricsFromMetadata(metadata) {
  var best = '';
  Object.keys((metadata && metadata.native) || {}).forEach(function(format) {
    metadata.native[format].forEach(function(tag) {
      if (tag.id !== 'USLT' && tag.id !== 'ULT') return;
      var text = typeof tag.value === 'string' ? tag.value : (tag.value && tag.value.text) || '';
      text = String(text)
        .replace(/\uFEFF/g, '')
        .replace(/\r\n?/g, '\n')
        .split('\n').map(function(line) { return line.replace(/\s+$/, ''); }).join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      if (text.length > best.length) best = text;
    });
  });
  return best;
}

async function readAudioMetadata(filePath) {
  try {
    var mm = require('music-metadata');
    var metadata = await mm.parseFile(filePath, { duration: true });
    return {
      duration: Math.round(metadata.format.duration || 0),
      lyrics: lyricsFromMetadata(metadata)
    };
  } catch (e) {
    return { duration: 0, lyrics: '' };
  }
}

// ─── Core: process a new file ─────────────────────────────────────────────────
var {watcherImporter,saveWatcherRecording} = require('./watcher-import');
var importRecording = watcherImporter(
  db.collection(TRACKS_COLLECTION),
  (file, id) => cloudinary.uploader.upload(file, {
    resource_type: 'video', folder: CLOUDINARY_FOLDER, public_id: id,
    use_filename: false, overwrite: false
  }),
  (ref, track) => saveWatcherRecording(db, db.collection(COLLECTION), ref, track)
);
var processing = {};  // debounce guard

async function processFile(filePath) {
  var ext = path.extname(filePath).toLowerCase();
  if (!FILE_EXTENSIONS.includes(ext)) return;

  // Debounce — skip if already processing this path
  if (processing[filePath]) return;
  processing[filePath] = true;

  var filename = path.basename(filePath);
  log('New file detected: ' + filename);

  // Wait for stable file size
  waitForStableSize(filePath, async function(err, fileSize) {
    if (err) {
      log('WARNING: Could not read file, skipping: ' + filename);
      delete processing[filePath];
      return;
    }

    if (fileSize > MAX_FILE_SIZE) {
      log('WARNING: ' + filename + ' (' + formatBytes(fileSize) + ') exceeds 200MB limit, skipping.');
      delete processing[filePath];
      return;
    }

    log(filename + ' (' + formatBytes(fileSize) + ') — checking for duplicates...');

    try {
      const result = await importRecording({path:filePath, name:filename, size:fileSize}, async function(trackId) {
        const audioInfo = await readAudioMetadata(filePath);
        // Build track object
        var title = cleanTitle(filename);
        return {
          id:           trackId,
          title:        title,
          genre:        'Other',
          mood:         'Energetic',
          source:       'Suno',
          coverStyle:   pickCoverStyle({ title: title, genre: 'Other', mood: 'Energetic', source: 'Suno', fileName: filename }),
          prompt:       '',
          lyrics:       audioInfo.lyrics,
          importedAt:   Date.now(),
          duration:     audioInfo.duration,
          waveform:     [],
          created:      todayISO(),
          plays:        0,
          shared:       false,
          fileSize:     fileSize,
          fileName:     filename,
          autoImported: true,
          aiTags:       [],
          aiSummary:    '',
          aiMood:       '',
          aiGenre:      '',
          aiTheme:      '',
          aiEnergy:     '',
          aiVocalStyle: '',
          aiEra:        '',
          aiInstruments: [],
          aiExplicit:   false,
          aiMetadataVersion: 0,
          aiGeneratedAt: ''
        };
      });
      const track = result.track;
      log(result.duplicate
        ? 'Skipped existing recording "' + track.title + '"' + (track.deletedAt ? ' (in recycle bin)' : '')
        : 'Added "' + track.title + '" to SonicVault' + (track.lyrics ? ' (with lyrics)' : ''));

      if (!result.duplicate && track.importLink) {
        if (track.importLink.status === 'linked') log('Linked to ' + (track.importLink.projectId ? 'project' : 'Song Lab draft'));
        if (track.importLink.status === 'review') log('Review potential links in the song workspace');
      }

      // Move to imported/ subfolder
      var importedDir = path.join(path.dirname(filePath), 'imported');
      if (!fs.existsSync(importedDir)) fs.mkdirSync(importedDir);
      var dest = path.join(importedDir, filename);
      // Avoid collisions if same filename exists
      if (fs.existsSync(dest)) {
        dest = path.join(importedDir, require('node:crypto').randomUUID() + '_' + filename);
      }
      fs.renameSync(filePath, dest);
      log('Moved to imported/');

    } catch (e) {
      log('ERROR processing ' + filename + ': ' + e.message);
      console.error(e);
    }

    delete processing[filePath];
  });
}

// ─── Watcher setup ───────────────────────────────────────────────────────────
var chokidar = require('chokidar');

// Ensure watch folder exists
if (!fs.existsSync(WATCH_FOLDER)) {
  fs.mkdirSync(WATCH_FOLDER, { recursive: true });
  console.log('[SonicVault Watcher] Created watch folder: ' + WATCH_FOLDER);
}

console.log('[SonicVault Watcher] Monitoring: ' + WATCH_FOLDER);
console.log('[SonicVault Watcher] Ready — drop Suno downloads here');
console.log('');

var watcher = chokidar.watch(WATCH_FOLDER, {
  ignored:        [/(^|[/\\])\../, /[/\\]imported[/\\]/],  // ignore dotfiles and imported/ subfolder
  ignoreInitial:  true,   // don't process files already there at startup
  persistent:     true,
  awaitWriteFinish: {
    stabilityThreshold: DEBOUNCE_MS,
    pollInterval:       500
  }
});

watcher.on('add', function(filePath) {
  processFile(filePath);
});

watcher.on('error', function(err) {
  console.error('[SonicVault Watcher] Watcher error:', err);
});

process.on('SIGINT', function() {
  console.log('\n[SonicVault Watcher] Stopped.');
  watcher.close();
  process.exit(0);
});
