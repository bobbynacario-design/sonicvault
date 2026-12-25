// Song lab, at the top of the Create page: Claude writes the next song from
// the songwriter's answers to three questions -- what happened or is on
// their mind, who it's for, how it should feel -- in the voice of their own
// newest songs (js/data/song-lab.js), as a style and a lyric sheet to paste
// into Suno's boxes, through the AI worker's /songlab. It makes nothing up,
// so with nothing to say yet, /songlab/ideas offers three answers to start
// from. Drafts are kept with the vault's settings, so one written on the
// phone is there to paste on the computer, and each says when its song has
// arrived in the vault.

var SONG_LAB_FORM_KEY = 'sv_song_lab_form';
var SUNO_CREATE_URL = 'https://suno.com/create';
// busy: 'draft' or 'ideas' while Claude works. changes: what is typed in
// each draft's change box, kept across the re-render every sync brings.
// ideas: the last three offered.
// open: the drafts standing open, by id. allDrafts and made: whether the list
// shows them all, and those already songs.
var _songLab = { busy:false, revising:'', status:'', hydrated:false, changes:{}, ideas:[], open:{}, allDrafts:false, made:false };
var SONG_LAB_DRAFTS_SHOWN = 5;

function songLabDrafts() {
  var lab = appSettings && appSettings.songLab;
  return lab && Array.isArray(lab.drafts) ? lab.drafts : [];
}

function getSongLabDraft(id) {
  return songLabDrafts().filter(function(draft) { return draft.id === id; })[0] || null;
}

// The songwriter's own notes, kept with the vault's settings like the
// drafts, so they are the same on every device. about: their life in their
// own words, which Claude takes as true for every song and idea. say: the
// pronunciation fixes the Copy button applies for Suno.
var SONG_LAB_TEXTS = {
  about:{ box:'lab-about-text', max:SONG_LAB_ABOUT_MAX },
  say:{ box:'lab-say-text', max:SONG_LAB_SAY_MAX }
};

function songLabText(field) {
  var lab = appSettings && appSettings.songLab;
  return lab && typeof lab[field] === 'string' ? lab[field] : '';
}

function songLabAbout() { return songLabText('about'); }

// Saved a moment after typing stops, not on every key: each save is a
// settings write. A change (leaving the box) saves at once.
var _songLabTextTimers = {};
function saveSongLabText(field, now) {
  var spec = SONG_LAB_TEXTS[field];
  if (!spec) return;
  clearTimeout(_songLabTextTimers[field]);
  if (!now) { _songLabTextTimers[field] = setTimeout(function() { saveSongLabText(field, true); }, 1000); return; }
  var box = document.getElementById(spec.box);
  if (!box) return;
  var text = box.value.trim().slice(0, spec.max);
  renderSongLabTextNote(field, text);
  if (text === songLabText(field)) return;
  appSettings = window.appSettings || appSettings || {};
  var change = {};
  change[field] = text;
  appSettings.songLab = Object.assign({}, appSettings.songLab, change);
  window.appSettings = appSettings;
  save('settings', appSettings);
}

// What Claude is told with every request besides the songs: About me, and
// the day, so "this Christmas" means this one.
function songLabContext() {
  return { about:songLabAbout(), today:localDayKey(new Date()) };
}

function saveSongLabDrafts(list) {
  appSettings = window.appSettings || appSettings || {};
  appSettings.songLab = Object.assign({}, appSettings.songLab, { drafts:list });
  window.appSettings = appSettings;
  save('settings', appSettings);
}

// ─── The form ────────────────────────────────────────────────────────────────

var SONG_LAB_STORY_FIELDS = ['what', 'who', 'feel'];

function songLabFieldValue(name) {
  var el = document.getElementById('lab-' + name);
  return String(el && el.value || '').trim();
}

function getSongLabInput() {
  var language = document.getElementById('lab-language');
  return {
    what:songLabFieldValue('what'),
    who:songLabFieldValue('who'),
    feel:songLabFieldValue('feel'),
    language:SONG_LAB_LANGUAGES.indexOf(language && language.value) !== -1 ? language.value : SONG_LAB_LANGUAGES[0],
    seed:songLabFieldValue('seed')
  };
}

function saveSongLabForm() {
  try { localStorage.setItem(SONG_LAB_FORM_KEY, JSON.stringify(getSongLabInput())); } catch (e) {}
  renderSongLabFrom();
  renderSongLabDetails();
}

// The "Sound like" list: the most loved songs first, one take of each.
function fillSongLabSeeds(selected) {
  var select = document.getElementById('lab-seed');
  if (!select) return;
  var songs = pickSongLabExamples(tracks, new Date(), '', 60);
  select.innerHTML = '<option value="">My newest songs</option>'
    + (songs.length ? '<optgroup label="Or one song">' + songs.map(function(track) {
      return '<option value="' + attr(track.id) + '">' + esc(track.title || 'Untitled') + '</option>';
    }).join('') + '</optgroup>' : '');
  select.value = songs.some(function(track) { return track.id === selected; }) ? selected : '';
}

function hydrateSongLabForm() {
  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(SONG_LAB_FORM_KEY) || 'null') || {}; } catch (e) {}
  var language = document.getElementById('lab-language');
  if (language && !language.options.length) {
    language.innerHTML = SONG_LAB_LANGUAGES.map(function(name) {
      return '<option value="' + attr(name) + '">' + esc(name) + '</option>';
    }).join('');
  }
  if (!_songLab.hydrated) {
    _songLab.hydrated = true;
    // A form saved before the questions kept its one box as idea.
    if (typeof saved.what !== 'string' && typeof saved.idea === 'string') saved.what = saved.idea;
    SONG_LAB_STORY_FIELDS.forEach(function(name) {
      var el = document.getElementById('lab-' + name);
      if (el && typeof saved[name] === 'string') el.value = saved[name];
    });
    if (language && SONG_LAB_LANGUAGES.indexOf(saved.language) !== -1) language.value = saved.language;
  }
  var seed = document.getElementById('lab-seed');
  fillSongLabSeeds(seed && seed.value ? seed.value : saved.seed);
}

// The songs Claude will learn from, named under the button.
function renderSongLabFrom() {
  var el = document.getElementById('lab-from');
  if (!el) return;
  var examples = pickSongLabExamples(tracks, new Date(), getSongLabInput().seed, 0, songLabDrafts());
  el.textContent = examples.length
    ? 'Learning from ' + examples.map(function(track) { return '“' + (track.title || 'Untitled') + '”'; }).join(', ') + '.'
    : 'Songs with lyrics teach Claude your voice; until the vault has some, it writes from your answers alone.';
}

// What the details hold, on the line a phone shows for them.
function renderSongLabDetails() {
  var input = getSongLabInput();
  var seed = input.seed && getVaultTrack(input.seed);
  setFoldSummary('lab-options', [input.who ? 'For ' + input.who : '', input.feel, input.language !== SONG_LAB_LANGUAGES[0] ? input.language : '',
    seed ? 'like “' + (seed.title || 'Untitled') + '”' : ''].filter(Boolean).join(' · ') || 'Who it’s for, feeling, language, sound');
}

function setSongLabStatus(html) {
  _songLab.status = html || '';
  var el = document.getElementById('lab-status');
  if (el) el.innerHTML = _songLab.status;
}

// ─── Asking Claude ───────────────────────────────────────────────────────────

async function requestSongLabDraft(body, from) {
  var response = await workerRequest('/songlab', body);
  if (!response.ok) throw new Error(await workerError(response));
  var data = await response.json();
  if (!data || !data.lyrics) throw new Error('Claude returned no lyrics.');
  var draft = songLabDraft(data, { what:body.what, who:body.who, feel:body.feel, change:body.change, language:body.language, from:from }, new Date());
  saveSongLabDrafts(addSongLabDraft(songLabDrafts(), draft));
  return draft;
}

// Claude writes only from what it is told, so nothing is written until the
// first question has an answer.
async function draftSongLab() {
  if (_songLab.busy) return;
  if (!_aiConfig.endpoint) { renderSongLab(); return; }
  var input = getSongLabInput();
  if (!input.what) {
    setSongLabStatus('Say what the song is about first. Stuck? Tap <strong>Give me 3 ideas</strong>.');
    var what = document.getElementById('lab-what');
    if (what) what.focus();
    return;
  }
  var examples = pickSongLabExamples(tracks, new Date(), input.seed, 0, songLabDrafts());
  _songLab.busy = 'draft';
  renderSongLabButton();
  setSongLabStatus('Claude is reading ' + (examples.length ? examples.length + ' of your songs' : 'what you wrote') + ' and writing. This takes about half a minute.');
  try {
    var draft = await requestSongLabDraft(Object.assign(songLabContext(), {
      what:input.what,
      who:input.who,
      feel:input.feel,
      language:input.language,
      examples:examples.map(songLabExample)
    }), examples.map(function(track) { return track.title || 'Untitled'; }));
    setSongLabStatus('');
    renderSongLabDrafts(draft.id);
    // It lands below the form, out of sight on a phone.
    var written = _activeView === 'create' && document.querySelector('#lab-drafts .lab-draft[open]');
    if (written) written.scrollIntoView({ behavior:motionAllowed() ? 'smooth' : 'auto', block:'start' });
  } catch (e) {
    setSongLabStatus('<strong>Couldn’t write it.</strong> ' + esc(e && e.message || 'Try again.'));
  }
  _songLab.busy = false;
  renderSongLabButton();
}

// Three answers to start from, drawn from what the songs keep coming back
// to. They stay on the page until the next three; one taken fills the
// questions, ready for the true details only the songwriter has.
async function suggestSongLabIdeas() {
  if (_songLab.busy) return;
  if (!_aiConfig.endpoint) { renderSongLab(); return; }
  var examples = pickSongLabExamples(tracks, new Date(), '', 0, songLabDrafts());
  if (!examples.length) {
    setSongLabStatus('Ideas come from your songs, and the vault has none with lyrics yet. Say what’s on your mind instead.');
    return;
  }
  _songLab.busy = 'ideas';
  renderSongLabButton();
  setSongLabStatus('Claude is reading ' + examples.length + ' of your songs for ideas…');
  try {
    var response = await workerRequest('/songlab/ideas', Object.assign(songLabContext(), { examples:examples.map(songLabExample), recent:songLabRecentList(songLabDrafts()) }));
    if (!response.ok) throw new Error(await workerError(response));
    var data = await response.json();
    var ideas = data && Array.isArray(data.ideas) ? data.ideas.filter(function(idea) { return idea && idea.what; }) : [];
    if (!ideas.length) throw new Error('Claude returned no ideas.');
    _songLab.ideas = ideas;
    setSongLabStatus('');
  } catch (e) {
    setSongLabStatus('<strong>Couldn’t get ideas.</strong> ' + esc(e && e.message || 'Try again.'));
  }
  _songLab.busy = false;
  renderSongLabButton();
  renderSongLabIdeas();
}

function useSongLabIdea(index) {
  var idea = _songLab.ideas[index];
  if (!idea) return;
  SONG_LAB_STORY_FIELDS.forEach(function(name) {
    var el = document.getElementById('lab-' + name);
    if (el) el.value = String(idea[name] || '');
  });
  saveSongLabForm();
  setSongLabStatus('Make it yours: add what really happened, a name, what was said. The more true things you give, the more it sounds like you.');
  var what = document.getElementById('lab-what');
  if (what) {
    what.focus();
    what.setSelectionRange(what.value.length, what.value.length);
  }
}

// A change to a draft ("make the chorus catchier") comes back as a new
// draft on top; the one it came from stays below.
async function reviseSongLabDraft(id) {
  var draft = getSongLabDraft(id);
  var change = String(_songLab.changes[id] || '').trim();
  if (!draft || !change || _songLab.revising) return;
  _songLab.revising = id;
  renderSongLabDrafts(id);
  var examples = pickSongLabExamples(tracks, new Date(), '', 3, songLabDrafts());
  try {
    var next = await requestSongLabDraft(Object.assign(songLabContext(), {
      language:draft.language,
      what:songLabAsked(draft),
      who:draft.who || '',
      feel:draft.feel || '',
      examples:examples.map(songLabExample),
      previous:{ title:draft.title, style:draft.style, lyrics:draft.lyrics },
      change:change
    }), draft.from);
    _songLab.revising = '';
    delete _songLab.changes[id];
    renderSongLabDrafts(next.id);
    showToast('Rewritten: “' + (next.title || 'Untitled') + '”');
  } catch (e) {
    _songLab.revising = '';
    renderSongLabDrafts(id);
    showToast('Couldn’t rewrite it: ' + ((e && e.message) || 'try again'));
  }
}

// ─── Using a draft ───────────────────────────────────────────────────────────

var SONG_LAB_FIELD_NAMES = { title:'title', style:'style', lyrics:'lyrics' };

// The clipboard API, else the older copy command, which some embedded
// browsers still allow when they refuse the API.
function copyText(text) {
  function copyCommand() {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(area);
    return ok;
  }
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text).catch(function(e) {
      if (!copyCommand()) throw e;
    });
  }
  return copyCommand() ? Promise.resolve() : Promise.reject(new Error('copy failed'));
}

// The lyrics as they go to Suno: the draft with the pronunciation fixes in.
function songLabSung(draft) {
  return songLabSungLyrics(draft && draft.lyrics, parseSongLabSay(songLabText('say')));
}

// Copied for pasting into Suno, the lyrics with the pronunciation fixes in;
// what was copied is kept on the draft (sung), so the song Suno makes from
// it is still known as this draft's. Where nothing can copy, the text is
// selected instead, ready for the device's own Copy.
function copySongLabField(id, field) {
  var draft = getSongLabDraft(id);
  if (!draft || !SONG_LAB_FIELD_NAMES[field] || !draft[field]) return;
  var text = draft[field];
  var respelled = 0;
  if (field === 'lyrics') {
    var sung = songLabSung(draft);
    text = sung.text;
    respelled = sung.count;
    if ((draft.sung || '') !== (respelled ? text : '')) {
      saveSongLabDrafts(songLabDrafts().map(function(item) {
        return item.id === id ? Object.assign({}, item, { sung:respelled ? text : '' }) : item;
      }));
    }
  }
  copyText(text).then(function() {
    showToast('Copied the ' + SONG_LAB_FIELD_NAMES[field] + (respelled ? ', with ' + respelled + (respelled === 1 ? ' word' : ' words') + ' respelled for Suno' : '') + '. Paste it into Suno.');
  }).catch(function() {
    var box = document.querySelector('[data-lab-text="' + id + ':' + field + '"]');
    if (box && window.getSelection) {
      var range = document.createRange();
      range.selectNodeContents(box);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    }
    showToast(box ? 'Couldn’t copy here, so the ' + SONG_LAB_FIELD_NAMES[field] + ' is selected: copy it from there.' : 'Couldn’t copy here. Select the text and copy it instead.');
  });
}

// Into the Lyria form below, when it is switched on.
function useSongLabDraft(id) {
  var draft = getSongLabDraft(id);
  if (!draft) return;
  fillLyriaDraft(draft);
}

function fillLyriaDraft(draft) {
  if (createField('title')) createField('title').value = draft.title;
  if (createField('style')) createField('style').value = draft.style;
  if (createField('lyrics')) createField('lyrics').value = draft.lyrics;
  if (createField('instrumental')) createField('instrumental').checked = false;
  syncCreateForm();
  saveCreateDraft();
  var form = document.getElementById('create-form');
  if (form) form.scrollIntoView({ behavior:motionAllowed() ? 'smooth' : 'auto', block:'start' });
}

function deleteSongLabDraft(id) {
  var draft = getSongLabDraft(id);
  if (!draft || !confirm('Delete the draft “' + (draft.title || 'Untitled') + '”?')) return;
  saveSongLabDrafts(songLabDrafts().filter(function(item) { return item.id !== id; }));
  renderSongLabDrafts();
}

// ─── Rendering ───────────────────────────────────────────────────────────────

function renderSongLabButton() {
  var btn = document.getElementById('lab-btn');
  var ideas = document.getElementById('lab-ideas-btn');
  if (btn) {
    btn.disabled = !!_songLab.busy || !_aiConfig.endpoint;
    btn.classList.toggle('is-busy', _songLab.busy === 'draft');
    btn.textContent = _songLab.busy === 'draft' ? 'Writing…' : 'Write the song';
  }
  if (ideas) {
    ideas.disabled = !!_songLab.busy || !_aiConfig.endpoint;
    ideas.classList.toggle('is-busy', _songLab.busy === 'ideas');
    ideas.textContent = _songLab.busy === 'ideas' ? 'Thinking…' : (_songLab.ideas.length ? 'Give me 3 more' : 'Give me 3 ideas');
  }
}

// Both stay folded; while About me is empty, a line over the form asks for it.
// A sync that arrives while a box is being typed in leaves that box alone.
function renderSongLabTexts() {
  Object.keys(SONG_LAB_TEXTS).forEach(function(field) {
    var box = document.getElementById(SONG_LAB_TEXTS[field].box);
    if (!box) return;
    var text = songLabText(field);
    if (document.activeElement !== box && box.value.trim() !== text) box.value = text;
    renderSongLabTextNote(field, document.activeElement === box ? box.value : text);
  });
}

function openSongLabAbout() {
  var about = document.getElementById('lab-about');
  if (!about) return;
  about.open = true;
  about.scrollIntoView({ behavior:motionAllowed() ? 'smooth' : 'auto', block:'center' });
  document.getElementById('lab-about-text').focus({ preventScroll:true });
}

function renderSongLabTextNote(field, text) {
  var note = document.getElementById(field === 'say' ? 'lab-say-note' : 'lab-about-note');
  if (!note) return;
  if (field === 'say') {
    var fixes = parseSongLabSay(text).length;
    note.textContent = fixes
      ? fixes + (fixes === 1 ? ' word' : ' words') + ' respelled when you copy lyrics for Suno.'
      : 'Respell words Suno sings wrong.';
    return;
  }
  var words = songLabWordCount(text);
  note.textContent = words
    ? words.toLocaleString() + ' word' + (words === 1 ? '' : 's') + '. Every song is written from this.'
    : 'Empty. Your life, for the songs to draw on.';
  note.classList.toggle('is-empty', !words);
  var nudge = document.getElementById('lab-about-nudge');
  if (nudge) nudge.hidden = !!words || !_aiConfig.endpoint;
}

function renderSongLabIdeas() {
  var el = document.getElementById('lab-ideas');
  if (!el) return;
  el.innerHTML = _songLab.ideas.map(function(idea, i) {
    var meta = [idea.who ? 'for ' + idea.who : '', idea.feel || ''].filter(Boolean).join(' · ');
    return '<div class="lab-idea">'
      + '<div class="lab-idea-text"><div class="lab-idea-what">' + esc(idea.what) + '</div>'
      + (meta ? '<div class="lab-idea-meta">' + esc(meta) + '</div>' : '') + '</div>'
      + '<button type="button" class="sec-action" onclick="useSongLabIdea(' + i + ')">Use this</button>'
      + '</div>';
  }).join('');
}

function songLabCount(draft, field) {
  var length = String(draft[field] || '').length;
  var over = length > SUNO_LIMITS[field];
  return '<span class="lab-count' + (over ? ' is-over' : '') + '"' + (over ? ' title="Longer than Suno takes"' : '') + '>'
    + length.toLocaleString() + ' / ' + SUNO_LIMITS[field].toLocaleString() + '</span>';
}

function songLabField(draft, field, label, body) {
  return '<div class="lab-field">'
    + '<div class="lab-field-head"><span class="lab-field-label">' + esc(label) + '</span>' + songLabCount(draft, field)
    + '<button type="button" class="sec-action" onclick="copySongLabField(' + jsq(draft.id) + ', ' + jsq(field) + ')">Copy</button></div>'
    + body
    + '</div>';
}

function songLabMeta(draft) {
  var when = '';
  var at = new Date(draft.at);
  if (!isNaN(at.getTime())) when = at.toLocaleDateString(undefined, { day:'numeric', month:'short' });
  return [draft.language && draft.language !== SONG_LAB_LANGUAGES[0] ? draft.language : '', when,
    draft.change ? 'changed: “' + trimText(draft.change, 60) + '”' : (songLabAsked(draft) ? '“' + trimText(songLabAsked(draft), 60) + '”' : '')]
    .filter(Boolean).join(' · ');
}

function songLabDraftHTML(draft, made) {
  var respelled = songLabSung(draft).count;
  var busy = _songLab.revising === draft.id;
  var badge = made
    ? '<button type="button" class="lab-made" onclick="playTrack(' + jsq(made.id) + ')">' + icon('play') + '<span>In your vault as “' + esc(made.title || 'Untitled') + '”</span></button>'
    : '';
  return '<details class="lab-draft"' + (_songLab.open[draft.id] ? ' open' : '') + ' ontoggle="_songLab.open[' + jsq(draft.id) + '] = this.open">'
    + '<summary class="lab-draft-head">'
    +   '<span class="lab-draft-title">' + esc(draft.title || 'Untitled') + '</span>'
    +   '<span class="lab-draft-meta">' + esc(songLabMeta(draft)) + '</span>'
    + '</summary>'
    + '<div class="lab-draft-body">'
    +   badge
    +   (draft.about ? '<p class="lab-draft-about">' + esc(draft.about) + '</p>' : '')
    +   songLabField(draft, 'style', 'Style of Music', '<div class="lab-field-text" data-lab-text="' + attr(draft.id) + ':style">' + esc(draft.style || '') + '</div>')
    +   songLabField(draft, 'lyrics', 'Lyrics' + (respelled ? ' · ' + respelled + ' respelled for Suno' : ''), '<div class="lab-field-text lab-lyrics" data-lab-text="' + attr(draft.id) + ':lyrics">' + esc(draft.lyrics) + '</div>')
    +   '<div class="lab-draft-actions">'
    +     '<a class="sec-action primary" href="' + SUNO_CREATE_URL + '" target="_blank" rel="noopener">Open Suno</a>'
    +     '<button type="button" class="sec-action" onclick="copySongLabField(' + jsq(draft.id) + ', \'title\')">Copy title</button>'
    +     (lyriaOn() ? '<button type="button" class="sec-action" onclick="useSongLabDraft(' + jsq(draft.id) + ')">Use with Lyria</button>' : '')
    +     (!_coverDemoActive ? projectButton('Add to project', 'addToSongProject("lab",' + JSON.stringify(draft.id) + ')') : '')
    +     '<button type="button" class="sec-action" onclick="deleteSongLabDraft(' + jsq(draft.id) + ')">Delete</button>'
    +   '</div>'
    +   '<form class="pl-sentence-row lab-change" onsubmit="event.preventDefault(); reviseSongLabDraft(' + jsq(draft.id) + ')">'
    +     '<label class="sr-only" for="lab-change-' + attr(draft.id) + '">Ask for a change</label>'
    +     '<input type="text" id="lab-change-' + attr(draft.id) + '" maxlength="500" autocomplete="off" placeholder="Change something: a catchier chorus, more Bikol, a sadder ending"'
    +       ' value="' + attr(_songLab.changes[draft.id] || '') + '" oninput="_songLab.changes[' + jsq(draft.id) + '] = this.value"' + (busy ? ' disabled' : '') + '>'
    +     '<button type="submit" class="sec-action"' + (_songLab.revising ? ' disabled' : '') + '>' + (busy ? 'Rewriting…' : 'Rewrite') + '</button>'
    +   '</form>'
    + '</div>'
    + '</details>';
}

// The drafts still to be made, newest first, then those already songs behind
// one line. All start closed but the one just written or being rewritten
// (openId); what is opened stays open when the page is drawn again.
function renderSongLabDrafts(openId) {
  var el = document.getElementById('lab-drafts');
  if (!el) return;
  if (openId) { _songLab.open = {}; _songLab.open[openId] = true; }
  var rows = songLabDrafts().map(function(draft) { return { draft:draft, made:songLabMadeAs(draft, tracks) }; });
  var made = rows.filter(function(row) { return row.made; });
  var waiting = rows.filter(function(row) { return !row.made; });
  if (openId && made.some(function(row) { return row.draft.id === openId; })) _songLab.made = true;
  var draw = function(row) { return songLabDraftHTML(row.draft, row.made); };
  el.innerHTML = (waiting.length
      ? '<div class="week-label">Your drafts <span class="tidy-count">' + waiting.length + '</span></div>'
        + (_songLab.allDrafts ? waiting : waiting.slice(0, SONG_LAB_DRAFTS_SHOWN)).map(draw).join('')
        + (waiting.length > SONG_LAB_DRAFTS_SHOWN ? '<button type="button" class="create-setup-link tidy-more" onclick="toggleAllSongLabDrafts()">' + (_songLab.allDrafts ? 'Show fewer' : 'Show all ' + waiting.length) + '</button>' : '')
      : '')
    + (made.length
      ? '<details class="lab-draft lab-drafts-made"' + (_songLab.made ? ' open' : '') + ' ontoggle="_songLab.made = this.open"><summary class="lab-draft-head">'
        + '<span class="lab-draft-title">Already songs</span><span class="lab-draft-meta">' + made.length + (made.length === 1 ? ' draft is' : ' drafts are') + ' in your vault</span></summary>'
        + '<div class="lab-draft-list">' + made.map(draw).join('') + '</div></details>'
      : '');
  renderSongLabButton();
}

function toggleAllSongLabDrafts() {
  _songLab.allDrafts = !_songLab.allDrafts;
  renderSongLabDrafts();
}

function renderSongLab() {
  var setup = document.getElementById('lab-setup');
  if (!setup) return;
  var message = _aiConfig.endpoint ? '' : '<strong>Connect the AI worker first.</strong> Claude writes through it, with your keys kept off this page. <button type="button" class="create-setup-link" onclick="openAIWorkerSettings()">Open AI worker settings</button>';
  setup.innerHTML = message;
  setup.hidden = !message;
  hydrateSongLabForm();
  renderSongLabTexts();
  renderSongLabFrom();
  renderSongLabDetails();
  setSongLabStatus(_songLab.status);
  renderSongLabIdeas();
  renderSongLabDrafts();
}
