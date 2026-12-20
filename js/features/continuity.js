// One private checkpoint per owner. It is independent of settings, so a
// playback tick cannot overwrite edits or redraw another device's forms.
var _listeningOwner = '';
var _sessionMark = null;
var _localMark = null;
var _pendingSeek = null;
var _audioOwner = '';
var _nextMarkAt = 0;
var _savedSessionKey = '';

function canSavePlayback() {
  return !!(_listeningOwner && !_coverDemoActive && _routeState.mode === 'app'
    && window.fbOwnerUser && window.fbOwnerUser.uid === _listeningOwner);
}

function selectPlaybackOwner(uid) {
  if (uid === _listeningOwner) return;
  _listeningOwner = uid;
  _savedSessionKey = uid ? 'sv_resume_' + uid : '';
  _sessionMark = uid ? load('resume_' + uid, null) : null;
  _localMark = null;
  _audioOwner = '';
  _pendingSeek = null;
  _nextMarkAt = 0;
  if (uid && _sessionMark && load('pending_resume_' + uid, null) === _sessionMark.at) sendPlayback(_sessionMark);
}

function savedPlayback() {
  return canSavePlayback() ? playableSession(_sessionMark, tracks) : null;
}

function receivePlayback(mark) {
  if (!_listeningOwner || !mark || !Number.isSafeInteger(mark.at) || !Array.isArray(mark.ids)
      || (_sessionMark && mark.at <= _sessionMark.at)) return;
  _sessionMark = mark;
  _audioOwner = '';
  try { localStorage.setItem(_savedSessionKey, JSON.stringify(mark)); } catch (e) {}
  // A remote update is an offer, never a seek or an autoplay command.
  if (canSavePlayback() && _activeView === 'library' && !_isPlaying) renderLibraryHome();
}

function sendPlayback(mark) {
  if (!canSavePlayback() || !mark || !window.fbSavePlayback || navigator.onLine === false) return;
  var uid = _listeningOwner;
  window.fbSavePlayback(mark, uid).then(function(newer) {
    if (uid !== _listeningOwner) return;
    if (newer) receivePlayback(newer);
    if (_sessionMark === mark) {
      try { localStorage.removeItem('sv_pending_resume_' + uid); } catch (e) {}
    }
  }).catch(function(e) {
    console.warn('Position saved on this device only', e);
  });
}

function savePlaybackPosition(force) {
  var now = Date.now();
  if (!canSavePlayback() || !_currentTrack || _audioOwner !== _listeningOwner || _pendingSeek
      || (!force && (now < _nextMarkAt || !_isPlaying))) return;
  // Keep successive changes ordered even within a single millisecond.
  if (_sessionMark) now = Math.max(now, _sessionMark.at + 1);
  var data = playableSession({
    id:_currentTrack.id, at:now, position:_audio.ended ? 0 : Math.floor(_audio.currentTime || 0),
    ids:_playQueueIds, label:_playQueueLabel, shuffle:_shuffleMode, order:_shuffleOrder,
    repeat:_repeatMode, rate:_playbackRate, seed:radioActive() ? _radio.seedId : ''
  }, tracks);
  if (!data) return;
  _nextMarkAt = Date.now() + 20000;
  if (_localMark && _localMark === _sessionMark &&
      JSON.stringify(Object.assign({}, data, {at:0})) === JSON.stringify(Object.assign({}, _localMark, {at:0}))) return;
  _sessionMark = _localMark = data;
  try {
    localStorage.setItem(_savedSessionKey, JSON.stringify(data));
    localStorage.setItem('sv_pending_resume_' + _listeningOwner, JSON.stringify(data.at));
  } catch (e) {}
  sendPlayback(data);
}

function claimPlaybackSource(track) {
  _audioOwner = canSavePlayback() && getVaultTrack(track.id) ? _listeningOwner : '';
}

// Automatic transitions on an older device must not reclaim a remote session.
function beginPlaybackSource(track, session, autoAdvance) {
  if (!autoAdvance || _audioOwner) claimPlaybackSource(track);
  _pendingSeek = session ? { id:track.id, position:session.position } : null;
  _nextMarkAt = 0;
  if (!session) return;
  _shuffleMode = session.shuffle;
  _shuffleOrder = session.order.slice();
  _repeatMode = session.repeat;
  _playbackRate = session.rate;
  _radio = session.seed ? { seedId:session.seed, label:session.label } : null;
  updatePlayerModeUI();
}

function applyResumePosition() {
  var seek = _pendingSeek;
  if (!seek || !_currentTrack || seek.id !== _currentTrack.id || !_audio.readyState) return;
  _pendingSeek = null;
  _audio.currentTime = resumeSecond(seek.position, _audio.duration);
}

function resumePlayback() {
  var session = savedPlayback();
  if (!session) { showToast('This recording is no longer available'); return; }
  if (_currentTrack && _currentTrack.id === session.id && _localMark === _sessionMark && !_audio.ended) {
    if (!_isPlaying) togglePlayback();
    else openExpandedPlayer();
    return;
  }
  startPlayback(session.id, session.ids, session.label, session);
}

function resumeActions(track) {
  var session = savedPlayback();
  var current = _currentTrack && _currentTrack.id === track.id;
  if (current && _isPlaying) return '<button class="sec-action primary has-icon" onclick="openExpandedPlayer()">' + icon('play') + 'Open player</button>';
  if (!session || session.id !== track.id) return '<button class="sec-action primary has-icon" onclick="playTrack(' + jsq(track.id) + ')">'
    + icon('play') + 'Play</button>';
  var seconds = resumeSecond(session.position, track.duration);
  var label = seconds ? 'Resume at ' + fmtTime(seconds) : 'Resume queue';
  return '<button class="sec-action primary has-icon" onclick="resumePlayback()">' + icon('play') + esc(label) + '</button>';
}

_audio.addEventListener('loadedmetadata', applyResumePosition);
_audio.addEventListener('playing', function() {
  applyResumePosition();
  savePlaybackPosition(true);
  if (canSavePlayback() && _activeView === 'library') renderLibraryHome();
});
_audio.addEventListener('timeupdate', function() { savePlaybackPosition(false); });
_audio.addEventListener('seeked', function() { savePlaybackPosition(true); });
_audio.addEventListener('pause', function() {
  if (!_audio.paused || !_audio.readyState) return;
  savePlaybackPosition(true);
  if (canSavePlayback() && _activeView === 'library') renderLibraryHome();
});
window.addEventListener('pagehide', function() { savePlaybackPosition(true); });
document.addEventListener('visibilitychange', function() {
  if (document.visibilityState === 'hidden') savePlaybackPosition(true);
});
window.addEventListener('online', function() { sendPlayback(_sessionMark); });
