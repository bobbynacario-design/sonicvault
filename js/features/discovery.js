var _discoveryMode = 'personal';
var _discoveryPage = 0;
var _discoveryIds = [];
var DISCOVERY_MODES = { personal:'For you', rediscover:'Rediscover', unplayed:'Unplayed' };

function changeDiscovery(mode, more) {
  _discoveryMode = mode;
  _discoveryPage = more ? _discoveryPage + 1 : 0;
  var root = document.getElementById('discovery');
  if (root) root.innerHTML = discoveryHTML();
}

function playDiscovery(index, append) {
  var ids = _discoveryIds.filter(function(id) { return getVaultTrack(id); });
  if (!ids.length) return;
  if (append) queueSongs(ids);
  else startPlayback(ids[index] || ids[0], ids, DISCOVERY_MODES[_discoveryMode]);
}

function discoveryHTML() {
  if (_coverDemoActive || _routeState.mode !== 'app') return '';
  var history = Array.isArray(appSettings.playHistory) ? appSettings.playHistory : [];
  var list = discoveryPicks(tracks, history, _currentTrack && _currentTrack.id, _discoveryMode, new Date(), memoVersionKey);
  var size = 4;
  if (_discoveryPage * size >= list.length) _discoveryPage = 0;
  var picks = list.slice(_discoveryPage * size, (_discoveryPage + 1) * size);
  _discoveryIds = picks.map(function(item) { return item.track.id; });
  var controls = Object.keys(DISCOVERY_MODES).map(function(key) {
    return '<button class="filter-chip' + (key === _discoveryMode ? ' active' : '') + '" aria-pressed="' + (key === _discoveryMode)
      + '" onclick="changeDiscovery(' + jsq(key) + ')">' + DISCOVERY_MODES[key] + '</button>';
  }).join('');
  var description = _discoveryMode === 'rediscover' ? 'Songs you last played at least 30 days ago.'
    : _discoveryMode === 'unplayed' ? 'Songs you haven’t played in SonicVault yet.'
    : 'Based on your listening history, with room for new songs.';
  var rows = picks.map(function(item,i) {
    var t = item.track;
    return '<button class="discover-song" onclick="playDiscovery(' + i + ')">' + buildCoverArt(t, 'xs', false)
      + '<span><strong>' + esc(t.title || 'Untitled') + '</strong><small>' + esc(item.reason) + '</small></span></button>';
  }).join('');
  return '<section class="rail-card" aria-label="Discover music"><div class="discover-head"><div class="rail-title">Discover</div>'
    + controls + '</div><div class="section-sub">' + description + '</div>'
    + (picks.length ? '<div class="discover-picks">' + rows + '</div><div class="discover-head">'
      + '<button class="sec-action primary" onclick="playDiscovery(0)">Play mix</button>'
      + (_currentTrack ? '<button class="sec-action" onclick="playDiscovery(0,true)">Add to queue</button>' : '')
      + (list.length > size ? '<button class="sec-action" onclick="changeDiscovery(' + jsq(_discoveryMode) + ',true)">More picks</button>' : '') + '</div>'
      : '<p class="section-sub">No matches right now. Try another mix.</p>') + '</section>';
}
