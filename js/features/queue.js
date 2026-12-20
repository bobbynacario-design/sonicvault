// Queue edits never change the source playlist. Shuffled playback keeps
// a separate order so turning shuffle off still restores the source order.
var _dragQueueId = '';
var _queueRevision = 0;

function queueUpdated() {
  _queueRevision++;
  savePlaybackPosition(true);
  updateNowPlaying();
}

function dropQueueSong(id, target) {
  var shuffled = _shuffleMode && _shuffleOrder.length === _playQueueIds.length;
  var ids = shuffled ? _shuffleOrder : _playQueueIds;
  var result = reorderQueue(ids, id, target);
  if (result === ids) return;
  if (shuffled) _shuffleOrder = result;
  else _playQueueIds = result;
  queueUpdated();
  var rows = document.querySelectorAll('#xp-queue-list [data-queue-id]');
  for (var row of rows) {
    if (row.dataset.queueId === id) { row.focus({ preventScroll:true }); break; }
  }
}

function beginQueueDrag(event) {
  _dragQueueId = event.currentTarget.dataset.queueId;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', _dragQueueId);
}

function overQueueRow(event) {
  if (!_dragQueueId) return;
  event.preventDefault();
  event.currentTarget.classList.add('queue-target');
}

function endQueueDrag() {
  _dragQueueId = '';
  document.querySelectorAll('.queue-target').forEach(function(el) { el.classList.remove('queue-target'); });
}

function finishQueueDrag(event) {
  if (!_dragQueueId) return;
  event.preventDefault();
  var id = _dragQueueId;
  endQueueDrag();
  var order = _shuffleMode ? _shuffleOrder : _playQueueIds;
  dropQueueSong(id, order.indexOf(event.currentTarget.dataset.queueId));
}

function removeQueuedSong(id) {
  if (!_currentTrack) return;
  var current = _currentTrack.id;
  var before = { ids:_playQueueIds.slice(), order:_shuffleOrder.slice(), radio:_radio, shuffle:_shuffleMode };
  var next = trimQueue(before.ids, _shuffleMode ? before.order : [], current, id);
  if (!next) { showToast('No upcoming songs to clear'); return; }
  _playQueueIds = next.ids;
  _shuffleOrder = next.order;
  if (!id) _radio = null;
  queueUpdated();
  var revision = _queueRevision;
  showToast(id ? 'Removed from queue' : 'Cleared upcoming songs', function() {
    if (!_currentTrack || _currentTrack.id !== current || revision !== _queueRevision || before.shuffle !== _shuffleMode) {
      showToast('The queue has changed');
      return;
    }
    _playQueueIds = before.ids;
    _shuffleOrder = before.order;
    _radio = before.radio;
    queueUpdated();
    showToast('Queue restored');
  });
}

function showQueueTools(ordered) {
  var root = document.getElementById('queue-tools');
  if (!root) return;
  var active = _currentTrack && ordered.findIndex(function(t) { return t.id === _currentTrack.id; });
  root.hidden = !ordered.length || !_currentTrack || _routeState.mode !== 'app';
  document.getElementById('queue-clear').disabled = active == null || active < 0 || active === ordered.length - 1;
  if (root.hidden) document.getElementById('queue-save').hidden = true;
}

function toggleQueueSave() {
  var form = document.getElementById('queue-save');
  form.hidden = !form.hidden;
  if (!form.hidden) document.getElementById('queue-name').focus();
}

function saveQueuePlaylist() {
  if (!_currentTrack || _routeState.mode !== 'app') return;
  var field = document.getElementById('queue-name');
  var name = field.value.trim();
  if (!name) { showToast('Enter a playlist name'); return; }
  var allowed = new Set(tracks.map(function(t) { return t.id; }));
  var ids = getOrderedQueueTracks().map(function(t) { return t.id; });
  if (!ids.length || ids.some(function(id) { return !allowed.has(id); })) {
    showToast('Only songs in your vault can be saved');
    return;
  }
  playlists.unshift({ id:'pl-' + Date.now(), name:name, trackIds:ids, color:'#F08B62', shared:false, desc:'' });
  persistPlaylists();
  field.value = '';
  document.getElementById('queue-save').hidden = true;
  renderPlaylists();
  updateExpandedPlayer();
  showToast('Saved ' + ids.length + ' songs to ' + name);
}
