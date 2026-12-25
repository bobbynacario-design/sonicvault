// What a vault export is: the backup file's format and validation, and the
// M3U playlist text for players outside the app.
// Pure: no DOM, no app state, nothing outside js/data.

// ── Vault backup ───────────────────────────────────────────────────────
// Restore uses the same JSON format for standalone files and audio ZIPs.
var BACKUP_FORMAT = 1;

function backupStamp() {
  var d = new Date();
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate())
    + '-' + pad(d.getHours()) + pad(d.getMinutes());
}

function safeFileName(name) {
  var clean = String(name || '').trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return clean || 'sonicvault';
}

// Only http(s) sources go into a playlist file. Legacy base64 tracks would
// produce a multi-megabyte line that no player will open.
function getExportableTracks(list) {
  return list.filter(function(track) { return /^https?:/i.test(String(track.audioURL || '')); });
}

function buildM3U(list, name) {
  var lines = ['#EXTM3U'];
  if (name) lines.push('#PLAYLIST:' + String(name).replace(/[\r\n]+/g, ' '));
  list.forEach(function(track) {
    var seconds = Math.round(Number(track.duration) || 0) || -1;
    var title = String(track.title || 'Untitled').replace(/[\r\n]+/g, ' ');
    lines.push('#EXTINF:' + seconds + ',' + title);
    lines.push(track.audioURL);
  });
  return lines.join('\n') + '\n';
}

function validBackupId(id) {
  return typeof id === 'string' && !!id.trim() && !/[/\x00-\x1f]|^\.{1,2}$|^__.*__$/.test(id)
    && !Object.prototype.hasOwnProperty.call(Object.prototype, id);
}

function validateBackup(data) {
  function object(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }
  if (!object(data)) return 'That file is not a SonicVault backup';
  if (data.app !== undefined && data.app !== 'sonicvault') return 'That backup came from a different app';
  if (data.format !== undefined) {
    if (typeof data.format === 'object' || !/^[1-9]\d*$/.test(String(data.format))) return 'Invalid backup format';
    if (Number(data.format) > BACKUP_FORMAT) return 'That backup was written by a newer version of SonicVault';
  }
  if (!Array.isArray(data.tracks) || !Array.isArray(data.playlists)) return 'That backup is missing its tracks or playlists';
  function invalidRows(rows) {
    var ids = new Set();
    return rows.some(function(row) {
      if (!object(row) || !validBackupId(row.id) || ids.has(row.id)) return true;
      ids.add(row.id);
      return false;
    });
  }
  if (invalidRows(data.tracks) || invalidRows(data.playlists)) return 'Invalid or duplicate song or playlist IDs in the backup';
  if (data.settings !== undefined && (!object(data.settings) || Object.prototype.hasOwnProperty.call(data.settings,'__proto__'))) return 'Invalid settings in the backup';
  if (data.projects !== undefined && (!Array.isArray(data.projects) || invalidRows(data.projects))) return 'Invalid song projects in the backup';
  for (var track of data.tracks) {
    if (['title','fileName','genre','mood','lyrics','prompt','audioURL','instrumentalURL','coverURL','audioData'].some(function(key) {
      return track[key] != null && typeof track[key] !== 'string';
    })) return 'Invalid song details in the backup';
    for (var url of [track.audioURL,track.instrumentalURL]) {
      if (!url) continue;
      try {
        if (!/^https?:\/\//i.test(url) || !new URL(url).hostname) return 'Invalid audio link in the backup';
      } catch (e) { return 'Invalid audio link in the backup'; }
    }
    // A cover is only ever fetched from the picture host.
    if (track.coverURL && !songCoverURL(track)) return 'Invalid cover link in the backup';
    if (track.audioData && !/^data:audio\/[^,]+,.+/i.test(track.audioData)) return 'Invalid embedded audio in the backup';
  }
  for (var pl of data.playlists) {
    if (pl.name != null && typeof pl.name !== 'string') return 'Invalid playlist name in the backup';
    if (pl.trackIds !== undefined && (!Array.isArray(pl.trackIds) || !pl.trackIds.every(validBackupId))) {
      return 'Invalid playlist song references in the backup';
    }
    if (pl.rules != null && !object(pl.rules)) return 'Invalid smart playlist rules in the backup';
    if (pl.tracks != null && (!Array.isArray(pl.tracks) || pl.tracks.some(function(t) { return !object(t) || !validBackupId(t.id); }))) {
      return 'Invalid playlist songs in the backup';
    }
  }
  return '';
}

// Compare JSON values independently of the order in which Firestore returns fields.
function sameBackupValue(a,b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  var keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(function(key) {
    return Object.prototype.hasOwnProperty.call(b,key) && sameBackupValue(a[key],b[key]);
  });
}

function backupChanges(before, after) {
  var current = new Map(before.map(function(row) { return [row.id,row]; }));
  var result = { before:before.length, after:after.length, added:[], updated:[], removed:[], recycled:[], restored:[] };
  for (var row of after) {
    var old = current.get(row.id);
    current.delete(row.id);
    if (!old) result.added.push(row);
    else if (!old.deletedAt && row.deletedAt) result.recycled.push(row);
    else if (old.deletedAt && !row.deletedAt) result.restored.push(row);
    else if (!sameBackupValue(old,row)) result.updated.push(row);
  }
  result.removed = Array.from(current.values());
  return result;
}

function backupPreview(current, incoming) {
  var projects = incoming.projects === undefined ? current.projects : incoming.projects;
  var active = new Set(incoming.tracks.filter(function(t) { return !t.deletedAt; }).map(function(t) { return t.id; }));
  var missing = [];
  function check(name,ids) {
    var count = ids.filter(function(id) { return !active.has(id); }).length;
    if (count) missing.push({ name:name, count:count });
  }
  incoming.playlists.forEach(function(pl) {
    if (!pl.deletedAt && !pl.rules) check(pl.name || 'Untitled playlist',pl.trackIds || []);
  });
  projects.forEach(function(p) { check(p.title || 'Untitled project',p.takes || []); });
  function recycleCount(snapshot) {
    return snapshot.tracks.concat(snapshot.playlists).filter(function(item) { return item.deletedAt; }).length;
  }
  var noAudio = incoming.tracks.filter(function(t) { return !vaultAudioSource(t); });
  var counts = incoming.counts || {};
  var actual = {tracks:active.size,playlists:incoming.playlists.filter(function(p) { return !p.deletedAt; }).length,
    projects:projects.length,recycled:recycleCount(incoming)};
  return {
    tracks:backupChanges(current.tracks,incoming.tracks),
    playlists:backupChanges(current.playlists,incoming.playlists),
    projects:backupChanges(current.projects,projects),
    keepProjects:incoming.projects === undefined,
    settingsChanged:incoming.settings !== undefined && !sameBackupValue(current.settings,stripVaultSecrets(incoming.settings)),
    active:actual, recycledBefore:recycleCount(current), missing:missing, noAudio:noAudio,
    countMismatch:Object.keys(actual).some(function(key) { return counts[key] != null && counts[key] !== actual[key]; })
  };
}
