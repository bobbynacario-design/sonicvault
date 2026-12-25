// Release covers, from the Ready for Spotify card (js/data/release-cover.js):
// a 3000 x 3000 JPEG, the size distributors ask for. Claude reads the lyrics
// and About me and gives four different ideas for the picture
// (/cover-scene); the AI worker's /release-cover paints them, together or
// one at a time (FLUX.2 [klein], 1536 x 1536). This scales the chosen one up
// and sets the title and artist on it, so they are spelt exactly as the
// release. Before there is a picture, the song's own colours stand in, so
// the words can be laid out first. A picture of the songwriter's own -- one
// made in Suno, a photo -- can take a painted one's place.
//
// A song's pictures are kept on this device (Cache Storage sv-covers-v1,
// which sw.js keeps) with what made them (localStorage sv_release_covers),
// the last dozen, so none is lost by trying another and reopening shows
// them without paying twice. "Use as song cover" copies the finished canvas
// into the artwork store for the library and player; later draft edits
// leave that choice intact.

var RELEASE_COVER_PX = 3000;
var RELEASE_COVER_CACHE = 'sv-covers-v1';
var RELEASE_COVER_META_KEY = 'sv_release_covers';
var RELEASE_COVER_FONTS = 'https://fonts.googleapis.com/css2?family=Anton&family=Caveat:wght@500;700&family=Fraunces:opsz,wght@36,500;36,700&display=swap';
var _releaseCover = newReleaseCoverState('');
var RELEASE_COVER_MAX_FILE = 25 * 1024 * 1024;
var _releaseCoverDrawTimer = null;
var _releaseCoverFonts = null;

// What the open dialog holds: the picture on the canvas and its crop, the
// ideas and which is picked, the pictures kept, and an object URL for each.
function newReleaseCoverState(id) {
  return { id:id, image:null, crop:null, own:false, busy:false, note:'', error:false, sceneBusy:false, sceneNote:'', ideas:[], idea:0, pictures:[], chosen:null, urls:{} };
}

function readReleaseCoverMeta() {
  try {
    var map = JSON.parse(localStorage.getItem(RELEASE_COVER_META_KEY) || '{}');
    return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  } catch (e) {
    return {};
  }
}

function saveReleaseCoverMeta(id, fields) {
  var map = readReleaseCoverMeta();
  map[id] = Object.assign({}, map[id], fields);
  try { localStorage.setItem(RELEASE_COVER_META_KEY, JSON.stringify(map)); } catch (e) {}
}

function releaseCoverKey(id, key) {
  return './__covers/' + encodeURIComponent(id) + (key ? '/' + encodeURIComponent(key) : '');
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

function releaseCoverField(name) {
  return document.getElementById('rc-' + name);
}

function releaseCoverValue(name) {
  var field = releaseCoverField(name);
  return field ? String(field.value || '').trim() : '';
}

function blobToImage(blob) {
  return new Promise(function(resolve, reject) {
    var url = URL.createObjectURL(blob);
    var img = new Image();
    img.onload = function() { resolve(img); };
    img.onerror = function() { URL.revokeObjectURL(url); reject(new Error('The picture couldn’t be read.')); };
    img.src = url;
  });
}

function releaseCoverSelect(name, label, options, value, onchange) {
  return '<div class="form-group"><label class="form-label" for="rc-' + name + '">' + label + '</label>'
    + '<select class="form-input" id="rc-' + name + '" onchange="' + onchange + '">' + options.map(function(option) {
      return '<option value="' + attr(option.id) + '"' + (option.id === value ? ' selected' : '') + '>' + esc(option.label) + '</option>';
    }).join('') + '</select></div>';
}

async function openReleaseCover(id) {
  var track = getVaultTrack(id);
  if (!track) return;
  var meta = readReleaseCoverMeta()[id] || {};
  releaseCoverURLs(_releaseCover);
  _releaseCover = newReleaseCoverState(id);
  _releaseCover.ideas = normalizeCoverIdeas(meta.ideas);
  _releaseCover.idea = Math.max(0, Math.min(Number(meta.idea) || 0, _releaseCover.ideas.length - 1));
  _releaseCover.pictures = coverPictures(meta);
  var canWrite = hasLyrics(track) && !!(_aiConfig && _aiConfig.endpoint);
  var idea = _releaseCover.ideas[_releaseCover.idea];
  var title = meta.title || releaseCheck(track, {}).title || track.title || '';
  var artist = releaseArtistName();
  var summary = getTrackSummary(track);
  document.getElementById('release-cover-song').textContent = track.title || 'Untitled';
  document.getElementById('release-cover-side').innerHTML = ''
    + (canWrite ? '<div class="form-group"><div class="form-label" id="rc-ideas-label">Ideas from the lyrics</div>'
      + '<div class="release-cover-ideas" id="rc-ideas" role="group" aria-labelledby="rc-ideas-label"></div>'
      + '<div class="release-cover-scene-row"><button type="button" class="sec-action" id="rc-scene-write" onclick="writeReleaseCoverIdeas()"></button>'
      + '<span class="week-note" id="rc-scene-note" aria-live="polite"></span></div></div>' : '')
    + '<div class="form-group"><label class="form-label" for="rc-scene">What the picture shows</label>'
    + '<textarea class="form-input" id="rc-scene" rows="4" maxlength="600" oninput="editReleaseCoverIdea()">' + esc(idea ? idea.scene : meta.scene || releaseCoverScene(track)) + '</textarea>'
    + (summary && !canWrite ? '<p class="week-note">What the song is about, by Claude: ' + esc(summary) + '</p>' : '') + '</div>'
    + '<div class="release-cover-pair">' + releaseCoverSelect('look', 'Look', COVER_LOOKS, idea ? idea.look : meta.look || 'painting', 'editReleaseCoverIdea()')
    + '<div class="form-group"><label class="form-label" for="rc-colours">Colours</label>'
    + '<input class="form-input" id="rc-colours" maxlength="160" placeholder="Left to the painter" value="' + attr(idea ? idea.colours : meta.colours || '') + '" oninput="editReleaseCoverIdea()"></div></div>'
    + '<div class="release-cover-actions"><button type="button" class="sec-action primary" id="rc-make-all" onclick="makeReleaseCoverPictures()" hidden></button>'
    +   '<button type="button" class="sec-action" id="rc-make" onclick="makeReleaseCoverPicture()"></button>'
    +   '<button type="button" class="sec-action" id="rc-fine" onclick="makeReleaseCoverPicture(true)">Paint it finer</button>'
    +   '<button type="button" class="sec-action" id="rc-own" onclick="releaseCoverField(\'file\').click()">Use my own picture</button>'
    +   '<input type="file" id="rc-file" accept="image/*" hidden onchange="useOwnReleaseCoverPicture(this.files && this.files[0]); this.value = \'\'"></div>'
    + '<p class="week-note" id="rc-note" aria-live="polite"></p>'
    + '<div class="release-cover-pair">'
    +   releaseCoverSelect('lettering', 'Lettering', COVER_LETTERING, releaseCoverLettering(track, meta), 'pickReleaseCoverLettering()')
    +   releaseCoverSelect('size', 'Title size', COVER_SIZES, meta.size || 'large', 'scheduleReleaseCoverDraw()')
    +   releaseCoverSelect('place', 'Where the words go', COVER_PLACES, meta.place || 'bottom', 'scheduleReleaseCoverDraw()')
    +   releaseCoverSelect('text', 'Words on the cover', COVER_TEXT_MODES, meta.text || (artist ? 'both' : 'title'), 'scheduleReleaseCoverDraw()')
    + '</div>'
    + '<p class="week-note">Distributors allow only the release’s title and artist name on a cover: no handles, links or logos.</p>'
    + '<div class="form-group"><label class="form-label" for="rc-title">Title</label>'
    + '<input class="form-input" id="rc-title" maxlength="120" value="' + attr(title) + '" oninput="scheduleReleaseCoverDraw()"></div>'
    + '<div class="form-group"><label class="form-label" for="rc-artist">Artist name, as on Spotify</label>'
    + '<input class="form-input" id="rc-artist" maxlength="120" value="' + attr(artist) + '" oninput="scheduleReleaseCoverDraw()" onchange="setReleaseArtistName(this.value)"></div>'
    + '<div class="release-cover-actions"><button type="button" class="sec-action primary" id="rc-apply" onclick="applyReleaseCoverToSong()" disabled>Use as song cover</button>'
    + '<button type="button" class="sec-action" id="rc-download" onclick="downloadReleaseCover()">Download 3000 × 3000 JPEG</button></div>'
    + '<p class="week-note">Use as song cover shows it on all your devices and share links, and keeps it in your backups.</p>';
  _releaseCover.note = songCoverNote(id);
  openModal('modal-release-cover');
  renderReleaseCoverIdeas();
  renderReleaseCoverPictures();
  renderReleaseCoverNote();
  drawReleaseCover();
  if (canWrite && !_releaseCover.ideas.length) writeReleaseCoverIdeas();
  await loadReleaseCoverPictures(id, meta.chosen);
}

// ── Ideas ────────────────────────────────────────────────────────────────

function renderReleaseCoverIdeas() {
  var list = releaseCoverField('ideas');
  var button = releaseCoverField('scene-write');
  var note = releaseCoverField('scene-note');
  if (list) {
    list.innerHTML = _releaseCover.ideas.map(function(idea, i) {
      return '<button type="button" class="release-cover-idea" aria-pressed="' + (i === _releaseCover.idea) + '" onclick="pickReleaseCoverIdea(' + i + ')">'
        + '<strong>' + esc(coverIdeaLabel(idea)) + '</strong><span>' + esc(idea.scene) + '</span></button>';
    }).join('');
    list.hidden = !_releaseCover.ideas.length;
  }
  if (button) {
    button.disabled = _releaseCover.sceneBusy || _releaseCover.busy;
    button.textContent = _releaseCover.sceneBusy ? 'Thinking…' : (_releaseCover.ideas.length ? 'Give me four others' : 'Get four ideas');
  }
  if (note) note.textContent = _releaseCover.sceneNote;
}

function pickReleaseCoverIdea(index) {
  var idea = _releaseCover.ideas[index];
  if (!idea) return;
  _releaseCover.idea = index;
  if (releaseCoverField('scene')) releaseCoverField('scene').value = idea.scene;
  if (releaseCoverField('look')) releaseCoverField('look').value = idea.look;
  if (releaseCoverField('colours')) releaseCoverField('colours').value = idea.colours;
  saveReleaseCoverMeta(_releaseCover.id, { idea:index });
  renderReleaseCoverIdeas();
}

// What is typed, or a look picked, changes the idea it belongs to, so
// painting all four paints them as they read now.
function editReleaseCoverIdea() {
  var fields = { scene:releaseCoverValue('scene'), look:releaseCoverValue('look') || 'painting', colours:releaseCoverValue('colours') };
  var idea = _releaseCover.ideas[_releaseCover.idea];
  if (!idea) { saveReleaseCoverMeta(_releaseCover.id, fields); return; }
  if (fields.scene) idea.scene = fields.scene;
  idea.look = fields.look;
  idea.colours = fields.colours;
  saveReleaseCoverMeta(_releaseCover.id, { ideas:_releaseCover.ideas });
  renderReleaseCoverIdeas();
}

// Four ideas, written by Claude from the lyrics and About me: asked for the
// first time a song's cover is opened, and kept, so they are paid for once.
async function writeReleaseCoverIdeas() {
  var state = _releaseCover;
  var track = getVaultTrack(state.id);
  if (!track || state.sceneBusy || state.busy) return;
  state.sceneBusy = true;
  state.sceneNote = 'Claude is reading the lyrics…';
  renderReleaseCoverIdeas();
  renderReleaseCoverNote();
  try {
    var response = await workerRequest('/cover-scene', {
      title:releaseCoverValue('title') || track.title || '',
      lyrics:getTrackLyrics(track),
      sound:releaseCoverStyle(track),
      about:typeof songLabAbout === 'function' ? songLabAbout() : ''
    });
    if (!response.ok) throw new Error(await workerError(response));
    var data = await response.json();
    // A worker from before 2026-12-25 answers with one scene.
    var ideas = normalizeCoverIdeas(data && (data.ideas || [{ scene:data.scene, look:releaseCoverValue('look') }]));
    if (!ideas.length) throw new Error('Claude returned no ideas.');
    saveReleaseCoverMeta(state.id, { ideas:ideas, idea:0, suggested:data.lettering || '' });
    if (_releaseCover !== state) return;
    state.ideas = ideas;
    state.sceneNote = '';
    pickReleaseCoverIdea(0);
    if (releaseCoverField('lettering')) releaseCoverField('lettering').value = releaseCoverLettering(track, readReleaseCoverMeta()[state.id] || {});
    drawReleaseCover();
  } catch (e) {
    state.sceneNote = (e && e.message) || 'Claude couldn’t write them.';
  } finally {
    state.sceneBusy = false;
    if (_releaseCover === state) {
      renderReleaseCoverIdeas();
      renderReleaseCoverNote();
    }
  }
}

// ── Pictures ─────────────────────────────────────────────────────────────

function renderReleaseCoverNote() {
  var state = _releaseCover;
  var note = releaseCoverField('note');
  var apply = releaseCoverField('apply');
  var all = releaseCoverField('make-all');
  var make = releaseCoverField('make');
  var locked = !!(state.busy || state.applying || state.sceneBusy);
  var many = (state.ideas || []).length > 1;
  if (apply) {
    apply.disabled = !state.image || state.busy || state.applying;
    apply.textContent = state.applying ? 'Saving…' : 'Use as song cover';
  }
  if (all) {
    all.hidden = !many;
    all.disabled = locked;
    all.textContent = state.busy ? 'Painting…' : 'Paint all four';
  }
  if (make) {
    make.disabled = locked;
    make.textContent = many ? 'Paint this one' : (state.busy ? 'Painting…' : 'Paint the picture');
  }
  ['fine', 'own'].forEach(function(name) {
    if (releaseCoverField(name)) releaseCoverField(name).disabled = locked;
  });
  if (!note) return;
  note.classList.toggle('tidy-error', !!state.error);
  note.textContent = state.note || (_aiConfig && _aiConfig.endpoint
    ? 'A picture uses about 235 of the 10,000 AI units Cloudflare gives free each day (shared with lyric timing and search). “Paint it finer” draws objects better, for about 1,600.'
    : 'Connect the AI worker under Import to paint a picture. The words can be laid out now.');
}

// Every picture kept for the song, to go back to.
function renderReleaseCoverPictures() {
  var strip = document.getElementById('release-cover-strip');
  if (!strip) return;
  var shown = _releaseCover.pictures.filter(function(picture) { return _releaseCover.urls[picture.key]; });
  strip.hidden = shown.length < 2;
  strip.innerHTML = shown.map(function(picture, i) {
    var label = picture.own ? 'Your own picture' : coverIdeaLabel(picture);
    return '<button type="button" aria-pressed="' + (picture.key === _releaseCover.chosen) + '" title="' + attr(label) + '" aria-label="Picture ' + (i + 1) + ': ' + attr(label) + '" onclick="chooseReleaseCoverPicture(' + jsq(picture.key) + ')">'
      + '<img src="' + attr(_releaseCover.urls[picture.key].src) + '" alt=""></button>';
  }).join('');
}

function releaseCoverURLs(state) {
  Object.keys(state.urls || {}).forEach(function(key) { URL.revokeObjectURL(state.urls[key].src); });
  state.urls = {};
}

async function loadReleaseCoverPictures(id, chosen) {
  var state = _releaseCover;
  if (!('caches' in window) || !state.pictures.length) return;
  try {
    var cache = await caches.open(RELEASE_COVER_CACHE);
    await Promise.all(state.pictures.map(async function(picture) {
      var saved = await cache.match(releaseCoverKey(id, picture.key));
      if (!saved) return;
      var image = await blobToImage(await saved.blob());
      if (_releaseCover === state) state.urls[picture.key] = image;
      else URL.revokeObjectURL(image.src);
    }));
    if (_releaseCover !== state) return;
    // One whose file the browser cleared away can't be shown or used.
    state.pictures = state.pictures.filter(function(picture) { return state.urls[picture.key]; });
    var keep = state.pictures.filter(function(picture) { return picture.key === chosen; })[0] || state.pictures[state.pictures.length - 1];
    if (keep && !state.image) chooseReleaseCoverPicture(keep.key);
    else renderReleaseCoverPictures();
  } catch (e) {
    console.warn('Saved cover pictures not restored:', e);
  }
}

function releaseCoverImageMargin(image) {
  try {
    var probe = document.createElement('canvas');
    probe.width = probe.height = 128;
    var pctx = probe.getContext('2d', { willReadFrequently:true });
    pctx.imageSmoothingQuality = 'high';
    pctx.drawImage(image, 0, 0, 128, 128);
    return coverMargin(pctx.getImageData(0, 0, 128, 128).data, 128);
  } catch (e) {
    return null;
  }
}

function chooseReleaseCoverPicture(key) {
  var state = _releaseCover;
  var picture = state.pictures.filter(function(item) { return item.key === key; })[0];
  var image = state.urls[key];
  if (!picture || !image || state.applying) return;
  state.chosen = key;
  state.image = image;
  state.own = !!picture.own;
  state.crop = coverSquareCrop(image.naturalWidth, image.naturalHeight, picture.own ? null : releaseCoverImageMargin(image));
  if (releaseCoverField('place')) releaseCoverField('place').value = picture.place || 'bottom';
  // Its idea comes with it, so "Paint it finer" repaints what is shown.
  var idea = state.ideas.findIndex(function(item) { return item.kind === picture.kind && item.scene === picture.scene; });
  if (idea >= 0 && idea !== state.idea) pickReleaseCoverIdea(idea);
  saveReleaseCoverMeta(state.id, { chosen:key, place:picture.place || 'bottom' });
  if (!state.busy) {
    state.error = false;
    state.note = picture.own ? ownCoverNote(image.naturalWidth, image.naturalHeight, RELEASE_COVER_PX) : '';
  }
  renderReleaseCoverPictures();
  renderReleaseCoverNote();
  drawReleaseCover();
}

// Keeps a picture for its song -- also when the dialog has moved on to
// another song meanwhile, since it is paid for.
async function keepReleaseCoverPicture(state, blob, details) {
  var image = await blobToImage(blob);
  var picture = Object.assign({ key:Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at:new Date().toISOString() }, details);
  var cache = 'caches' in window ? await caches.open(RELEASE_COVER_CACHE) : null;
  if (cache) await cache.put(releaseCoverKey(state.id, picture.key), new Response(blob, { headers:{ 'Content-Type':blob.type } }));
  // Added to the list as it is kept now: paintings finish in any order, and
  // the dialog may have been closed and opened again.
  var meta = readReleaseCoverMeta()[state.id] || {};
  var kept = addCoverPicture(coverPictures(meta), picture, meta.chosen, COVER_PICTURES_KEPT);
  saveReleaseCoverMeta(state.id, { pictures:kept.pictures });
  if (cache) await Promise.all(kept.dropped.map(function(old) { return cache.delete(releaseCoverKey(state.id, old.key)); }));
  if (_releaseCover !== state) {
    URL.revokeObjectURL(image.src);
    return null;
  }
  kept.dropped.forEach(function(old) {
    if (state.urls[old.key]) URL.revokeObjectURL(state.urls[old.key].src);
    delete state.urls[old.key];
  });
  state.urls[picture.key] = image;
  state.pictures = addCoverPicture(state.pictures, picture, state.chosen, COVER_PICTURES_KEPT).pictures;
  renderReleaseCoverPictures();
  return picture;
}

async function paintReleaseCoverIdea(state, track, idea, fine) {
  var words = releaseCoverValue('text') !== 'none';
  var response = await workerRequest('/release-cover', {
    title:releaseCoverValue('title') || track.title || '',
    scene:idea.scene,
    colours:idea.colours || '',
    mood:idea.colours ? '' : String(track.mood || ''),
    look:idea.look,
    space:words ? idea.space : 'none',
    fine:!!fine,
    seed:Math.floor(Math.random() * 2147483647)
  });
  if (!response.ok) throw new Error(await workerError(response));
  var data = await response.json();
  if (!data || !data.image) throw new Error('The picture came back empty.');
  var bytes = base64ToBytes(data.image);
  return keepReleaseCoverPicture(state, new Blob([bytes], { type:sniffImageMime(bytes) || data.mime || 'image/jpeg' }), {
    kind:idea.kind, look:idea.look, scene:idea.scene, place:idea.space, seed:data.seed, fine:!!fine
  });
}

// Paints the ideas given, all at once. The first to arrive goes on the
// canvas; the rest join the strip under it. One that fails doesn't cost the
// others.
async function paintReleaseCovers(ideas, fine) {
  var state = _releaseCover;
  var track = getVaultTrack(state.id);
  if (!track || !ideas.length || state.busy || state.applying || state.sceneBusy) return;
  if (!_aiConfig || !_aiConfig.endpoint) { renderReleaseCoverNote(); return; }
  state.busy = true;
  state.error = false;
  state.note = ideas.length > 1 ? 'Painting all four. The first is ready in about 10 seconds.' : 'Painting the picture. It takes about 10 seconds.';
  renderReleaseCoverIdeas();
  renderReleaseCoverNote();
  var done = 0;
  var failed = '';
  await Promise.all(ideas.map(async function(idea) {
    try {
      var picture = await paintReleaseCoverIdea(state, track, idea, fine);
      done++;
      if (picture && done === 1) chooseReleaseCoverPicture(picture.key);
    } catch (e) {
      failed = failed || (e && e.message) || 'The picture couldn’t be made.';
    }
  }));
  state.busy = false;
  if (_releaseCover !== state) return;
  state.error = !!failed;
  state.note = failed
    ? (done ? done + ' of ' + ideas.length + ' painted. ' : '') + failed
    : (ideas.length > 1 ? 'Pick one under the cover. The last ' + COVER_PICTURES_KEPT + ' are kept.' : 'Not quite it? Change what it shows or the look, and paint another. This one is kept.');
  renderReleaseCoverIdeas();
  renderReleaseCoverNote();
}

// The idea picked, as its box reads now. Without Claude's ideas, the box is
// the idea, and the words go where they are set to.
function currentReleaseCoverIdea() {
  var idea = _releaseCover.ideas[_releaseCover.idea] || { kind:'', space:releaseCoverValue('place') || 'bottom' };
  return Object.assign({}, idea, { scene:releaseCoverValue('scene'), look:releaseCoverValue('look') || 'painting', colours:releaseCoverValue('colours') });
}

function makeReleaseCoverPicture(fine) {
  return paintReleaseCovers([currentReleaseCoverIdea()], fine === true);
}

function makeReleaseCoverPictures() {
  return paintReleaseCovers(_releaseCover.ideas.slice(), false);
}

// A picture of the songwriter's own in place of a painted one: kept like a
// painted picture, so reopening shows it, and checked for size.
async function useOwnReleaseCoverPicture(file) {
  var state = _releaseCover;
  if (!state.id || !file || state.busy || state.applying) return;
  var wrong = !/^image\//.test(file.type || '') ? 'That isn’t a picture. Choose a JPEG, PNG or WebP image.'
    : (file.size > RELEASE_COVER_MAX_FILE ? 'That picture is over 25 MB. Choose a smaller one.' : '');
  state.error = !!wrong;
  state.note = wrong;
  if (wrong) { renderReleaseCoverNote(); return; }
  state.busy = true;
  renderReleaseCoverNote();
  try {
    var picture = await keepReleaseCoverPicture(state, file, { own:true, place:releaseCoverValue('place') || 'bottom' });
    state.busy = false;
    if (picture) chooseReleaseCoverPicture(picture.key);
  } catch (e) {
    state.error = true;
    state.note = (e && e.message) || 'The picture couldn’t be read.';
  } finally {
    state.busy = false;
    if (_releaseCover === state) renderReleaseCoverNote();
  }
}

// ── The words ────────────────────────────────────────────────────────────

// The songwriter's own choice, else Claude's for the song, else one by its
// genre.
function releaseCoverLettering(track, meta) {
  return meta.lettering || (meta.suggested ? coverLettering(meta.suggested).id : coverLetteringFor(track));
}

function pickReleaseCoverLettering() {
  saveReleaseCoverMeta(_releaseCover.id, { lettering:releaseCoverValue('lettering') });
  drawReleaseCover();
}

function releaseCoverWordsMeta() {
  return { title:releaseCoverValue('title'), text:releaseCoverValue('text'), place:releaseCoverValue('place'), size:releaseCoverValue('size') };
}

// Redraw a moment after typing stops, and remember the words for next time
// -- where they go, with the picture they were moved on.
function scheduleReleaseCoverDraw() {
  clearTimeout(_releaseCoverDrawTimer);
  _releaseCoverDrawTimer = setTimeout(function() {
    if (_releaseCover.id) {
      var fields = releaseCoverWordsMeta();
      var kept = coverPictures(readReleaseCoverMeta()[_releaseCover.id]);
      kept.concat(_releaseCover.pictures).forEach(function(picture) {
        if (picture.key === _releaseCover.chosen) picture.place = fields.place;
      });
      if (kept.length) fields.pictures = kept;
      saveReleaseCoverMeta(_releaseCover.id, fields);
    }
    drawReleaseCover();
  }, 120);
}

// The lettering's fonts are only for covers, so their stylesheet comes with
// the first one opened. Offline, a style falls back to the app's own type.
function loadReleaseCoverFonts(style, words) {
  if (!_releaseCoverFonts) {
    _releaseCoverFonts = new Promise(function(resolve) {
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = RELEASE_COVER_FONTS;
      link.onload = resolve;
      link.onerror = function() { _releaseCoverFonts = null; resolve(); };
      document.head.appendChild(link);
    });
  }
  return _releaseCoverFonts.then(function() {
    return Promise.all([
      document.fonts.load(style.weight + ' 200px "' + style.font + '"', words || 'A'),
      document.fonts.load(style.artistWeight + ' 100px "' + style.artistFont + '"', words || 'A')
    ]);
  }).catch(function() {});
}

// The picture filling the square -- or the song's colours until there is
// one -- and the words in the lettering chosen, over no more shade than
// they need to be read.
async function drawReleaseCover() {
  var canvas = document.getElementById('release-cover-canvas');
  var track = getVaultTrack(_releaseCover.id);
  if (!canvas || !track) return;
  var words = releaseCoverValue('title') + ' ' + releaseCoverValue('artist');
  await loadReleaseCoverFonts(coverLettering(releaseCoverValue('lettering')), words + words.toUpperCase());
  if (_releaseCover.id !== track.id || document.getElementById('release-cover-canvas') !== canvas) return;
  // Read after the wait, so the last draw to finish shows what is set now.
  var style = coverLettering(releaseCoverValue('lettering'));
  var mode = releaseCoverValue('text') || 'title';
  var title = releaseCoverValue('title');
  var artist = releaseCoverValue('artist');
  var size = RELEASE_COVER_PX;
  var ctx = canvas.getContext('2d');
  ctx.shadowBlur = 0;
  ctx.clearRect(0, 0, size, size);
  if (_releaseCover.image) {
    var crop = _releaseCover.crop;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(_releaseCover.image, crop.sx, crop.sy, crop.side, crop.side, 0, 0, size, size);
  } else {
    drawReleaseCoverColours(ctx, size, getCoverPalette(track));
  }
  drawReleaseCoverWords(canvas, ctx, style, mode !== 'none' ? title : '', mode === 'both' ? artist : '');
  drawReleaseCoverSmall(canvas, title, artist);
}

function drawReleaseCoverColours(ctx, size, palette) {
  ctx.fillStyle = '#0b0f1a';
  ctx.fillRect(0, 0, size, size);
  [[0.3, 0.28, palette.a], [0.75, 0.7, palette.b]].forEach(function(bloom) {
    var glow = ctx.createRadialGradient(size * bloom[0], size * bloom[1], 0, size * bloom[0], size * bloom[1], size * 0.7);
    glow.addColorStop(0, bloom[2]);
    glow.addColorStop(1, 'rgba(11,15,26,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, size, size);
  });
}

function drawReleaseCoverWords(canvas, ctx, style, title, artist) {
  if (!title && !artist) return;
  var size = RELEASE_COVER_PX;
  var place = releaseCoverValue('place') === 'top' ? 'top' : 'bottom';
  var scale = (COVER_SIZES.filter(function(item) { return item.id === releaseCoverValue('size'); })[0] || COVER_SIZES[0]).scale;
  if (style.upper) title = title.toUpperCase();
  if (style.artistUpper) artist = artist.toUpperCase();
  function setFont(weight, px, font, tracking) {
    ctx.font = weight + ' ' + px + 'px "' + font + '", Syne, sans-serif';
    if ('letterSpacing' in ctx) ctx.letterSpacing = (px * tracking).toFixed(1) + 'px';
  }
  var fit = fitCoverTitle(title, function(text, px) {
    setFont(style.weight, px, style.font, style.tracking);
    return ctx.measureText(text).width;
  }, {
    maxWidth:size - COVER_MARGIN * 2,
    // The quiet space the picture leaves for them, less the artist's line.
    maxHeight:size * 0.35 - COVER_MARGIN - (artist ? style.artistSize * 1.1 : 0),
    maxSize:Math.round(style.maxSize * scale),
    minSize:Math.min(style.minSize, Math.round(style.maxSize * scale * 0.7)),
    leading:style.leading,
    maxLines:2
  });
  var layout = coverTextLayout({ size:size, place:place, style:style, titleSize:fit.size, lines:fit.lines.length, artist:!!artist });
  var ink = coverInk(coverBandLight(canvas, Math.max(0, layout.top - 60), Math.min(size, layout.bottom + 60)));
  drawReleaseCoverShade(ctx, size, place, layout, ink);
  ctx.textAlign = style.align;
  ctx.textBaseline = 'alphabetic';
  ctx.shadowColor = ink.glow;
  ctx.shadowBlur = 24;
  setFont(style.weight, fit.size, style.font, style.tracking);
  ctx.fillStyle = ink.title;
  fit.lines.forEach(function(line, i) { ctx.fillText(line, layout.x, layout.lines[i]); });
  if (artist) {
    setFont(style.artistWeight, style.artistSize, style.artistFont, style.artistTracking);
    ctx.fillStyle = ink.artist;
    ctx.fillText(artist, layout.x, layout.artist);
  }
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  ctx.shadowBlur = 0;
}

// Full behind the words, fading out towards the picture.
function drawReleaseCoverShade(ctx, size, place, layout, ink) {
  if (!ink.alpha) return;
  var fade = 420;
  var from = place === 'top' ? Math.min(size, layout.bottom + fade) : Math.max(0, layout.top - fade);
  var to = place === 'top' ? 0 : size;
  var full = Math.min(1, fade / Math.abs(to - from));
  var shade = ctx.createLinearGradient(0, from, 0, to);
  shade.addColorStop(0, 'rgba(' + ink.shade + ',0)');
  shade.addColorStop(full * 0.5, 'rgba(' + ink.shade + ',' + (ink.alpha * 0.5).toFixed(3) + ')');
  shade.addColorStop(full, 'rgba(' + ink.shade + ',' + ink.alpha + ')');
  shade.addColorStop(1, 'rgba(' + ink.shade + ',' + ink.alpha + ')');
  ctx.fillStyle = shade;
  ctx.fillRect(0, Math.min(from, to), size, Math.abs(to - from));
}

// How bright the band the words sit in is, from a small copy of it.
function coverBandLight(canvas, top, bottom) {
  try {
    var probe = document.createElement('canvas');
    probe.width = 96;
    probe.height = 32;
    var pctx = probe.getContext('2d', { willReadFrequently:true });
    pctx.drawImage(canvas, 0, top, canvas.width, bottom - top, 0, 0, 96, 32);
    return coverLight(pctx.getImageData(0, 0, 96, 32).data);
  } catch (e) {
    return { mean:0, low:0, high:0 };
  }
}

// The cover as small as Spotify shows it in a list, where most people meet
// it: does the picture still read?
function drawReleaseCoverSmall(canvas, title, artist) {
  var small = document.getElementById('release-cover-small');
  if (!small) return;
  var sctx = small.getContext('2d');
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(canvas, 0, 0, small.width, small.height);
  document.getElementById('release-cover-small-title').textContent = title || 'Untitled';
  document.getElementById('release-cover-small-artist').textContent = artist || 'Artist name';
}

async function applyReleaseCoverToSong() {
  var id = _releaseCover.id;
  var image = _releaseCover.image;
  if (!image || _releaseCover.busy || _releaseCover.applying || !getVaultTrack(id)) return;
  _releaseCover.applying = true;
  _releaseCover.error = false;
  renderReleaseCoverNote();
  try {
    clearTimeout(_releaseCoverDrawTimer);
    // Finish any pending lettering changes before exporting the preview.
    await drawReleaseCover();
    if (_releaseCover.id !== id || _releaseCover.image !== image) return;
    var canvas = document.getElementById('release-cover-canvas');
    if (!canvas) return;
    var blob = await releaseCoverJPEG(canvas, 0.92);
    // The picture host takes files up to 10MB; a grainy photo can pass that.
    if (blob && blob.size > 9.5e6) blob = await releaseCoverJPEG(canvas, 0.8);
    if (!blob) throw new Error('The cover could not be saved.');
    if (_releaseCover.id !== id || _releaseCover.image !== image || !getVaultTrack(id)) return;
    saveReleaseCoverMeta(id, releaseCoverWordsMeta());
    await useSongCoverBlob(id, blob);
    if (typeof renderLibraryHealth === 'function') renderLibraryHealth();
    if (_releaseCover.id === id) _releaseCover.note = 'Song cover updated. Saving it online…';
    showToast('Song cover updated');
    putReleaseCoverOnline(id);
  } catch (e) {
    if (_releaseCover.id === id) {
      _releaseCover.error = true;
      _releaseCover.note = e.message || 'The song cover could not be saved.';
    }
  } finally {
    if (_releaseCover.id === id) {
      _releaseCover.applying = false;
      renderReleaseCoverNote();
    }
  }
}

function releaseCoverJPEG(canvas, quality) {
  return new Promise(function(resolve) { canvas.toBlob(resolve, 'image/jpeg', quality); });
}

// The cover is on this device by now. Send it on, and say how that went
// should the dialog still be open on the same song.
async function putReleaseCoverOnline(id) {
  var note = _releaseCover.note;
  await syncSongCovers(id);
  if (_releaseCover.id !== id || _releaseCover.note !== note) return;
  _releaseCover.note = songCoverNote(id) || 'Song cover saved. It shows on all your devices and share links.';
  renderReleaseCoverNote();
}

// What to say about a cover that is only on this device so far.
function songCoverNote(id) {
  if (!songCoversWaiting().some(function(track) { return track.id === id; })) return '';
  if (!syncOwnerReady()) return 'This song’s cover is only on this device. Sign in to save it online.';
  if (navigator.onLine === false) return 'This song’s cover is only on this device. It’ll be saved online when you’re connected again.';
  return 'This song’s cover is only on this device so far. SonicVault will keep trying to save it online.'
    + (_songCovers.errors[id] ? ' ' + _songCovers.errors[id] : '');
}

function downloadReleaseCover() {
  var canvas = document.getElementById('release-cover-canvas');
  if (!canvas) return;
  if (!_releaseCover.image && !confirm('There’s no picture yet, only the song’s colours. Download it like this?')) return;
  canvas.toBlob(function(blob) {
    if (!blob) { showToast('The cover couldn’t be saved.'); return; }
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = coverFileName(releaseCoverValue('title'));
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function() { URL.revokeObjectURL(url); }, 4000);
  }, 'image/jpeg', 0.92);
}
