// Template scripts stay inert until a tool is opened. Resolve against this
// script, since the address bar can change to a nested share link later.
var _toolSource = document.currentScript && document.currentScript.src;
var _toolScripts = new Map();
var _toolRequest = 0;

function loadToolScript(tag) {
  var url = new URL(tag.getAttribute('src'), new URL('../../', _toolSource)).href;
  if (_toolScripts.has(url)) return _toolScripts.get(url);
  var pending = new Promise(function(resolve, reject) {
    var script = document.createElement('script');
    script.src = url;
    script.async = false;
    script.onload = resolve;
    script.onerror = function() {
      script.remove();
      _toolScripts.delete(url);
      reject(new Error('Could not load ' + url));
    };
    document.head.appendChild(script);
  });
  _toolScripts.set(url, pending);
  return pending;
}

async function launchVaultTool(name, open) {
  var request = ++_toolRequest;
  var path = location.pathname;
  var view = _activeView;
  var owner = window.fbOwnerUser;
  var demo = _coverDemoActive;
  function current() {
    return request === _toolRequest && owner === window.fbOwnerUser && demo === _coverDemoActive
      && path === location.pathname && view === _activeView;
  }
  var hint = setTimeout(function() { if (current()) showToast('Loading ' + name + '…'); }, 450);
  try {
    var loads = [];
    document.querySelectorAll('template[data-tool="' + name + '"]').forEach(function(template) {
      template.content.querySelectorAll('script').forEach(function(tag) { loads.push(loadToolScript(tag)); });
    });
    await Promise.all(loads);
  } catch (err) {
    if (current()) showToast('Could not load ' + name + '. Check your connection and try again.');
    return;
  } finally {
    clearTimeout(hint);
  }
  if (current()) return open();
}

function openStoryClip(id) {
  return launchVaultTool('story', function() { startStoryClip(id); });
}

function openKaraoke() {
  var id = _currentTrack && _currentTrack.id;
  return launchVaultTool('karaoke', function() {
    if (_currentTrack && _currentTrack.id === id) startKaraoke();
  });
}

function openReleaseCover(id) {
  return launchVaultTool('artwork', function() { return startReleaseCover(id); });
}

function openCompareTakes(id, selection, projectId) {
  return launchVaultTool('comparison', function() { startCompareTakes(id, selection, projectId); });
}

function previewVaultFile(file) {
  if (file) return launchVaultTool('restore', function() { return restoreVault([file]); });
}

function storyClipCurrentTrack() {
  if (_currentTrack) openStoryClip(_currentTrack.id);
}

// The vault's copy, or on a share page the shared song itself.
function karaokeTrack() {
  if (!_currentTrack) return null;
  return getVaultTrack(_currentTrack.id) || (hasLyrics(_currentTrack) ? _currentTrack : null);
}

function karaokeAvailable(track) {
  return !!(track && hasLyrics(track) && hasUsableLyricTimes(track));
}

// The Karaoke button in the expanded player's lyrics card.
function renderKaraokeButton() {
  var btn = document.getElementById('xp-karaoke-btn');
  if (btn) btn.hidden = !karaokeAvailable(karaokeTrack());
}

function compareCurrentTrack() {
  if (_currentTrack) openCompareTakes(_currentTrack.id);
}

// The "Compare takes" item in the menu of a song with more than one take.
function compareMenuItem(track) {
  var group = getVersionGroup(track);
  if (!group || group.length < 2) return '';
  return '<button role="menuitem" onclick="event.stopPropagation();closeAllCardMenus();openCompareTakes(' + jsq(track.id) + ')">Compare takes</button>';
}

var RELEASE_COVER_META_KEY = 'sv_release_covers';

function readReleaseCoverMeta() {
  try {
    var map = JSON.parse(localStorage.getItem(RELEASE_COVER_META_KEY) || '{}');
    return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  } catch (e) {
    return {};
  }
}

function releaseArtistName() {
  return String(appSettings && appSettings.release && appSettings.release.artistName || '');
}

// Synced with the settings, like the plan date: it's the same on every
// release.
function setReleaseArtistName(value) {
  appSettings = window.appSettings || appSettings || {};
  appSettings.release = Object.assign({}, appSettings.release, { artistName:String(value || '').trim().slice(0, 120) });
  window.appSettings = appSettings;
  save('settings', appSettings);
}
