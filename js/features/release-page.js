// A song's release page (js/data/release-plan.js), opened from the Ready
// for Spotify card, a song's menu or its project: what to settle first, the
// files a distributor wants, the answers its form asks for, then the date,
// the upload and the song's Spotify link. Nothing is sent anywhere from
// here. The answers are kept on the song (track.release), which share links
// leave out; the artist and songwriter names are the same on every release,
// so they sit with the synced settings (appSettings.release).

var _releasePage = { id:'', from:'insights', scroll:0 };
var RELEASE_NEXT = {
  checks:'settle the checks',
  cover:'choose a cover',
  audio:'get the WAV',
  details:'fill in the answers for the form',
  day:'pick a release date',
  uploaded:'upload it to your distributor',
  link:'add its Spotify link once it’s out',
  lyrics:'send its lyrics to Musixmatch'
};

function openReleasePage(id) {
  if (_coverDemoActive || !getVaultTrack(id)) return;
  if (_activeView !== 'release') {
    var main = document.getElementById('app-main');
    _releasePage.from = _activeView;
    _releasePage.scroll = Math.max(main ? main.scrollTop : 0, window.scrollY || 0);
  }
  _releasePage.id = id;
  switchView('release');
  var heading = document.getElementById('rp-title');
  if (heading) heading.focus({ preventScroll:true });
}

// Back to where it was opened, at the same place on the page.
function closeReleasePage() {
  var main = document.getElementById('app-main');
  switchView(_releasePage.from);
  if (main) main.scrollTo({ top:_releasePage.scroll, behavior:'auto' });
  window.scrollTo({ top:_releasePage.scroll, behavior:'auto' });
}

function releaseMenuItem(track) {
  if (_coverDemoActive) return '';
  return '<button role="menuitem" onclick="event.stopPropagation();closeAllCardMenus();openReleasePage(' + jsq(track.id) + ')">Release page</button>';
}

function releaseSongwriter() {
  return String(appSettings && appSettings.release && appSettings.release.songwriter || '');
}

function setReleaseSongwriter(value) {
  appSettings = window.appSettings || appSettings || {};
  appSettings.release = Object.assign({}, appSettings.release, { songwriter:String(value || '').trim().slice(0, 120) });
  window.appSettings = appSettings;
  save('settings', appSettings);
}

// Everything the page shows about one song.
function releasePageInfo(track) {
  var check = vaultReleaseCheck(track, releaseCheckContext());
  var artist = releaseArtistName();
  var songwriter = releaseSongwriter();
  var today = localDayKey(new Date());
  var plan = releasePlan(track, {
    check:check, artist:artist, songwriter:songwriter, today:today,
    cover:!!(songCoverURL(track) || getSongCoverIndex()[track.id])
  });
  return {
    track:track, check:check, plan:plan, title:check.title || track.title || 'Untitled', artist:artist, songwriter:songwriter,
    language:songLanguage(getVersionGroup(track) || [track]), today:today, day:plan.record.day, words:plan.record.words, explicit:plan.record.explicit === true
  };
}

// ── Changes ──────────────────────────────────────────────────────────────

function changeRelease(change) {
  var track = getVaultTrack(_releasePage.id);
  if (!track) return;
  track.release = releaseChange(track, change, Date.now());
  persistTracks();
}

function tickRelease(name, checked) {
  var ticks = {};
  ticks[name] = checked ? Date.now() : 0;
  changeRelease({ ticks:ticks });
  drawReleasePage();
}

function setReleaseWords(value) {
  changeRelease({ words:value });
  drawReleasePage();
}

function setReleaseExplicit(value) {
  changeRelease({ explicit:value === 'yes' ? true : value === 'no' ? false : null });
  drawReleasePage();
}

// A date being typed is a real date from its first digit of the year on,
// so the field itself is left alone, and odd years wait.
function setReleaseDay(value) {
  if (value && !(isReleaseDay(value) && value >= '2020')) return;
  changeRelease({ day:value });
  refreshReleaseProgress();
}

function useSuggestedReleaseDay() {
  var day = suggestReleaseDay(localDayKey(new Date()));
  document.getElementById('rp-day').value = day;
  setReleaseDay(day);
  document.getElementById('rp-day').focus();
}

// The names are typed, so only what depends on them is redrawn: a button
// pressed straight after typing must still be there to take the press.
function setReleaseName(kind, value) {
  if (kind === 'artist') setReleaseArtistName(value);
  else setReleaseSongwriter(value);
  refreshReleaseProgress();
}

function saveReleaseLink() {
  var track = getVaultTrack(_releasePage.id);
  var field = document.getElementById('rp-link');
  if (!track || !field) return;
  var text = field.value.trim();
  var url = spotifyLink(text);
  if (text && !url) {
    document.getElementById('rp-link-note').textContent = 'That isn’t a Spotify song or album link. In Spotify, use Share, then Copy link.';
    return;
  }
  if (url === releaseRecord(track).url) return;
  changeRelease({ url:url });
  drawReleasePage();
  if (url) showToast('“' + (track.title || 'Your song') + '” is marked as out on Spotify');
}

function removeRelease() {
  var track = getVaultTrack(_releasePage.id);
  if (!track || !track.release) return;
  if (!confirm('Clear this song’s release page? Its date, answers and ticks go. The song, its cover and anything you’ve uploaded stay as they are.')) return;
  delete track.release;
  persistTracks();
  drawReleasePage();
  showToast('Release page cleared');
}

function copyReleaseText(kind) {
  var track = getVaultTrack(_releasePage.id);
  if (!track) return;
  var info = releasePageInfo(track);
  var text = {
    title:info.title, artist:info.artist, songwriter:info.songwriter, genre:track.genre || '',
    lyrics:releaseLyrics(getTrackLyrics(track)), link:info.plan.record.url, answers:releaseSheet(track, info)
  }[kind];
  if (!text) { showToast('Nothing to copy yet'); return; }
  copyText(text).then(function() {
    showToast(kind === 'answers' || kind === 'lyrics' ? 'Copied the ' + kind : 'Copied “' + text + '”');
  }, function() {
    showToast('This browser doesn’t allow copying here');
  });
}

// The cover at full size: this device's own file until it is online.
async function downloadSongCoverFile() {
  var track = getVaultTrack(_releasePage.id);
  if (!track) return;
  var entry = getSongCoverIndex()[track.id];
  try {
    var kept = entry && !entry.src ? await (await caches.open(ART_CACHE_NAME)).match(entry.key) : null;
    var blob = await songCoverPicture(kept || await fetch(songCoverURL(track), { credentials:'omit' }));
    downloadBlob(safeFileName(releasePageInfo(track).title) + '-cover.jpg', blob.type, blob);
  } catch (e) {
    console.warn('Cover download failed:', e);
    showToast('The cover couldn’t be downloaded. Check your connection and try again.');
  }
}

// ── Rendering ────────────────────────────────────────────────────────────

function releaseButton(label, call, primary) {
  return '<button type="button" class="sec-action' + (primary ? ' primary' : '') + '" onclick="' + call + '">' + esc(label) + '</button>';
}

function releaseLinkButton(label, url) {
  return '<a class="sec-action" href="' + attr(url) + '" target="_blank" rel="noopener">' + esc(label) + '</a>';
}

function releaseTick(name, label, record) {
  return '<label class="rp-tick"><input type="checkbox" id="rp-tick-' + name + '"' + (record.ticks[name] ? ' checked' : '')
    + ' onchange="tickRelease(\'' + name + '\', this.checked)"><span>' + esc(label) + '</span></label>';
}

// done: true, false, or null for a step that is worth doing but not counted.
function releaseStep(name, title, done, body) {
  return '<section class="rp-step' + (done ? ' is-done' : '') + '" id="rp-step-' + name + '">'
    + '<span class="rp-mark" aria-hidden="true"></span>'
    + '<div class="rp-step-body"><h3>' + esc(title) + (done === null ? ' <span class="rp-optional">Optional</span>' : ' <span class="sr-only rp-state">' + (done ? 'Done' : 'To do') + '</span>') + '</h3>'
    + body + '</div></section>';
}

function releaseField(label, control, copy, note) {
  return '<div class="rp-field"><div class="form-label">' + label + '</div><div class="rp-value">' + control
    + (copy ? '<button type="button" class="sec-action" aria-label="Copy the ' + copy + '" onclick="copyReleaseText(\'' + copy + '\')">Copy</button>' : '')
    + '</div>' + (note ? '<p class="week-note">' + note + '</p>' : '') + '</div>';
}

function releaseChecksHTML(info) {
  var record = info.plan.record;
  return '<ul class="release-items">' + info.check.items.filter(function(item) { return item.key !== 'explicit'; }).map(function(item) {
    var settled = item.level === 'check' && record.ticks[item.key];
    var action = item.level === 'check' && RELEASE_TICKS.indexOf(item.key) !== -1 ? releaseTick(item.key, 'I’ve checked this', record)
      : item.tidy ? releaseButton('Tidy title', 'applyTidyTitle(' + jsq(info.track.id) + ')')
      : item.key === 'plan' ? releaseButton('Go to Insights', 'switchView(\'insights\')')
      : item.key === 'source' ? releaseButton('Edit details', 'openEditTrack(' + jsq(info.track.id) + ')') : '';
    return '<li class="release-item is-' + attr(settled ? 'ok' : item.level) + '"><span class="sr-only">' + RELEASE_LEVEL_LABELS[item.level] + '</span>' + esc(item.text) + action + '</li>';
  }).join('') + '</ul>';
}

function releaseCoverHTML(info) {
  var id = jsq(info.track.id);
  if (!info.plan.steps.cover) {
    return '<p>Distributors want a square picture, 3000 × 3000. Make one, then press “Use as song cover”.</p>'
      + '<div class="rp-actions">' + releaseButton('Make cover', 'openReleaseCover(' + id + ')', true) + '</div>';
  }
  return '<p>3000 × 3000, ready to upload. Its words must match the title and artist name you give the distributor.</p>'
    + '<div class="rp-actions">' + releaseButton('Download cover', 'downloadSongCoverFile()', true) + releaseButton('Change it', 'openReleaseCover(' + id + ')') + '</div>';
}

function releaseAudioHTML(info) {
  var track = info.track;
  if (/\.(wav|flac|aiff?)$/i.test(String(track.fileName || ''))) return '<p>The file in your vault is already full quality.</p>';
  var suno = track.source === 'Suno' || track.madeAt || track.sunoId;
  return '<p>' + (suno
    ? 'The vault has the MP3. Get the WAV on suno.com, not in the phone app, while you’re on Pro or Premier. It may count towards Pro’s 20 downloads a month.'
    : 'The vault has a compressed copy. Use the original WAV or FLAC if you have it.') + '</p>'
    + '<div class="rp-actions">' + (/^[0-9a-f-]{36}$/i.test(String(track.sunoId || '')) ? releaseLinkButton('Open in Suno', 'https://suno.com/song/' + track.sunoId) : '')
    + releaseTick('wav', 'I have the WAV', info.plan.record) + '</div>';
}

function releaseSelect(id, label, options, value, call) {
  return '<select class="form-input" id="' + id + '" aria-label="' + attr(label) + '" onchange="' + call + '">'
    + options.map(function(option) {
      return '<option value="' + attr(option.id) + '"' + (option.id === value ? ' selected' : '') + '>' + esc(option.label) + '</option>';
    }).join('') + '</select>';
}

function releaseDetailsHTML(info) {
  var track = info.track;
  var record = info.plan.record;
  var flag = info.check.items.filter(function(item) { return item.key === 'explicit'; })[0];
  var explicit = record.explicit === true ? 'yes' : record.explicit === false || !flag ? 'no' : '';
  var writerNote = record.words === 'ai'
    ? 'The form wants a real person. With the words made by AI too, check your distributor’s rules on who to name.'
    : 'A real person’s name, never the stage name or an AI tool. It stays in your private vault.';
  return '<p>What the upload form asks for. Copy each one across, or all of them.</p>'
    + '<div class="rp-fields">'
    + releaseField('Title', '<strong>' + esc(info.title) + '</strong>', 'title')
    + releaseField('<label for="rp-artist">Artist name</label>', '<input class="form-input" id="rp-artist" maxlength="120" value="' + attr(info.artist) + '" onchange="setReleaseName(\'artist\', this.value)">', 'artist', 'The same on every release.')
    + releaseField('<label for="rp-songwriter">Songwriter, your legal name</label>', '<input class="form-input" id="rp-songwriter" maxlength="120" autocomplete="name" value="' + attr(info.songwriter) + '" onchange="setReleaseName(\'songwriter\', this.value)">', 'songwriter', writerNote)
    + releaseField('Genre', '<strong>' + esc(track.genre || 'Not set') + '</strong>', track.genre ? 'genre' : '', 'Pick the closest one on the form.')
    + (info.language ? releaseField('Language', '<strong>' + esc(info.language) + '</strong>', '') : '')
    + (hasLyrics(track) ? releaseField('<label for="rp-words">Who wrote the words?</label>',
        releaseSelect('rp-words', 'Who wrote the words?', (record.words ? [] : [{ id:'', label:'Choose…' }]).concat(RELEASE_WORDS), record.words, 'setReleaseWords(this.value)'), '') : '')
    + releaseField('<label for="rp-explicit">Explicit?</label>',
        releaseSelect('rp-explicit', 'Explicit?', (explicit ? [] : [{ id:'', label:'Choose…' }]).concat([{ id:'no', label:'No' }, { id:'yes', label:'Yes' }]), explicit, 'setReleaseExplicit(this.value)'), '', flag ? esc(flag.text) : '')
    + '</div>'
    + '<div class="rp-ai"><div class="form-label">If it asks about AI</div><dl>' + releaseAIAnswers(track, record.words).map(function(answer) {
      return '<div><dt>' + esc(answer.label) + '</dt><dd>' + esc(answer.value) + '</dd></div>';
    }).join('') + '</dl><p class="week-note">Spotify shows these in the song’s credits. If the form asks whether the artist is a person or an AI persona, a stage name for yourself is a person.</p></div>'
    + '<div class="rp-actions">' + releaseButton('Copy all answers', 'copyReleaseText(\'answers\')') + releaseButton('Edit details', 'openEditTrack(' + jsq(track.id) + ')') + '</div>';
}

// Under the date field, on its own so that typing a date isn't interrupted.
function releaseDatesHTML(info) {
  var dates = info.plan.dates;
  var suggested = suggestReleaseDay(info.today);
  var use = releaseButton('Use ' + releaseDayLabel(suggested), 'useSuggestedReleaseDay()');
  if (!dates) {
    return '<p>Give it about four weeks. New music comes out on Fridays, and Spotify wants a song at least 7 days early.</p><div class="rp-actions">' + use + '</div>';
  }
  if (info.plan.steps.uploaded) {
    return '<p>' + (dates.left > 1 ? 'Out in ' + dates.left + ' days, on ' : dates.left === 1 ? 'Out tomorrow, ' : dates.left === 0 ? 'Out today, ' : 'It was due out on ') + releaseDayLabel(info.day) + '.</p>';
  }
  if (dates.passed) return '<p class="rp-warn">That day has passed. Pick a new one.</p><div class="rp-actions">' + use + '</div>';
  if (!dates.canPitch) {
    return '<p class="rp-warn">That’s ' + (dates.left === 0 ? 'today' : dates.left === 1 ? 'tomorrow' : 'only ' + dates.left + ' days away') + '. Spotify wants a song at least 7 days early, or it misses your followers’ Release Radar.</p><div class="rp-actions">' + use + '</div>';
  }
  return '<p>' + (dates.uploadBy >= info.today ? 'Upload it by ' + releaseDayLabel(dates.uploadBy) + ', to leave time for the distributor’s review.' : 'Upload it as soon as you can: the distributor’s review takes some days.')
    + ' Pitch it to Spotify by ' + releaseDayLabel(dates.pitchBy) + '.</p>';
}

// What to finish before uploading, if anything.
function releaseUploadHTML(info) {
  var steps = info.plan.steps;
  var left = [['checks', 'the checks'], ['cover', 'the cover'], ['audio', 'the WAV'], ['details', 'the answers']].filter(function(pair) { return !steps[pair[0]]; }).map(function(pair) { return pair[1]; });
  return left.length && !steps.uploaded ? '<p class="rp-warn">Still to do first: ' + left.join(', ') + '.</p>' : '';
}

function releasePitchHTML(info) {
  var dates = info.plan.dates;
  if (info.plan.stage === 'out' || (dates && dates.left <= 0)) return '<p>Spotify takes pitches only before a song is out.</p>';
  return '<p>' + (!dates ? 'Tell Spotify’s playlist editors about it at least 7 days before it’s out.'
    : dates.canPitch ? 'Tell Spotify’s playlist editors about it by ' + releaseDayLabel(dates.pitchBy) + '. That also puts it on your followers’ Release Radar.'
    : 'You can still pitch it until it’s out, but Spotify wants 7 days.')
    + ' In Spotify for Artists, open Music, then Upcoming. It doesn’t promise a playlist.</p>';
}

function releaseLyricsHTML(info) {
  var id = jsq(info.track.id);
  var timed = hasUsableLyricTimes(info.track);
  return '<p>Spotify gets its lyrics from Musixmatch. ' + (timed ? 'Send the synced file, so they follow the song.' : 'They aren’t timed yet: play the song once with the AI worker connected to get a synced file.') + '</p>'
    + '<div class="rp-actions">' + (timed ? releaseButton('Synced lyrics file', 'downloadLyricsFile(' + id + ', false)') : '')
    + releaseButton('Copy lyrics', 'copyReleaseText(\'lyrics\')') + releaseLinkButton('Open Musixmatch', 'https://www.musixmatch.com/')
    + releaseTick('lyrics', 'I’ve sent them', info.plan.record) + '</div>';
}

function releaseLinkHTML(info) {
  var url = info.plan.record.url;
  return '<p>' + (url ? 'Spotify pays royalties once a song passes 1,000 streams in 12 months.' : 'When it’s out, open it in Spotify, choose Share, then Copy link, and paste it here.') + '</p>'
    + '<div class="rp-value"><input class="form-input" id="rp-link" type="url" inputmode="url" aria-label="Spotify link" placeholder="https://open.spotify.com/track/…" value="' + attr(url) + '" onchange="saveReleaseLink()">'
    + releaseButton('Save', 'saveReleaseLink()') + '</div><p class="week-note" id="rp-link-note" aria-live="polite"></p>';
}

function releaseStatusHTML(info) {
  var plan = info.plan;
  var share = Math.round(plan.done / plan.total * 100);
  return '<div class="rp-stage">' + esc(plan.label) + '</div>'
    + (plan.blocked && plan.stage === 'blocked' ? '' : '<div class="rp-bar" role="img" aria-label="' + plan.done + ' of ' + plan.total + ' steps done"><span style="width:' + share + '%"></span></div>'
      + '<div class="rp-next">' + plan.done + ' of ' + plan.total + ' done' + (plan.next ? '. Next: ' + esc(RELEASE_NEXT[plan.next]) + '.' : '.') + '</div>');
}

function releaseGroup(title, steps) {
  return '<div class="rp-group"><h2 class="week-label">' + esc(title) + '</h2>' + steps.join('') + '</div>';
}

function releasePageHTML(info) {
  var track = info.track;
  var plan = info.plan;
  var url = plan.record.url;
  var head = '<div class="rp-top">' + buildCoverArt(track, 'md', false)
    + '<div class="rp-about"><h1 class="section-title is-hero" id="rp-title" tabindex="-1">' + esc(info.title) + '</h1>'
    + '<div class="section-sub"><span id="rp-by">' + esc(info.artist || 'No artist name yet') + '</span>' + (track.genre ? ' · ' + esc(track.genre) : '') + (Number(track.duration) > 0 ? ' · ' + fmtTime(track.duration) : '') + '</div>'
    + '<div id="rp-status" aria-live="polite">' + releaseStatusHTML(info) + '</div>'
    + (url ? '<div class="rp-actions">' + releaseLinkButton('Open in Spotify', url) + releaseButton('Copy link', 'copyReleaseText(\'link\')') + '</div>' : '')
    + '</div></div>';
  var checks = releaseStep('checks', 'Checks', plan.steps.checks, releaseChecksHTML(info));
  if (plan.stage === 'blocked') return head + releaseGroup('Why not', [checks]);
  return head
    + releaseGroup('Get it ready', [
      checks,
      releaseStep('cover', 'Cover', plan.steps.cover, releaseCoverHTML(info)),
      releaseStep('audio', 'The song as a WAV', plan.steps.audio, releaseAudioHTML(info)),
      releaseStep('details', 'Answers for the form', plan.steps.details, releaseDetailsHTML(info))
    ])
    + releaseGroup('Upload it', [
      releaseStep('day', 'Release date', plan.steps.day, '<input type="date" class="form-input rp-day" id="rp-day" aria-label="Release date" value="' + attr(info.day) + '" oninput="setReleaseDay(this.value)">'
        + '<div id="rp-dates">' + releaseDatesHTML(info) + '</div>'
        + '<p class="week-note">DistroKid’s cheapest plan puts a song out as soon as it’s processed. Choosing a date may need the next plan up, so check before you pay.</p>'),
      releaseStep('uploaded', 'Upload to your distributor', plan.steps.uploaded, '<div id="rp-upload">' + releaseUploadHTML(info) + '</div>'
        + '<p>One take per song, and a few songs at a time: a whole vault at once looks like spam.</p><div class="rp-actions">' + releaseTick('uploaded', 'I’ve uploaded it', plan.record) + '</div>')
    ])
    + releaseGroup('Once it’s uploaded', [
      releaseStep('pitch', 'Pitch it to Spotify', plan.record.ticks.pitch ? true : null, '<div id="rp-pitch">' + releasePitchHTML(info) + '</div>'
        + '<div class="rp-actions">' + releaseLinkButton('Spotify for Artists', 'https://artists.spotify.com/') + releaseTick('pitch', 'I’ve pitched it', plan.record) + '</div>'),
      releaseStep('link', 'Its Spotify link', plan.steps.link, releaseLinkHTML(info))
    ].concat(hasLyrics(track) ? [releaseStep('lyrics', 'Lyrics on Spotify', plan.steps.lyrics, releaseLyricsHTML(info))] : []))
    + (plan.record.started ? '<div class="rp-foot">' + releaseButton('Clear this release page', 'removeRelease()') + '</div>' : '');
}

// The whole page, keeping the reader's place on it.
function drawReleasePage() {
  var el = document.getElementById('release-page');
  if (!el) return;
  var track = getVaultTrack(_releasePage.id);
  var back = '<div><button type="button" class="sec-action" onclick="closeReleasePage()">Back</button></div>';
  if (!track) { el.innerHTML = back + '<p class="section-sub">This song isn’t in your vault any more.</p>'; return; }
  var focused = el.contains(document.activeElement) ? document.activeElement : null;
  el.innerHTML = back + releasePageHTML(releasePageInfo(track));
  if (!focused) return;
  // The same control again: fields have ids, buttons are known by what they do.
  var again = focused.id ? document.getElementById(focused.id) : Array.from(el.querySelectorAll('button')).find(function(button) {
    return button.getAttribute('onclick') === focused.getAttribute('onclick');
  });
  (again || document.getElementById('rp-title')).focus({ preventScroll:true });
}

// Only what follows from the fields being typed in.
function refreshReleaseProgress() {
  var track = getVaultTrack(_releasePage.id);
  if (!track || !document.getElementById('rp-status')) return;
  var info = releasePageInfo(track);
  document.getElementById('rp-status').innerHTML = releaseStatusHTML(info);
  document.getElementById('rp-by').textContent = info.artist || 'No artist name yet';
  [['rp-dates', releaseDatesHTML], ['rp-upload', releaseUploadHTML], ['rp-pitch', releasePitchHTML]].forEach(function(part) {
    var box = document.getElementById(part[0]);
    if (box) box.innerHTML = part[1](info);
  });
  Object.keys(info.plan.steps).forEach(function(name) {
    var step = document.getElementById('rp-step-' + name);
    if (!step) return;
    step.classList.toggle('is-done', info.plan.steps[name]);
    step.querySelector('.rp-state').textContent = info.plan.steps[name] ? 'Done' : 'To do';
  });
}

// The page after something changed elsewhere (another device, the cover or
// edit dialog). A field someone is typing in is not taken from under them.
function renderReleasePage() {
  var el = document.getElementById('release-page');
  var field = document.activeElement;
  if (el && el.contains(field) && field.tagName === 'INPUT' && field.type !== 'checkbox') refreshReleaseProgress();
  else drawReleasePage();
}
