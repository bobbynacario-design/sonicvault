// Only keep navigation state. Resolve recordings and projects again after
// every sync, edit or restore so actions never mutate a stale snapshot.
var _songWorkspace = { id:'', projectId:'', from:'library', scroll:0, tab:'overview' };
var SONG_SECTIONS = ['Overview','Lyrics','Versions','Release'];

function resetSongWorkspace() {
  _songWorkspace = { id:'', projectId:'', from:'library', scroll:0, tab:'overview' };
  if (_activeView === 'workspace') _activeView = 'library';
  document.getElementById('song-workspace').innerHTML = '';
  _shareListens = { data:null, at:0, loading:false, error:'' };
}

function workspaceMenuItem(track) {
  return '<button role="menuitem" onclick="event.stopPropagation();closeAllCardMenus();openSongWorkspace('
    + attr(JSON.stringify(track.id)) + ')">Song workspace</button>';
}

function openSongWorkspace(id, tab, projectId) {
  if (_routeState.mode !== 'app' || !getVaultTrack(id)) return;
  if (_activeView !== 'workspace' && !(_activeView === 'release' && _releasePage.from === 'workspace')) {
    var main = document.getElementById('app-main');
    _songWorkspace.from = _activeView;
    _songWorkspace.scroll = Math.max(main ? main.scrollTop : 0, window.scrollY || 0);
    // Searching from a song and opening another song replaces that context.
    if (_activeView === 'search' && _searchOrigin === 'workspace') _searchOrigin = 'library';
  }
  _songWorkspace.id = id;
  _songWorkspace.tab = tab || 'overview';
  _songWorkspace.projectId = projectId || '';
  switchView('workspace');
  document.getElementById('song-title').focus({ preventScroll:true });
}

function closeSongWorkspace() {
  var main = document.getElementById('app-main');
  switchView(_songWorkspace.from);
  if (main) main.scrollTo({ top:_songWorkspace.scroll, behavior:'auto' });
  window.scrollTo({ top:_songWorkspace.scroll, behavior:'auto' });
}

function showSongSection(tab) {
  _songWorkspace.tab = tab;
  renderSongWorkspace();
  var current = document.querySelector('#song-workspace [aria-pressed=true]');
  if (current) current.focus({ preventScroll:true });
}

function showSongProject(id) {
  selectProject(id);
  switchView('projects');
}

function compareSongProject() {
  var p = activeProject();
  if (!p || p.id !== _songWorkspace.projectId || _coverDemoActive) return;
  openCompareTakes(_songWorkspace.id, projectRecordings(p, tracks), p.id);
}

function refreshSongAudience() {
  if (_routeState.mode !== 'app') return;
  if (_activeView === 'workspace') renderSongWorkspace();
  if (_activeView === 'library') renderLibraryHome();
}

function songAudienceButton() {
  if (!publishingAllowed() || !_aiConfig || !_aiConfig.endpoint) return '';
  if (_shareListens.loading) return '<span class="section-sub">Loading audience…</span>';
  return (_shareListens.error ? '<span class="section-sub">Audience unavailable</span>' : '')
    + projectButton(_shareListens.data ? 'Refresh audience' : 'Load audience', 'loadShareListens()');
}

function songListeningHTML(track) {
  if (_coverDemoActive) return '';
  var stats = track.shared && publishingAllowed() && _shareListens.data;
  var counts = stats && stats[track.id] || {};
  return '<section><h3>Listening</h3><p>Your plays · ' + fmtCompactNumber(track.plays || 0)
    + ' total · ' + playsSince(track, new Date(), 7) + ' this week</p>'
    + (!track.shared ? '<p>No public link recorded for this take.</p>'
      : (stats ? '<p>Public link · ' + fmtCompactNumber(counts.plays || 0) + ' plays · '
        + fmtCompactNumber(counts.hearts || 0) + ' hearts</p><p>This week · '
        + fmtCompactNumber(counts.playsWeek || 0) + ' plays · ' + fmtCompactNumber(counts.heartsWeek || 0) + ' hearts</p>'
        : '<p>Public link activity is available through Publishing when connected.</p>')
        + songAudienceButton()) + '</section>';
}

function songProjectAction(track, project) {
  return project ? projectButton('Open project', 'showSongProject(' + JSON.stringify(project.id) + ')')
    : projectButton('Add to project', 'addToSongProject("take",' + JSON.stringify(track.id) + ')');
}

function songArtworkHTML(track) {
  var pictures = _coverDemoActive ? [] : coverPictures(readReleaseCoverMeta()[track.id] || {});
  return '<section><h3>Artwork</h3><p>' + esc(getCoverStyleName(getCoverStyle(track)))
    + (_coverDemoActive ? '' : ' · ' + pictures.length + (pictures.length === 1 ? ' picture' : ' pictures') + ' on this device')
    + '</p><div class="project-bar">' + projectButton('Change style', 'cycleTrackCover(' + JSON.stringify(track.id) + ')')
    + (_coverDemoActive ? '' : projectButton(pictures.length ? 'Review artwork' : 'Create cover', 'openReleaseCover(' + JSON.stringify(track.id) + ')'))
    + '</div></section>';
}

function songOverviewHTML(t, p, recordings) {
  var summary = getTrackSummary(t);
  var release = releaseRecord(t);
  return recordingLinkHTML(t) + '<section><h3>Idea &amp; prompt</h3>'
    + (p && p.idea ? '<div class="project-words">' + esc(p.idea) + '</div>' : '')
    + (t.prompt && (!p || p.idea !== t.prompt) ? '<div class="project-words">' + esc(t.prompt) + '</div>' : '')
    + (!(p && p.idea) && !t.prompt ? '<p>Add a prompt or notes in Edit details.</p>' : '')
    + (summary ? '<p>' + esc(summary) + '</p>' : '')
    + (p && !p.published ? projectButton('Edit idea', 'openProjectEditor("edit")') : '') + '</section>'
    + '<section><h3>' + esc(p ? p.title : 'Song project') + '</h3><p>'
    + (p ? (p.published ? 'Published · ' : '') + p.drafts.length + (p.drafts.length === 1 ? ' draft' : ' drafts') + ' · '
      + recordings.linked.length + (recordings.linked.length === 1 ? ' recording' : ' recordings')
      : 'Link a project to keep revisions, recordings and release checks together.')
    + '</p><div class="project-bar">' + songProjectAction(t, p)
    + (release.url ? releaseLinkButton('Open Spotify',release.url) : '') + '</div></section>'
    + songArtworkHTML(t) + songListeningHTML(t);
}

function songLyricsHTML(t, p) {
  var lyrics = getTrackLyrics(t);
  var matches = _coverDemoActive ? [] : songLabDrafts().filter(function(d) { return recordingMatchesLab(t,d); });
  return recordingLinkHTML(t) + '<section><h3>Recorded lyrics</h3>'
    + (lyrics ? '<div class="song-words">' + esc(unflattenLyrics(lyrics)) + '</div>' : '<p>No lyrics saved for this recording.</p>')
    + '<div class="project-bar">' + projectButton('Edit lyrics', 'openEditTrack(' + JSON.stringify(t.id) + ')')
    + (hasUsableLyricTimes(t) ? projectButton('Download synced lyrics','downloadLyricsFile(' + JSON.stringify(t.id) + ',false)') : '')
    + '</div></section><section>'
    + (p ? projectDraftHTML(p,t) + (!p.drafts.length ? '<p>No revisions saved in this project.</p>' : '')
      : '<h3>Draft history</h3><p>Start or link a project to save lyric revisions separately from this recording.</p>' + songProjectAction(t,p))
    + matches.map(function(d) {
      return '<details class="project-draft"><summary>' + (t.importLink ? 'Linked' : 'Matching') + ' Song Lab draft · ' + esc(d.title) + '</summary><p>'
        + esc(songLabAsked(d)) + '</p><div class="project-words">' + esc(d.lyrics) + '</div></details>';
    }).join('') + '</section>';
}

function songPlayButton(track, primary) {
  if (_coverDemoActive) return '';
  var playing = _isPlaying && _currentTrack && _currentTrack.id === track.id;
  return projectButton(playing ? 'Pause' : 'Play','playTrack(' + JSON.stringify(track.id) + ')',primary);
}

function songVersionsHTML(track, p, recordings) {
  var versions = recordings.versions, linked = recordings.linked;
  var main = versions.length > 1 && primaryVersion(versions);
  return '<section class="song-wide"><div class="project-bar"><h3>Recordings</h3>'
    + (p && !p.published ? projectButton('Link takes','openProjectEditor("takes")') : songProjectAction(track,p))
    + (!_coverDemoActive && main ? projectButton('Compare versions','openCompareTakes(' + JSON.stringify(track.id) + ')') : '')
    + (!_coverDemoActive && linked.length > 1 ? projectButton('Compare project takes','compareSongProject()') : '') + '</div>'
    + (main ? '<p>Main is the version shown in the Library. A project master has its own release checklist.</p>' : '')
    + recordings.all.map(function(t) {
      var id = JSON.stringify(t.id), member = linked.includes(t), sibling = main && versions.includes(t);
      var labels = [sibling && versionLabel(t,versions), t === main && 'Library main',
        member && (p.master === t.id ? 'Project master' : 'Project take'), t === track && 'Selected'];
      return '<div class="manage-row">' + buildCoverArt(t,'xs',false)
        + '<span><strong>' + esc(t.title || 'Untitled') + '</strong><small>' + esc(labels.filter(Boolean).join(' · '))
        + '</small><small>' + esc([fmtTime(t.duration || 0),t.fileName || t.source].filter(Boolean).join(' · ')) + '</small></span>'
        + (t === track ? '' : projectButton('Open','openSongWorkspace(' + id + ',"overview",' + JSON.stringify(member ? p.id : '') + ')'))
        + songPlayButton(t)
        + (sibling && t !== main ? projectButton('Make main','setMainVersion(' + id + ')') : '')
        + (member && !p.published && p.master !== t.id ? projectButton('Set master','chooseProjectMaster(' + id + ',' + JSON.stringify(p.id) + ')') : '')
        + '</div>';
    }).join('') + '</section>';
}

function songReleaseHTML(t, p) {
  var state = p && projectState(p, tracks);
  if (state && state.master) state.audit = projectAudit(p,state);
  var info = !_coverDemoActive && releasePageInfo(t);
  return '<section><h3>Selected recording</h3>'
    + (info ? releaseStatusHTML(info)
      + (info.day ? '<p>Release date · ' + esc(releaseDayLabel(info.day)) + '</p>' : '')
      + (info.plan.blocked ? '<p>Review blocking issues on the release page.</p>' : '')
      + '<div class="project-bar">' + projectButton('Release page','openReleasePage(' + JSON.stringify(t.id) + ')',true)
      + (info.plan.record.url ? releaseLinkButton('Open Spotify',info.plan.record.url) : '') + '</div>'
      : '<p>Release planning is available for recordings in your vault.</p>')
    + '</section><section>'
    + (p ? '<h3>' + esc(p.title) + '</h3>' + (state.master ? '<p>Project master · ' + esc(state.master.title)
      + (state.master !== t ? ' · Different recording' : '') + '</p>' : '')
      + projectReleaseHTML(p,state,'song-',t) + (!state.master ? projectButton('Review versions','showSongSection("versions")') : '')
      : '<h3>Project checklist</h3><p>Link this take to a project to select a master and sign off on its release.</p>' + songProjectAction(t,p))
    + '</section>' + songArtworkHTML(t) + songListeningHTML(t);
}

function renderSongWorkspace() {
  var root = document.getElementById('song-workspace');
  if (_routeState.mode !== 'app') { root.innerHTML = ''; return; }
  var t = getVaultTrack(_songWorkspace.id);
  var back = projectButton('← Back', 'closeSongWorkspace()');
  if (!t) { root.innerHTML = back + '<p>This recording is no longer available.</p>'; return; }
  var projects = projectList().filter(function(item) { return item.takes.includes(t.id); });
  var p = projects.find(function(item) { return item.id === _songWorkspace.projectId; }) || projects[0];
  _songWorkspace.projectId = p ? p.id : '';
  // Existing project editors validate against the active project.
  if (p && activeProject() !== p) selectProject(p.id);
  var recordings = workspaceRecordings(t,getVersionGroup(t),p,tracks);
  var palette = getCoverPalette(t), id = JSON.stringify(t.id), tab = _songWorkspace.tab;
  var panel = tab === 'lyrics' ? songLyricsHTML(t,p) : tab === 'versions' ? songVersionsHTML(t,p,recordings)
    : tab === 'release' ? songReleaseHTML(t,p) : songOverviewHTML(t,p,recordings);
  var key = JSON.stringify([t.id,_songWorkspace.projectId,tab]);
  var opened = root.dataset.view === key ? Array.from(root.querySelectorAll('details[open]')).map(function(d) {
    return d.querySelector('summary').textContent;
  }) : [];
  root.dataset.view = key;
  root.innerHTML = '<div class="project-bar">' + back
    + (projects.length > 1 ? '<select class="form-input" aria-label="Linked project" onchange="_songWorkspace.projectId=this.value;showSongSection(_songWorkspace.tab)">'
      + projects.map(function(item) { return '<option value="' + attr(item.id) + '"' + (item === p ? ' selected' : '') + '>' + esc(item.title) + '</option>'; }).join('') + '</select>' : '')
    + '</div><div class="resume-strip" style="--hero-a:' + palette.a + ';--hero-b:' + palette.b + '">'
    + buildCoverArt(t,'md',true) + '<div class="resume-copy"><div class="resume-kicker">Song workspace</div>'
    + '<h1 class="resume-title" id="song-title" tabindex="-1">' + esc(t.title || 'Untitled') + '</h1>'
    + '<div class="resume-meta">' + esc([t.genre,t.mood,t.source,fmtTime(t.duration || 0)].filter(Boolean).join(' · ')) + '</div>' + personalRatingHTML(t) + '</div>'
    + '<div class="resume-actions">' + (_coverDemoActive ? demoCoverButton(t) : songPlayButton(t,true))
    + projectButton('Edit details','openEditTrack(' + id + ')')
    + (_coverDemoActive ? '' : (recordings.linked.length > 1 ? projectButton('Compare','compareSongProject()')
      : recordings.versions.length > 1 ? projectButton('Compare','openCompareTakes(' + id + ')') : '')
      + projectButton(t.shared ? 'Share link' : 'Share publicly','shareTrack(' + id + ')'))
    + '</div></div><div class="section-switch" role="group" aria-label="Song sections">'
    + SONG_SECTIONS.map(function(name) {
      return '<button type="button" aria-pressed="' + (tab === name.toLowerCase()) + '" onclick="showSongSection('
        + jsq(name.toLowerCase()) + ')">' + name + '</button>';
    }).join('') + '</div><div class="song-panels">' + panel + '</div>';
  if (opened.length) root.querySelectorAll('details').forEach(function(d) {
    if (opened.includes(d.querySelector('summary').textContent)) d.open = true;
  });
}
