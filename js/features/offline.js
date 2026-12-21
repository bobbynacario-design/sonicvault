// Device-only copies. sw.js serves this cache before the rolling playback cache.
var OFFLINE_CACHE_NAME = 'sv-offline-v1';
var OFFLINE_PROBE_PARAM = 'sv-offline';
var OFFLINE_TOPUP_DELAY_MS = 20000;
var _offline = loadOfflineState();
var _offlineVerified = new Set();
var _offlineErrors = new Set();
var _offlineIssues = new Map();
var _offlineRun = null;
var _offlineTopUpTimer = null;
var _offlineSaveFailed = false;

function loadOfflineState() {
  var saved;
  try { saved = JSON.parse(localStorage.getItem('sv_offline')); } catch (e) {}
  saved = saved || {};
  return { playlists:saved.playlists || {}, files:saved.files || {}, checksums:saved.checksums || {} };
}

function saveOfflineState() {
  try {
    localStorage.setItem('sv_offline', JSON.stringify(_offline));
    _offlineSaveFailed = false;
  } catch (e) { _offlineSaveFailed = true; }
}

function offlineSupported() {
  return 'caches' in window && 'serviceWorker' in navigator;
}

function offlineOwner() {
  if (_coverDemoActive || _routeState.mode !== 'app') return false;
  if (window.fbOwnerUser) return true;
  // Match the cached vault's first paint when the auth module cannot load.
  try {
    return navigator.onLine === false && typeof _signInAuth !== 'undefined'
      && _signInAuth === 'unknown' && localStorage.getItem(OWNER_HINT_KEY) === '1';
  } catch (e) { return false; }
}

function isPlaylistOffline(id) {
  return _offline.playlists[id] === true;
}

function offlineTracksOf(pl) {
  return getPlaylistTracks(pl).filter(function(track) { return /^https?:/.test(track.audioURL || ''); });
}

function keptPlaylists() {
  return playlists.filter(function(pl) { return isPlaylistOffline(pl.id); });
}

// Cache API keys use absolute, encoded URLs and ignore fragments.
function offlineKey(url) {
  try { return new URL(url).href.split('#')[0]; } catch (e) { return url; }
}

function offlineFilesFor(groups) {
  var files = new Map();
  groups.forEach(function(pl) {
    offlineTracksOf(pl).forEach(function(track) { files.set(offlineKey(track.audioURL), track); });
  });
  return files;
}

function offlineProgress(pl) {
  var list = offlineTracksOf(pl);
  var saved = list.filter(function(track) { return _offlineVerified.has(offlineKey(track.audioURL)); });
  var bytes = 0;
  new Set(saved.map(function(track) { return offlineKey(track.audioURL); })).forEach(function(url) {
    bytes += _offline.files[url];
  });
  return { total:list.length, saved:saved.length, bytes:bytes };
}

function forgetOfflineFile(url) {
  delete _offline.files[url];
  delete _offline.checksums[url];
  _offlineVerified.delete(url);
  _offlineIssues.delete(url);
}

// Older copies have no checksum. Establish their baseline on the first
// full check. Routine top-ups only read the blob size unless a check failed.
async function inspectOfflineAudio(response, deep, expected) {
  if (!response) return { issue:'Missing' };
  if (response.status !== 200 || response.headers.has('Content-Range')) {
    return { issue:response.status === 206 || response.status === 200 ? 'Partial file' : 'HTTP ' + response.status };
  }
  var type = (response.headers.get('Content-Type') || '').split(';')[0].trim();
  if (!/^(audio\/.+|video\/.+|application\/(ogg|octet-stream))$/i.test(type)) return { issue:'Unexpected file type' };
  var blob;
  try {
    blob = await response.blob();
    if (!blob.size) return { issue:'Empty file' };
    var length = response.headers.get('Content-Length');
    if (length !== null && !response.headers.has('Content-Encoding') && Number(length) !== blob.size) {
      return { issue:'Size mismatch' };
    }
    var checksum;
    if (deep) {
      var bytes = new Uint8Array(await blob.arrayBuffer());
      var prefix = String.fromCharCode.apply(null, bytes.subarray(0, 128)).trimStart();
      if (/^(?:<!doctype|<html|<\?xml|\{")/i.test(prefix)) return { issue:'Unexpected file type' };
      checksum = playlistCRC(bytes);
    }
    if (deep && expected != null && expected !== checksum) return { issue:'Checksum mismatch' };
    return { blob:blob, checksum:checksum };
  } catch (e) { return { issue:'Unreadable file' }; }
}

function recordOfflineFile(url, result) {
  if (result.issue) {
    delete _offline.files[url];
    _offlineVerified.delete(url);
    _offlineIssues.set(url, result.issue);
    return;
  }
  _offline.files[url] = result.blob.size;
  if (result.checksum != null) _offline.checksums[url] = result.checksum;
  _offlineVerified.add(url);
  _offlineIssues.delete(url);
}

async function downloadForOffline(cache, url, run) {
  var source = url + (url.includes('?') ? '&' : '?') + OFFLINE_PROBE_PARAM + '=1';
  var controller = run.controller = new AbortController();
  var timeout = setTimeout(function() { controller.abort(); }, 120000);
  try {
    var response = await fetch(source, { cache:'no-store', signal:controller.signal });
    var result = await inspectOfflineAudio(response, true);
    if (run.stopped || controller.signal.aborted) return { issue:'Download timed out' };
    if (!result.issue) {
      await cache.put(url, new Response(result.blob, {
        headers:{ 'Content-Type':result.blob.type, 'Content-Length':String(result.blob.size) }
      }));
    }
    return result;
  } catch (e) {
    return { issue:controller.signal.aborted ? 'Download timed out'
      : e.name === 'QuotaExceededError' ? 'Storage full' : 'Download failed' };
  } finally {
    clearTimeout(timeout);
    run.controller = null;
  }
}

async function savePlaylistOffline(id, quiet) {
  var pl = playlists.find(function(item) { return item.id === id; });
  if (!pl || _offlineRun || !offlineSupported() || !offlineOwner()) return;
  if (navigator.onLine === false && !quiet) {
    showToast('You’re offline. Connect to save this playlist.');
    return;
  }
  if (!isPlaylistOffline(id)) {
    _offline.playlists[id] = true;
    saveOfflineState();
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().then(function(granted) {
        _offlinePersistent = granted;
      }).catch(function() {});
    }
  }
  await checkOfflineFiles([pl], { repair:true, quiet:quiet });
}

function updateOfflineRun(run) {
  // Keep the Stop button stable while iterating large libraries.
  var status = document.getElementById('offline-job-status');
  if (run.started && status) status.textContent = offlineRunStatus(run);
  else if (!run.started) renderOfflineStorage();
  if (run.playlistId) renderOfflineControls(run.playlistId);
  run.started = true;
}

// One job across playlists so a shared file is only checked or repaired once.
async function checkOfflineFiles(groups, options) {
  if (_offlineRun || !offlineSupported() || !offlineOwner()) return;
  var files = offlineFilesFor(groups);
  var run = _offlineRun = { playlistId:groups.length === 1 ? groups[0].id : null,
    total:files.size, index:0, stopped:false, checking:true };
  var missing = [];
  _offlineNotice = '';
  groups.forEach(function(pl) { _offlineErrors.delete(pl.id); });
  try {
    updateOfflineRun(run);
    var cache = await caches.open(OFFLINE_CACHE_NAME);
    for (var url of files.keys()) {
      if (run.stopped) break;
      var cached = await cache.match(url);
      var result = await inspectOfflineAudio(cached, options.deep || !_offlineVerified.has(url) || _offlineIssues.has(url), _offline.checksums[url]);
      if (run.stopped) break;
      recordOfflineFile(url, result);
      if (result.issue) missing.push(url);
      run.index++;
      if (options.deep) updateOfflineRun(run);
    }
    if ((options.inventory || run.inventory) && !run.stopped) {
      try { await inspectUnusedDownloads(cache, files, run); }
      catch (e) { run.inventoryFailed = true; }
    }
    run.checking = false;
    run.total = missing.length;
    for (run.index = 0; options.repair && run.index < missing.length; run.index++) {
      if (run.stopped || navigator.onLine === false) break;
      updateOfflineRun(run);
      var key = missing[run.index];
      var downloaded = await downloadForOffline(cache, key, run);
      if (run.stopped && downloaded.issue) break;
      recordOfflineFile(key, downloaded);
      saveOfflineState();
    }
    if (options.deep && !run.stopped) {
      var failed = missing.filter(function(url) { return !_offlineVerified.has(url); }).length;
      _offlineNotice = files.size + ' checked · ' + (failed ? failed + (failed === 1 ? ' needs' : ' need') + ' attention' : 'No problems found');
      if (options.single) _offlineNotice = groups[0].name + ' · ' + _offlineNotice;
      if (run.inventoryFailed) _offlineNotice += ' · Could not list unused downloads.';
    }
  } catch (e) {
    groups.forEach(function(pl) { _offlineErrors.add(pl.id); });
    files.forEach(function(track, url) { _offlineVerified.delete(url); });
    _offlineNotice = 'Cannot access offline storage. Try again.';
    console.warn('Offline storage unavailable', e);
  } finally {
    if (run.stopped) _offlineNotice = 'Stopped. Completed downloads are still saved.';
    saveOfflineState();
    _offlineRun = null;
    groups.forEach(function(pl) { renderOfflineControls(pl.id); });
    renderPlaylists();
    if (!options.deep) refreshOfflineEstimate();
  }
  if (!options.quiet && !options.deep && groups.length === 1) {
    var pl = groups[0];
    var progress = offlineProgress(pl);
    showToast(_offlineErrors.has(pl.id) ? 'Cannot access offline storage. Try again.'
      : run.stopped ? 'Stopped. ' + progress.saved + ' of ' + progress.total + ' songs saved.'
      : progress.saved < progress.total ? progress.saved + ' of ' + progress.total + ' songs saved. Try again for the rest.'
      : '“' + pl.name + '” is ready offline');
  }
}

function stopSavingOffline() {
  if (!_offlineRun) return;
  clearTimeout(_offlineTopUpTimer);
  _offlineRun.stopped = true;
  if (_offlineRun.controller) _offlineRun.controller.abort();
}

async function removePlaylistOffline(id) {
  var pl = keptPlaylists().find(function(item) { return item.id === id; });
  if (!pl || !offlineOwner()) return;
  if (_offlineRun) {
    showToast('Stop the download before removing the offline copy.');
    return;
  }
  if (!_trackCacheReady || window.svBootPending) {
    showToast('Wait for the library to load before removing downloads.');
    return;
  }
  var needed = offlineFilesFor(keptPlaylists().filter(function(item) { return item !== pl; }));
  var urls = Array.from(offlineFilesFor([pl]).keys()).filter(function(url) { return !needed.has(url); });
  await deleteOfflineCopies(urls, [id], 'Removed the offline copy of “' + pl.name + '”');
}

async function deleteOfflineCopies(urls, ids, success, cleanup) {
  if (_offlineRun || !offlineOwner()) return;
  var run = _offlineRun = { removing:true };
  try {
    renderOfflineStorage();
    var cache = await caches.open(OFFLINE_CACHE_NAME);
    // Sync may have changed membership while the cache was opening.
    var protectedFiles = offlineFilesFor(keptPlaylists().filter(function(pl) {
      return cleanup || !ids.includes(pl.id);
    }));
    for (var url of urls) {
      if (run.stopped) return;
      if (protectedFiles.has(offlineKey(url))) continue;
      await cache.delete(url);
      forgetOfflineFile(url);
    }
    if (run.stopped) return;
    ids.forEach(function(id) {
      if (cleanup && playlists.some(function(pl) { return pl.id === id; })) return;
      delete _offline.playlists[id];
      _offlineErrors.delete(id);
    });
    _offlineNotice = success;
    showToast(success);
  } catch (e) {
    _offlineNotice = 'Could not remove the offline copy. Check storage and try again.';
    showToast(_offlineNotice);
  } finally {
    saveOfflineState();
    _offlineRun = null;
    ids.forEach(renderOfflineControls);
    renderPlaylists();
    refreshOfflineEstimate();
  }
}

function scheduleOfflineTopUp() {
  clearTimeout(_offlineTopUpTimer);
  _offlineTopUpTimer = setTimeout(async function() {
    if (_offlineRun || !offlineSupported() || !offlineOwner()) return;
    var groups = keptPlaylists();
    if (groups.length) await checkOfflineFiles(groups, { repair:true, quiet:true });
  }, OFFLINE_TOPUP_DELAY_MS);
}

window.addEventListener('online', scheduleOfflineTopUp);

// The button and line in the playlist dialog (#offline-<id>).
function offlineControlsHTML(pl) {
  if (!offlineSupported()) return '';
  return '<div class="offline-controls" id="offline-' + attr(pl.id) + '">' + offlineControlsInner(pl) + '</div>';
}

function offlineControlsInner(pl) {
  var id = pl.id;
  if (_offlineRun && _offlineRun.removing) return '<span class="offline-status">Removing downloads…</span>';
  if (_offlineRun && (_offlineRun.playlistId === id || (!_offlineRun.playlistId && isPlaylistOffline(id)))) {
    if (_offlineRun.checking) return '<span class="offline-status">Checking offline files…</span>'
      + '<button type="button" class="sec-action" onclick="stopSavingOffline()">Stop</button>';
    return '<span class="offline-status">Saving ' + Math.min(_offlineRun.index + 1, _offlineRun.total) + ' of ' + _offlineRun.total + ' songs for offline…</span>'
      + '<button type="button" class="sec-action" onclick="stopSavingOffline()">Stop</button>';
  }
  if (!isPlaylistOffline(id)) {
    var count = offlineTracksOf(pl).length;
    return '<button type="button" class="sec-action has-icon" onclick="savePlaylistOffline(' + jsq(id) + ')"' + (count ? '' : ' disabled') + '>' + icon('download') + 'Keep offline</button>'
      + '<span class="offline-status">' + (count ? 'Saves its ' + count + ' song' + (count === 1 ? '' : 's') + ' to this device.' : 'No songs to save yet.') + '</span>';
  }
  var progress = offlineProgress(pl);
  if (!progress.total) return '<span class="offline-status">No songs to save yet.</span>';
  if (_offlineErrors.has(id)) {
    return '<span class="offline-status">Offline storage unavailable.</span>'
      + '<button type="button" class="sec-action" onclick="savePlaylistOffline(' + jsq(id) + ')">Retry</button>';
  }
  var done = progress.total > 0 && progress.saved === progress.total;
  return '<span class="offline-status' + (done ? ' is-ready' : '') + '">' + (done
      ? 'Offline on this device · ' + progress.total + ' song' + (progress.total === 1 ? '' : 's') + ' · ' + formatFileSize(progress.bytes)
      : progress.saved + ' of ' + progress.total + ' songs saved for offline') + '</span>'
    + (done ? '' : '<button type="button" class="sec-action" onclick="savePlaylistOffline(' + jsq(id) + ')">Save the rest</button>')
    + '<button type="button" class="sec-action" onclick="removePlaylistOffline(' + jsq(id) + ')">Remove offline copy</button>';
}

function renderOfflineControls(id) {
  var el = document.getElementById('offline-' + id);
  var pl = getPlaylistById(id);
  if (el && pl) el.innerHTML = offlineControlsInner(pl);
}
