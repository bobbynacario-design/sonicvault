// A sleep timer, smooth transitions between songs, and even volume, all in
// the expanded player's sound row.
//
// Volume moves in ramps (rampVolume) and comes back to the song's level
// (playbackVolume: the listener's own _userVolume from player.js, lowered
// for a loud song when Even volume is on) afterwards, so a fade never
// changes the saved volume. iOS ignores a page setting audio volume, so on
// iPhone the timer pauses without a fade, transitions only preload the next
// song, and Even volume is hidden.

var SLEEP_STEPS = ['off', 15, 30, 45, 60, 'track'];
var SLEEP_FADE_MS = 8000;
var TRANSITION_FADE_IN_MS = 1500;
var PRELOAD_BEFORE_END_S = 25;

var _sleep = { mode:'off', endsAt:0 };
var _sleepTicker = null;
var _rampTimer = null;
var _rampPurpose = '';

// ─── Volume ramps ────────────────────────────────────────────────────────────

function cancelVolumeRamp() {
  clearInterval(_rampTimer);
  _rampTimer = null;
  _rampPurpose = '';
}

function rampVolume(to, ms, purpose, done) {
  cancelVolumeRamp();
  var from = _audio.volume;
  var start = Date.now();
  _rampPurpose = purpose || '';
  _rampTimer = setInterval(function() {
    var t = Math.min(1, (Date.now() - start) / ms);
    try { _audio.volume = Math.max(0, Math.min(1, from + (to - from) * t)); } catch (e) {}
    if (t >= 1) {
      cancelVolumeRamp();
      if (done) done();
    }
  }, 50);
}

// A new song, or playing again after a fade, comes back up to the
// listener's level instead of staying where a fade left it.
onPlayerEvent('playing', function() {
  if (_rampPurpose === 'sleep' || _overlap) return;
  var level = playbackVolume();
  if (_audio.volume < level - 0.01) rampVolume(level, TRANSITION_FADE_IN_MS, 'in');
  else if (!_rampTimer && _audio.volume > level + 0.01) setElementVolume(level);
});

onPlayerEvent('loadstart', function() {
  if (_rampPurpose !== 'sleep' && !_overlap) setElementVolume(playbackVolume());
});

function setElementVolume(value) {
  try { _audio.volume = Math.max(0, Math.min(1, value)); } catch (e) {}
}

// ─── Even volume ─────────────────────────────────────────────────────────────

function evenVolumeOn() {
  return _playerPrefs.level !== false && volumeControllable();
}

// iOS keeps an audio element at full volume whatever a page sets.
var _volumeControllable = null;
function volumeControllable() {
  if (_volumeControllable === null) {
    try {
      var probe = new Audio();
      probe.volume = .5;
      _volumeControllable = Math.abs(probe.volume - .5) < .01;
    } catch (e) {
      _volumeControllable = false;
    }
  }
  return _volumeControllable;
}

// How far the current song is turned down: its measured loudness against
// the library's (levelTarget in js/data/waveform.js). A song not measured
// yet is taken to be as loud as the library's typical song.
function trackLevelGain(track) {
  if (!track || !evenVolumeOn()) return 1;
  var values = tracks.map(function(item) { return item.lufs; });
  var target = levelTarget(values);
  if (target === null) return 1;
  var own = getVaultTrack(track.id) || track;
  return levelGain(isMeasuredLoudness(own.lufs) && own.lufs > -60 ? own.lufs : typicalLoudness(values), target);
}

function playbackVolume() {
  return _userVolume * trackLevelGain(_currentTrack);
}

function toggleEvenVolume() {
  _playerPrefs.level = !(_playerPrefs.level !== false);
  savePlayerPrefs();
  updateLevelButton();
  applyPlaybackLevel();
  showToast(evenVolumeOn() ? 'Even volume on: loud songs play quieter to match the rest' : 'Even volume off');
}

// Brings a playing song to its level now, gently: after the switch, or
// when its loudness has just been measured.
function applyPlaybackLevel() {
  if (_rampPurpose === 'sleep' || _overlap) return;
  if (_isPlaying) rampVolume(playbackVolume(), 600, 'level');
  else setElementVolume(playbackVolume());
}

// From ensureWaveformForTrack (js/features/waveform.js).
function onTrackLoudnessMeasured(trackId) {
  if (_currentTrack && _currentTrack.id === trackId) applyPlaybackLevel();
}

function updateLevelButton() {
  var btn = document.getElementById('xp-level-btn');
  if (!btn) return;
  btn.hidden = !volumeControllable();
  var on = evenVolumeOn();
  btn.classList.toggle('mode-on', on);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  btn.title = on ? 'Even volume: on. Loud songs play quieter to match the rest.' : 'Even volume: off';
}

// ─── Sleep timer ─────────────────────────────────────────────────────────────

function cycleSleepTimer() {
  cancelTransition();
  var idx = SLEEP_STEPS.indexOf(_sleep.mode === 'minutes' ? _sleep.minutes : _sleep.mode);
  var next = SLEEP_STEPS[(idx + 1) % SLEEP_STEPS.length];
  clearInterval(_sleepTicker);
  _sleepTicker = null;
  if (next === 'off') {
    _sleep = { mode:'off', endsAt:0 };
    showToast('Sleep timer off');
  } else if (next === 'track') {
    _sleep = { mode:'track', endsAt:0 };
    showToast('Stopping when this song ends');
  } else {
    _sleep = { mode:'minutes', minutes:next, endsAt:Date.now() + next * 60000 };
    _sleepTicker = setInterval(sleepTick, 1000);
    showToast('Sleep timer: ' + next + ' minutes');
  }
  updateSleepButton();
}

function sleepRemainingLabel() {
  if (_sleep.mode === 'track') return 'End';
  if (_sleep.mode !== 'minutes') return '';
  var left = Math.max(0, _sleep.endsAt - Date.now());
  return left >= 60000 ? Math.ceil(left / 60000) + 'm' : Math.ceil(left / 1000) + 's';
}

function sleepTick() {
  if (_sleep.mode !== 'minutes') return;
  if (Date.now() >= _sleep.endsAt) {
    clearInterval(_sleepTicker);
    _sleepTicker = null;
    _sleep = { mode:'off', endsAt:0 };
    fadeOutAndPause();
  }
  updateSleepButton();
}

// Time up: down to silence, pause, and the level put back for next time.
function fadeOutAndPause() {
  cancelTransition();
  if (!_isPlaying) { updateSleepButton(); return; }
  rampVolume(0, SLEEP_FADE_MS, 'sleep', function() {
    if (_isPlaying) togglePlayback();
    setElementVolume(playbackVolume());
    showToast('Sleep timer: paused');
  });
}

// Called by the 'ended' handler in player.js: whether this song's end is
// where the sleep timer stops playback.
function consumeSleepAtTrackEnd() {
  if (_sleep.mode !== 'track') return false;
  _sleep = { mode:'off', endsAt:0 };
  updateSleepButton();
  showToast('Sleep timer: stopped after the song');
  return true;
}

function updateSleepButton() {
  var btn = document.getElementById('xp-sleep-btn');
  if (!btn) return;
  var label = sleepRemainingLabel();
  var on = _sleep.mode !== 'off';
  btn.classList.toggle('mode-on', on);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  var text = btn.querySelector('.player-pill-text');
  if (text) text.textContent = on ? label : 'Sleep';
  var title = !on ? 'Sleep timer: off' : (_sleep.mode === 'track' ? 'Sleep timer: stop after this song' : 'Sleep timer: ' + label + ' left');
  btn.title = title;
  btn.setAttribute('aria-label', title);
}

// The active audio element owns the player's permanent event listeners.
// A prepared element can become the player without loading its URL twice.
// Retired elements never advance the queue or write playback checkpoints.
var _prepared = null;
var _overlap = null;

function transitionMode() {
  var mode = _playerPrefs.transition || (_playerPrefs.smooth ? '4' : 'off');
  if (!['gapless','2','4','8'].includes(mode)) return 'off';
  return volumeControllable() ? mode : 'gapless';
}

function setTransitionMode(mode) {
  cancelTransition();
  _playerPrefs.transition = mode;
  savePlayerPrefs();
  renderPlaybackExtras();
  smoothTransitionTick();
}

function releasePlayerAudio(audio) {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
}

function discardPrepared() {
  if (_prepared) releasePlayerAudio(_prepared.audio);
  _prepared = null;
}

function finishOverlap() {
  if (!_overlap) return;
  clearInterval(_overlap.timer);
  releasePlayerAudio(_overlap.outgoing);
  _overlap = null;
  if (_rampPurpose !== 'sleep') setElementVolume(playbackVolume());
}

function cancelTransition() {
  discardPrepared();
  finishOverlap();
}

function readyForTransition() {
  return transitionMode() !== 'off' && _repeatMode !== 'one' && _sleep.mode !== 'track'
    && _rampPurpose !== 'sleep' && !_overlap && _currentTrack;
}

function samePrepared(item,track) {
  return item && track && item.id === track.id && item.src === (track.audioURL || track.audioData);
}

function prepareNext(track) {
  if (samePrepared(_prepared,track)) return;
  discardPrepared();
  var src = track && (track.audioURL || track.audioData);
  if (!src || track.id === _currentTrack.id) return;
  var audio = new Audio();
  _prepared = {audio:audio,id:track.id,src:src};
  audio.preload = 'auto';
  audio.src = src;
  audio.load();
}

// Promote only the actual next song. A user queue edit can land while
// play() is pending, and mobile browsers can reject a second audio element.
function smoothTransitionTick() {
  if (!_isPlaying || !_audio.duration || _audio.paused || !readyForTransition()) return;
  var left = (_audio.duration - _audio.currentTime) / (_audio.playbackRate || 1);
  if (left > PRELOAD_BEFORE_END_S) return;
  var next = getNextTrack();
  prepareNext(next);
  var item = _prepared, seconds = Number(transitionMode()) || 0;
  if (!item || item.pending || item.failed || !seconds || left > seconds || left <= .12
      || item.audio.readyState < 3 || _audio.currentTime < 1) return;
  item.pending = true;
  item.audio.volume = 0;
  item.audio.playbackRate = _playbackRate;
  item.audio.play().then(function() {
    if (item !== _prepared) return;
    var remaining = (_audio.duration - _audio.currentTime) / (_audio.playbackRate || 1);
    if (!readyForTransition() || !_isPlaying || _audio.paused || !samePrepared(item,getNextTrack())
        || remaining > seconds || remaining <= 0) { discardPrepared(); return; }
    startPlayback(item.id,_playQueueIds,_playQueueLabel,null,true,remaining);
  },function() {
    if (item === _prepared) item.failed = true;
  });
}

function usePlayerSource(track,autoAdvance,overlapSeconds) {
  finishOverlap();
  if (_rampPurpose !== 'sleep') cancelVolumeRamp();
  var item = _prepared;
  if (!autoAdvance || !readyForTransition() || !samePrepared(item,track) || item.failed ||
      item.audio.readyState < 2 || (item.pending && !overlapSeconds)) {
    discardPrepared();
    _audio.src = track.audioURL || track.audioData;
    return;
  }
  _prepared = null;
  var outgoing = _audio;
  activatePlayerAudio(item.audio);
  document.getElementById('np-total').textContent = fmtTime(_audio.duration || track.duration || 0);
  topUpRadio();
  if (!overlapSeconds) {
    // Some browsers only allow playback on the element first played by
    // a gesture. Keep it available until the new element starts.
    setElementVolume(playbackVolume());
    return outgoing;
  }
  var start = Date.now(), from = outgoing.volume, to = playbackVolume();
  _overlap = { outgoing:outgoing, timer:setInterval(function() {
    var fraction = Math.min(1,(Date.now() - start) / (overlapSeconds * 1000));
    if (fraction >= 1 || outgoing.ended) { finishOverlap(); return; }
    outgoing.volume = from * (1 - fraction);
    setElementVolume(to * fraction);
  },35) };
  // The prepared element emitted these events before becoming active.
  stopTakePreview();
  savePlaybackPosition(true);
}

onPlayerEvent('pause',function() {
  if (_audio.paused) {
    finishOverlap();
    if (_prepared && _prepared.pending) discardPrepared();
  }
});
onPlayerEvent('seeking',cancelTransition);

function playSelectedSource(track,previous) {
  var source = _audio;
  return source.play().then(function() {
    if (previous) releasePlayerAudio(previous);
  },function(e) {
    if (previous && e.name !== 'AbortError' && source === _audio && _currentTrack === track) {
      activatePlayerAudio(previous);
      releasePlayerAudio(source);
      _audio.src = track.audioURL || track.audioData;
      applyPlaybackRate();
      return playSelectedSource(track,null);
    }
    if (previous) releasePlayerAudio(previous);
    if (source !== _audio || _currentTrack !== track || e.name === 'AbortError') return;
    _isPlaying = false;
    updateNowPlaying();
    console.error('Playback error:', e);
    showToast('Playback failed in this browser');
  });
}

function renderPlaybackExtras() {
  updateSleepButton();
  var picker = document.getElementById('xp-transition');
  if (picker) {
    picker.value = transitionMode();
    Array.from(picker.options).forEach(function(option) { option.disabled = Number(option.value) > 0 && !volumeControllable(); });
  }
  updateLevelButton();
}
