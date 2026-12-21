// Offline storage is local to this browser. Verification never fetches audio.
var _offlineNotice = '';
var _offlineUnused = null;
var _offlineEstimate = '';
var _offlinePersistent = null;
var _offlineEstimateRequest = 0;

function resetOfflineStorage() {
  stopSavingOffline();
  clearTimeout(_offlineTopUpTimer);
  _offlineUnused = null;
  _offlineEstimate = _offlineNotice = '';
  _offlineEstimateRequest++;
  var panel = document.getElementById('offline-storage');
  if (panel) {
    panel.hidden = true;
    panel.innerHTML = '';
  }
}

function toggleOfflineStorage() {
  var panel = document.getElementById('offline-storage');
  panel.hidden = !panel.hidden;
  renderOfflineStorage();
  if (panel.hidden) return;
  if (_offlineRun) {
    _offlineRun.inventory = true;
    return refreshOfflineEstimate();
  }
  return verifyDownloads(false);
}

async function refreshOfflineEstimate() {
  var panel = document.getElementById('offline-storage');
  var storage = navigator.storage;
  if (!panel || panel.hidden || !storage || !offlineOwner()) return;
  var request = ++_offlineEstimateRequest;
  var estimate = '', persistent = null;
  try {
    var info = await storage.estimate();
    if (info.quota > 0 && info.usage >= 0) {
      estimate = formatFileSize(info.usage) + ' of ' + formatFileSize(info.quota) + ' used by this site';
    }
  } catch (e) {}
  try { persistent = await storage.persisted(); } catch (e) {}
  if (request !== _offlineEstimateRequest) return;
  _offlineEstimate = estimate;
  _offlinePersistent = persistent;
  renderOfflineStorage();
}

async function protectOfflineDownloads() {
  if (!offlineOwner() || _offlineRun || !navigator.storage || !navigator.storage.persist) return;
  try { _offlinePersistent = await navigator.storage.persist(); } catch (e) { _offlinePersistent = false; }
  if (!_offlinePersistent) showToast('The browser declined persistent storage. Downloads may be cleared when space runs low.');
  renderOfflineStorage();
}

async function verifyDownloads(repair, id) {
  if (!offlineOwner() || _offlineRun || !offlineSupported()) return;
  if (repair && navigator.onLine === false) {
    showToast('Connect to repair downloads.');
    return;
  }
  var groups = keptPlaylists();
  if (id != null) {
    groups = groups.filter(function(pl) { return pl.id === id; });
    if (!groups.length) return;
  } else {
    _offlineUnused = null;
  }
  _offlineNotice = '';
  await checkOfflineFiles(groups, { deep:true, inventory:id == null, single:id != null, repair:repair });
  await refreshOfflineEstimate();
}

// Inventory the actual cache, including files whose local index was lost.
// Never remove a file just because it wasn't part of the last playlist saved.
async function inspectUnusedDownloads(cache, needed, run) {
  var unused = new Map();
  var keys = await cache.keys();
  for (var key of keys) {
    if (run.stopped) return;
    if (needed.has(offlineKey(key.url))) continue;
    var response = await cache.match(key);
    if (response) unused.set(key.url, (await response.blob()).size);
  }
  if (!run.stopped) _offlineUnused = unused;
}

function offlineCleanupReady() {
  return !window.svBootPending && _trackCacheReady && playlists.every(function(pl) {
    return !isPlaylistOffline(pl.id) || pl.rules || pl.tracks && pl.tracks.length
      || (pl.trackIds || []).length === getPlaylistTracks(pl).length;
  });
}

function offlineCleanupPlan(needed) {
  var urls = [], bytes = 0;
  if (_offlineUnused) _offlineUnused.forEach(function(size, url) {
    if (!needed.has(offlineKey(url))) { urls.push(url); bytes += size; }
  });
  var stale = Object.keys(_offline.playlists).filter(function(id) {
    return !playlists.some(function(pl) { return pl.id === id; });
  });
  return { urls:urls, bytes:bytes, stale:stale };
}

function unusedDownloadLabel(plan) {
  return plan.urls.length + ' unused download' + (plan.urls.length === 1 ? '' : 's') + ' (' + formatFileSize(plan.bytes) + ')';
}

function unavailablePlaylistLabel(plan) {
  return plan.stale.length + ' unavailable playlist' + (plan.stale.length === 1 ? '' : 's');
}

async function cleanUnusedDownloads() {
  if (!offlineOwner() || _offlineRun || !_offlineUnused || !offlineCleanupReady()) return;
  var plan = offlineCleanupPlan(offlineFilesFor(keptPlaylists()));
  if (!plan.urls.length && !plan.stale.length) return;
  var actions = [];
  if (plan.urls.length) actions.push('remove ' + unusedDownloadLabel(plan));
  if (plan.stale.length) actions.push('forget ' + unavailablePlaylistLabel(plan));
  if (!confirm('On this device, ' + actions.join(' and ') + '? This includes copies from the recycle bin. Your library will stay intact.')) return;
  _offlineUnused = null;
  await deleteOfflineCopies(plan.urls, plan.stale, 'Unused downloads cleared.', true);
}

function offlineRow(pl, disabled) {
  var progress = offlineProgress(pl);
  var issues = offlineTracksOf(pl).filter(function(t) { return _offlineIssues.has(offlineKey(t.audioURL)); });
  var detail = issues.map(function(t) {
    return '<li>' + esc(t.title || t.fileName || 'Untitled') + ' · ' + esc(_offlineIssues.get(offlineKey(t.audioURL))) + '</li>';
  }).join('');
  return '<div class="download-row"><div><strong>' + esc(pl.name) + '</strong>'
    + '<div class="offline-status">' + progress.saved + ' of ' + progress.total + ' saved · ' + formatFileSize(progress.bytes) + '</div>'
    + (detail ? '<ul>' + detail + '</ul>' : '') + '</div><div class="download-actions">'
    + (progress.saved < progress.total ? '<button class="sec-action" type="button" onclick="verifyDownloads(true,' + jsq(pl.id) + ')"' + disabled + '>Repair</button>' : '')
    + '<button class="sec-action" type="button" onclick="removePlaylistOffline(' + jsq(pl.id) + ')"' + disabled + '>Remove offline copy</button></div></div>';
}

function offlineRunStatus(run) {
  if (!run) return _offlineNotice;
  if (run.removing) return 'Removing downloads…';
  return run.checking ? 'Checking ' + run.index + ' of ' + run.total + ' files…'
    : 'Downloading ' + (run.index + 1) + ' of ' + run.total + ' files…';
}

function renderOfflineStorage() {
  var toggle = document.getElementById('offline-storage-toggle');
  var panel = document.getElementById('offline-storage');
  if (!toggle || !panel) return;
  toggle.hidden = !offlineOwner() || !offlineSupported();
  if (toggle.hidden) panel.hidden = true;
  toggle.setAttribute('aria-expanded', String(!panel.hidden));
  if (panel.hidden) return;
  var run = _offlineRun;
  var disabled = run ? ' disabled' : '';
  var groups = keptPlaylists();
  var files = offlineFilesFor(groups);
  var saved = 0, bytes = 0;
  files.forEach(function(track, url) {
    if (_offlineVerified.has(url)) { saved++; bytes += _offline.files[url]; }
  });
  var plan = offlineCleanupPlan(files);
  var protect = _offlinePersistent === true ? 'Persistent storage enabled'
    : _offlinePersistent === false ? 'The browser may clear downloads when space runs low.' : '';
  panel.innerHTML = '<div class="download-row"><div><strong>Offline storage</strong>'
    + '<div>' + saved + ' of ' + files.size + ' unique download' + (files.size === 1 ? '' : 's') + ' · ' + formatFileSize(bytes) + '</div>'
    + (_offlineEstimate ? '<div class="offline-status">' + esc(_offlineEstimate) + '</div>' : '')
    + '<div class="offline-status">' + protect + '</div></div><div class="download-actions">'
    + (_offlinePersistent === false && navigator.storage && navigator.storage.persist
      ? '<button type="button" class="sec-action" onclick="protectOfflineDownloads()"' + disabled + '>Request persistent storage</button>' : '')
    + '<button type="button" class="sec-action" onclick="verifyDownloads(false)"' + disabled + '>Verify downloads</button>'
    + (saved < files.size ? '<button type="button" class="sec-action primary" onclick="verifyDownloads(true)"' + disabled + '>Repair all</button>' : '')
    + '</div></div>'
    + '<div class="download-actions"><span class="offline-status" role="status" id="offline-job-status">' + esc(offlineRunStatus(run)) + '</span>'
    + (run && !run.removing ? '<button class="sec-action" type="button" onclick="stopSavingOffline()">Stop</button>' : '') + '</div>'
    + (_offlineSaveFailed ? '<p role="alert">Unable to save download details on this device.</p>' : '')
    + (groups.length ? groups.map(function(pl) { return offlineRow(pl, disabled); }).join('')
      : '<p class="offline-status">Choose Keep offline from a playlist’s menu to download its songs here.</p>')
    + (_offlineUnused && (plan.urls.length || plan.stale.length)
      ? '<div class="download-row"><div>' + unusedDownloadLabel(plan)
        + (plan.stale.length ? ' · ' + unavailablePlaylistLabel(plan) : '') + '</div>'
        + (offlineCleanupReady() ? '<button class="sec-action" type="button" onclick="cleanUnusedDownloads()"' + disabled + '>Clean unused downloads</button>'
          : '<span class="offline-status">Waiting for the library to load.</span>') + '</div>' : '');
}
