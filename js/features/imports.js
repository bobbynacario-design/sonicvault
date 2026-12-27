// Import session. Cloudinary transfers and Firestore sync are separate:
// once a file is in the vault, only the sync queue should retry its write.
var _importJob = null;
var _importSaved = [];
var _importSkipped = [];
var _importNotice = '';

// Never replace the editor or queue on text blur: the next pointer target
// may be an Edit or Retry button in that very row.
function refreshImportText(item,field) {
  var row = document.getElementById('import-row-' + item.id);
  if (row) {
    var input = row.querySelector('.upload-queue-title-input');
    if (input !== document.activeElement) input.value = item.title;
    row.querySelector('.upload-queue-alert').hidden = hasLyrics(item);
    row.querySelector('.upload-queue-pill-row .upload-queue-status').textContent =
      item.status === 'error' ? 'Failed' : importBlocker(item) || 'Ready';
  }
  var editor = document.getElementById('upload-item-editor');
  if (editor && getFocusedUploadDraft() === item) {
    if (field === 'title') {
      var title = editor.querySelector('input[type=text]');
      if (title !== document.activeElement) title.value = item.title;
      editor.querySelector('.section-title').textContent = item.title || 'Untitled release';
    }
    var hint = document.getElementById('import-link-preview');
    if (hint) {
      hint.textContent = importLinkPreview(item);
      hint.hidden = !hint.textContent;
    }
    editor.querySelector('.upload-lyrics-banner').hidden = hasLyrics(item);
    editor.querySelector('.lyrics-status').hidden = hasLyrics(item);
    editor.querySelector('.upload-queue-status').textContent =
      item.status === 'error' ? 'Needs retry' : importBlocker(item) || 'Ready to save';
    renderPendingPreview(true);
  }
  renderUploadActions();
  renderUploadProgress();
}

function renderImportSync() {
  var el = document.getElementById('import-sync');
  if (!el) return;
  var waiting = _importSaved.filter(function(row) { return hasPendingTrackWrite(row.trackId); });
  el.hidden = !waiting.length;
  if (!el.hidden) {
    el.querySelector('span').textContent = waiting.length + ' saved locally, awaiting cloud sync.';
  }
}

function renderUploadProgress() {
  var wrap = document.getElementById('upload-progress');
  if (!wrap) return;
  var pending = _pendingUploads.length;
  var s = importSummary(_pendingUploads,_importSaved);
  wrap.style.display = pending || s.saved || _importSkipped.length ? 'block' : 'none';
  var active = _pendingUploads.find(function(item) { return item.status === 'uploading'; });
  var online = navigator.onLine !== false;
  var copy = _importNotice;
  if (active) {
    copy = (active.progress >= 100 ? 'Waiting for confirmation' : 'Uploading') + ' · ' + active.title;
  } else if (!pending && s.saved) copy = 'Import complete';
  else if (!online && pending) copy = 'Offline. Reconnect to continue this queue.';
  else if (!copy) copy = pending ? 'Review your queue before saving.' : 'No files added.';
  var label = document.getElementById('upload-progress-copy');
  if (label.textContent !== copy) label.textContent = copy;
  document.getElementById('upload-progress-bar').style.width = s.percent + '%';
  document.getElementById('upload-progress-meter').setAttribute('aria-valuenow',s.percent);
  document.getElementById('upload-progress-pct').textContent = s.percent + '%';
  document.getElementById('upload-progress-size').textContent = formatFileSize(s.sent) + ' of ' + formatFileSize(s.bytes);
  document.getElementById('upload-progress-stats').innerHTML = [
    s.saved + ' saved', s.ready + ' ready', s.failed + ' failed', s.blocked + ' need attention'
  ].map(function(text) { return '<span class="upload-progress-stat">' + text + '</span>'; }).join('');
  var retry = document.getElementById('import-retry');
  retry.hidden = !s.failed;
  retry.disabled = _isSavingUploads || !online || !s.retryable;
  retry.textContent = 'Retry failed (' + s.retryable + ')';
  document.getElementById('import-stop').hidden = !_isSavingUploads;
  document.getElementById('import-dismiss').hidden = _isSavingUploads || (!s.saved && !_importSkipped.length);
  document.getElementById('import-view').hidden = !s.saved;
  document.getElementById('import-session-note').hidden = !pending;
  renderImportSync();
}

function renderImportResults() {
  var el = document.getElementById('import-results');
  if (!el) return;
  var open = el.querySelector && el.querySelector('details[open]');
  el.innerHTML = [
    { label:'Saved', rows:_importSaved },
    { label:'Skipped in last selection', rows:_importSkipped }
  ].map(function(group) {
    if (!group.rows.length) return '';
    return '<details' + (open && open.textContent.startsWith(group.label) ? ' open' : '') + '><summary>' + group.label + ' (' + group.rows.length + ')</summary><ul>'
      + group.rows.map(function(row) {
        var t = row.trackId && getVaultTrack(row.trackId);
        var label = t && importLinkLabel(t);
        return '<li>' + esc(row.name) + ' · ' + esc(row.reason || row.title)
          + (label ? ' · ' + esc(label) + ' ' + projectButton('Workspace','openSongWorkspace(' + JSON.stringify(t.id) + ')') : '') + '</li>';
      }).join('') + '</ul></details>';
  }).join('');
}

function dismissImportResults() {
  if (_isSavingUploads) return;
  _importSaved = [];
  _importSkipped = [];
  _importNotice = '';
  renderImportResults();
  renderPendingPreview();
}

function stopImports(offline) {
  if (!_importJob) return;
  _importNotice = offline ? 'Connection lost. Reconnect to continue.' : 'Stopped. Unfinished files are still queued.';
  _importJob.controller.abort();
}

function resetImportSession() {
  if (_importJob) _importJob.controller.abort();
  _pendingUploads.forEach(function(item) { URL.revokeObjectURL(item.objectURL); });
  _pendingUploads = [];
  _uploadFocusId = '';
  _importSaved = [];
  _importSkipped = [];
  _importNotice = '';
  var lyrics = document.getElementById('batch-lyrics');
  if (lyrics) lyrics.value = '';
  renderImportResults();
  renderPendingPreview();
}

function updateImportConnection() {
  if (!_pendingUploads.length) return;
  if (navigator.onLine === false) stopImports(true);
  else _importNotice = 'Back online. Choose which files to continue.';
  renderUploadProgress();
  renderUploadQueue();
}

window.addEventListener('offline',updateImportConnection);
window.addEventListener('online',updateImportConnection);
window.addEventListener('beforeunload',function(event) {
  if (!_pendingUploads.length) return;
  event.preventDefault();
  event.returnValue = true;
});

function saveAllUploads() { return runImport('pending'); }
function retryUploads(id) { return runImport('error',id); }

async function runImport(status, id) {
  if (_isSavingUploads) return;
  var owner = window.fbOwnerUser && window.fbOwnerUser.uid;
  if (!owner || _coverDemoActive || _routeState.mode !== 'app') {
    showToast('Sign in to your vault to import songs');
    return;
  }
  if (window.svBootPending) { showToast('Wait for the vault to finish loading'); return; }
  if (navigator.onLine === false) { showToast('Reconnect to upload your songs'); return; }
  var selected = _pendingUploads.filter(function(item) { return item.status === status && (!id || item.id === id); });
  var ready = selected.filter(function(item) { return !importBlocker(item); });
  if (!ready.length) {
    if (selected.length) setUploadFocus(selected[0].id);
    showToast(selected.length ? importBlocker(selected[0]) : 'No matching files to upload');
    return;
  }

  var job = _importJob = { controller:new AbortController() };
  var signal = job.controller.signal;
  var saved = 0;
  _isSavingUploads = true;
  _importNotice = '';
  try {
    for (var item of ready) {
      if (signal.aborted) break;
      if (navigator.onLine === false) { stopImports(true); break; }
      item.status = 'uploading';
      item.progress = item.uploadedURL ? 100 : 0;
      item.error = '';
      renderPendingPreview();
      try {
        // A failure after the transfer should retry only the vault step.
        if (!item.uploadedURL) {
          item.uploadedURL = await uploadToCloudinary(item.file,function(pct) {
            item.progress = pct;
            var bar = document.getElementById('import-file-' + item.id);
            if (bar) bar.style.width = Math.round(pct) + '%';
            renderUploadProgress();
          },signal);
        }
        if (signal.aborted || !window.fbOwnerUser || window.fbOwnerUser.uid !== owner || _coverDemoActive) {
          item.status = status;
          break;
        }
        var track = trackFromUploadDraft(item,item.uploadedURL,0);
        // Keep the ID stable across a local persistence failure. Imports can
        // finish in the same millisecond, so include the unique draft ID.
        track.id = item.trackId || (item.trackId = track.id + '-' + item.id);
        var existing = getVaultTrack(track.id);
        if (existing) {
          // Insertion can succeed before storage fails. Preserve activity
          // on that track (plays, sharing, favourites) during the retry.
          ['title','genre','mood','source','coverStyle','prompt','lyrics'].forEach(function(field) {
            existing[field] = track[field];
          });
          persistImportedTracks([existing]);
        } else addTracksToVault([track]);
        _importSaved.push({ name:item.file.name, size:item.file.size, title:track.title, trackId:track.id });
        saved++;
        _pendingUploads = _pendingUploads.filter(function(row) { return row !== item; });
        if (_uploadFocusId === item.id) _uploadFocusId = _pendingUploads.length ? _pendingUploads[0].id : '';
        URL.revokeObjectURL(item.objectURL);
        renderImportResults();
      } catch (e) {
        item.progress = 0;
        item.status = signal.aborted ? status : 'error';
        item.error = signal.aborted ? 'Stopped before completion' : item.uploadedURL
          ? 'Audio uploaded. Retry to save the vault entry.' : e.message || 'Upload failed. Please retry.';
        if (signal.aborted) break;
      }
    }
  } finally {
    _isSavingUploads = false;
    _importJob = null;
    var failed = _pendingUploads.filter(function(item) { return item.status === 'error'; });
    if (!signal.aborted) {
      _importNotice = failed.length ? 'Review failed files and retry individually or together.'
        : _pendingUploads.length ? 'Review the remaining files to continue.' : '';
      if (failed.length) _uploadFocusId = failed[0].id;
    }
    renderPendingPreview();
    if (saved && window.fbOwnerUser && window.fbOwnerUser.uid === owner) window.refreshAll();
    if (!signal.aborted) showToast(saved + ' saved' + (failed.length ? ' · ' + failed.length + ' failed' : ''));
  }
}
