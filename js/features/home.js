// The library home above the shelf: the resume strip and the rails, plus
// the track pickers they and the player draw from.

// Rails show each song once: Suno's two takes of a song would otherwise sit
// side by side in "Recently added" (dedupeVersions, js/features/versions.js).
function getMostPlayedTracks(limit) {
  return dedupeVersions(tracks.slice().sort(function(a, b) {
    return Number(b.plays || 0) - Number(a.plays || 0) || compareNewestFirst(a, b);
  })).slice(0, limit || 4);
}

function getLeastPlayedTracks(limit) {
  return dedupeVersions(tracks.slice().sort(function(a, b) {
    return Number(a.plays || 0) - Number(b.plays || 0) || compareNewestFirst(a, b);
  })).slice(0, limit || 4);
}

function getNewestTracks(limit) {
  return dedupeVersions(tracks.slice().sort(function(a, b) {
    return compareNewestFirst(a, b);
  })).slice(0, limit || 4);
}

function getContinueTrack() {
  if (_isPlaying && _currentTrack && getVaultTrack(_currentTrack.id)) return _currentTrack;
  var session = savedPlayback();
  if (session) return getVaultTrack(session.id);
  var savedId = appSettings && appSettings.lastPlayedTrackId;
  return savedId ? getTrackById(savedId) : null;
}

// rememberPlayback() has always kept the last 24 played ids; nothing read
// them until now. Ids of deleted tracks simply fall out, and the caller
// excludes whatever the resume strip is already showing so the rail does not
// repeat the row directly above it.
function getRecentlyPlayedTracks(limit, excludeId) {
  var history = (appSettings && Array.isArray(appSettings.playHistory)) ? appSettings.playHistory : [];
  var max = limit || 4;
  var out = [];
  for (var i = 0; i < history.length && out.length < max; i++) {
    if (excludeId && history[i] === excludeId) continue;
    var track = getTrackById(history[i]);
    if (track) out.push(track);
  }
  return out;
}

function getFeaturedTrack() {
  if (_currentTrack) return _currentTrack;
  var continueTrack = getContinueTrack();
  if (continueTrack) return continueTrack;
  return getMostPlayedTracks(1)[0] || getNewestTracks(1)[0] || null;
}

function getSimilarTracks(track, limit) {
  if (!track) return [];
  var baseTags = getTrackTags(track);
  var baseLyricsTags = deriveTextTags(getTrackLyrics(track), 8);
  var baseInstruments = getTrackAIInstruments(track);
  return tracks.filter(function(item) {
    return item.id !== track.id;
  }).map(function(item) {
    var score = 0;
    if (item.genre === track.genre) score += 4;
    if (item.mood === track.mood) score += 5;
    if (item.source === track.source) score += 2;
    if (item.aiGenre && track.aiGenre && item.aiGenre === track.aiGenre) score += 3;
    if (item.aiMood && track.aiMood && item.aiMood === track.aiMood) score += 3;
    if (item.aiTheme && track.aiTheme && item.aiTheme === track.aiTheme) score += 4;
    if (item.aiEra && track.aiEra && item.aiEra === track.aiEra) score += 2;
    if (item.aiVocalStyle && track.aiVocalStyle && item.aiVocalStyle === track.aiVocalStyle) score += 2;
    getTrackTags(item).forEach(function(tag) {
      if (baseTags.indexOf(tag) !== -1) score += 1;
    });
    deriveTextTags(getTrackLyrics(item), 8).forEach(function(tag) {
      if (baseLyricsTags.indexOf(tag) !== -1) score += 1;
    });
    getTrackAIInstruments(item).forEach(function(tag) {
      if (baseInstruments.indexOf(tag) !== -1) score += 1;
    });
    if (score > 0) return { track:item, score:score };
    return null;
  }).filter(Boolean).sort(function(a, b) {
    return b.score - a.score || trackTimestamp(b.track) - trackTimestamp(a.track);
  }).slice(0, limit || 4).map(function(item) { return item.track; });
}

// Render a rail once: the id list is derived a single time instead of being
// rebuilt inside the per-item map (which also re-sorted the whole library on
// every iteration when the list came from getNewestTracks/getMostPlayed).
// "On this day" and the mix for the time of day (js/data/moments.js),
// between the resume strip and the rails. Either may be missing.
function buildMomentCards() {
  if (_coverDemoActive) return '';
  var now = new Date();
  var cards = [];
  var day = onThisDay(tracks, now);
  if (day) {
    var songs = collapseVersions(day.tracks, tracks).list;
    var names = songs.slice(0, 3).map(function(track) { return track.title || 'Untitled'; }).join(', ')
      + (songs.length > 3 ? ' and ' + (songs.length - 3) + ' more' : '');
    cards.push(momentCard(day.label + ', you made', songs.length === 1 ? (songs[0].title || 'Untitled') : songs.length + ' songs',
      songs.length === 1 ? (getTrackSummary(songs[0]) || [songs[0].genre, songs[0].mood].filter(Boolean).join(' · ')) : names, songs, day.label));
  }
  var mix = timeOfDayMix(mixableTracks(), now, 12);
  if (mix) {
    var mixTracks = mix.ids.map(function(id) { return getTrackById(id); }).filter(Boolean);
    cards.push(momentCard('Right now', mix.name, mix.desc + ' ' + mixTracks.length + ' songs.', mixTracks, mix.name));
  }
  return cards.length ? '<div class="moment-grid">' + cards.join('') + '</div>' : '';
}

function momentCard(kicker, title, sub, list, queueLabel) {
  var ids = list.map(function(track) { return track.id; });
  return '<div class="moment-card">'
    + '<div class="moment-covers' + (list.length === 1 ? ' is-one' : '') + '" aria-hidden="true">'
    +   list.slice(0, list.length === 1 ? 1 : 4).map(function(track) { return buildCoverArt(track, 'xs', false); }).join('')
    + '</div>'
    + '<div class="moment-copy"><div class="moment-kicker">' + esc(kicker) + '</div>'
    +   '<div class="moment-title">' + esc(title) + '</div>'
    +   '<div class="moment-sub">' + esc(sub) + '</div></div>'
    + '<button class="sec-action primary has-icon moment-play" aria-label="' + attr('Play ' + title) + '" onclick="startPlayback(' + jsq(ids[0]) + ', ' + jsv(ids) + ', ' + jsq(queueLabel) + ')">' + icon('play') + '<span>Play</span></button>'
    + '</div>';
}

// The rails sit side by side. A phone shows one at a time, picked from the row
// of tabs above it, which wider screens hide.
var _homeShelf = '';

function shelvesHTML(shelves) {
  shelves = shelves.filter(function(shelf) { return shelf.list.length; });
  var chosen = shelves.some(function(shelf) { return shelf.name === _homeShelf; }) ? _homeShelf : shelves[0].name;
  return '<div class="shelves">'
    + '<div class="shelf-tabs" role="group" aria-label="Songs to show">' + shelves.map(function(shelf) {
      return '<button type="button" class="filter-chip' + (shelf.name === chosen ? ' active' : '') + '" data-shelf="' + attr(shelf.name) + '" aria-pressed="' + (shelf.name === chosen) + '" onclick="chooseShelf(this.dataset.shelf)">' + esc(shelf.name) + '</button>';
    }).join('') + '</div>'
    + '<div class="rail-grid">' + shelves.map(function(shelf) {
      return '<div class="rail-card' + (shelf.name === chosen ? ' is-chosen' : '') + '" data-shelf="' + attr(shelf.name) + '"><div class="rail-title">' + esc(shelf.name) + '</div>'
        + '<div class="mini-track-list">' + buildMiniRail(shelf.list, shelf.name) + '</div></div>';
    }).join('') + '</div>'
    + '</div>';
}

// The tabs scroll sideways, and drawing the page again puts them back at the
// start: bring the chosen one into sight.
function showChosenShelf() {
  if (!_homeShelf) return;
  var tabs = document.querySelector('.shelf-tabs');
  var chosen = tabs && tabs.querySelector('[aria-pressed="true"]');
  if (chosen) tabs.scrollLeft = chosen.offsetLeft - tabs.offsetLeft - (tabs.clientWidth - chosen.offsetWidth) / 2;
}

function chooseShelf(name) {
  _homeShelf = name;
  document.querySelectorAll('.shelves [data-shelf]').forEach(function(el) {
    var chosen = el.dataset.shelf === name;
    if (el.classList.contains('rail-card')) { el.classList.toggle('is-chosen', chosen); return; }
    el.classList.toggle('active', chosen);
    el.setAttribute('aria-pressed', String(chosen));
  });
}

function buildMiniRail(list, label, emptyHTML) {
  if (!list.length) return emptyHTML || '';
  var ids = list.map(function(item) { return item.id; });
  return list.map(function(track) { return buildMiniTrackCard(track, label, ids); }).join('');
}

function buildMiniTrackCard(track, queueLabel, queueIds) {
  return ''
    + '<div class="mini-track-card" role="button" tabindex="0"'
    +   ' aria-label="' + attr((_coverDemoActive ? 'Change cover for ' : 'Play ') + (track.title || 'track') + ' from ' + (queueLabel || 'Curated shelf')) + '"'
    +   (_coverDemoActive ? ' onclick="cycleTrackCover(' + jsq(track.id) + ')">' : ' onclick="startPlayback(' + jsq(track.id) + ', ' + jsv(queueIds || [track.id]) + ', ' + jsq(queueLabel || 'Curated shelf') + ')">')
    +   buildCoverArt(track, 'xs', false)
    +   '<div class="side-item-copy">'
    +     '<div class="mini-track-title">' + esc(track.title) + '</div>'
    +     '<div class="mini-track-sub">' + esc(track.genre || 'Other') + ' / ' + esc(track.mood || 'Mood') + '</div>'
    +   '</div>'
    +   (_currentTrack && _currentTrack.id === track.id
            // The whole card is the play control -- role="button" with its own
            // onclick -- so the pill was a non-interactive label repeating
            // that, and at four rails it cost the title more width than the
            // title had. It now appears only to mark the current track.
            ? '<div class="mini-track-play" aria-hidden="true">' + eqBars() + '</div>'
            : '')
    + '</div>';
}

// Shape-matched placeholder for the hero, so the first paint of a syncing
// vault reads as "loading" instead of "empty".
function buildLibrarySkeleton() {
  function block(cls) { return '<div class="skel ' + cls + '"></div>'; }
  return ''
    + '<div class="library-home-stack" aria-busy="true" aria-label="Loading your vault">'
    +   '<div class="hero-stage">'
    +     '<div class="hero-main"><div class="hero-grid">'
    +       '<div class="hero-copy">'
    +         block('skel-eyebrow') + block('skel-title') + block('skel-title short') + block('skel-line') + block('skel-line') + block('skel-line short')
    +         '<div class="hero-summary">'
    +           block('skel-tile') + block('skel-tile') + block('skel-tile') + block('skel-tile')
    +         '</div>'
    +       '</div>'
    +       '<div class="spotlight-card">' + block('skel-cover') + block('skel-line') + block('skel-line short') + '</div>'
    +     '</div></div>'
    +     '<div class="hero-side"><div class="side-card">' + block('skel-line') + block('skel-line short') + '</div><div class="side-card">' + block('skel-line') + block('skel-line') + block('skel-line short') + '</div></div>'
    +   '</div>'
    +   '<div class="rail-grid">'
    +     '<div class="rail-card">' + block('skel-line short') + block('skel-row') + block('skel-row') + block('skel-row') + '</div>'
    +     '<div class="rail-card">' + block('skel-line short') + block('skel-row') + block('skel-row') + block('skel-row') + '</div>'
    +     '<div class="rail-card">' + block('skel-line short') + block('skel-row') + block('skel-row') + block('skel-row') + '</div>'
    +   '</div>'
    + '</div>';
}

function renderLibraryHome() {
  var el = document.getElementById('library-home');
  if (!el) return;
  renderAskCard();

  if (!tracks.length && window.svBootPending) {
    el.innerHTML = buildLibrarySkeleton();
    return;
  }

  if (!tracks.length) {
    el.innerHTML = creatorHomeHTML() + '<div class="section-card"><div class="section-inner"><div class="empty-state"><strong>Start a song.</strong>Draft an idea in Projects or import a recording to get started.<div class="project-bar" style="justify-content:center">' + projectButton('Open Projects', 'switchView("projects")') + '</div><div class="modal-actions" style="justify-content:center;margin-top:1rem"><button class="sec-action primary" onclick="switchView(\'upload\')">Import first track</button><button class="sec-action" onclick="startCoverDemo()">Preview cover styles</button>' + (deletedTracks.length ? '<button class="sec-action" onclick="openBin()">Recycle bin</button>' : '') + '</div></div></div></div>';
    return;
  }

  var featuredTrack = getFeaturedTrack();
  var continueTrack = getContinueTrack() || featuredTrack;
  // The resume strip glows in its own track's colours, the same blooms the
  // cover is painted with.
  var heroPalette = getCoverPalette(continueTrack);
  var recentTracks = getNewestTracks(4);
  var hiddenGems = getLeastPlayedTracks(4);
  var mostPlayed = getMostPlayedTracks(4);
  var recentlyPlayed = getRecentlyPlayedTracks(4, getContinueTrack() ? continueTrack.id : '');
  var repeating = onRepeatTracks(4);

  el.innerHTML = ''
    + '<div class="library-home-stack">'
    +   (_coverDemoActive ? '<div class="demo-banner"><span><strong>Cover demo.</strong> Explore artwork and notes. No audio is included and changes are temporary.</span><button class="sec-action" onclick="exitCoverDemo()">Exit demo</button></div>' : '')
    +   '<div class="resume-strip" style="--hero-a:' + heroPalette.a + ';--hero-b:' + heroPalette.b + '">'
    +     buildCoverArt(continueTrack, 'md', true)
    +     '<div class="resume-copy">'
    +       '<div class="resume-kicker">' + (getContinueTrack() ? 'Continue listening' : 'Featured') + '</div>'
    +       '<div class="resume-title">' + esc(continueTrack.title) + '</div>'
    +       '<div class="resume-meta">' + esc(continueTrack.genre || 'Other') + ' &middot; ' + esc(continueTrack.mood || 'Mood') + ' &middot; ' + fmtTime(continueTrack.duration || 0) + '</div>'
    +     '</div>'
    +     '<div class="resume-actions">'
    +       (_coverDemoActive ? demoCoverButton(continueTrack) : resumeActions(continueTrack))
    +       projectButton('Workspace', 'openSongWorkspace(' + JSON.stringify(continueTrack.id) + ')')
    +       '<button class="sec-action resume-import" onclick="switchView(\'upload\')">Import</button>'
    +     '</div>'
    +   '</div>'
    +   creatorHomeHTML()
    +   (!_coverDemoActive ? '<div id="discovery">' + discoveryHTML() + '</div>' : '')
    +   buildMomentCards()
    +   shelvesHTML([
          // Played at least twice this week (js/features/listening.js).
          { name:'On repeat', list:repeating },
          { name:'Recently added', list:recentTracks },
          { name:'Recently played', list:recentlyPlayed },
          { name:'Most played', list:mostPlayed },
          { name:'Rarely played', list:hiddenGems }
        ])
    + '</div>';
  showChosenShelf();
}

function creatorWorkRow(item) {
  var t = item.track, p = item.project;
  var target = t ? 'openSongWorkspace(' + JSON.stringify(t.id) + ',' + JSON.stringify(item.tab) + ',' + JSON.stringify(p ? p.id : '') + ')'
    : 'showSongProject(' + JSON.stringify(p.id) + ')';
  return '<button type="button" class="creator-row" onclick="' + attr(target) + '">'
    + (t ? buildCoverArt(t,'xs',false) : '<span class="creator-initial" aria-hidden="true">✎</span>')
    + '<span><strong>' + esc((p || t).title || 'Untitled') + '</strong><small>' + esc(item.hint) + '</small></span>'
    + '<span aria-hidden="true">→</span></button>';
}

function creatorHomeHTML() {
  if (_routeState.mode !== 'app') return '';
  var audience = publishingAllowed() && tracks.some(function(t) { return t.shared; });
  var work = creatorWork(tracks,projectList(),audience && _shareListens.data,localDayKey(new Date()));
  var names = { projects:'In progress', releases:'Upcoming releases', imports:'Recent imports', audience:'Listener interest' };
  if (_coverDemoActive) {
    names.imports = 'Explore a workspace';
    work.imports = work.imports.slice(0,3);
    work.imports.forEach(function(item) { item.hint = 'Review artwork and notes'; });
  }
  var groups = Object.keys(names).map(function(key) {
    var items = work[key].slice(0,5);
    if (!items.length) return '';
    var expanded = document.getElementById('creator-' + key);
    return '<div class="creator-group"><h3>' + names[key] + '</h3>' + creatorWorkRow(items[0])
      + (items.length > 1 ? '<details id="creator-' + key + '"' + (expanded && expanded.open ? ' open' : '') + '><summary>' + (items.length - 1) + ' more</summary>'
        + items.slice(1).map(creatorWorkRow).join('') + '</details>' : '') + '</div>';
  }).join('');
  var refresh = audience ? songAudienceButton() : '';
  if (!groups && !refresh) return '';
  var empty = _shareListens.data ? 'No public plays or hearts recorded this week.' : 'Check your shared songs for listener activity this week.';
  return '<section class="creator-home"><div class="section-head"><h2 class="section-title">Continue working</h2>'
    + '<div class="project-bar">' + refresh + projectButton('Projects','switchView("projects")') + '</div></div>'
    + (groups ? '<div class="creator-grid">' + groups + '</div>' : '<p class="section-sub">' + empty + '</p>')
    + '</section>';
}
