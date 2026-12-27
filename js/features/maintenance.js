// Owner-only, on-demand diagnostics. Results are keyed by the exact
// audio source so replacing a broken link clears its old diagnosis.
var _healthChecks = new Map();
var _healthScan = null;
var _healthCategory = '';
var _healthShares = null;
var _vaultZip = null;
var _vaultZipMessage = '';

function maintenanceOwner() {
  return window.fbOwnerUser && !_coverDemoActive && _routeState.mode === 'app' ? window.fbOwnerUser.uid : '';
}

function resetMaintenance() {
  if (typeof cancelRestorePreview === 'function') cancelRestorePreview();
  if (_healthScan) _healthScan.controller.abort();
  if (_vaultZip) _vaultZip.controller.abort();
  _healthChecks.clear();
  _healthCategory = '';
  _healthShares = null;
  _vaultZipMessage = '';
  if (_activeView === 'manage' || !maintenanceOwner()) renderLibraryHealth();
  renderVaultZip();
  renderCloudStorage();
}

function rememberBackup(kind) {
  var uid = maintenanceOwner();
  if (!uid) return;
  try { localStorage.setItem('sv_export_' + uid + '_' + kind,new Date().toISOString()); } catch (e) {}
  renderMaintenanceStatus();
}

function lastBackup(kind) {
  try {
    var saved = localStorage.getItem('sv_export_' + maintenanceOwner() + '_' + kind);
    if (saved && Number.isFinite(Date.parse(saved))) return new Date(saved).toLocaleString();
  } catch (e) {}
  return 'None recorded';
}

function renderMaintenanceStatus() {
  var root = document.getElementById('maintenance-status');
  if (!root || !maintenanceOwner()) return;
  var count = getPendingWriteKeys().length;
  var ai = 'Connect the AI worker';
  if (_aiConfig && _aiConfig.endpoint) {
    ai = _costs.error ? 'Usage unavailable' : 'Checking usage…';
    if (!_costs.error && _costs.data && !_costs.data.rows?.length) ai = 'No usage recorded';
    else if (!_costs.error && _costs.data && _costs.data.today) {
      var summary = summarizeCosts(_costs.data.rows || [],_costs.data.today);
      ai = costInt(summary.calls) + ' calls overall · ' + fmtUsd(summary.month) + ' this month';
    }
  }
  var links = _healthShares ? _healthShares.text : 'Check live songs, playlists and artist pages';
  root.innerHTML = '<div class="maintenance-line"><span>Cloud sync · ' + (navigator.onLine === false ? 'Offline · ' : '') + count + ' pending</span>'
    + '<button class="sec-action" onclick="openSyncDetails()">Sync details</button>'
    + (count ? '<button class="sec-action" onclick="retrySyncNow()">Retry sync</button>' : '') + '</div>'
    + '<div class="maintenance-line"><span>AI usage · ' + esc(ai) + '</span>'
    + (_aiConfig && _aiConfig.endpoint ? '<button class="sec-action" onclick="openCostBreakdown()">View costs</button>' : '') + '</div>'
    + '<div class="maintenance-line"><span>Public links · ' + esc(links) + '</span>'
    + '<button class="sec-action" onclick="checkHealthShares()"' + (_healthShares && _healthShares.busy ? ' disabled' : '') + '>Check links</button></div>'
    + '<div class="maintenance-line"><span>Last exports on this device<br>Audio ZIP · ' + esc(lastBackup('zip')) + '<br>JSON · ' + esc(lastBackup('json')) + '</span>'
    + '<button class="sec-action" onclick="goToBackup()">Backup options</button></div>';
}

function renderCloudStorage() {
  var root = document.getElementById('cloud-storage');
  if (!root) return;
  var summary = document.getElementById('cloud-storage-summary');
  root.hidden = _activeView !== 'backup' || !maintenanceOwner() || !syncOwnerReady();
  if (root.hidden) { summary.textContent = ''; return; }
  function describe(usage) {
    return usage.files + (usage.files === 1 ? ' link' : ' links') + ' · ' + formatFileSize(usage.bytes)
      + (usage.unknown ? ' + ' + usage.unknown + ' unknown sizes' : '');
  }
  summary.textContent = 'Active songs · ' + describe(cloudAudioUsage(tracks))
    + ' · Recycle bin only · ' + describe(cloudAudioUsage(deletedTracks, tracks))
    + '. Estimates include instrumentals and saved takes. Account usage may differ.';
}

function goToBackup() {
  switchView('backup');
}

async function checkHealthShares() {
  if (!maintenanceOwner() || (_healthShares && _healthShares.busy)) return;
  var check = _healthShares = { busy:true, text:'Checking…' };
  renderMaintenanceStatus();
  try {
    var rows = await window.fbListShares();
    function count(kind) { return rows.filter(function(r) { return r.kind === kind; }).length; }
    check.text = rows.length + ' live · ' + count('track') + ' songs · ' + count('playlist') + ' playlists · ' + count('artist') + ' artist pages · checked ' + new Date().toLocaleTimeString();
  } catch (e) { check.text = 'Could not verify live links'; }
  check.busy = false;
  renderMaintenanceStatus();
}

function selectHealthCategory(key) {
  _healthCategory = _healthCategory === key ? '' : key;
  renderLibraryHealth();
}

function renderLibraryManage() {
  // Health and Tidy share the only duplicate scan on this page.
  var pairs = maintenanceOwner() ? findDuplicates(tracks) : [];
  document.getElementById('manage-demo').hidden = !_coverDemoActive;
  renderLibraryHealth(pairs);
  document.getElementById('manage-tidy').innerHTML = foldHTML('tidy', 'Tidy up', '<div id="tidy-card"></div>');
  renderTidy(pairs);
}

function renderLibraryHealth(pairs) {
  var root = document.getElementById('library-health');
  if (!root) return;
  root.hidden = !maintenanceOwner();
  if (root.hidden) { root.innerHTML = ''; return; }
  var report = healthReport(tracks,trackHasArt,_healthChecks,pairs);
  var storage = cloudAudioUsage(tracks.concat(deletedTracks));
  var labels = { duplicates:'Possible duplicates', artwork:'Missing artwork', lyrics:'Missing lyrics', metadata:'Incomplete metadata', unavailable:'Unavailable audio', uncertain:'Could not verify' };
  var selected = report[_healthCategory];
  var found = Object.keys(labels).filter(function(key) { return report[key].length; }).map(function(key) {
    return report[key].length + ' ' + labels[key].toLowerCase();
  });
  root.innerHTML = foldHTML('health', 'Library health', '<div class="section-inner"><div class="section-head"><div><div class="section-title">Library health</div>'
    + '<div class="section-sub">Choose a category to review songs. Artwork reflects this device. Audio checks contact each file host.</div></div>'
    + '<button class="sec-action primary" onclick="toggleAudioCheck()">' + (_healthScan ? 'Cancel check' : 'Check audio') + '</button></div>'
    + '<div id="health-progress" role="status" class="section-sub"></div>'
    + '<div class="maintenance-tiles">' + Object.keys(labels).map(function(key) {
      return '<button class="health-tile" aria-pressed="' + (_healthCategory === key) + '" data-category="' + key + '" onclick="selectHealthCategory(this.dataset.category)">'
        + '<span class="health-val">' + report[key].length + '</span><span class="health-label">' + labels[key] + '</span></button>';
    }).join('') + '</div>'
    + (selected && selected.length && (_healthCategory === 'duplicates' || _healthCategory === 'lyrics')
      ? '<button class="sec-action" onclick="reviewHealthIssues()">Review in Tidy up</button>' : '')
    + (selected ? '<div class="maintenance-results"><strong>' + labels[_healthCategory] + '</strong>'
      + (selected.length ? selected.map(function(row) {
        var t = row.track;
        var cover = _healthCategory === 'artwork';
        return '<div class="maintenance-line"><span>' + esc(t.title || 'Untitled') + '<br><small>' + esc(row.note) + '</small></span>'
          + '<button class="sec-action" data-id="' + attr(t.id) + '" onclick="' + (cover ? 'openReleaseCover' : 'openEditTrack') + '(this.dataset.id)">' + (cover ? 'Create cover' : 'Edit song') + '</button></div>';
      }).join('') : '<p class="section-sub">No matching issues.</p>') + '</div>' : '')
    + '<div class="maintenance-line"><span>Cloudinary audio · ' + formatFileSize(storage.bytes) + ' recorded across ' + storage.files + ' unique links'
    + (storage.unknown ? ' · ' + storage.unknown + ' sizes unknown' : '') + '<br><small>Estimate includes the recycle bin. Transformed files and account quotas are excluded.</small></span>'
    + '<button class="sec-action" onclick="goToBackup()">Review storage</button></div>'
    + '<div id="maintenance-status"></div></div>', found.join(' · ') || 'Nothing to fix');
  renderAudioCheckProgress(report.unchecked);
  renderMaintenanceStatus();
}

function reviewHealthIssues() {
  setFoldOpen('tidy', true);
  _tidy.open[_healthCategory] = true;
  renderTidy();
  var section = document.getElementById('tidy-' + _healthCategory);
  if (section) section.scrollIntoView({block:'start'});
}

function renderAudioCheckProgress(unchecked) {
  var el = document.getElementById('health-progress');
  if (!el) return;
  if (_healthScan) setFoldSummary('health', 'Checking audio · ' + _healthScan.done + ' of ' + _healthScan.total + ' files');
  el.textContent = _healthScan ? 'Checking audio · ' + _healthScan.done + ' of ' + _healthScan.total + ' files'
    : unchecked ? unchecked + ' audio references not checked yet.' : 'No unchecked remote audio references.';
}

async function checkAudioSource(url, signal) {
  if (!/^https?:\/\//i.test(url)) return 'unknown';
  var controller = new AbortController();
  var stop = function() { controller.abort(); };
  signal.addEventListener('abort',stop);
  var timeout = setTimeout(stop,12000);
  try {
    var response = await fetch(url,{ signal:controller.signal, credentials:'omit', cache:'no-store', headers:{Range:'bytes=0-63'} });
    var status = audioResponseStatus(response);
    if (status !== 'ok') return status;
    if (!response.body) return 'unknown';
    var chunk = await response.body.getReader().read();
    return chunk.done || !chunk.value.length ? 'empty file' : 'ok';
  } catch (e) { return 'unknown'; }
  finally {
    stop();
    clearTimeout(timeout);
    signal.removeEventListener('abort',stop);
  }
}

async function toggleAudioCheck() {
  if (_healthScan) { _healthScan.controller.abort(); return; }
  if (!maintenanceOwner()) return;
  var files = vaultAudioFiles(tracks).filter(function(f) { return !/^data:audio\//i.test(f.url); });
  if (!files.length) { showToast('No remote recordings to check'); return; }
  var job = _healthScan = { controller:new AbortController(), done:0, total:files.length };
  var signal = job.controller.signal;
  _healthChecks.clear();
  renderLibraryHealth();
  async function worker() {
    while (files.length && !signal.aborted) {
      var file = files.pop();
      var result = await checkAudioSource(file.url,signal);
      if (signal.aborted) return;
      _healthChecks.set(file.url,result);
      job.done++;
      renderAudioCheckProgress();
    }
  }
  try { await Promise.all([worker(),worker(),worker()]); }
  finally {
    _healthScan = null;
    renderLibraryHealth();
  }
}

// A backup starts from one JSON snapshot. Remote edits while audio is being
// fetched cannot change which files belong to that snapshot.
function renderVaultZip() {
  var status = document.getElementById('vault-zip-status');
  if (!status) return;
  var job = _vaultZip;
  document.getElementById('vault-zip-button').disabled = !!job || !maintenanceOwner();
  document.getElementById('vault-zip-cancel').hidden = !job;
  status.textContent = job ? job.progress : _vaultZipMessage;
}

async function readBackupFile(file,signal) {
  var controller = new AbortController();
  var stop = function() { controller.abort(); };
  var timer = setTimeout(stop,180000);
  signal.addEventListener('abort',stop);
  try {
    var response = await fetch(file.url,{ signal:controller.signal, credentials:'omit' });
    var usable = file.cover ? /^image\//i.test(response.headers.get('Content-Type') || '') : audioResponseStatus(response) === 'ok';
    if (response.status !== 200 || !usable) throw Error();
    var blob = await response.blob();
    var size = Number(response.headers.get('Content-Length'));
    if (!blob.size || (size > 0 && !response.headers.has('Content-Encoding') && size !== blob.size)) throw Error();
    return blob;
  } catch (e) {
    var kept = file.cover && !signal.aborted ? await keptBackupCover(file).catch(function() { return null; }) : null;
    if (kept) return kept;
    throw Error('Could not download ' + (file.cover ? 'the cover of ' : '') + '“' + file.title + '”. Check the ' + (file.cover ? '' : 'audio or ') + 'connection and retry.');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort',stop);
  }
}

// The copy of a cover this device shows, for a backup the picture host did
// not answer: smaller than the original, but better than no cover.
async function keptBackupCover(file) {
  var entry = getSongCoverIndex()[file.uses[0].id];
  if (!entry || entry.src !== file.url) return null;
  var kept = await (await caches.open(ART_CACHE_NAME)).match(entry.key);
  return kept ? kept.blob() : null;
}

// Give covers that are not online yet a minute to get there. Cancelling the
// backup does not have to wait for them.
function sendWaitingCovers(signal) {
  return new Promise(function(resolve) {
    var timer = setTimeout(resolve,60000);
    function done() { clearTimeout(timer); resolve(); }
    signal.addEventListener('abort',done,{ once:true });
    syncSongCovers().then(done,done);
  });
}

// Covers go into a backup by the address saved with the song.
function backupCoverGap() {
  var waiting = songCoversWaiting().length;
  return !waiting ? '' : waiting === 1 ? ' One cover isn’t online yet, so it’s not in this backup.'
    : ' ' + waiting + ' covers aren’t online yet, so they’re not in this backup.';
}

async function exportAudioBackup() {
  var uid = maintenanceOwner();
  if (!uid || _vaultZip) return;
  if (window.svBootPending) { showToast('Wait for your vault to finish loading'); return; }
  var job = _vaultZip = { controller:new AbortController(), progress:'Preparing backup…' };
  var signal = job.controller.signal;
  renderVaultZip();
  try {
    if (songCoversWaiting().length) await sendWaitingCovers(signal);
    signal.throwIfAborted();
    var gap = backupCoverGap();
    var snapshot = JSON.parse(JSON.stringify(buildVaultBackup()));
    var blob = await vaultAudioArchive(snapshot,async function(file,index,total) {
      job.progress = 'Downloading ' + index + ' of ' + total + ' · ' + file.title;
      renderVaultZip();
      return readBackupFile(file,signal);
    },signal);
    if (signal.aborted || uid !== maintenanceOwner()) throw Error('Backup interrupted.');
    downloadBlob('sonicvault-audio-' + backupStamp() + '.zip','application/zip',blob);
    rememberBackup('zip');
    _vaultZipMessage = 'Backup prepared · ' + formatFileSize(blob.size) + '. Check your downloads.' + gap;
  } catch (e) {
    _vaultZipMessage = signal.aborted ? 'Backup cancelled.' : 'No ZIP created. ' + e.message;
  } finally {
    _vaultZip = null;
    if (uid !== maintenanceOwner()) _vaultZipMessage = '';
    renderVaultZip();
    if (_vaultZipMessage) showToast(_vaultZipMessage);
  }
}
