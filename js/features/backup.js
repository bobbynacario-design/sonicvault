// Vault export and restore, and the M3U export buttons in Settings.

function buildVaultBackup() {
  return {
    app: 'sonicvault',
    format: BACKUP_FORMAT,
    exported: new Date().toISOString(),
    counts: { tracks: tracks.length, playlists: playlists.length, projects: projectList().length, recycled: deletedTracks.length + deletedPlaylists.length },
    projects: projectList(),
    tracks: tracks.concat(deletedTracks),
    playlists: playlists.concat(deletedPlaylists),
    // No AI worker token in a file that may be copied anywhere.
    settings: stripVaultSecrets(appSettings)
  };
}

function downloadBlob(filename, mime, text) {
  var blob = new Blob([text], { type: mime });
  var url = URL.createObjectURL(blob);
  var link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoke late: revoking synchronously can cancel the download in Safari.
  setTimeout(function() { URL.revokeObjectURL(url); }, 10000);
}

function exportVault() {
  if (!tracks.length && !playlists.length && !deletedTracks.length && !deletedPlaylists.length && !projectList().length) { showToast('Nothing in the vault to export yet'); return; }
  var text = JSON.stringify(buildVaultBackup(), null, 2);
  downloadBlob('sonicvault-' + backupStamp() + '.json', 'application/json', text);
  if (typeof rememberBackup === 'function') rememberBackup('json');
  showToast('Exported vault (' + formatFileSize(text.length) + ').' + backupCoverGap());
}

function exportPlaylistM3U(id) {
  var pl = getPlaylistById(id);
  if (!pl) return;
  var items = getExportableTracks(getPlaylistTracks(pl));
  if (!items.length) { showToast('No streamable tracks in "' + pl.name + '" yet'); return; }
  downloadBlob(safeFileName(pl.name) + '.m3u8', 'audio/x-mpegurl', buildM3U(items, pl.name));
  showToast('Exported ' + items.length + ' tracks as M3U');
}

function exportVaultM3U() {
  var items = getExportableTracks(tracks.slice());
  if (!items.length) { showToast('No streamable tracks to export yet'); return; }
  downloadBlob('sonicvault-' + backupStamp() + '.m3u8', 'audio/x-mpegurl', buildM3U(items, 'SonicVault'));
  showToast('Exported ' + items.length + ' tracks as M3U');
}

function applyBackup(data) {
  if (_coverDemoActive) { showToast('Exit the demo to restore a backup'); return; }
  // Older backups predate projects. Preserve those already in the vault.
  if (data.projects !== undefined) {
    if (!validSongProjects(data.projects) || !commitProjects(data.projects)) return;
  }
  applyVaultTracks(data.tracks);
  applyVaultPlaylists(data.playlists);
  // A backup carries no worker settings; the vault keeps the ones it has.
  var aiWorker = appSettings && appSettings.aiWorker;
  window.appSettings = stripVaultSecrets(data.settings === undefined ? appSettings : data.settings);
  if (aiWorker) window.appSettings.aiWorker = aiWorker;
  tracks = window.tracks;
  playlists = window.playlists;
  appSettings = window.appSettings;
  invalidateFilterCache();
  persistTracks();
  save('playlists', playlists.concat(deletedPlaylists));
  if (data.settings !== undefined) save('settings', appSettings);
  window.refreshAll();
  showToast('Restored ' + tracks.length + ' tracks from the backup');
}

function renderBackupPanel() {
  if (typeof renderCloudStorage === 'function') renderCloudStorage();
  if (typeof refreshRestoreActions === 'function') refreshRestoreActions();
  if (typeof renderVaultZip === 'function') renderVaultZip();
  var summary = document.getElementById('backup-summary');
  if (summary) {
    var recycled = deletedTracks.length + deletedPlaylists.length;
    summary.textContent = (tracks.length || playlists.length || recycled || projectList().length)
      ? tracks.length + (tracks.length === 1 ? ' track' : ' tracks') + ' and '
        + playlists.length + (playlists.length === 1 ? ' playlist' : ' playlists') + (projectList().length ? ', ' + projectList().length + ' projects' : '') + (recycled ? ' plus ' + recycled + ' in the recycle bin' : '') + ' ready to export.'
      : 'Nothing in the vault to export yet.';
  }
  var row = document.getElementById('backup-m3u-row');
  if (!row) return;
  var buttons = [];
  if (getExportableTracks(tracks).length) {
    buttons.push('<button class="filter-chip" onclick="exportVaultM3U()">Whole vault</button>');
  }
  playlists.forEach(function(pl) {
    buttons.push('<button class="filter-chip" onclick="exportPlaylistM3U(' + jsq(pl.id) + ')">' + esc(pl.name) + '</button>');
  });
  row.innerHTML = buttons.length
    ? buttons.join('')
    : '<span class="section-sub">Nothing streamable to export yet.</span>';
}
