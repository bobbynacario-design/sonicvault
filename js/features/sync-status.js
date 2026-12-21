// The service reports individual operations. Pending writes take precedence
// over unrelated successful reads and saves in the owner's status display.
var SYNC_REASONS = {
  'permission-denied':'Access denied. Check that you’re signed in with the owner account.',
  'unauthenticated':'Your sign-in expired. Sign in again to retry.',
  'resource-exhausted':'Cloud quota reached. Try again later.',
  'invalid-argument':'The cloud rejected this data. Review the edit and save it again.',
  'size':'This change is too large. Reduce its size and save it again.',
  'unavailable':'The cloud is temporarily unavailable. Retry when the connection improves.',
  'deadline-exceeded':'The save timed out. Check your connection and retry.',
  'unknown':'The save failed. Check your connection and retry.'
};

function syncCounts() {
  var keys = getPendingWriteKeys();
  var active = 0, failed = 0;
  keys.forEach(function(key) {
    if (_syncActive.has(key)) active++;
    else if (_syncDetails[key]?.reason) failed++;
  });
  return { total:keys.length, active:active, failed:failed, waiting:keys.length - active - failed };
}

function renderSyncPill(counts) {
  var el = document.getElementById('sync-status');
  if (!el) return;
  var state = window.svSyncSignal || { status:'offline', message:'Loading' };
  var owner = syncPrivateView();
  if (owner) {
    counts = counts || syncCounts();
    if (syncStorageProblem()) state = {status:'error', message:'Storage error'};
    else if (!_isOnline) state = {status:'offline', message:'Offline'};
    else if (counts.failed) state = {status:'error', message:counts.failed + ' failed'};
    else if (counts.total) state = {status:'syncing', message:counts.total + ' pending'};
    else if (!window.svSyncSignal) state = {status:'ok', message:'No pending changes'};
  }
  el.disabled = !owner;
  el.textContent = state.message;
  el.setAttribute('aria-label', 'Cloud sync · ' + state.message);
  el.className = 'status-pill sync-' + state.status;
}

function renderSyncStatus() {
  if (typeof refreshRestoreActions === 'function') refreshRestoreActions();
  var owner = syncPrivateView();
  var counts = syncCounts();
  renderSyncPill(counts);
  var banner = document.getElementById('sync-banner');
  if (banner) {
    banner.hidden = !owner || (!counts.total && !syncStorageProblem());
    if (!banner.hidden) {
      var label = counts.total + (counts.total === 1 ? ' change' : ' changes') + ' pending';
      if (syncStorageProblem()) label = 'Device storage failed. Keep this tab open and retry.';
      else if (!_isOnline) label += ' · Offline';
      else if (counts.failed) label += ' · ' + counts.failed + ' failed';
      else if (counts.active) label += ' · Saving';
      banner.querySelector('.sync-banner-text').textContent = label;
      var retry = banner.querySelector('.sync-banner-btn');
      retry.hidden = !syncStorageProblem() && (!_isOnline || counts.active === counts.total);
    }
    syncBannerHeightVar();
  }
  var modal = document.getElementById('modal-sync');
  if (!owner) closeSyncDetails();
  else if (modal && modal.classList.contains('open')) renderSyncDetails(counts);
}

function openSyncDetails() {
  if (!syncPrivateView()) return;
  renderSyncDetails(syncCounts());
  openModal('modal-sync');
}

function closeSyncDetails() {
  var root = document.getElementById('sync-items');
  if (!root) return;
  root.innerHTML = '';
  document.getElementById('sync-summary').textContent = '';
  closeModal('modal-sync');
}

function syncChangeLabel(key, entry) {
  if (entry && entry.kind === 'track') {
    if (entry.op === 'delete') return 'Delete song · ' + entry.id;
    var title = entry.value?.title || entry.value?.fileName || 'Untitled song';
    return (entry.value?.deletedAt ? 'Move to recycle bin · ' : 'Save song · ') + title;
  }
  if (key === 'settings') return 'Vault settings';
  if (key === 'projects') return 'Song projects';
  if (key === 'playlists') return 'Playlists';
  return 'Vault change';
}

function syncTime(value) {
  return new Date(value).toLocaleString(undefined, {month:'short', day:'numeric', hour:'numeric', minute:'2-digit'});
}

function syncItemHTML(key) {
  var info = _syncDetails[key] || {};
  var active = _syncActive.has(key);
  var state = active ? 'Saving' : info.reason ? 'Failed' : 'Waiting';
  var details = [state];
  if (info.queuedAt) details.push('Queued ' + syncTime(info.queuedAt));
  if (info.attempts) details.push(info.attempts + (info.attempts === 1 ? ' attempt' : ' attempts'));
  if (info.attemptedAt) details.push('Last try ' + syncTime(info.attemptedAt));
  var reason = !active && info.reason && SYNC_REASONS[info.reason];
  return '<li class="sync-change"><div><strong>' + esc(syncChangeLabel(key, _offlineQueue[key])) + '</strong>'
    + '<div class="sync-meta">' + esc(details.join(' · ')) + '</div>'
    + (reason ? '<div class="sync-problem">' + esc(reason) + '</div>' : '') + '</div>'
    + '<button type="button" class="sec-action" data-sync-key="' + attr(key) + '" onclick="retrySyncNow(this.dataset.syncKey)"'
    + (!_isOnline || active || !syncOwnerReady() ? ' disabled' : '') + '>Retry</button></li>';
}

function renderSyncDetails(counts) {
  var root = document.getElementById('sync-items');
  var retry = document.getElementById('sync-retry-all');
  var summary = document.getElementById('sync-summary');
  var parts = [_isOnline ? 'Online' : 'Offline'];
  if (counts.total) {
    parts.push(counts.failed + ' failed', counts.waiting + ' waiting', counts.active + ' saving');
  } else parts.push('No pending changes');
  if (_syncLastSaved) parts.push('Last confirmed save ' + syncTime(_syncLastSaved));
  summary.textContent = parts.join(' · ');
  var hint = document.getElementById('sync-hint');
  hint.textContent = syncStorageProblem() ? 'Keep this tab open. Free up device storage and retry to protect your changes.'
    : !counts.total ? 'This device has no changes waiting to be sent.'
    : !_isOnline ? 'Your changes are queued on this device. Saving resumes when you reconnect.'
    : 'Pending changes stay on this device. Failed saves retry automatically every 30 seconds.';
  hint.classList.toggle('sync-problem', syncStorageProblem());
  retry.textContent = !counts.total && syncStorageProblem() ? 'Retry device save' : 'Retry all';
  retry.hidden = !counts.total && !syncStorageProblem();
  retry.disabled = !syncStorageProblem() && (!_isOnline || !syncOwnerReady() || counts.active === counts.total);
  var focusKey = document.activeElement?.dataset?.syncKey;
  var keys = getPendingWriteKeys().sort(function(a,b) {
    return Number(!!_syncDetails[b]?.reason) - Number(!!_syncDetails[a]?.reason);
  });
  root.innerHTML = keys.map(syncItemHTML).join('');
  if (focusKey) {
    var next = Array.from(root.querySelectorAll('button')).find(function(btn) {
      return btn.dataset.syncKey === focusKey && !btn.disabled;
    });
    (next || document.getElementById('sync-close')).focus({preventScroll:true});
  }
}
