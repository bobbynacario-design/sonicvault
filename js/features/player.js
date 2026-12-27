// Playback: the one Audio element, the queue with shuffle and repeat, the
// player prefs, and the docked now-playing bar.

var _audio = new Audio();
var _playerEvents = [];

function onPlayerEvent(type,handler) {
  _playerEvents.push({type:type,handler:handler});
  _audio.addEventListener(type,handler);
}

function activatePlayerAudio(audio) {
  _playerEvents.forEach(function(event) {
    _audio.removeEventListener(event.type,event.handler);
    audio.addEventListener(event.type,event.handler);
  });
  _audio = audio;
}

var _currentTrack = null;
var _isPlaying = false;
var _playQueueIds = [];
var _playQueueLabel = 'Vault';

var PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2];
var _playerPrefs = loadPlayerPrefs();
var _shuffleMode = _playerPrefs.shuffle === true;
var _repeatMode = (_playerPrefs.repeat === 'all' || _playerPrefs.repeat === 'one') ? _playerPrefs.repeat : 'off';
var _playbackRate = PLAYBACK_RATES.indexOf(Number(_playerPrefs.rate)) !== -1 ? Number(_playerPrefs.rate) : 1;
var _shuffleOrder = [];
// The listener's own level. Fades (js/features/playback-extras.js) move
// _audio.volume and come back to this, so it is what gets saved and shown.
var _userVolume = (typeof _playerPrefs.volume === 'number' && _playerPrefs.volume >= 0 && _playerPrefs.volume <= 1) ? _playerPrefs.volume : 1;
_audio.volume = _userVolume;
_audio.defaultPlaybackRate = _playbackRate;
_audio.playbackRate = _playbackRate;

function setPlaybackQueue(ids, label, pinId) {
  var next = (ids || []).slice();
  var changed = next.length !== _playQueueIds.length || next.some(function(id, i) { return id !== _playQueueIds[i]; });
  _playQueueIds = next;
  _playQueueLabel = label || 'Vault';
  if (_shuffleMode && (changed || _shuffleOrder.length !== _playQueueIds.length)) rebuildShuffleOrder(pinId);
  if (changed) _queueRevision++;
  if (_currentTrack) updateMediaSession();
}

// Fisher-Yates over the canonical queue. The current track is pinned to
// the front so toggling shuffle mid-listen never causes an instant skip.
function rebuildShuffleOrder(pinId) {
  var ids = _playQueueIds.slice();
  for (var i = ids.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var temp = ids[i];
    ids[i] = ids[j];
    ids[j] = temp;
  }
  pinId = pinId || (_currentTrack && _currentTrack.id);
  if (pinId) {
    var idx = ids.indexOf(pinId);
    if (idx > 0) {
      ids.splice(idx, 1);
      ids.unshift(pinId);
    }
  }
  _shuffleOrder = ids;
}

// Queue in the order playback will actually walk it: shuffled when
// shuffle is on, canonical otherwise.
function getOrderedQueueTracks() {
  var ids = _shuffleMode && _shuffleOrder.length === _playQueueIds.length ? _shuffleOrder : _playQueueIds;
  return ids.map(function(id) { return getTrackById(id); }).filter(Boolean);
}

// Reorder the live queue by one slot. Mutates whichever order is actually
// driving playback (shuffle order when shuffled, canonical queue otherwise),
// so next/prev follow the new sequence immediately.
function moveQueueTrack(id, dir) {
  var ids = _shuffleMode && _shuffleOrder.length === _playQueueIds.length ? _shuffleOrder : _playQueueIds;
  dropQueueSong(id, ids.indexOf(id) + dir);
}

// Play next / Add to queue (the track menus): the song goes right after the
// one playing, or at the end, in whichever order playback is walking
// (queueWithSong in js/data/tracks.js). With nothing playing, it plays.
function queueSong(id, where) {
  var track = getTrackById(id);
  if (!track) return;
  if (!_currentTrack) {
    startPlayback(id, [id], 'Your queue');
    return;
  }
  if (_currentTrack.id === id) {
    showToast('That song is already playing');
    return;
  }
  if (_playQueueIds.indexOf(_currentTrack.id) === -1) _playQueueIds.unshift(_currentTrack.id);
  var shuffled = _shuffleMode && _shuffleOrder.length === _playQueueIds.length;
  _playQueueIds = queueWithSong(_playQueueIds, _currentTrack.id, id, where);
  if (shuffled) _shuffleOrder = queueWithSong(_shuffleOrder, _currentTrack.id, id, where);
  queueUpdated();
  showToast((where === 'next' ? 'Playing next: ' : 'Added to queue: ') + (track.title || 'Untitled'));
}

// Several songs onto the end of the queue at once (Ask your vault), with one
// toast. With nothing playing, they play.
function queueSongs(ids) {
  var list = (ids || []).filter(function(id) { return getTrackById(id); });
  if (!list.length) return;
  if (!_currentTrack) {
    startPlayback(list[0], list, 'Your queue');
    return;
  }
  if (_playQueueIds.indexOf(_currentTrack.id) === -1) _playQueueIds.unshift(_currentTrack.id);
  var shuffled = _shuffleMode && _shuffleOrder.length === _playQueueIds.length;
  list.forEach(function(id) {
    if (id === _currentTrack.id) return;
    _playQueueIds = queueWithSong(_playQueueIds, _currentTrack.id, id, 'end');
    if (shuffled) _shuffleOrder = queueWithSong(_shuffleOrder, _currentTrack.id, id, 'end');
  });
  queueUpdated();
  showToast('Added ' + list.length + (list.length === 1 ? ' song' : ' songs') + ' to the queue');
}

function queueMenuItems(track) {
  if (window._coverDemoActive) return '';
  var stop = 'event.stopPropagation();closeAllCardMenus();';
  return '<button role="menuitem" onclick="' + stop + 'queueSong(' + jsq(track.id) + ', &quot;next&quot;)">Play next</button>'
    + '<button role="menuitem" onclick="' + stop + 'queueSong(' + jsq(track.id) + ', &quot;end&quot;)">Add to queue</button>';
}

function getNextTrack() {
  if (!_currentTrack) return null;
  var queue = getOrderedQueueTracks();
  if (!queue.length) return null;
  var idx = queue.findIndex(function(track) { return track.id === _currentTrack.id; });
  if (idx === -1) return null;
  if (idx >= queue.length - 1) return _repeatMode === 'all' ? queue[0] : null;
  return queue[idx + 1];
}

function getPreviousTrack() {
  if (!_currentTrack) return null;
  var queue = getOrderedQueueTracks();
  if (!queue.length) return null;
  var idx = queue.findIndex(function(track) { return track.id === _currentTrack.id; });
  if (idx === -1) return null;
  if (idx <= 0) return _repeatMode === 'all' ? queue[queue.length - 1] : null;
  return queue[idx - 1];
}

function loadPlayerPrefs() {
  try { return JSON.parse(localStorage.getItem('sv_player_prefs')) || {}; } catch (e) { return {}; }
}

function savePlayerPrefs() {
  localStorage.setItem('sv_player_prefs', JSON.stringify({
    shuffle: _shuffleMode,
    repeat: _repeatMode,
    volume: _userVolume,
    rate: _playbackRate,
    transition: transitionMode(),
    level: _playerPrefs.level !== false
  }));
}

function toggleShuffle() {
  _shuffleMode = !_shuffleMode;
  if (_shuffleMode) rebuildShuffleOrder();
  savePlayerPrefs();
  updatePlayerModeUI();
  if (_currentTrack) queueUpdated();
  showToast(_shuffleMode ? 'Shuffle on' : 'Shuffle off');
}

function cycleRepeat() {
  _repeatMode = _repeatMode === 'off' ? 'all' : (_repeatMode === 'all' ? 'one' : 'off');
  savePlayerPrefs();
  updatePlayerModeUI();
  if (_currentTrack) queueUpdated();
  showToast(_repeatMode === 'off' ? 'Repeat off' : (_repeatMode === 'all' ? 'Repeat queue' : 'Repeat one'));
}

function setPlayerVolume(value) {
  finishOverlap();
  var vol = Math.max(0, Math.min(1, Number(value) || 0));
  if (typeof cancelVolumeRamp === 'function') cancelVolumeRamp();
  _userVolume = vol;
  _audio.volume = typeof playbackVolume === 'function' ? playbackVolume() : vol;
  savePlayerPrefs();
  updatePlayerModeUI();
}

function applyPlaybackRate() {
  _audio.defaultPlaybackRate = _playbackRate;
  _audio.playbackRate = _playbackRate;
}

function cyclePlaybackRate() {
  var idx = PLAYBACK_RATES.indexOf(_playbackRate);
  _playbackRate = PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length];
  applyPlaybackRate();
  savePlayerPrefs();
  updatePlayerModeUI();
  updateMediaSessionPosition();
  savePlaybackPosition(true);
  showToast('Speed ' + _playbackRate + 'x');
}

function updatePlayerModeUI() {
  var npShuffle = document.getElementById('np-shuffle-btn');
  var npRepeat = document.getElementById('np-repeat-btn');
  var xpShuffle = document.getElementById('xp-shuffle-btn');
  var xpRepeat = document.getElementById('xp-repeat-btn');
  var xpVolume = document.getElementById('xp-volume');
  var xpVolumePct = document.getElementById('xp-volume-pct');
  var xpRate = document.getElementById('xp-rate-btn');
  var repeatLabel = _repeatMode === 'off' ? 'Repeat: off' : (_repeatMode === 'all' ? 'Repeat: queue' : 'Repeat: one track');
  [npShuffle, xpShuffle].forEach(function(btn) {
    if (!btn) return;
    btn.classList.toggle('mode-on', _shuffleMode);
    btn.setAttribute('aria-pressed', _shuffleMode ? 'true' : 'false');
  });
  [npRepeat, xpRepeat].forEach(function(btn) {
    if (!btn) return;
    btn.innerHTML = icon(_repeatMode === 'one' ? 'repeat-one' : 'repeat');
    btn.classList.toggle('mode-on', _repeatMode !== 'off');
    btn.title = repeatLabel;
    btn.setAttribute('aria-label', repeatLabel);
  });
  var volPct = Math.round((_userVolume || 0) * 100);
  if (xpVolume && Number(xpVolume.value) !== volPct) xpVolume.value = volPct;
  if (xpVolumePct) xpVolumePct.textContent = volPct + '%';
  if (xpRate) xpRate.textContent = _playbackRate + 'x';
  if (typeof renderPlaybackExtras === 'function') renderPlaybackExtras();
}

function applyTrackTint(track) {
  var palette = getCoverPalette(track || {});
  document.documentElement.style.setProperty('--accent-dynamic', palette.accent);
  document.documentElement.style.setProperty('--accent-dynamic-soft', palette.soft);
  document.documentElement.style.setProperty('--accent-dynamic-deep', palette.deep);
}

function rememberPlayback(track) {
  // Demo songs live in memory: playing one must not write the vault's
  // settings (a signed-out visitor's write would sit unsaved in the queue).
  if (!track || (typeof _coverDemoActive !== 'undefined' && _coverDemoActive)) return;
  appSettings = window.appSettings || {};
  var history = Array.isArray(appSettings.playHistory) ? appSettings.playHistory.slice() : [];
  history = history.filter(function(id) { return id !== track.id; });
  history.unshift(track.id);
  appSettings.lastPlayedTrackId = track.id;
  appSettings.lastPlayedAt = Date.now();
  if (_routeState.mode === 'app') appSettings.listeningLog = appendListeningStart(appSettings.listeningLog,track.id,appSettings.lastPlayedAt);
  appSettings.playHistory = history.slice(0, 24);
  window.appSettings = appSettings;
  save('settings', appSettings);
}

function updateNowPlaying(skipRouteRender) {
  var bar = document.getElementById('now-playing');
  var art = document.getElementById('np-art');
  var mobileNav = document.getElementById('mobile-nav');
  if (!_currentTrack) {
    bar.classList.remove('active');
    if (mobileNav) mobileNav.classList.remove('player-active');
    art.innerHTML = '';
    art.removeAttribute('data-cover');
    document.getElementById('np-name').textContent = 'Choose a track';
    document.getElementById('np-genre').textContent = 'Your private AI label is ready.';
    document.getElementById('np-queue').textContent = 'Queue awareness activates when playback starts.';
    setPlayButton(document.getElementById('np-play-btn'), false);
    document.getElementById('np-current').textContent = '0:00';
    document.getElementById('np-total').textContent = '0:00';
    document.getElementById('np-bar-fill').style.width = '0%';
    clearMediaSession();
    updateExpandedPlayer();
    syncPlayerHeightVar();
    if (!skipRouteRender && _routeState.mode !== 'app') renderRouteAwareView(true);
    return;
  }

  bar.classList.add('active');
  if (mobileNav) mobileNav.classList.add('player-active');
  swapCover(art, _currentTrack, 'sm', false);
  syncPlayerLiveState();
  document.getElementById('np-name').textContent = _currentTrack.title;
  document.getElementById('np-genre').textContent = (_currentTrack.genre || 'Other') + ' / ' + (_currentTrack.mood || 'Mood') + ' / ' + (_currentTrack.source || 'Suno');
  var next = _repeatMode === 'one' ? null : getNextTrack();
  var orderedQueue = getOrderedQueueTracks();
  var queueCount = orderedQueue.length;
  var queueLine = _playQueueLabel + ' queue';
  if (_shuffleMode) queueLine += ' / Shuffle';
  if (queueCount) queueLine += ' / ' + (orderedQueue.findIndex(function(track) { return track.id === _currentTrack.id; }) + 1) + ' of ' + queueCount;
  if (next) queueLine += ' / Next: ' + next.title;
  document.getElementById('np-queue').textContent = queueLine;
  setPlayButton(document.getElementById('np-play-btn'), _isPlaying);
  applyTrackTint(_currentTrack);
  updateMobileNavPulse();
  updateMediaSession();
  updateExpandedPlayer();
  syncPlayerHeightVar();
  if (!skipRouteRender && _routeState.mode !== 'app') renderRouteAwareView(true);
}

function updateMobileNavPulse() {
  var nav = document.getElementById('mobile-nav');
  if (!nav) return;
  if (_currentTrack && _isPlaying) nav.classList.add('is-playing');
  else nav.classList.remove('is-playing');
}

// The player is fluid -- at 375px the title, metadata and queue line all wrap
// and it renders ~243px tall, not the 118px the layout used to assume. The
// mobile nav, page bottom padding and the toast all position off this
// variable, so a stale constant buried the nav underneath the player.
// Layout height plus the bar's own bottom inset, so the value covers all the
// space it occupies. Deliberately uses offsetHeight rather than
// getBoundingClientRect(): the bar slides in on a 220ms transform, and a rect
// read during that slide reports the off-screen position, which nothing would
// ever correct -- ResizeObserver does not fire for a transform.
function syncPlayerHeightVar() {
  var bar = document.getElementById('now-playing');
  if (!bar) return;
  var occupied = 0;
  if (bar.classList.contains('active')) {
    var inset = parseFloat(getComputedStyle(bar).bottom) || 0;
    occupied = Math.ceil(bar.offsetHeight + inset);
  }
  document.documentElement.style.setProperty('--player-height', occupied + 'px');
}

// Throttle the expensive expanded-waveform DOM rebuild to ~5fps.
// timeupdate fires ~60x/sec; rebuilding 72 bars on each tick caused
// noticeable layout cost during long tracks.
var _lastWaveDraw = 0;
var WAVE_DRAW_INTERVAL_MS = 200;
onPlayerEvent('timeupdate', function() {
  if (!_currentTrack) return;
  var pct = _audio.duration ? (_audio.currentTime / _audio.duration) * 100 : 0;
  document.getElementById('np-bar-fill').style.width = pct + '%';
  document.getElementById('np-current').textContent = fmtTime(_audio.currentTime);
  updateWaveformProgress(_currentTrack.id, pct / 100);
  document.getElementById('xp-current').textContent = fmtTime(_audio.currentTime);
  document.getElementById('xp-total').textContent = fmtTime(_audio.duration || _currentTrack.duration || 0);
  document.getElementById('xp-progress-fill').style.width = pct + '%';
  var now = Date.now();
  if (now - _lastWaveDraw >= WAVE_DRAW_INTERVAL_MS) {
    var xpWave = document.getElementById('xp-wave');
    if (xpWave && document.getElementById('modal-now-playing').classList.contains('open')) {
      xpWave.innerHTML = renderExpandedWaveform(_currentTrack);
      syncPlayerLiveState();
      updateLyricHighlight(false);
      _lastWaveDraw = now;
    }
  }
  updateMediaSessionPosition();
  maybeSyncLyrics();
  if (typeof smoothTransitionTick === 'function') smoothTransitionTick();
});

onPlayerEvent('loadedmetadata', function() {
  document.getElementById('np-total').textContent = fmtTime(_audio.duration);
  document.getElementById('xp-total').textContent = fmtTime(_audio.duration);
  updateMediaSession();
});

// Keep the mobile-nav pulse in sync with native audio play/pause events,
// in addition to updateNowPlaying() which already runs on most state changes.
onPlayerEvent('play', function() { if (typeof updateMobileNavPulse === 'function') updateMobileNavPulse(); syncPlayerLiveState(); });
onPlayerEvent('pause', function() { if (typeof updateMobileNavPulse === 'function') updateMobileNavPulse(); syncPlayerLiveState(); });

onPlayerEvent('ended', function() {
  _isPlaying = false;
  // The sleep timer set to "end of song" stops here, whatever comes next.
  if (typeof consumeSleepAtTrackEnd === 'function' && consumeSleepAtTrackEnd()) {
    updateNowPlaying();
    renderTracks();
    return;
  }
  if (_repeatMode === 'one' && _currentTrack) {
    _audio.currentTime = 0;
    _audio.play().catch(function(e) { console.error('Repeat playback error:', e); });
    _isPlaying = true;
    updateNowPlaying();
    return;
  }
  var next = getNextTrack();
  if (next) {
    startPlayback(next.id, _playQueueIds, _playQueueLabel, null, true);
  } else {
    document.querySelectorAll('.track-card.playing').forEach(function(card) {
      card.classList.remove('playing');
    });
    updateNowPlaying();
  }
});

onPlayerEvent('play', function() {
  _isPlaying = true;
  updateMediaSession();
});

onPlayerEvent('pause', function() {
  _isPlaying = false;
  updateMediaSession();
});

// The vault song being left, when leaving it now is a skip (isSkip in
// js/data/listening.js: under 30 seconds in, and not at its end) -- but not
// when the next song is another take of it.
function skippedTrack(leaving, next) {
  if (!leaving || !next || leaving.id === next.id) return null;
  var vaultTrack = getVaultTrack(leaving.id);
  if (!vaultTrack || !isSkip(_audio.currentTime, Number(vaultTrack.duration) || _audio.duration, _audio.ended)) return null;
  var group = getVersionGroup(vaultTrack);
  if (group && group.some(function(take) { return take.id === next.id; })) return null;
  return vaultTrack;
}

function startPlayback(id, queueIds, queueLabel, session, autoAdvance, overlapSeconds) {
  var track = getTrackById(id);
  if (!track) return;
  if (window._coverDemoActive && !track.audioURL && !track.audioData) return;
  if (!track.audioURL && !track.audioData) {
    showToast('No audio source found for this track');
    return;
  }
  var privateTrack = _routeState.mode === 'app' && tracks.find(function(item) { return item.id === id; }) || null;

  if (queueIds && queueIds.length) {
    setPlaybackQueue(queueIds, queueLabel, id);
  } else {
    var filtered = getShelfQueueTracks().map(function(item) { return item.id; });
    if (filtered.length && filtered.indexOf(id) === -1) filtered = queueWithVersion(filtered, track);
    setPlaybackQueue(filtered.length ? filtered : tracks.map(function(item) { return item.id; }), 'Filtered shelf', id);
  }

  document.querySelectorAll('.track-card.playing').forEach(function(card) {
    card.classList.remove('playing');
  });

  if (!autoAdvance && !session && _currentTrack && _currentTrack.id === id && _isPlaying) {
    _audio.pause();
    _isPlaying = false;
    updateNowPlaying();
    renderTracks();
    return;
  }

  // Read before the new source resets the position. Songs that keep being
  // skipped drop out of the mixes and radio.
  var skipped = session || autoAdvance || _routeState.mode !== 'app' ? null : skippedTrack(_currentTrack, track);
  _currentTrack = track;
  beginPlaybackSource(track, session, autoAdvance);
  var previous = usePlayerSource(track,autoAdvance,overlapSeconds);
  ensureWaveformForTrack(track);

  applyPlaybackRate();
  if (!overlapSeconds) playSelectedSource(track,previous);
  _isPlaying = true;
  if (skipped) skipped.skipDays = addPlayDay(skipped.skipDays, new Date());
  if (session) {
    // A handoff continues the original listen. It is not a play or a skip.
    updateNowPlaying();
    renderTracks();
    return;
  }
  if (privateTrack) {
    privateTrack.plays = Number(privateTrack.plays || 0) + 1;
    privateTrack.playDays = addPlayDay(privateTrack.playDays, new Date());
    if (track !== privateTrack) track.plays = Number(track.plays || 0) + 1;
    persistTracks();
    rememberPlayback(privateTrack);
  } else {
    track.plays = Number(track.plays || 0) + 1;
    if (skipped) persistTracks();
  }
  updateNowPlaying();
  if (privateTrack && _activeView === 'insights') renderMonthRecap();
  renderTracks(); // already refreshes the hero — no second renderLibraryHome()
}

function playTrack(id) {
  startPlayback(id, null, null);
}

function playPlaylist(playlistId) {
  var pl = getPlaylistById(playlistId);
  var ids = playlistSongIds(pl);
  if (ids.length) startPlayback(ids[0], ids, pl.name);
}

function playPlaylistTrack(playlistId, trackId) {
  var pl = getPlaylistById(playlistId);
  if (!pl) return;
  startPlayback(trackId, playlistSongIds(pl), pl.name);
}

function playNext() {
  var next = getNextTrack();
  if (next) startPlayback(next.id, _playQueueIds, _playQueueLabel);
}

function playPrevious() {
  var prev = getPreviousTrack();
  if (prev) startPlayback(prev.id, _playQueueIds, _playQueueLabel);
}

function togglePlayback() {
  if (!_currentTrack) {
    var featured = getFeaturedTrack();
    if (featured) playTrack(featured.id);
    return;
  }
  if (_isPlaying) {
    _audio.pause();
    _isPlaying = false;
  } else {
    claimPlaybackSource(_currentTrack);
    _audio.play();
    _isPlaying = true;
  }
  updateNowPlaying();
  renderTracks();
}

function seekAudio(e, targetId) {
  if (!_audio.duration) return;
  var rect = document.getElementById(targetId || 'np-bar-wrap').getBoundingClientRect();
  var pct = (e.clientX - rect.left) / rect.width;
  _audio.currentTime = Math.max(0, Math.min(1, pct)) * _audio.duration;
  updateMediaSessionPosition();
}
