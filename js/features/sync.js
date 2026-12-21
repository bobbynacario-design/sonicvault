// The write-ahead queue between localStorage and Firestore, the per-track
// diff that feeds it, and the banner that owns up to unsaved changes.

var _offlineQueue = JSON.parse(localStorage.getItem('sv_offline_queue') || '{}');
// Keep retry details separate so older versions can still drain this queue.
// Store only timing, counts and a small set of reasons, never the server's text.
var _syncDetails = Object.create(null);
var _syncActive = new Map();
var _syncLastSaved = 0;
var _syncStorageError = false;
var _syncCacheRetries = new Map();
var _syncRenderPending = false;
var _writeSeq = 0;
var _queuedSeq = Object.create(null);
var _retryTimer = null;

try {
  var savedSyncInfo = JSON.parse(localStorage.getItem('sv_sync_info') || '{}');
  _syncLastSaved = Number(savedSyncInfo.lastSaved) || 0;
  getPendingWriteKeys().forEach(function(key) {
    var info = savedSyncInfo.entries && savedSyncInfo.entries[key];
    if (info && typeof info === 'object') _syncDetails[key] = info;
  });
} catch (e) {}

// The local library cache and the pending write log are separate. Either
// can hit quota first. A failed cache write must still reach the cloud.
function writeSyncCache(key, value) {
  try {
    localStorage.setItem('sv_' + key, value);
    _syncCacheRetries.delete(key);
  } catch (e) {
    _syncCacheRetries.set(key, value);
  }
}

function syncStorageProblem() {
  return _syncStorageError || _syncCacheRetries.size > 0;
}

function persistSyncInfo() {
  try {
    localStorage.setItem('sv_sync_info', JSON.stringify({lastSaved:_syncLastSaved, entries:_syncDetails}));
  } catch (e) {} // Optional history must not block the actual write.
}

function persistOfflineQueue() {
  try {
    localStorage.setItem('sv_offline_queue', JSON.stringify(_offlineQueue));
    _syncStorageError = false;
  } catch (e) {
    _syncStorageError = true;
    console.error('offline queue persist failed:', e);
  }
  persistSyncInfo();
}

function queueWrite(key, val, seq, batch) {
  // The library edits objects in place. Keep an immutable snapshot of what
  // this sequence is sending, even if the user edits it again mid-save.
  _offlineQueue[key] = JSON.parse(JSON.stringify(val));
  _queuedSeq[key] = seq;
  _syncDetails[key] = { queuedAt:Date.now(), attempts:0 };
  if (_syncCacheRetries.has(key)) _syncDetails[key].cachePending = true;
  if (batch) { batch.push(key); return; }
  persistOfflineQueue();
  renderSyncBanner();
}

function confirmWrite(key, seq) {
  if (_queuedSeq[key] !== seq) return;
  delete _offlineQueue[key];
  delete _queuedSeq[key];
  delete _syncDetails[key];
  _syncLastSaved = Date.now();
  persistOfflineQueue();
  if (!getPendingWriteKeys().length && _retryTimer) {
    clearTimeout(_retryTimer);
    _retryTimer = null;
  }
  renderSyncBanner();
}

// Older demo sessions queued a full playlist replacement on sign-in.
// Discard only unmistakable demo-only writes. Never replace an owner's
// cloud playlists with an empty list or touch mixed/private queues.
(function discardDemoPlaylistWrite() {
  var pending = _offlineQueue.playlists;
  if (!Array.isArray(pending) || !pending.length || !pending.every(function(pl) {
    return pl && Array.isArray(pl.trackIds) && pl.trackIds.length &&
      pl.trackIds.every(function(id) { return /^demo-cover-[0-7]$/.test(id); });
  })) return;
  delete _offlineQueue.playlists;
  delete _syncDetails.playlists;
  persistOfflineQueue();
  if (JSON.stringify(playlists) === JSON.stringify(pending)) {
    playlists = window.playlists = [];
    try { localStorage.removeItem('sv_playlists'); } catch (e) {}
  }
})();

// A queue left by the single-document build holds the entire tracks array
// under one key. Fan it out to per-track entries so nothing queued before
// this upgrade is lost.
(function migrateQueuedTracks() {
  var legacy = _offlineQueue.tracks;
  if (!Array.isArray(legacy)) return;
  delete _offlineQueue.tracks;
  delete _syncDetails.tracks;
  legacy.forEach(function(track) {
    if (!track || !track.id) return;
    _offlineQueue['track:' + track.id] = { kind: 'track', op: 'set', id: track.id, value: track };
  });
  persistOfflineQueue();
})();
// Track writes queued by the first lyric-sync build carry lyric timings in
// a shape Firestore rejects (see packLyricSync), so they failed on every
// retry. Convert them in place; the next flush then goes through.
(function migrateQueuedLyricSync() {
  var changed = false;
  Object.keys(_offlineQueue).forEach(function(key) {
    var entry = _offlineQueue[key];
    var value = entry && entry.kind === 'track' && entry.value;
    if (!value || !value.lyricSync || !Array.isArray(value.lyricSync.lines)) return;
    value.lyricSync = cloudSafeLyricSync(value.lyricSync);
    changed = true;
  });
  if (changed) {
    persistOfflineQueue();
  }
})();
// Recover a cache write that failed before a reload. The pending snapshot
// is the latest edit, even when the old cache still contains a valid value.
['settings','playlists','projects'].forEach(function(key) {
  if (!_syncDetails[key]?.cachePending || !_offlineQueue[key]) return;
  var snapshot = JSON.stringify(_offlineQueue[key]);
  writeSyncCache(key, snapshot);
  if (key === 'playlists') applyVaultPlaylists(JSON.parse(snapshot));
  if (key === 'settings') window.appSettings = JSON.parse(snapshot);
});

var _isOnline = navigator.onLine;

window.addEventListener('online', function() {
  _isOnline = true;
  flushOfflineQueue();
  renderSyncBanner();
});
window.addEventListener('offline', function() {
  _isOnline = false;
  renderSyncBanner();
});

// Pending writes are the one state the transient pill cannot carry: it is
// overwritten by the next operation, and the queue can outlive a reload.
function renderSyncBanner() {
  if (typeof renderImportSync === 'function') renderImportSync();
  if (typeof renderMaintenanceStatus === 'function') renderMaintenanceStatus();
  if (typeof renderSyncStatus === 'function') renderSyncStatus();
}

// The banner wraps to more lines as the viewport narrows, so its height has to
// be re-read on resize just like the player's -- a value measured once goes
// stale the moment the window changes and leaves the shell mis-sized.
function syncBannerHeightVar() {
  var el = document.getElementById('sync-banner');
  if (!el) return;
  // Fractional height: offsetHeight rounds, which left the shell a pixel off.
  var h = el.hidden ? 0 : el.getBoundingClientRect().height;
  document.documentElement.style.setProperty('--sync-banner-h', h + 'px');
}

function getPendingWriteKeys() {
  return Object.keys(_offlineQueue);
}

// Sync listeners use this so a confirmed-stale server copy cannot overwrite
// local work that has not been accepted yet.
window.svHasPendingWrite = function(key) {
  return Object.prototype.hasOwnProperty.call(_offlineQueue, key);
};

// ── Per-track sync ─────────────────────────────────────────────────────
// Tracks live in their own Firestore collection, one document each, so a
// play writes ~1KB instead of rewriting the whole library. persistTracks()
// stays the single choke point every caller already uses: it diffs the array
// against the last state the server confirmed and queues only what changed.
var _trackShadow = {};   // id -> fingerprint of the last server-confirmed state

function trackQueueKey(id) { return 'track:' + id; }

function hasPendingTrackWrite(id) {
  return Object.prototype.hasOwnProperty.call(_offlineQueue, trackQueueKey(id));
}

function queueTrackOp(op, id, track, batch) {
  var key = trackQueueKey(id);
  var seq = ++_writeSeq;
  queueWrite(key, { kind:'track', op:op, id:id, value:op === 'set' ? stripAudioData(track) : null }, seq, batch);
  if (!batch) pushQueued(key, _offlineQueue[key], seq);
}

// Diff the live array against server-confirmed state: writes for anything
// new or changed, deletes for anything that has gone.
function syncTrackDocs() {
  var batch = [];
  var seen = {};
  tracks.concat(deletedTracks).forEach(function(track) {
    if (!track || !track.id) return;
    seen[track.id] = 1;
    var pending = _offlineQueue[trackQueueKey(track.id)];
    if (pending ? pending.op === 'set' && trackFingerprint(pending.value) === trackFingerprint(track)
                : _trackShadow[track.id] === trackFingerprint(track)) return;
    queueTrackOp('set', track.id, track, batch);
  });
  Object.keys(_trackShadow).forEach(function(id) {
    var pending = _offlineQueue[trackQueueKey(id)];
    if (!seen[id] && (!pending || pending.op !== 'delete')) queueTrackOp('delete', id, null, batch);
  });
  // Write the whole selection once before starting any network operations.
  if (!batch.length) return;
  persistOfflineQueue();
  renderSyncBanner();
  batch.forEach(function(key) { pushQueued(key, _offlineQueue[key], _queuedSeq[key]); });
}

// Server state for the tracks collection. Anything with an unconfirmed local
// write wins, so a snapshot cannot wipe an edit still sitting in the queue.
window.svApplyRemoteTracks = function(remoteList) {
  var byId = {};
  (remoteList || []).forEach(function(track) {
    if (track && track.id) {
      byId[track.id] = track;
      _trackShadow[track.id] = trackFingerprint(track);
    }
  });
  Object.keys(_trackShadow).forEach(function(id) {
    if (!byId[id] && !hasPendingTrackWrite(id)) delete _trackShadow[id];
  });
  var seenLocal = new Set();
  tracks.concat(deletedTracks).forEach(function(track) {
    if (track && track.id && hasPendingTrackWrite(track.id)) {
      byId[track.id] = track;
      seenLocal.add(track.id);
    }
  });
  Object.values(_offlineQueue).forEach(function(entry) {
    if (!entry || entry.kind !== 'track') return;
    if (entry.op === 'delete') delete byId[entry.id];
    else if (entry.value && !seenLocal.has(entry.id)) byId[entry.id] = entry.value;
  });
  var next = Object.keys(byId).map(function(id) { return byId[id]; });
  next.sort(compareNewestFirst);
  applyVaultTracks(next);
  _tracksFromServer = true;
  cacheTracks(next);
  invalidateFilterCache();
};

function syncOwnerReady() {
  return !!window.fbOwnerUser && (typeof isVaultOwnerEmail !== 'function' || isVaultOwnerEmail(window.fbOwnerUser.email));
}

function syncPrivateView() {
  if (window._coverDemoActive || window._routeState && _routeState.mode !== 'app') return false;
  if (syncOwnerReady()) return true;
  try {
    return !_isOnline && window._signInAuth === 'unknown' && localStorage.getItem('sv_owner_hint') === '1';
  } catch (e) { return false; }
}

function resetSyncSession() {
  if (_retryTimer) clearTimeout(_retryTimer);
  _retryTimer = null;
  _syncActive.clear();
  if (typeof closeSyncDetails === 'function') closeSyncDetails();
}

function syncFailureCode(error) {
  var code = String(error && error.code || '').replace(/^firestore\//, '');
  if (/too large|maximum (?:allowed )?size|longer than .* bytes/i.test(String(error && error.message))) return 'size';
  if (['unauthenticated','permission-denied','resource-exhausted','invalid-argument','unavailable','deadline-exceeded'].includes(code)) return code;
  return 'unknown';
}

// Multiple saves may settle together. Refresh the banner once per turn.
function scheduleSyncRender() {
  if (_syncRenderPending) return;
  _syncRenderPending = true;
  Promise.resolve().then(function() {
    _syncRenderPending = false;
    renderSyncBanner();
  });
}

// Only one request per key. A newer edit replaces the queued snapshot and
// follows the active write immediately, regardless of that write's outcome.
async function pushQueued(key, entry, seq) {
  if (_syncActive.has(key) || !window.svHasPendingWrite(key)) return;
  if (!_isOnline || !syncOwnerReady() || window._coverDemoActive) return;
  var track = entry && entry.kind === 'track';
  var send = track ? (entry.op === 'delete' ? window.fbDeleteTrack : window.fbSaveTrack) : window.fbSave;
  if (!send) { scheduleRetry(); return; }
  var attempt = { seq:seq };
  _syncActive.set(key, attempt);
  var info = _syncDetails[key] || (_syncDetails[key] = {});
  info.attempts = (Number(info.attempts) || 0) + 1;
  info.attemptedAt = Date.now();
  scheduleSyncRender();
  var ok = false, reason = 'unknown';
  try {
    ok = track ? await send(entry.op === 'delete' ? entry.id : entry.value) : await send(key, entry);
  } catch (error) {
    reason = syncFailureCode(error);
  }
  if (_syncActive.get(key) !== attempt) return;
  _syncActive.delete(key);
  if (_queuedSeq[key] !== seq) {
    return pushQueued(key, _offlineQueue[key], _queuedSeq[key]);
  }
  if (!ok) {
    info.reason = reason;
    persistSyncInfo();
    scheduleRetry();
    scheduleSyncRender();
    return;
  }
  if (track) {
    if (entry.op === 'delete') delete _trackShadow[entry.id];
    else _trackShadow[entry.id] = trackFingerprint(entry.value);
  }
  confirmWrite(key, seq);
}

function flushOfflineQueue(onlyKey) {
  if (!_isOnline || !syncOwnerReady() || window._coverDemoActive) return;
  var keys = onlyKey == null ? getPendingWriteKeys() : [onlyKey];
  keys.forEach(function(key) {
    if (!window.svHasPendingWrite(key) || _syncActive.has(key)) return;
    if (_queuedSeq[key] == null) _queuedSeq[key] = ++_writeSeq;
    pushQueued(key, _offlineQueue[key], _queuedSeq[key]);
  });
}

function scheduleRetry() {
  if (_retryTimer || !_isOnline || !syncOwnerReady() || !getPendingWriteKeys().length) return;
  _retryTimer = setTimeout(function() {
    _retryTimer = null;
    flushOfflineQueue();
  }, 30000);
}

function retrySyncNow(key) {
  if (typeof key !== 'string') key = null;
  if (key == null && _retryTimer) { clearTimeout(_retryTimer); _retryTimer = null; }
  _syncCacheRetries.forEach(function(value, cacheKey) {
    if (key != null && key !== cacheKey) return;
    writeSyncCache(cacheKey, value);
    if (!_syncCacheRetries.has(cacheKey) && _syncDetails[cacheKey]) delete _syncDetails[cacheKey].cachePending;
  });
  if (_syncStorageError) persistOfflineQueue();
  flushOfflineQueue(key);
  renderSyncBanner();
}

window.svFlushQueue = function() { retrySyncNow(); };

function save(key, val) {
  writeSyncCache(key, JSON.stringify(val));
  var cleanVal = val;
  if (key === 'tracks' && Array.isArray(val)) {
    cleanVal = val.map(function(t) {
      var copy = Object.assign({}, t);
      delete copy.audioData;
      return copy;
    });
  }
  // Decoded peaks are device-local. Strip them on the way out so an old
  // settings object can never re-upload the cache this build just retired.
  if (key === 'settings' && val && typeof val === 'object' && val.waveformCache) {
    cleanVal = Object.assign({}, val);
    delete cleanVal.waveformCache;
  }
  var seq = ++_writeSeq;
  queueWrite(key, cleanVal, seq);
  pushQueued(key, _offlineQueue[key], seq);
}
