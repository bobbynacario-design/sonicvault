// Ratings belong to an individual private recording, including alternate
// takes. The same controls are used by the workspace and expanded player.
var _collectionFilter = 'all';
var _recapMonth = '';

function favoriteMenuItem(track) {
  var action = 'event.stopPropagation();closeAllCardMenus();rateRecording(' + JSON.stringify(track.id) + ',0)';
  return '<button role="menuitem" onclick="' + attr(action) + '">' + (track.favorite ? 'Remove favorite' : 'Add to favorites') + '</button>';
}

function personalRatingHTML(t) {
  var id = JSON.stringify(t.id);
  return '<div class="song-rating" role="group" aria-label="Your rating">'
    + '<button type="button" data-stars="0" aria-label="Favorite" aria-pressed="' + !!t.favorite
    + '" onclick="' + attr('rateRecording(' + id + ',0,this)') + '">' + (t.favorite ? '♥' : '♡') + '</button>'
    + [1,2,3,4,5].map(function(n) {
      var label = (t.rating === n ? 'Clear ' : 'Set ') + n + ' star rating';
      return '<button type="button" title="' + label + '" aria-label="' + label + '" data-stars="' + n
        + '" aria-pressed="' + (t.rating === n) + '" class="' + (t.rating >= n ? 'lit' : '')
        + '" onclick="' + attr('rateRecording(' + id + ',' + n + ',this)') + '">★</button>';
    }).join('') + '</div>';
}

function rateRecording(id,n,button) {
  if (_routeState.mode !== 'app' || !Number.isInteger(n) || n < 0 || n > 5) return;
  var t = getVaultTrack(id);
  if (!t) return;
  var area = button && button.closest('#xp-rating,#song-workspace,#favorite-songs');
  if (!n) t.favorite = !t.favorite;
  else if (t.rating === n) delete t.rating;
  else t.rating = n;
  persistTracks();
  renderTracks();
  if (_activeView === 'playlists') renderPlaylists();
  if (_currentTrack && _currentTrack.id === id) updateExpandedPlayer();
  if (area) {
    var scope = area.id === 'favorite-songs' ? Array.from(area.querySelectorAll('[data-recording]')).find(function(row) { return row.dataset.recording === id; }) : area;
    var control = scope ? scope.querySelector('[data-stars="' + n + '"]') : document.querySelector('#collection-filters [aria-pressed=true]');
    if (control) control.focus({preventScroll:true});
  }
  showToast(!n ? (t.favorite ? 'Added to favorites' : 'Removed from favorites') : t.rating ? t.rating + ' of 5 stars' : 'Rating cleared');
}

function browseCollections(key) {
  _collectionFilter = key;
  renderPlaylists();
  document.querySelector('#collection-filters [aria-pressed=true]').focus({preventScroll:true});
}

function favoriteTracks() {
  return tracks.filter(function(t) { return t.favorite === true; }).sort(function(a,b) {
    return (b.rating || 0) - (a.rating || 0) || compareNewestFirst(a,b);
  });
}

function playListeningList(ids,label) {
  if (_coverDemoActive || _routeState.mode !== 'app') return;
  var list = ids.filter(function(id) { return !!getVaultTrack(id); });
  if (list.length) startPlayback(list[0],list,label);
}

function collectionShelf() {
  var favorites = favoriteTracks();
  var labels = { all:'All',album:'Albums',collection:'Collections',smart:'Smart',favorites:'Favorites · ' + favorites.length };
  document.getElementById('collection-filters').innerHTML = Object.keys(labels).map(function(key) {
    return '<button type="button" aria-pressed="' + (_collectionFilter === key) + '" onclick="browseCollections(' + jsq(key) + ')">' + labels[key] + '</button>';
  }).join('');
  var box = document.getElementById('favorite-songs');
  box.hidden = _collectionFilter !== 'favorites';
  box.innerHTML = box.hidden ? '' : !favorites.length
    ? '<p class="section-sub">Use the heart in a song workspace or the player to add favorites.</p>'
    : (_coverDemoActive ? '' : projectButton('Play favorites','playListeningList(favoriteTracks().map(function(t){return t.id}),"Favorites")',true))
      + favorites.map(function(t) {
        return '<div class="manage-row" data-recording="' + attr(t.id) + '">' + buildCoverArt(t,'xs',false)
          + '<span><strong>' + esc(t.title) + '</strong><small>' + esc(t.genre) + '</small></span>' + personalRatingHTML(t)
          + projectButton('Workspace','openSongWorkspace(' + JSON.stringify(t.id) + ')') + '</div>';
      }).join('');
  return playlists.filter(function(pl) { return _collectionFilter === 'all' || playlistFormat(pl) === _collectionFilter; });
}

function monthName(key) {
  return new Date(key + '-01T12:00:00').toLocaleDateString(undefined,{month:'long',year:'numeric'});
}

function renderMonthRecap() {
  var root = document.getElementById('month-recap');
  if (!root || _coverDemoActive || _routeState.mode !== 'app') return;
  var expanded = root.querySelector('details[open]');
  var months = listeningMonths(tracks,new Date());
  var key = months.includes(_recapMonth) ? _recapMonth : months[0];
  var data = monthRecap(tracks,key);
  var sessions = listeningSessions(tracks,appSettings && appSettings.listeningLog).filter(function(s) {
    return localDayKey(s.at).slice(0,7) === key;
  });
  var title = monthName(key);
  root.innerHTML = '<section class="section-card"><div class="section-inner"><div class="project-bar"><h3>Monthly recap</h3>'
    + '<select class="form-input" aria-label="Listening month" onchange="_recapMonth=this.value;renderMonthRecap();document.querySelector(&quot;#month-recap select&quot;).focus()">'
    + months.map(function(m) { return '<option value="' + m + '"' + (key === m ? ' selected' : '') + '>' + esc(monthName(m)) + '</option>'; }).join('')
    + '</select></div>' + (data.plays ? '<div class="recap-facts">'
    + weekTile(fmtCompactNumber(data.plays),'Plays',data.skips + ' skips')
    + weekTile(fmtLongDuration(data.seconds),'Estimated time',data.days + ' active ' + (data.days === 1 ? 'day' : 'days'))
    + weekTile(String(data.rows.length),'Recordings','Top genre · ' + data.genre)
    + '</div><div class="project-bar"><h3>Top recordings</h3>'
    + projectButton('Play top songs','playListeningList(' + JSON.stringify(data.rows.slice(0,20).map(function(row) { return row.track.id; })) + ',' + JSON.stringify(title) + ')')
    + '</div>' + data.rows.slice(0,3).map(function(row) {
      return weekRow(row.track,row.plays + (row.plays === 1 ? ' play' : ' plays'),'');
    }).join('') : '<p class="section-sub">No plays recorded this month.</p>')
    + (sessions.length ? '<details class="project-draft"' + (expanded ? ' open' : '') + '><summary>Recent sessions · ' + Math.min(8,sessions.length) + '</summary>'
      + '<p class="section-sub">A 30-minute break starts a new session. Replay queues each recording once.</p>'
      + sessions.slice(0,8).map(function(session) {
        var date = new Date(session.at).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
        return '<div class="manage-row"><span><strong>' + esc(date) + ' · ' + session.starts + (session.starts === 1 ? ' play' : ' plays')
          + '</strong><small>' + esc(session.ids.slice(0,3).map(function(id) { return getVaultTrack(id).title; }).join(' · '))
          + '</small></span>' + projectButton('Replay','playListeningList(' + JSON.stringify(session.ids) + ',' + JSON.stringify(date) + ')') + '</div>';
      }).join('') + '</details>' : '') + '</div></section>';
}

function setListeningFocus(on) {
  var root = document.getElementById('modal-now-playing');
  root.classList.toggle('listening-focus',on);
  root.querySelector('.player-modal').scrollTop = 0;
  var button = document.getElementById('xp-focus');
  button.setAttribute('aria-pressed',String(on));
  button.textContent = on ? 'Show details' : 'Focus';
  if (!on && document.fullscreenElement === root) document.exitFullscreen().catch(function() {});
}

function toggleListeningFocus() {
  var root = document.getElementById('modal-now-playing');
  var on = !root.classList.contains('listening-focus');
  setListeningFocus(on);
  if (on && root.requestFullscreen && !document.fullscreenElement) root.requestFullscreen().catch(function() {});
}
