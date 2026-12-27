// The inventory comes from the public collections on demand. A local
// shared flag alone cannot establish that a URL still works.
var _publishing = null;

function publishingAllowed() {
  return window.fbOwnerUser && !_coverDemoActive && _routeState.mode === 'app';
}

function renderPublishingPage(entering) {
  var stats = document.getElementById('publishing-stats');
  var allowed = publishingAllowed() && !!window.fbListShares;
  document.getElementById('publishing-toggle').hidden = !allowed;
  document.getElementById('publishing-note').textContent = allowed
    ? 'Artist pages, public links and audience activity'
    : 'Sign in as the vault owner to manage artist pages, public links and audience activity.';
  if (!allowed) { resetPublishing(); return; }
  stats.innerHTML = foldHTML('shares','Your share links','<div id="share-listens"></div>');
  // A sync redraw must never close an editor or refetch the inventory.
  if (entering && !_publishing) togglePublishing();
  renderShareListens();
}

function resetPublishing(keepStats) {
  _publishing = null;
  var stats = document.getElementById('publishing-stats');
  if (stats && !keepStats) stats.innerHTML = '';
  document.getElementById('publishing-toggle').textContent = 'Manage publishing';
  var panel = document.getElementById('publishing-panel');
  panel.hidden = true;
  document.getElementById('publishing-toggle').setAttribute('aria-expanded','false');
  ['publishing-links','publishing-audience','artist-editor'].forEach(function(id) {
    document.getElementById(id).innerHTML = '';
  });
  document.getElementById('artist-editor').hidden = true;
}

async function togglePublishing() {
  if (_publishing) {
    if (_publishing.ready && _publishing.busy) return;
    if (!document.getElementById('artist-editor').hidden && !confirm('Discard the artist page edits?')) return;
    resetPublishing(publishingAllowed());
    return;
  }
  if (!publishingAllowed() || !window.fbListShares) { showToast('Sign in to manage live public links'); return; }
  var panel = document.getElementById('publishing-panel');
  panel.hidden = false;
  document.getElementById('publishing-toggle').textContent = 'Hide controls';
  document.getElementById('publishing-toggle').setAttribute('aria-expanded','true');
  _publishing = { rows:[], filter:'', query:'', artist:'', week:true, sort:'plays' };
  loadShareListens();
  await refreshPublishing();
}

async function refreshPublishing() {
  var state = _publishing;
  if (!state || state.busy || !publishingAllowed()) return;
  state.busy = true;
  var root = document.getElementById('publishing-links');
  root.innerHTML = '<p role="status">Checking public links…</p>';
  state.ready = false;
  renderPublishingAudience();
  try {
    var rows = await window.fbListShares();
    if (state !== _publishing || !publishingAllowed()) return;
    state.rows = rows;
    state.ready = true;
    renderPublishingLinks();
    renderPublishingAudience();
  } catch (err) {
    if (state === _publishing) root.innerHTML = '<p role="alert">Could not check live links. Check your connection and sign-in.</p><button class="sec-action" onclick="refreshPublishing()">Try again</button>';
  } finally { state.busy = false; }
}

function renderPublishingLinks() {
  var state = _publishing;
  var root = document.getElementById('publishing-links');
  var editing = !document.getElementById('artist-editor').hidden;
  root.hidden = editing;
  if (editing) return;
  var hasLinks = state.rows.some(function(r) { return r.kind !== 'artist'; });
  root.innerHTML = '<div class="pub-tools"><strong>Public links (' + state.rows.length + ')</strong>'
    + '<button class="sec-action" onclick="refreshPublishing()">Refresh links</button>'
    + '<button class="sec-action primary" onclick="editArtist()"' + (hasLinks ? '' : ' disabled') + '>New artist page</button></div>'
    + (hasLinks ? '' : '<p class="section-sub">Share a song or playlist from your vault first, then feature it on an artist page.</p>')
    + '<div class="pub-tools"><input id="pub-query" type="search" class="form-input" aria-label="Search public links" placeholder="Search public links" value="' + attr(state.query) + '" oninput="_publishing.query=this.value;renderLinkRows()">'
    + '<select id="pub-kind" class="form-input" aria-label="Link type" onchange="_publishing.filter=this.value;renderLinkRows()"><option value="">All links</option><option value="artist">Artist pages</option><option value="track">Songs</option><option value="playlist">Playlists</option></select></div>'
    + '<div id="pub-rows" class="pub-scroll"></div>';
  document.getElementById('pub-kind').value = state.filter;
  renderLinkRows();
}

function renderLinkRows() {
  var state = _publishing;
  document.getElementById('pub-rows').innerHTML = state.rows.map(function(r,i) {
    if ((state.filter && r.kind !== state.filter) || !(r.title + ' ' + r.id).toLowerCase().includes(state.query.trim().toLowerCase())) return '';
    return '<div class="pub-row"><div><strong>' + esc(r.title) + '</strong><div class="section-sub">' + esc(r.kind + ' / ' + r.id) + '</div></div>'
      + '<div class="pub-tools"><a class="sec-action" target="_blank" rel="noopener" href="' + attr(buildShareURL(r.kind,r.id)) + '">Open</a>'
      + '<button class="sec-action" onclick="sharePublishingLink(' + i + ')">Share</button>'
      + (r.kind === 'artist' ? '<button class="sec-action" onclick="editArtist(' + i + ')">Edit</button>' : '')
      + '<button class="sec-action" onclick="revokePublishingLink(' + i + ')">Revoke</button></div></div>';
  }).join('') || '<p class="section-sub">No matching links.</p>';
}

function sharePublishingLink(i) {
  var row = _publishing.rows[i];
  openShareLinkModal('Share “' + row.title + '”', 'Anyone with this link can open the public page.', buildShareURL(row.kind,row.id));
  if (row.kind === 'track') renderShareNotify(row.id);
}

async function revokePublishingLink(i) {
  var state = _publishing;
  if (!state || state.busy || !publishingAllowed()) return;
  var row = state.rows[i];
  var note = row.kind === 'artist' ? 'Individual song and playlist links stay live.' : 'Other shared pages may still contain copies. This item will disappear from artist pages on reload.';
  if (!confirm('Revoke the public link for “' + row.title + '”? ' + note)) return;
  state.busy = true;
  try {
    if (!await revokeShare(row.kind,row.id) || state !== _publishing || !publishingAllowed()) return;
    // A live link can outlast its vault item. Always remove the confirmed
    // link from the inventory, even when there is no private flag to clear.
    state.rows.splice(i,1);
    if (row.kind === 'track') {
      var track = getVaultTrack(row.id);
      if (track) { track.shared = false; persistTracks(); renderTracks(); }
    } else if (row.kind === 'playlist') {
      var playlist = playlists.find(function(p) { return p.id === row.id; });
      if (playlist) { playlist.shared = false; persistPlaylists(); renderPlaylists(); }
    }
    renderPublishingLinks();
    renderPublishingAudience();
    renderShareListens();
    showToast('Public link revoked');
  } finally { state.busy = false; }
}

function editArtist(i) {
  var state = _publishing;
  if (state.busy || !publishingAllowed()) return;
  var profile = state.rows[i] && state.rows[i].profile;
  state.editing = profile || null;
  var editor = document.getElementById('artist-editor');
  if (!profile) profile = { id:'', name:'', bio:'', songs:[], mixes:[] };
  var songs = state.rows.filter(function(r) { return r.kind === 'track'; });
  function choices(kind,key,title) {
    var rows = state.rows.filter(function(r) { return r.kind === kind; });
    if (!rows.length) return '';
    return '<fieldset><legend>' + title + '</legend><div class="pub-scroll">' + rows.map(function(r) {
      return '<label class="pub-choice"><input type="checkbox" name="' + key + '" value="' + attr(r.id) + '"' + (profile[key].includes(r.id) ? ' checked' : '') + '>' + esc(r.title) + '</label>';
    }).join('') + '</div></fieldset>';
  }
  editor.hidden = false;
  document.getElementById('publishing-links').hidden = true;
  editor.innerHTML = '<form id="artist-form" onsubmit="event.preventDefault();saveArtistPage(this)">'
    + '<strong>' + (profile.id ? 'Edit artist page' : 'New artist page') + '</strong>'
    + '<p class="section-sub">Anyone with the page address can see this profile and open every selected link. Only currently public items are listed.</p>'
    + '<label>Artist name<input class="form-input" name="artist" required maxlength="80" value="' + attr(profile.name) + '"></label>'
    + '<label>Page address · /artist/<input class="form-input" required name="slug" maxlength="48" pattern="[a-z0-9][a-z0-9\\-]*" title="Use lowercase letters, numbers and hyphens. Start with a letter or number." placeholder="my-band" value="' + attr(profile.id) + '"' + (profile.id ? ' readonly' : '') + '></label>'
    + '<label>Bio<textarea class="form-input" name="bio" rows="3" maxlength="600">' + esc(profile.bio) + '</textarea></label>'
    + choices('track','songs','Songs · up to 12') + choices('playlist','mixes','Playlists · up to 6')
    + '<label>Featured song<select class="form-input" name="featured"><option value="">None</option>' + songs.map(function(r) {
      return '<option value="' + attr(r.id) + '"' + (r.id === profile.featured ? ' selected' : '') + '>' + esc(r.title) + '</option>';
    }).join('') + '</select></label><div role="alert"></div>'
    + '<div class="pub-tools"><button class="sec-action primary" type="submit">Publish page</button><button class="sec-action" type="button" onclick="closeArtistEditor()">Cancel</button></div></form>';
  editor.querySelector('input').focus();
}

function closeArtistEditor() {
  if (_publishing.busy) return;
  document.getElementById('artist-editor').hidden = true;
  document.getElementById('artist-editor').innerHTML = '';
  _publishing.editing = null;
  renderPublishingLinks();
}

async function saveArtistPage(form) {
  var state = _publishing;
  if (!state || state.busy || !publishingAllowed()) return;
  var data = new FormData(form);
  var profile;
  var alert = form.querySelector('[role=alert]');
  try {
    profile = artistProfile({ id:data.get('slug'), name:data.get('artist'), bio:data.get('bio'),
      songs:data.getAll('songs'), mixes:data.getAll('mixes'), featured:data.get('featured') },state.rows);
  } catch (e) { alert.textContent = e.message; return; }
  state.busy = true;
  alert.textContent = 'Publishing…';
  try {
    profile.updated = await window.fbSaveArtist(profile,state.editing && state.editing.updated);
  } catch (e) {
    alert.textContent = 'Could not publish. ' + e.message;
    return;
  } finally { state.busy = false; }
  if (_publishing !== state || !publishingAllowed()) return;
  state.rows = state.rows.filter(function(r) { return r.kind !== 'artist' || r.id !== profile.id; });
  state.rows.unshift({ kind:'artist', id:profile.id, title:profile.name, updated:profile.updated, profile:profile });
  state.query = state.filter = '';
  closeArtistEditor();
  renderPublishingAudience();
  sharePublishingLink(0);
}

function renderPublishingAudience() {
  var state = _publishing;
  if (!state) return;
  var root = document.getElementById('publishing-audience');
  root.innerHTML = '';
  if (!state.ready || !publishingAllowed()) return;
  var data = _shareListens;
  var artists = state.rows.filter(function(r) { return r.kind === 'artist'; });
  var current = artists.find(function(r) { return r.id === state.artist; });
  if (!current) state.artist = '';
  var songs = state.rows.filter(function(r) {
    return r.kind === 'track' && (!current || current.profile.songs.includes(r.id));
  });
  var header = '<div class="pub-tools"><strong>Audience</strong><button class="sec-action" onclick="loadShareListens()"' + (data.loading ? ' disabled' : '') + '>Refresh counts</button></div>';
  if (!_aiConfig || !_aiConfig.endpoint || data.error || !data.data) {
    root.innerHTML = header + '<p role="status">' + esc(data.error || (data.loading ? 'Loading counts…' : 'Connect the AI worker to see audience activity.')) + '</p>';
    return;
  }
  var summary = audienceSummary(songs,data.data,state.week,state.sort);
  function metric(n,label) { return '<div><strong>' + esc(String(n)) + '</strong>' + label + '</div>'; }
  root.innerHTML = header
    + '<p class="section-sub">Anonymous activity across all links for these public songs. Choose an artist to see activity for the songs listed on their page. Plays count after 10 seconds. Hearts count reactions, including multiple moments per listener.</p>'
    + '<div class="pub-tools"><select class="form-input" aria-label="Song selection" onchange="_publishing.artist=this.value;renderPublishingAudience()"><option value="">All public songs</option>'
    + artists.map(function(r) { return '<option value="' + attr(r.id) + '"' + (r.id === state.artist ? ' selected' : '') + '>' + esc(r.title) + '</option>'; }).join('')
    + '</select><select class="form-input" aria-label="Time period" onchange="_publishing.week=this.value===&quot;week&quot;;renderPublishingAudience()"><option value="week">Last 7 days</option><option' + (!state.week ? ' selected' : '') + '>All time</option></select>'
    + '<select class="form-input" aria-label="Rank songs by" onchange="_publishing.sort=this.value;renderPublishingAudience()"><option value="plays">Most played</option><option value="hearts"' + (state.sort === 'hearts' ? ' selected' : '') + '>Most loved</option></select></div>'
    + '<div class="pub-stats">' + metric(summary.plays,'Plays') + metric(summary.hearts,'Hearts')
    + metric(summary.active + ' / ' + songs.length,'Active songs')
    + (_followers.count !== null ? metric(_followers.count,'Followers overall') : '') + '</div>'
    + '<div class="pub-scroll">' + (summary.rows.map(function(row,i) {
      return '<div class="pub-row"><strong>' + (i+1) + '. ' + esc(row.title) + '</strong><span>' + row.plays + ' plays · ' + row.hearts + ' ♥</span></div>';
    }).join('') || '<p class="section-sub">No individually shared songs in this selection.</p>') + '</div>';
}

function playArtistSong(index) {
  var artist = _publicRoutePayload;
  if (_routeState.mode !== 'artist' || !artist || artist.kind !== 'artist' || !artist.tracks[index]) return;
  startPlayback(artist.tracks[index].id, artist.tracks.map(function(t) { return t.id; }),artist.name);
}

function renderPublicArtistPage(artist) {
  var root = document.getElementById('public-page');
  if (!artist) {
    var loading = _publicRouteLoading || !window.fbLoadPublicRoute;
    root.innerHTML = '<div class="public-shell"><div class="empty-state public-missing"><strong>'
      + (loading ? 'Loading artist…' : 'Artist page unavailable') + '</strong>'
      + (loading ? '' : 'Check your connection or ask the artist for a current link. <button class="sec-action" onclick="openSharedRoute(&quot;artist&quot;,_routeState.id,true)">Try again</button>') + '</div></div>';
    updatePageChrome('Artist | SonicVault',null);
    return;
  }
  var songs = artist.tracks;
  var first = songs[0];
  var current = songs.findIndex(function(t) { return _currentTrack && t.id === _currentTrack.id; });
  var palette = first ? getCoverPalette(first) : {a:'#985038',b:'#372453'};
  root.innerHTML = '<div class="public-shell artist-page"><section class="public-hero" style="--hero-a:' + palette.a + ';--hero-b:' + palette.b + '">'
    + '<div class="public-cover">' + (first ? buildCoverArt(first,'md',false) : '<div class="artist-initial">' + esc(Array.from(artist.name)[0]) + '</div>') + '</div>'
    + '<div class="public-info"><div class="public-eyebrow">Artist · SonicVault</div><h1 class="public-title">' + esc(artist.name) + '</h1>'
    + (artist.bio ? '<p class="public-sub">' + esc(artist.bio) + '</p>' : '')
    + (first && first.id === artist.featured ? '<div class="public-facts">Featured · ' + esc(first.title) + '</div>' : '')
    + '<div class="public-actions">' + (first ? publicPlayButton(current < 0 ? 'Play songs' : _isPlaying ? 'Pause' : 'Resume', current < 0 ? 'playArtistSong(0)' : 'togglePlayback()') : '')
    + (current >= 0 ? lovedButtonHTML(songs[current].id) : '') + followButtonHTML()
    + '<button class="sec-action" onclick="shareArtistPage()">Share page</button>' + publicOwnerAction('publishing') + '</div></div></section>'
    + (songs.length ? '<section class="public-section"><h2 class="public-section-title">Songs</h2><div class="public-track-list">' + songs.map(function(t,i) {
      return '<div class="pub-row"><button class="artist-song" onclick="playArtistSong(' + i + ')">' + buildCoverArt(t,'xs',false)
        + '<span>' + (i === current && _isPlaying ? 'Pause' : 'Play') + ' · ' + esc(t.title) + '</span></button>'
        + '<button class="sec-action" onclick="openSharedRoute(&quot;track&quot;,_publicRoutePayload.tracks[' + i + '].id)">Song page</button></div>';
    }).join('') + '</div></section>' : '')
    + (artist.playlists.length ? '<section class="public-section"><h2 class="public-section-title">Playlists</h2>' + artist.playlists.map(function(p,i) {
      return '<div class="pub-row"><strong>' + esc(p.name) + '</strong><button class="sec-action" onclick="openSharedRoute(&quot;playlist&quot;,_publicRoutePayload.playlists[' + i + '].id)">Open playlist</button></div>';
    }).join('') + '</section>' : '')
    + (!songs.length && !artist.playlists.length ? '<p class="empty-state">No releases available right now.</p>' : '') + '</div>';
  updatePageChrome(artist.name + ' | SonicVault',first);
}

function shareArtistPage() {
  var artist = _publicRoutePayload;
  openShareLinkModal('Share “' + artist.name + '”','Anyone with the link can open this artist page.',buildShareURL('artist',artist.id));
}
