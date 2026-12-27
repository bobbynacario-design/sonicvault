// Each track carries its own former positions. Store only IDs and indexes,
// never the contents of other playlists or a live public share.
function moveToBin(kind, id) {
  var song = kind === 'track';
  var list = song ? tracks : playlists;
  var index = list.findIndex(function(item) { return item.id === id; });
  if (index < 0) return;
  var item = Object.assign({}, list[index], { deletedAt: Date.now(), shared:false, binIndex:index });
  if (song) {
    item.binPlaces = [];
    playlists.concat(deletedPlaylists).forEach(function(pl) {
      var position = (pl.trackIds || []).indexOf(id);
      if (position < 0 || pl.rules) return;
      item.binPlaces.push({ id:pl.id, index:position, after:pl.trackIds[position + 1] || '' });
      if (pl.deletedAt) pl.trackIds = pl.trackIds.filter(function(t) { return t !== id; });
    });
    deletedTracks.push(item);
    removeTrackFromVault(id);
  } else {
    deletedPlaylists.push(item);
    playlists.splice(index, 1);
    if (_editingPlaylistId === id) _editingPlaylistId = '';
    persistPlaylists();
    renderPlaylists();
    renderTracks();
  }
  showToast('Moved to recycle bin', function() { restoreBinItem(kind, id); });
}

function restoreBinItem(kind, id) {
  var song = kind === 'track';
  var bin = song ? deletedTracks : deletedPlaylists;
  var target = song ? tracks : playlists;
  var i = bin.findIndex(function(item) { return item.id === id; });
  if (i < 0 || target.some(function(item) { return item.id === id; })) return;
  var item = bin.splice(i, 1)[0];
  target.splice(Math.min(item.binIndex || 0, target.length), 0, item);
  var skipped = false;
  if (song) {
    (item.binPlaces || []).forEach(function(place) {
      var pl = playlists.concat(deletedPlaylists).find(function(p) { return p.id === place.id; });
      if (!pl || pl.rules || !pl.trackIds || pl.trackIds.includes(id)) return;
      if (pl.shared) { skipped = true; return; }
      var before = pl.trackIds.indexOf(place.after);
      pl.trackIds.splice(before < 0 ? place.index : before, 0, id);
    });
  }
  delete item.binIndex;
  delete item.binPlaces;
  delete item.deletedAt;
  item.shared = false;
  if (song) persistTracks();
  persistPlaylists();
  window.refreshAll();
  renderBin();
  showToast(skipped ? 'Restored privately. Shared playlists were skipped.' : 'Restored privately');
}

function purgeBinItem(kind, id) {
  var bin = kind === 'track' ? deletedTracks : deletedPlaylists;
  var i = bin.findIndex(function(item) { return item.id === id; });
  if (i < 0 || !confirm('Permanently remove “' + (bin[i].title || bin[i].name || 'Untitled') + '” from the vault? This cannot be undone. Hosted audio stays online. Review unused files in Backup.')) return;
  bin.splice(i, 1);
  if (kind === 'track') {
    // Offline startup may have a cached bin but no server shadow yet.
    if (!_coverDemoActive) {
      cacheTracks(tracks.concat(deletedTracks));
      queueTrackOp('delete', id, null);
    }
  } else persistPlaylists();
  renderBin();
  if (typeof renderCloudStorage === 'function') renderCloudStorage();
  showToast('Removed from the vault');
}

function renderBin() {
  var root = document.getElementById('bin-items');
  if (!root) return;
  var rows = [];
  function add(items, kind) {
    items.forEach(function(item) {
      var args = jsq(kind) + ',' + jsq(item.id);
      rows.push({ time:item.deletedAt, html:'<div class="manage-row"><div><strong>' + esc(item.title || item.name || 'Untitled')
        + '</strong><small>' + (kind === 'track' ? 'Track' : 'Playlist') + ' · ' + esc(new Date(item.deletedAt).toLocaleDateString()) + '</small></div>'
        + '<button class="sec-action" onclick="restoreBinItem(' + args + ')">Restore</button>'
        + '<button class="sec-action" onclick="purgeBinItem(' + args + ')">Delete forever</button></div>' });
    });
  }
  add(deletedTracks, 'track');
  add(deletedPlaylists, 'playlist');
  root.innerHTML = rows.sort(function(a,b) { return b.time - a.time; }).map(function(row) { return row.html; }).join('') || '<p>Your recycle bin is empty.</p>';
}

function openBin() {
  renderBin();
  openModal('modal-bin');
}
