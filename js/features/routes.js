// Which page is showing: the private app views, or a public track, playlist
// or artist page, and the history entries that move between them.

var _activeView = 'library';
var _routeState = { mode:'app', id:'', prefix:'', path:'/' };
var _publicRoutePayload = null;
var _publicRouteLoading = false;
// 'mode:id' of the last share route whose lookup came back empty or failed.
// A finished lookup re-renders, and rendering is what starts a lookup, so
// without this a missing share was fetched again on every render that the
// previous fetch caused -- an endless run of Firestore reads, with the page
// stuck on its loading skeleton instead of saying "not found".
var _publicRouteMissed = '';

function getPublicPlaylistList() {
  if (!_publicRoutePayload) return [];
  if (_publicRoutePayload.kind === 'track' && Array.isArray(_publicRoutePayload.playlists)) return _publicRoutePayload.playlists;
  if (_publicRoutePayload.kind === 'playlist') return [_publicRoutePayload];
  return [];
}

function getPublicTrackPool() {
  if (!_publicRoutePayload) return [];
  var pool = [];
  var seen = {};
  function add(track) {
    if (!track || !track.id || seen[track.id]) return;
    seen[track.id] = 1;
    pool.push(track);
  }
  if (_publicRoutePayload.kind === 'artist') return _publicRoutePayload.tracks || [];
  if (_publicRoutePayload.kind === 'track') add(_publicRoutePayload);
  (_publicRoutePayload.related || []).forEach(add);
  getPublicPlaylistList().forEach(function(pl) {
    (pl.tracks || []).forEach(add);
  });
  if (_publicRoutePayload.kind === 'playlist') {
    (_publicRoutePayload.tracks || []).forEach(add);
  }
  return pool;
}

// The icon and manifest links in index.html are relative, and the browser
// resolves them when it fetches them -- for the favicon, after boot has
// already rewritten the address bar to /track/:id, so share pages asked for
// /track/assets/icons/... and got a 404. Boot runs at the app's own URL, so
// fixing each href to what it resolves to now keeps it on the app base,
// through the redirect below and every later push to a share route.
function pinHeadLinks() {
  document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]').forEach(function(link) {
    link.setAttribute('href', link.href);
  });
}

function applyRedirectedShareRoute() {
  var params = new URLSearchParams(window.location.search);
  var redirected = params.get('sv-route');
  if (!redirected) return;
  var base = getRoutePrefixFromPath(window.location.pathname);
  var target = (base || '') + normalizeRoutePath(redirected);
  history.replaceState({}, '', target + (window.location.hash || ''));
}

function parseRouteState(path) {
  var normalized = normalizeRoutePath(path || window.location.pathname);
  var parts = normalized.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  var routeIndex = parts.findIndex(function(part) { return part === 'track' || part === 'playlist' || part === 'artist'; });
  var mode = parts[routeIndex];
  if (routeIndex !== -1 && parts[routeIndex + 1]) {
    return {
      mode: mode,
      id: decodeURIComponent(parts[routeIndex + 1]),
      prefix: routeIndex ? '/' + parts.slice(0, routeIndex).join('/') : '',
      path: '/' + parts.slice(routeIndex).join('/')
    };
  }
  return {
    mode: 'app',
    id: '',
    prefix: parts.length ? '/' + parts.join('/') : '',
    path: '/'
  };
}

function getAppBasePath() {
  if (_routeState && typeof _routeState.prefix === 'string') return _routeState.prefix;
  return getRoutePrefixFromPath(window.location.pathname);
}

// Share links go through the AI worker's public /s/ routes
// (cloudflare-worker/share.js). Link-preview bots -- Facebook, WhatsApp,
// X -- get the title, cover and description there; people are sent straight
// on to the app. The app's own /track/:id URLs only exist as a 404 that
// redirects in script, which no preview bot runs. Local dev keeps local
// links. Links sent before this still work, just without a preview.
var SHARE_PREVIEW_ORIGIN = 'https://sonicvault-ai.bobbynacario.workers.dev';

function buildShareURL(kind, id) {
  var local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
  if (kind !== 'artist' && SHARE_PREVIEW_ORIGIN && !local) return SHARE_PREVIEW_ORIGIN + '/s/' + kind + '/' + encodeURIComponent(id);
  return window.location.origin + (getAppBasePath() || '') + '/' + kind + '/' + encodeURIComponent(id);
}

// Only pages whose state changes are touched, so re-asserting the current
// page after a sync does not replay its entrance animation.
function setActivePage(pageId) {
  document.querySelectorAll('.page').forEach(function(page) {
    page.classList.toggle('active', page.id === pageId);
  });
}

// Above the app-shell breakpoint, #app-main is its own scroll container and
// window.scrollTo no longer touches the visible content. Below it, the
// document itself scrolls and #app-main is inert. Scrolling both costs
// nothing -- whichever one isn't the active container is just a no-op.
function scrollContentToTop(smooth) {
  var behavior = smooth ? 'smooth' : 'auto';
  var main = document.getElementById('app-main');
  if (main) main.scrollTo({ top:0, behavior:behavior });
  window.scrollTo({ top:0, behavior:behavior });
}

// Secondary sections share the main tab and keep both forms in the DOM.
// Changing sections must not reset an import, an artist edit or a song draft.
var _viewParents = { search:'library', manage:'library', projects:'create', publishing:'insights', backup:'settings' };

function syncNavState(view, isPublic) {
  document.body.classList.toggle('public-route', !!isPublic);
  if (typeof renderSyncStatus === 'function') renderSyncStatus();
  document.querySelectorAll('.group-tab').forEach(function(tab) { tab.classList.remove('active'); });
  document.querySelectorAll('.mobile-tab').forEach(function(tab) { tab.classList.remove('active'); });
  document.querySelectorAll('.vault-tools button').forEach(function(button) {
    var active = !isPublic && (button.id === 'quick-search' ? view === 'search' : view === 'settings' || view === 'backup');
    button.classList.toggle('active',active);
    if (active) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  });
  if (isPublic) return;
  if (view === 'release') view = _releasePage.from || 'insights';
  if (view === 'workspace') view = _songWorkspace.from;
  view = _viewParents[view] || view;
  var navTab = document.getElementById('gtab-' + view);
  if (navTab) navTab.classList.add('active');
  var mobileTab = document.getElementById('mob-' + view);
  if (mobileTab) mobileTab.classList.add('active');
}

function updatePageChrome(title, tintTrack) {
  document.title = title || 'SonicVault - Private AI Music Vault';
  var themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute('content', tintTrack ? getCoverPalette(tintTrack).a : '#090b12');
  }
  if (tintTrack) applyTrackTint(tintTrack);
}

var _searchOrigin = 'library';
var _manageOrigin = 'library';

function openLibrarySearch() {
  if (_routeState.mode !== 'app') return;
  if (_activeView !== 'search') _searchOrigin = _activeView === 'manage' ? 'library' : _activeView;
  switchView('search',true);
  scrollContentToTop(false);
  var input = document.getElementById('search-input');
  input.focus({preventScroll:true});
  input.select();
}

function closeLibrarySearch() {
  switchView(_searchOrigin);
  document.getElementById('quick-search').focus({preventScroll:true});
}

function openLibraryManage() {
  _manageOrigin = _activeView === 'search' ? 'search' : 'library';
  switchView('manage');
}

function closeLibraryManage() {
  switchView(_manageOrigin,true);
  document.getElementById('browse-panel').scrollIntoView({block:'start'});
  document.getElementById('library-manage').focus({preventScroll:true});
}

function switchView(view) {
  var skipRoute = arguments[1];
  var entering = view !== _activeView;
  _activeView = view;
  if (!skipRoute && _routeState.mode !== 'app') {
    navigateToApp(view);
    return;
  }
  var page = view === 'manage' ? view : _viewParents[view] || view;
  setActivePage('page-' + page);
  document.querySelectorAll('#page-' + page + ' [data-section]').forEach(function(tab) {
    var section = tab.dataset.section;
    tab.setAttribute('aria-pressed',String(view === section));
    document.getElementById('section-' + section).hidden = view !== section;
  });
  syncNavState(view, false);
  if (page === 'library') {
    var searching = view === 'search';
    document.getElementById('page-library').classList.toggle('searching',searching);
    document.getElementById('library-heading').textContent = searching ? 'Search' : 'Library';
    document.getElementById('search-done').hidden = !searching;
    if (searching) renderTrackList();
    else renderTracks();
  }
  if (view === 'manage') renderLibraryManage();
  if (view === 'playlists') renderPlaylists();
  if (view === 'create') renderCreate();
  if (view === 'projects') renderProjects();
  if (view === 'upload') renderPendingPreview();
  if (view === 'settings') updateAIConfigStatus();
  if (view === 'backup') renderBackupPanel();
  if (view === 'insights') renderInsights();
  if (view === 'publishing') renderPublishingPage(entering);
  if (view === 'release') renderReleasePage();
  if (view === 'workspace') renderSongWorkspace();
  updatePageChrome(null, _currentTrack || null);
  if (!skipRoute) scrollContentToTop(true);
}

function navigateToApp(view, replace) {
  _activeView = view || 'library';
  var method = replace ? 'replaceState' : 'pushState';
  history[method]({}, '', (getAppBasePath() || '') + '/');
  _routeState = parseRouteState(window.location.pathname);
  _publicRoutePayload = null;
  window._publicShareData = null;
  // Only the owner's vault can sync; anyone else meets the sign-in page,
  // and starting it for them only collected permission errors.
  if (window.fbStartPrivateSync && window.fbOwnerUser) window.fbStartPrivateSync();
  renderRouteAwareView(true);
}

function openSharedRoute(kind, id, replace) {
  if (!id) return;
  var method = replace ? 'replaceState' : 'pushState';
  history[method]({}, '', (getAppBasePath() || '') + '/' + kind + '/' + encodeURIComponent(id));
  _routeState = parseRouteState(window.location.pathname);
  _publicRoutePayload = null;
  window._publicShareData = null;
  // Following a link is a fresh question, even for a share that was missing.
  _publicRouteMissed = '';
  renderRouteAwareView();
}

function ensurePublicRouteData() {
  if (_routeState.mode === 'app') return;
  if (window._publicShareData && (!_publicRoutePayload || window._publicShareData.id === _routeState.id)) {
    _publicRoutePayload = window._publicShareData;
  }
  if (_publicRoutePayload && _publicRoutePayload.id === _routeState.id && _publicRoutePayload.kind === _routeState.mode) return;
  var routeKey = _routeState.mode + ':' + _routeState.id;
  if (_publicRouteLoading || _publicRouteMissed === routeKey || !window.fbLoadPublicRoute) return;
  _publicRouteLoading = true;
  window.fbLoadPublicRoute(_routeState.mode, _routeState.id).then(function(payload) {
    _publicRouteLoading = false;
    _publicRoutePayload = payload;
    window._publicShareData = payload;
    if (!payload) _publicRouteMissed = routeKey;
    renderRouteAwareView(true);
    scheduleSongCovers(0);
  }).catch(function(err) {
    _publicRouteLoading = false;
    _publicRoutePayload = null;
    window._publicShareData = null;
    _publicRouteMissed = routeKey;
    console.error('Public route load failed:', err);
    renderRouteAwareView(true);
  });
}

function renderRouteAwareView(skipScroll) {
  var publicPage = document.getElementById('public-page');
  _routeState = parseRouteState(window.location.pathname);
  if (_routeState.mode === 'artist') {
    ensurePublicRouteData();
    syncNavState(_activeView, true);
    setActivePage('page-public');
    renderPublicArtistPage(_publicRoutePayload && _publicRoutePayload.kind === 'artist' && _publicRoutePayload.id === _routeState.id ? _publicRoutePayload : null);
  } else if (_routeState.mode === 'track') {
    ensurePublicRouteData();
    syncNavState(_activeView, true);
    setActivePage('page-public');
    renderPublicTrackPage((_publicRoutePayload && _publicRoutePayload.kind === 'track' && _publicRoutePayload.id === _routeState.id) ? _publicRoutePayload : getTrackById(_routeState.id));
  } else if (_routeState.mode === 'playlist') {
    ensurePublicRouteData();
    syncNavState(_activeView, true);
    setActivePage('page-public');
    renderPublicPlaylistPage((_publicRoutePayload && _publicRoutePayload.kind === 'playlist' && _publicRoutePayload.id === _routeState.id) ? _publicRoutePayload : getPlaylistById(_routeState.id));
  } else {
    if (publicPage) publicPage.innerHTML = '';
    _publicRoutePayload = null;
    window._publicShareData = null;
    switchView(_activeView || 'library', true);
  }
  if (!skipScroll) scrollContentToTop(true);
  // Leaving a share link for the app itself meets the sign-in page.
  if (typeof refreshSignInGate === 'function') refreshSignInGate();
}
