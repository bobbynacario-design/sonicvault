// A selected file stays in memory only while its preview is open. No
// persistence, playback or network operations are needed to validate it.
var _restorePreview = null;

function releaseRestorePreview() {
  if (!_restorePreview) return;
  _restorePreview.controller.abort();
  _restorePreview = null;
  document.getElementById('restore-report').innerHTML = '';
  document.getElementById('restore-file').textContent = '';
  document.getElementById('restore-status').textContent = '';
  document.getElementById('restore-repair').hidden = true;
}

function cancelRestorePreview() {
  if (!_restorePreview) return;
  releaseRestorePreview();
  closeModal('modal-restore');
}

function restoreOwner() {
  if (typeof syncOwnerReady === 'function' && !syncOwnerReady()) return '';
  return maintenanceOwner();
}

function restoreSnapshot() {
  var current = buildVaultBackup();
  delete current.exported;
  delete current.counts;
  return JSON.parse(JSON.stringify(current));
}

function restoreBlocker() {
  if (window.svBootPending || window._trackCacheReady === false || window._tracksFromServer === false) {
    return 'Wait for the vault to finish loading from the cloud before replacing it.';
  }
  if (getPendingWriteKeys().length || (typeof syncStorageProblem === 'function' && syncStorageProblem())) {
    return 'Finish syncing pending changes before restoring. You can still review the backup.';
  }
  return '';
}

function refreshRestoreActions() {
  var job = _restorePreview;
  if (!job) return;
  if (job.owner !== restoreOwner()) { cancelRestorePreview(); return; }
  var ready = !!job.data;
  var blocker = ready && restoreBlocker();
  var restore = document.getElementById('restore-confirm');
  restore.hidden = !ready;
  restore.disabled = !ready || !!blocker || !!job.busy;
  var repair = document.getElementById('restore-repair');
  repair.hidden = !ready || !job.zip || !job.recordings.length;
  repair.disabled = !!blocker || !!job.busy;
  document.getElementById('restore-export').hidden = !ready;
  if (ready) document.getElementById('restore-status').textContent = blocker || job.progress || job.message;
}

function restoreChangeList(label, items) {
  if (!items.length) return '';
  var names = items.slice(0,12).map(function(row) {
    return '<li>' + esc(row.title || row.name || row.fileName || row.id) + '</li>';
  }).join('');
  if (items.length > 12) names += '<li>And ' + (items.length - 12) + ' more</li>';
  return '<details><summary>' + label + ' · ' + items.length + '</summary><ul>' + names + '</ul></details>';
}

function restoreCategory(name, diff) {
  var detail = restoreChangeList('Removed from the vault',diff.removed)
    + restoreChangeList('Moved to recycle bin',diff.recycled)
    + restoreChangeList('Restored from recycle bin',diff.restored)
    + restoreChangeList('Added',diff.added) + restoreChangeList('Updated',diff.updated);
  return '<div class="restore-category"><strong>' + name + ' · ' + diff.before + ' → ' + diff.after + '</strong>'
    + (detail || '<span>Unchanged</span>') + '</div>';
}

function restoreCount(n, label) {
  return n + ' ' + label + (n === 1 ? '' : 's');
}

function renderRestoreReport(job, changed) {
  job.before = restoreSnapshot();
  var data = job.data;
  var report = backupPreview(job.before,data);
  var when = typeof data.exported === 'string' && Number.isFinite(Date.parse(data.exported))
    ? new Date(data.exported).toLocaleString() : 'Unknown export date';
  var removed = report.tracks.removed.length + report.playlists.removed.length + report.projects.removed.length;
  var warning = [];
  if (removed) warning.push(removed + ' current ' + (removed === 1 ? 'item is' : 'items are') + ' absent from this backup and will be removed without going to the recycle bin.');
  if (!report.active.tracks) warning.push('There are no active songs in this backup.');
  if (report.countMismatch) warning.push('The file’s summary counts differ from its contents. This preview uses the actual records.');
  if (report.missing.length) warning.push('Some playlists or projects refer to missing or recycled songs.');
  if (report.noAudio.length) warning.push('Some songs have no recording source.');
  var recordings = vaultAudioFiles(data.tracks).length;
  var covers = job.zip ? job.files - recordings : 0;
  var checked = job.zip ? 'Audio ZIP · ' + restoreCount(recordings,'audio file') + (covers ? ' and ' + restoreCount(covers,'cover') : '') + ' verified' : 'JSON · Metadata and references checked';
  var html = '<p>' + checked + ' · ' + esc(when) + '</p>'
    + (job.summary ? '<p><strong>' + esc(job.summary) + '</strong></p>' : '')
    + '<p>After restore · ' + restoreCount(report.active.tracks,'active song') + ' · ' + restoreCount(report.active.playlists,'active playlist') + ' · '
    + restoreCount(report.active.projects,'project') + ' · ' + report.active.recycled + ' in the recycle bin (currently ' + report.recycledBefore + ')</p>';
  if (warning.length) {
    html += '<div class="restore-warnings">' + warning.map(function(message) { return '<p>' + message + '</p>'; }).join('')
      + restoreChangeList('Missing references',report.missing.map(function(ref) { return {name:ref.name + ' · ' + ref.count}; }))
      + restoreChangeList('No recording source',report.noAudio) + '</div>';
  }
  html += '<p>Current → Backup · Totals include the recycle bin.</p>'
    + restoreCategory('Songs',report.tracks) + restoreCategory('Playlists',report.playlists)
    + (report.keepProjects ? '<p>Existing projects will be kept.</p>' : restoreCategory('Projects',report.projects))
    + '<p>' + (report.settingsChanged ? 'Backup settings will replace your current settings.' : 'Current settings will be kept.')
    + ' Your AI worker configuration stays private and unchanged.</p>'
    + '<p>Restore replaces the included data across signed-in devices. '
    + (job.zip ? 'Check and repair audio checks Cloudinary links and asks before uploading missing recordings and instrumentals from this ZIP. Other hosts and cover links stay unchanged.'
      : 'Original audio and cover links are kept. Their availability was not checked.') + '</p>';
  var reportEl = document.getElementById('restore-report');
  reportEl.innerHTML = html;
  reportEl.scrollTop = 0;
  job.message = changed ? 'Your vault changed. Review the updated comparison before restoring.' : 'Backup checked. Your vault is unchanged.';
  refreshRestoreActions();
}

async function restoreVault(files) {
  var file = files && files[0];
  if (!file) return;
  var owner = restoreOwner();
  if (!owner) { showToast('Sign in to restore a private backup'); return; }
  releaseRestorePreview();
  var job = _restorePreview = {owner:owner, controller:new AbortController(), recordings:[],
    zip:/\.zip$/i.test(file.name || '') || file.type === 'application/zip'};
  var status = document.getElementById('restore-status');
  document.getElementById('restore-file').textContent = file.name || (job.zip ? 'Audio ZIP' : 'JSON backup');
  status.textContent = 'Checking backup…';
  refreshRestoreActions();
  openModal('modal-restore');
  var data, problem;
  try {
    data = job.zip ? await readVaultZipMetadata(file,{
      verifyAudio:true, signal:job.controller.signal,
      onRecordings:function(files) { job.recordings = files; },
      progress:function(index,total) {
        job.files = total;
        if (job === _restorePreview) status.textContent = 'Checking file ' + index + ' of ' + total + '…';
      }
    }) : JSON.parse(await file.text());
    problem = validateBackup(data);
    if (!problem && data.projects !== undefined) {
      if (!validSongProjects(data.projects)) problem = 'Invalid song projects in the backup';
      else if (new Blob([JSON.stringify(data.projects)]).size > 950000) problem = 'The projects in this backup exceed the vault’s storage limit.';
    }
  } catch (e) {
    problem = !job.zip ? 'Could not read the JSON backup.'
      : e && e.code === 'invalid-backup'
        ? e.message : 'Cannot verify this audio ZIP. Check the archive or extract vault.json to review the original links.';
  }
  if (job !== _restorePreview) return;
  if (owner !== restoreOwner()) { cancelRestorePreview(); return; }
  if (problem) {
    status.textContent = problem;
    showToast(problem);
    return;
  }
  job.data = data;
  renderRestoreReport(job,false);
}

// Repair only the staged copy. A successful upload survives retries within
// this preview. Applying the revised backup is still a separate decision.
async function repairRestoreAudio() {
  var job = _restorePreview;
  if (!job || !job.data || !job.zip || job.busy) return;
  function allowed() {
    return job === _restorePreview && job.owner === restoreOwner() && !restoreBlocker()
      && !job.controller.signal.aborted;
  }
  if (!allowed()) { refreshRestoreActions(); return; }
  var missing = [], unknown = 0, healthy = 0, failed = 0;
  var signal = job.controller.signal;
  var byId = new Map(job.data.tracks.map(function(track) { return [track.id,track]; }));
  job.busy = true;
  job.summary = 'Audio check interrupted. Check again before restoring. Any repairs already completed are kept in this preview.';
  try {
    for (var i = 0; i < job.recordings.length; i++) {
      var item = job.recordings[i];
      if (item.repaired) continue;
      if (!/^https:\/\/res\.cloudinary\.com\//i.test(item.url)) { unknown++; continue; }
      job.progress = 'Checking recording ' + (i + 1) + ' of ' + job.recordings.length + '…';
      refreshRestoreActions();
      var status = await checkAudioSource(item.url,signal);
      if (!allowed()) return;
      if (status === 'ok') healthy++;
      else if (status === 'HTTP 404' || status === 'HTTP 410' || status === 'empty file') missing.push(item);
      else unknown++;
    }
    if (missing.length && confirm('Upload ' + restoreCount(missing.length,'missing audio file') +
        ' from this ZIP to Cloudinary? Uploads use storage and remain there even if you cancel. The vault changes only after you confirm Restore backup.')) {
      for (var j = 0; j < missing.length; j++) {
        if (!allowed()) return;
        var entry = missing[j];
        job.progress = 'Uploading recording ' + (j + 1) + ' of ' + missing.length + '…';
        refreshRestoreActions();
        try {
          var url = await uploadToCloudinary(new File([entry.blob],entry.name),null,signal);
          if (job !== _restorePreview || job.owner !== restoreOwner()) return;
          entry.uses.forEach(function(use) {
            byId.get(use.id)[use.role === 'instrumental' ? 'instrumentalURL' : 'audioURL'] = url;
          });
          entry.repaired = true;
        } catch (error) {
          if (signal.aborted) return;
          failed++;
        }
      }
    }
    var repaired = job.recordings.filter(function(file) { return file.repaired; }).length;
    var remaining = missing.filter(function(file) { return !file.repaired; }).length;
    job.summary = healthy + ' working · ' + repaired + ' repaired · ' + remaining + ' missing · ' + unknown + ' unverified.'
      + (failed ? ' ' + restoreCount(failed,'upload') + ' failed. Check and repair again to retry.' : '')
      + (remaining || unknown ? ' Unresolved files keep their original links.' : '');
  } finally {
    job.busy = false;
    job.progress = '';
    if (job === _restorePreview && job.owner === restoreOwner()) {
      renderRestoreReport(job,!sameBackupValue(job.before,restoreSnapshot()));
    } else if (job === _restorePreview) cancelRestorePreview();
  }
}

function confirmRestorePreview() {
  var job = _restorePreview;
  if (!job || !job.data || job.busy) return;
  refreshRestoreActions();
  if (job !== _restorePreview || restoreBlocker()) return;
  if (!sameBackupValue(job.before,restoreSnapshot())) {
    renderRestoreReport(job,true);
    return;
  }
  if (!confirm('Replace the included vault data across all signed-in devices? Items missing from the backup will be removed. '
      + (job.zip ? (job.summary || 'The original audio links will be used without checking them.') + ' ' : '') + 'This cannot be undone.')) return;
  if (job !== _restorePreview || job.owner !== restoreOwner() || restoreBlocker()) return;
  var data = job.data;
  cancelRestorePreview();
  applyBackup(data);
}
