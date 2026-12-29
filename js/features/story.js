// Story clips: a song as a 15- or 30-second vertical video to post as a
// story -- the lyrics big, lighting up word by word as they are sung, with
// the cover, the sound moving under them, and the SonicVault mark. Drawn on a canvas and recorded with
// MediaRecorder while the song plays silently into it, so a 15-second clip
// takes 15 seconds to make. "Listen" plays the same sound and picture first,
// out loud and without recording. Which part of the song, where it ends, text
// wrapping and the recording format are worked out in js/data/story.js.
//
// Every finished clip is also kept on this device -- the last STORY_KEEP of
// them, in Cache Storage (STORY_CLIP_CACHE, which sw.js leaves alone) with
// a list in localStorage.sv_clips -- and listed in the dialog to open,
// share, save or delete. Nothing goes to the vault or the cloud.

var STORY_FONT_DISPLAY = 'Syne, sans-serif';
var STORY_FONT_SANS = '"Space Grotesk", "DM Sans", sans-serif';
var STORY_BARS = 28;
// Where things sit on the 1080x1920 frame. Story and reel screens lay a name
// over the top 220px, a caption and buttons over the bottom 420px, and more
// buttons down the right, so everything worth seeing stays between them.
var STORY_LEFT = 84;
var STORY_TEXT_WIDTH = 880;
var STORY_TOP = 240;
var STORY_COVER = 600;         // the cover's side when it leads
var STORY_THUMB = 210;         // and beside the title when the words lead
var STORY_LYRICS_TOP = 540;    // the words are centred between these
var STORY_LYRICS_BOTTOM = 1270;
var STORY_LYRICS_HEIGHT = 500; // the most the line being sung may take of that
var STORY_BARS_Y = 1362;
var STORY_MARK_Y = 1476;
var STORY_UNSUNG = 'rgba(255, 255, 255, .42)';

var _story = null;           // the open dialog: { trackId, length, start, best, phase, ... }
var _storyScene = null;      // pictures and pre-painted layers for the open song
var _storyBuffer = null;     // { id, buffer }: the open song, decoded once
var _storyRun = null;        // the recording in progress: { cancel }
var _storyWarm = null;       // the recorder being woken: { busy, ready }
var _storyListen = null;     // the clip being listened to: { sound, frame, timer }
var _storyFetch = null;      // { id, ready }: the open song on its way
var STORY_CLIP_CACHE = 'sv-clips-v1';
var _storyClips = null;      // [{ id, trackId, title, start, length, ext, type, size, at }], newest first
var _storyStills = {};       // clip id -> object URL of its still

function storyClipsSupported() {
  var Ctx = window.AudioContext || window.webkitAudioContext;
  var canvas = document.createElement('canvas');
  return !!(window.MediaRecorder && canvas.captureStream && Ctx && Ctx.prototype.createMediaStreamDestination
    && pickStoryFormat(function(type) { return MediaRecorder.isTypeSupported(type); }));
}

function storyTrack() {
  return _story ? getVaultTrack(_story.trackId) : null;
}

function storyDuration(track) {
  if (_storyBuffer && track && _storyBuffer.id === track.id) return _storyBuffer.buffer.duration;
  return Number(track && track.duration) || 0;
}

// Real timings only: words shown at the wrong moment are worse than none.
function storyTimes(track) {
  var sync = getLyricSync(track);
  if (!sync || sync.source === 'unmatched' || !sync.lines.some(Boolean)) return null;
  return resolveLyricTimes(sync.lines, storyDuration(track));
}

function startStoryClip(id) {
  var track = getVaultTrack(id);
  if (!track) { showToast('Only songs in your vault can be made into clips.'); return; }
  if (!track.audioURL && !track.audioData) { showToast('This song has no audio to make a clip from.'); return; }
  if (!storyClipsSupported()) { showToast('This browser can’t record video. Try Chrome or Safari.'); return; }
  resetStoryClip();
  _story = { trackId:id, length:STORY_LENGTHS[0], start:0, best:null, phase:'setup', timing:false, progress:0, url:'', file:null, error:'' };
  pickBestStoryStart();
  openModal('modal-story');
  renderStoryDialog();
  warmStoryRecorder();
  syncKeptStoryClips();
  prepareStoryScene(track).then(drawStoryPreview);
  timeStoryLyrics(track);
}

function closeStoryClip() {
  closeModal('modal-story');
}

// Called by closeModal however the dialog closes (button, Escape, backdrop).
function onStoryClipClosed() {
  resetStoryClip();
}

function resetStoryClip() {
  stopStoryListen();
  if (_storyRun) _storyRun.cancel();
  _storyRun = null;
  releaseStoryResult();
  var video = document.getElementById('story-video');
  if (video && video.getAttribute('src')) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  _story = null;
  _storyScene = null;
  _storyBuffer = null;
}

// Lets go of the clip on show: its video, and its still when this dialog
// made it (a kept clip's still belongs to the list).
function releaseStoryResult() {
  if (!_story) return;
  if (_story.url) URL.revokeObjectURL(_story.url);
  if (_story.poster && _story.ownPoster) URL.revokeObjectURL(_story.poster);
  _story.url = '';
  _story.file = null;
  _story.poster = '';
  _story.ownPoster = false;
  _story.clipId = '';
  _story.viewing = null;
}

function pickBestStoryStart() {
  var track = storyTrack();
  if (!track) return;
  _story.best = pickStoryStart(parseLyricSheet(getTrackLyrics(track)), storyTimes(track), storyDuration(track), _story.length);
  _story.start = _story.best.start;
}

// How long the clip will really run, and how its sound fades: near the length
// asked for, ending on a finished line.
function storyClipEnd() {
  var track = storyTrack();
  return pickStoryEnd(storyTimes(track), _story.start, _story.length, storyDuration(track));
}

// Length and start can be changed before a clip is made, or after one failed.
function storyEditable() {
  return !!(_story && (_story.phase === 'setup' || _story.phase === 'error'));
}

function isBestStoryStart() {
  return !!(_story && _story.best && Math.abs(_story.start - _story.best.start) < .25);
}

// Lyrics with no timings yet are timed first (the same request playing the
// song makes), so the words land when they are sung.
async function timeStoryLyrics(track) {
  if (!hasLyrics(track) || getLyricSync(track) || !lyricSyncEndpoint() || _lyricSyncFailed[track.id]) return;
  if (!/^https:\/\/res\.cloudinary\.com\//.test(track.audioURL || '') || navigator.onLine === false) return;
  _story.timing = true;
  renderStoryDialog();
  if (!_lyricSyncJobs[track.id]) {
    await requestLyricSync(track);
  } else {
    for (var waited = 0; _lyricSyncJobs[track.id] && waited < LYRIC_SYNC_TIMEOUT_MS; waited += 500) {
      await new Promise(function(resolve) { setTimeout(resolve, 500); });
    }
  }
  if (!_story || _story.trackId !== track.id) return;
  _story.timing = false;
  pickBestStoryStart();
  renderStoryDialog();
  await prepareStoryScene(track);
  drawStoryPreview();
}

// ── Painting ──────────────────────────────────────────────────────────

function storyCanvas(w, h) {
  var canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

function loadStoryImage(src) {
  return new Promise(function(resolve) {
    if (!src) { resolve(null); return; }
    var img = new Image();
    img.onload = function() { resolve(img); };
    img.onerror = function() { resolve(null); };
    img.src = src;
  });
}

// The page's own fonts, so the clip matches the app. A font that doesn't
// load in time falls back to the system's.
function loadStoryFonts() {
  if (!document.fonts || !document.fonts.load) return Promise.resolve();
  var loads = Promise.all(['800 80px Syne', '700 60px "Space Grotesk"', '500 40px "Space Grotesk"'].map(function(font) {
    return document.fonts.load(font).catch(function() {});
  }));
  return Promise.race([loads, new Promise(function(resolve) { setTimeout(resolve, 2500); })]);
}

function storyRoundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function storyBloom(g, x, y, r, color, alpha) {
  var grad = g.createRadialGradient(x, y, 0, x, y, r);
  grad.addColorStop(0, hslWithAlpha(color, alpha));
  grad.addColorStop(1, hslWithAlpha(color, 0));
  g.fillStyle = grad;
  g.fillRect(x - r, y - r, r * 2, r * 2);
}

// The backdrop, painted once a song: the cover blown up and blurred (or the
// generated cover's colours), darkened so white words read on any art. The
// blur is the art shrunk to a few pixels and stretched back, because canvas
// filters are missing in Safari.
function paintStoryBackground(art, palette, words) {
  var W = STORY_WIDTH;
  var H = STORY_HEIGHT;
  var c = storyCanvas(W, H);
  var g = c.getContext('2d');
  g.fillStyle = palette.c;
  g.fillRect(0, 0, W, H);
  if (art) {
    var w = art.naturalWidth || art.width;
    var h = art.naturalHeight || art.height;
    var sw = Math.min(w, h * 9 / 16);
    var mid = storyCanvas(54, 96);
    mid.getContext('2d').drawImage(art, (w - sw) / 2, 0, sw, h, 0, 0, 54, 96);
    var small = storyCanvas(14, 24);
    small.getContext('2d').drawImage(mid, 0, 0, 14, 24);
    var up = storyCanvas(135, 240);
    var ug = up.getContext('2d');
    ug.imageSmoothingQuality = 'high';
    ug.drawImage(small, 0, 0, 135, 240);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(up, 0, 0, W, H);
  }
  storyBloom(g, W * .18, H * .2, W * .95, palette.a, art ? .28 : .6);
  storyBloom(g, W * .9, H * .72, W * 1.05, palette.b, art ? .22 : .5);
  var shade = g.createLinearGradient(0, 0, 0, H);
  // Darker sooner when the words lead: they start a third of the way down.
  shade.addColorStop(0, 'rgba(5, 6, 12, ' + (words ? .36 : .28) + ')');
  shade.addColorStop(words ? .3 : .45, 'rgba(5, 6, 12, ' + (words ? .56 : .42) + ')');
  shade.addColorStop(1, 'rgba(5, 6, 12, .86)');
  g.fillStyle = shade;
  g.fillRect(0, 0, W, H);
  return c;
}

// The cover with its shadow, `size` across, painted once and drawn every
// frame. Without real art, the generated cover's blooms and monogram.
function paintStoryCover(track, art, palette, size) {
  var pad = Math.round(size * .14);
  var radius = size * .0625;
  var c = storyCanvas(size + pad * 2, size + pad * 2);
  var g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.save();
  g.shadowColor = 'rgba(0, 0, 0, .55)';
  g.shadowBlur = size * .125;
  g.shadowOffsetY = size * .053;
  storyRoundRect(g, pad, pad, size, size, radius);
  g.fillStyle = palette.c;
  g.fill();
  g.restore();
  g.save();
  storyRoundRect(g, pad, pad, size, size, radius);
  g.clip();
  if (art) {
    g.drawImage(art, pad, pad, size, size);
  } else {
    storyBloom(g, pad + size * .25, pad + size * .22, size * .95, palette.a, .9);
    storyBloom(g, pad + size * .88, pad + size * .82, size * .85, palette.b, .8);
    g.font = '800 ' + Math.round(size * .33) + 'px ' + STORY_FONT_DISPLAY;
    g.textAlign = 'left';
    g.fillStyle = 'rgba(255, 255, 255, .92)';
    g.fillText(getTrackMonogram(track.title), pad + size * .09, pad + size * .9);
  }
  g.restore();
  storyRoundRect(g, pad + 1, pad + 1, size - 2, size - 2, radius - 1);
  g.strokeStyle = 'rgba(255, 255, 255, .14)';
  g.lineWidth = 2;
  g.stroke();
  return c;
}

// Every sung line as its words, each with when it is sung. Words nobody has
// timed are spread through their line (karaokeWords, js/data/lyric-sync.js).
function storyLyricWords(track, lines, times) {
  var sync = getLyricSync(track);
  var offsets = lyricWordOffsets(getTrackLyrics(track)).offsets;
  return lines.map(function(line, i) {
    var starts = sync && sync.words ? sync.words.slice(offsets[i], offsets[i] + lyricWordsOf(line).length) : null;
    return karaokeWords(line, times[i], starts);
  });
}

// The line under the title, longest first: the genre with every mood, with
// the first mood, or alone. The first that fits its place is drawn whole.
function storySubtitles(track) {
  var genre = String(track.genre || '').trim();
  var mood = String(track.mood || '').trim();
  return [mood, mood.split(',')[0].trim(), ''].map(function(text) { return [genre, text].filter(Boolean).join(' · '); }).filter(Boolean);
}

async function prepareStoryScene(track) {
  var palette = getCoverPalette(track);
  var images = await Promise.all([loadStoryImage(getArtURL(track.id)), loadStoryImage('assets/icons/sonicvault-mark.svg'), loadStoryFonts()]);
  if (!_story || _story.trackId !== track.id) return;
  var art = images[0];
  var times = storyTimes(track);
  var lines = sungLyricLines(getTrackLyrics(track));
  if (times && times.length !== lines.length) times = null;
  _storyScene = {
    trackId:track.id,
    palette:palette,
    logo:images[1],
    background:paintStoryBackground(art, palette, !!times),
    cover:paintStoryCover(track, art, palette, STORY_COVER),
    thumb:paintStoryCover(track, art, palette, STORY_THUMB),
    title:String(track.title || 'Untitled'),
    subs:storySubtitles(track),
    lines:lines,
    times:times,
    words:times ? storyLyricWords(track, lines, times) : null,
    layout:null,
    // Without words to follow -- untimed lyrics, or a stretch with no
    // singing -- the clip carries what the song is about instead.
    caption:getTrackSummary(track),
    wrapped:{}
  };
}

function storyWrap(g, scene, text, font, maxLines, width) {
  var key = font + '|' + maxLines + '|' + width + '|' + text;
  if (!scene.wrapped[key]) {
    g.font = font;
    scene.wrapped[key] = wrapStoryText(text, function(s) { return g.measureText(s).width; }, width, maxLines);
  }
  return scene.wrapped[key];
}

// Lines of text from x (centred on it when the canvas is set to centre);
// returns the last baseline.
function drawStoryText(g, scene, text, font, x, y, lineHeight, style, maxLines, width) {
  var lines = storyWrap(g, scene, text, font, maxLines, width || STORY_TEXT_WIDTH);
  g.font = font;
  g.fillStyle = style;
  lines.forEach(function(line, n) { g.fillText(line, x, y + n * lineHeight); });
  return y + Math.max(0, lines.length - 1) * lineHeight;
}

// The subtitle for a place `width` across, or '' without one.
function storySubtitle(g, scene, font, width) {
  g.font = font;
  var fits = scene.subs.filter(function(text) { return g.measureText(text).width <= width; });
  return fits[0] || scene.subs[scene.subs.length - 1] || '';
}

// The lines a clip shows, at one type size, each broken into rows of words.
function storyLyricLayout(g, scene, shown) {
  var key = shown.first + '-' + shown.last;
  if (scene.layout && scene.layout.key === key) return scene.layout;
  function measure(text) { return g.measureText(text).width; }
  g.font = '700 100px ' + STORY_FONT_SANS;
  var size = pickStoryLyricSize(scene.lines.slice(shown.first, shown.last + 1), measure, STORY_TEXT_WIDTH, STORY_LYRICS_HEIGHT);
  var font = '700 ' + size + 'px ' + STORY_FONT_SANS;
  g.font = font;
  var rows = {};
  for (var i = shown.first; i <= shown.last; i++) rows[i] = wrapStoryWords(scene.words[i], measure, STORY_TEXT_WIDTH);
  scene.layout = { key:key, size:size, font:font, leading:size * STORY_LYRIC_LEADING, rows:rows };
  return scene.layout;
}

// One line in big type, lighting up word by word: white once sung, filling
// from the left while it is held.
function drawStoryLyric(g, layout, index, y, songT, alpha) {
  g.font = layout.font;
  g.globalAlpha = alpha;
  layout.rows[index].forEach(function(row, n) {
    row.forEach(function(word) {
      var x = STORY_LEFT + word.x;
      var sung = (songT + .08 - word.start) / Math.max(.12, Math.min(1.2, word.end - word.start));
      if (sung <= 0) g.fillStyle = STORY_UNSUNG;
      else if (sung >= 1) g.fillStyle = '#fff';
      else {
        var fill = g.createLinearGradient(x, 0, x + word.width, 0);
        fill.addColorStop(Math.max(0, sung - .12), '#fff');
        fill.addColorStop(Math.min(1, sung + .12), STORY_UNSUNG);
        g.fillStyle = fill;
      }
      g.fillText(word.text, x, y + n * layout.leading);
    });
  });
  g.globalAlpha = 1;
}

// The line being sung, with the next one small underneath, centred together
// in their part of the frame. The line before is gone before the new one is
// in, so the two are never read on top of each other.
function drawStoryLyrics(g, scene, shown, songT) {
  var layout = storyLyricLayout(g, scene, shown);
  var nextFont = '500 50px ' + STORY_FONT_SANS;
  function next(i) { return i < shown.last ? storyWrap(g, scene, scene.lines[i + 1], nextFont, 2, STORY_TEXT_WIDTH) : []; }
  function top(i) {
    var height = layout.rows[i].length * layout.leading + (next(i).length ? 34 + next(i).length * 62 : 0);
    return STORY_LYRICS_TOP + Math.max(0, (STORY_LYRICS_BOTTOM - STORY_LYRICS_TOP - height) / 2) + layout.size * .82;
  }
  var at = storyLineAt(scene.times, shown, songT);
  var arrive = Math.max(0, Math.min(1, (songT - at.since) / .36));
  if (arrive < .4) drawStoryLyric(g, layout, at.index - 1, top(at.index - 1) - 70 * arrive, songT, 1 - arrive / .4);
  var show = Math.max(0, (arrive - .3) / .7);
  var y = top(at.index) + 34 * Math.pow(1 - show, 2);
  drawStoryLyric(g, layout, at.index, y, songT, show);
  if (next(at.index).length) {
    g.globalAlpha = show;
    drawStoryText(g, scene, scene.lines[at.index + 1], nextFont, STORY_LEFT, y + (layout.rows[at.index].length - 1) * layout.leading + layout.size * .34 + 66, 62, 'rgba(255, 255, 255, .5)', 2);
    g.globalAlpha = 1;
  }
}

// Bars that move with the music, low notes in the middle.
function drawStoryBars(g, scene, levels, mid) {
  var n = levels.length;
  var total = n * 2;
  var width = 800;
  var step = width / total;
  var x0 = (STORY_WIDTH - width) / 2 + step / 2;
  if (scene.barCtx !== g) {
    var fill = g.createLinearGradient(x0, 0, x0 + width, 0);
    fill.addColorStop(0, scene.palette.b);
    fill.addColorStop(.5, scene.palette.accent || scene.palette.a);
    fill.addColorStop(1, scene.palette.b);
    scene.barFill = fill;
    scene.barCtx = g;
  }
  g.strokeStyle = scene.barFill;
  g.lineWidth = step * .56;
  g.lineCap = 'round';
  g.beginPath();
  for (var b = 0; b < total; b++) {
    var level = levels[b < n ? n - 1 - b : b - n] || 0;
    var h = 6 + level * 110;
    var x = x0 + b * step;
    g.moveTo(x, mid - h / 2);
    g.lineTo(x, mid + h / 2);
  }
  g.stroke();
}

function drawStoryMark(g, scene, baseline) {
  var label = 'SonicVault';
  var size = 54;
  var gap = 16;
  g.font = '700 34px ' + STORY_FONT_DISPLAY;
  var x = (STORY_WIDTH - (size + gap + g.measureText(label).width)) / 2;
  g.globalAlpha = .82;
  if (scene.logo) g.drawImage(scene.logo, x, baseline - 39, size, size);
  g.textAlign = 'left';
  g.fillStyle = '#fff';
  g.fillText(label, x + size + gap, baseline);
  g.textAlign = 'center';
  g.globalAlpha = 1;
}

// When the words lead: a small cover beside the title, and the lyrics big.
function drawStoryWordsLook(g, scene, shown, songT, level) {
  var mid = STORY_TOP + STORY_THUMB / 2;
  var side = scene.thumb.width * (1 + level * .03);
  g.drawImage(scene.thumb, STORY_LEFT + STORY_THUMB / 2 - side / 2, mid - side / 2, side, side);
  g.textAlign = 'left';
  var x = STORY_LEFT + STORY_THUMB + 38;
  var width = STORY_LEFT + STORY_TEXT_WIDTH - x;
  var titleFont = '800 56px ' + STORY_FONT_DISPLAY;
  if (storyWrap(g, scene, scene.title, titleFont, 0, width).length > 2) titleFont = '800 44px ' + STORY_FONT_DISPLAY;
  var rows = storyWrap(g, scene, scene.title, titleFont, 2, width).length;
  var subFont = '500 34px ' + STORY_FONT_SANS;
  var sub = storySubtitle(g, scene, subFont, width);
  // The title and the line under it, centred on the cover.
  var y = drawStoryText(g, scene, scene.title, titleFont, x, mid - (rows - 1) * 32 - (sub ? 8 : -18), 64, '#fff', 2, width);
  if (sub) drawStoryText(g, scene, sub, subFont, x, y + 54, 40, 'rgba(255, 255, 255, .72)', 1, width);
  drawStoryLyrics(g, scene, shown, songT);
  g.textAlign = 'center';
}

// When there are no words to follow: the cover big, and what the song is.
function drawStoryCoverLook(g, scene, level) {
  var W = STORY_WIDTH;
  var mid = STORY_TOP + STORY_COVER / 2;
  storyBloom(g, W / 2, mid, STORY_COVER * (.78 + level * .3), scene.palette.a, .14 + level * .24);
  var side = scene.cover.width * (1 + level * .03);
  g.drawImage(scene.cover, (W - side) / 2, mid - side / 2, side, side);
  var y = drawStoryText(g, scene, scene.title, '800 70px ' + STORY_FONT_DISPLAY, W / 2, STORY_TOP + STORY_COVER + 112, 80, '#fff', 2);
  var subFont = '500 34px ' + STORY_FONT_SANS;
  var sub = storySubtitle(g, scene, subFont, STORY_TEXT_WIDTH);
  if (sub) y = drawStoryText(g, scene, sub, subFont, W / 2, y + 54, 42, 'rgba(255, 255, 255, .72)', 1);
  if (scene.caption) drawStoryText(g, scene, scene.caption, '500 42px ' + STORY_FONT_SANS, W / 2, y + 80, 56, 'rgba(255, 255, 255, .88)', 3);
}

// One frame: t seconds into a clip that starts clipStart seconds into the song.
function drawStoryFrame(g, scene, clipStart, t, clipLength, levels) {
  var W = STORY_WIDTH;
  var level = levels.reduce(function(sum, v) { return sum + v; }, 0) / Math.max(1, levels.length);
  var shown = scene.words ? storyLineWindow(scene.times, clipStart, clipLength) : null;
  g.globalAlpha = 1;
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.drawImage(scene.background, 0, 0);
  if (shown) drawStoryWordsLook(g, scene, shown, clipStart + t, level);
  else drawStoryCoverLook(g, scene, level);
  drawStoryBars(g, scene, levels, STORY_BARS_Y);
  drawStoryMark(g, scene, STORY_MARK_Y);

  var fade = storyFade(t, clipLength);
  if (fade < 1) {
    g.globalAlpha = 1 - fade;
    g.fillStyle = '#05060c';
    g.fillRect(0, 0, W, STORY_HEIGHT);
    g.globalAlpha = 1;
  }
}

// Bar heights for a still: a gentle fall from the low notes outwards.
function storyStillLevels(n) {
  var out = [];
  for (var i = 0; i < n; i++) out.push(.16 + .5 * Math.pow(1 - i / n, 1.3) * (.65 + .35 * Math.abs(Math.sin(i * 1.9))));
  return out;
}

// The dialog's preview: a still from the clip, partway through the first
// line it shows.
function drawStoryPreview() {
  var canvas = document.getElementById('story-canvas');
  var scene = _storyScene;
  if (!canvas || !scene || !_story || scene.trackId !== _story.trackId || _story.phase === 'recording' || _story.phase === 'done') return;
  var length = storyClipEnd().length;
  var shown = scene.times && storyLineWindow(scene.times, _story.start, length);
  var t = Math.min(2, length / 2);
  if (shown) {
    var line = scene.times[shown.first];
    t = Math.max(.1, Math.min(length - 1, line[0] - _story.start + Math.min(3, line[1] - line[0]) * .6));
  }
  drawStoryFrame(canvas.getContext('2d'), scene, _story.start, t, length, storyStillLevels(STORY_BARS));
}

// ── Recording ─────────────────────────────────────────────────────────

function decodeStoryAudio(data) {
  return new Promise(function(resolve, reject) {
    var pending = _audioContext.decodeAudioData(data, resolve, reject);
    if (pending && pending.then) pending.then(resolve, reject);
  });
}

// The open song, decoded: once, however many of Listen and Make ask for it.
function loadStoryAudio(track) {
  if (_storyBuffer && _storyBuffer.id === track.id) return Promise.resolve(_storyBuffer.buffer);
  if (_storyFetch && _storyFetch.id === track.id) return _storyFetch.ready;
  var fetching = _storyFetch = { id:track.id, ready:null };
  fetching.ready = fetchStoryAudio(track).then(function(buffer) {
    if (_storyFetch === fetching) _storyFetch = null;
    if (_story && _story.trackId === track.id) _storyBuffer = { id:track.id, buffer:buffer };
    return buffer;
  }, function(e) {
    if (_storyFetch === fetching) _storyFetch = null;
    throw e;
  });
  return fetching.ready;
}

async function fetchStoryAudio(track) {
  var src = track.audioURL || track.audioData;
  // Tagged like the waveform sweep: sw.js hands over a cached copy when it
  // has one and otherwise fetches without caching.
  if (/^https?:/.test(src)) src += (src.indexOf('?') === -1 ? '?' : '&') + 'sv-wave=1';
  var response = await fetch(src, { mode:'cors' });
  if (!response.ok) throw new Error('Couldn’t download the song (' + response.status + ').');
  return decodeStoryAudio(await response.arrayBuffer());
}

// The clip's stretch of the song, faded as the clip fades, into `out`: the
// recorder, or the speakers when listening. begin() starts it and returns
// the moment, on the audio clock, that the clip's first frame belongs to.
function makeStorySound(ctx, buffer, out) {
  var source = ctx.createBufferSource();
  var gain = ctx.createGain();
  var analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = .78;
  source.buffer = buffer;
  source.connect(gain);
  gain.connect(analyser);
  analyser.connect(out);
  var freq = new Uint8Array(analyser.frequencyBinCount);
  return {
    begin:function(clipStart, clipLength, fade) {
      var t0 = ctx.currentTime + .15;
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(1, t0 + .3);
      gain.gain.setValueAtTime(1, t0 + Math.max(.3, clipLength - fade));
      gain.gain.linearRampToValueAtTime(0, t0 + clipLength);
      source.start(t0, clipStart, clipLength);
      return t0;
    },
    levels:function() {
      analyser.getByteFrequencyData(freq);
      return storyBarLevels(freq, STORY_BARS);
    },
    stop:function() {
      try { source.stop(); } catch (e) {}
      [source, gain, analyser].forEach(function(node) { try { node.disconnect(); } catch (e) {} });
    }
  };
}

// ── Listening first ───────────────────────────────────────────────────

// Plays the clip as it stands in the dialog, words and all, so its start
// and end can be judged before spending the time to record it.
async function toggleStoryListen() {
  if (_storyListen) { stopStoryListen(); drawStoryPreview(); return; }
  var track = storyTrack();
  if (!track || !storyEditable() || _story.timing) return;
  var listen = _storyListen = { sound:null, frame:0, timer:null };
  renderStoryListen();
  pausePlayerForStory();
  var Ctx = window.AudioContext || window.webkitAudioContext;
  if (!_audioContext) _audioContext = new Ctx();
  try {
    // First, while the tap still counts as a gesture.
    _audioContext.resume().catch(function() {});
    var buffer = await loadStoryAudio(track);
    if (_storyListen !== listen) return;
    if (!_storyScene || _storyScene.trackId !== track.id) await prepareStoryScene(track);
    if (_storyListen !== listen) return;
    playStoryListen(listen, buffer);
  } catch (e) {
    if (_storyListen !== listen) return;
    console.warn('Story clip not played:', e);
    stopStoryListen();
    showToast('Couldn’t play the song. Check your connection and try again.');
  }
}

// The vault's player and the clip never play over each other.
function pausePlayerForStory() {
  if (typeof singerClock === 'function' && singerClock() !== _audio) singerClock().pause();
  if (_isPlaying) togglePlayback();
  if (!pausePlayerForStory.bound) {
    pausePlayerForStory.bound = true;
    onPlayerEvent('play', function() {
      if (!_storyListen) return;
      stopStoryListen();
      drawStoryPreview();
    });
  }
}

function playStoryListen(listen, buffer) {
  var ctx = _audioContext;
  var scene = _storyScene;
  var clipStart = _story.start = Math.min(_story.start, Math.max(0, buffer.duration - 1));
  var end = storyClipEnd();
  var clipLength = Math.max(1, Math.min(end.length, buffer.duration - clipStart));
  var g = document.getElementById('story-canvas').getContext('2d');
  var volume = ctx.createGain();
  volume.gain.value = typeof _userVolume === 'number' ? _userVolume : 1;
  volume.connect(ctx.destination);
  var sound = listen.sound = makeStorySound(ctx, buffer, volume);
  var t0 = sound.begin(clipStart, clipLength, end.fade);
  renderStoryListen();
  function frame() {
    if (_storyListen !== listen || listen.sound !== sound) return;
    var t = Math.max(0, ctx.currentTime - t0);
    if (t >= clipLength) {
      stopStoryListen();
      drawStoryPreview();
      return;
    }
    drawStoryFrame(g, scene, clipStart, t, clipLength, sound.levels());
    paintStoryProgress(t / clipLength);
    listen.frame = requestAnimationFrame(frame);
  }
  frame();
}

function silenceStoryListen(listen) {
  cancelAnimationFrame(listen.frame);
  clearTimeout(listen.timer);
  if (listen.sound) listen.sound.stop();
  listen.sound = null;
}

function stopStoryListen() {
  if (!_storyListen) return;
  silenceStoryListen(_storyListen);
  _storyListen = null;
  renderStoryListen();
}

// The start or length changed while listening: quiet at once, and on again
// from the new place when the slider rests. (Still loading, it will read
// the new place when it starts.)
function restartStoryListen() {
  var listen = _storyListen;
  if (!listen || (!listen.sound && !listen.timer)) return;
  silenceStoryListen(listen);
  listen.timer = setTimeout(function() {
    listen.timer = null;
    if (_storyListen === listen && _storyBuffer) playStoryListen(listen, _storyBuffer.buffer);
  }, 250);
}

function renderStoryListen() {
  var btn = document.getElementById('story-listen');
  var loading = !!_storyListen && !_storyListen.sound && !_storyListen.timer;
  if (btn) {
    btn.innerHTML = icon(_storyListen ? 'stop' : 'play') + '<span>' + (loading ? 'Loading…' : _storyListen ? 'Stop' : 'Listen') + '</span>';
    btn.setAttribute('aria-label', _storyListen ? 'Stop listening' : 'Listen to this part of the song');
  }
  var progress = document.getElementById('story-progress');
  if (progress && (!_story || _story.phase !== 'recording')) {
    progress.hidden = !_storyListen || loading;
    if (progress.hidden) paintStoryProgress(0);
  }
}

function paintStoryProgress(part) {
  var bar = document.querySelector('#story-progress span');
  if (bar) bar.style.width = Math.round(Math.min(1, part) * 100) + '%';
}

// The first recording after the app opens has to wake the device's video
// encoder. That takes a few seconds (2.5 in Chrome on a PC) and every frame
// drawn meanwhile is lost, so the clip used to freeze near its start. A
// throwaway recording is made as the dialog opens instead: the recorder's
// 'start' event comes with its first encoded data, which is when it is
// awake. Resolves either way -- a clip that might stall beats no clip.
var STORY_WARM_LEAST_MS = 600;    // Safari sends 'start' at once, awake or not
var STORY_WARM_MOST_MS = 6000;

function warmStoryRecorder() {
  if (_storyWarm && _storyWarm.busy) return _storyWarm.ready;
  var warm = _storyWarm = { busy:true, ready:null };
  warm.ready = new Promise(function(resolve) {
    var began = Date.now();
    var stream = null;
    var recorder = null;
    var painting = null;
    var limit = null;
    function done() {
      if (!warm.busy) return;
      warm.busy = false;
      clearInterval(painting);
      clearTimeout(limit);
      try { if (recorder && recorder.state !== 'inactive') recorder.stop(); } catch (e) {}
      if (stream) stream.getTracks().forEach(function(track) { track.stop(); });
      resolve();
    }
    try {
      var canvas = storyCanvas(STORY_WIDTH, STORY_HEIGHT);
      var g = canvas.getContext('2d');
      var shade = 0;
      var paint = function() {
        shade = (shade + 7) % 60;
        g.fillStyle = 'rgb(' + shade + ', ' + shade + ', ' + shade + ')';
        g.fillRect(0, 0, STORY_WIDTH, STORY_HEIGHT);
      };
      paint();
      stream = canvas.captureStream(30);
      recorder = new MediaRecorder(stream, {
        mimeType:pickStoryFormat(function(type) { return MediaRecorder.isTypeSupported(type); }).type,
        videoBitsPerSecond:5000000
      });
      recorder.onstart = function() { setTimeout(done, Math.max(0, STORY_WARM_LEAST_MS - (Date.now() - began))); };
      recorder.onerror = done;
      limit = setTimeout(done, STORY_WARM_MOST_MS);
      painting = setInterval(paint, 33);
      recorder.start(100);
    } catch (e) {
      done();
    }
  });
  return warm.ready;
}

// Plays the clip's stretch of the song into a recorder alongside the
// canvas, drawing each frame as it goes. end: how long the clip runs and how
// its sound fades (pickStoryEnd). Resolves with { blob, format }.
function recordStoryClip(buffer, scene, clipStart, end) {
  return new Promise(function(resolve, reject) {
    var ctx = _audioContext;
    var canvas = document.getElementById('story-canvas');
    var g = canvas.getContext('2d');
    var clipLength = Math.max(1, Math.min(end.length, buffer.duration - clipStart));
    var format = pickStoryFormat(function(type) { return MediaRecorder.isTypeSupported(type); });
    // Into the recording only: nothing plays out loud.
    var dest = ctx.createMediaStreamDestination();
    var sound = makeStorySound(ctx, buffer, dest);
    var video = canvas.captureStream(30);
    var stream = new MediaStream(video.getVideoTracks().concat(dest.stream.getAudioTracks()));
    var recorder = new MediaRecorder(stream, { mimeType:format.type, videoBitsPerSecond:5000000, audioBitsPerSecond:160000 });
    var chunks = [];
    var cancelled = false;
    var finished = false;
    var lastSecond = -1;

    function cleanup() {
      sound.stop();
      stream.getTracks().forEach(function(track) { track.stop(); });
      video.getTracks().forEach(function(track) { track.stop(); });
    }
    function finish() {
      if (finished) return;
      finished = true;
      if (recorder.state !== 'inactive') recorder.stop();
      else cleanup();
    }
    recorder.ondataavailable = function(e) { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.onstop = function() {
      cleanup();
      if (cancelled) reject({ cancelled:true });
      else resolve({ blob:new Blob(chunks, { type:format.type.split(';')[0] }), format:format });
    };
    recorder.onerror = function(e) {
      cancelled = true;
      cleanup();
      reject(e && e.error || new Error('The recording failed.'));
    };
    _storyRun = { cancel:function() { cancelled = true; finish(); } };

    drawStoryFrame(g, scene, clipStart, 0, clipLength, storyBarLevels(null, STORY_BARS));
    recorder.start(1000);
    var t0 = sound.begin(clipStart, clipLength, end.fade);

    function frame() {
      if (finished) return;
      var t = Math.max(0, ctx.currentTime - t0);
      drawStoryFrame(g, scene, clipStart, Math.min(t, clipLength), clipLength, sound.levels());
      if (_story) {
        _story.progress = Math.min(1, t / clipLength);
        if (Math.floor(t) !== lastSecond) {
          lastSecond = Math.floor(t);
          renderStoryProgress(t, clipLength);
        }
      }
      if (t >= clipLength + .1) { finish(); return; }
      // Hidden pages get no animation frames; a timer keeps the clip going.
      if (document.hidden) setTimeout(frame, 33);
      else requestAnimationFrame(frame);
    }
    frame();
  });
}

async function makeStoryClip() {
  var track = storyTrack();
  if (!track || !storyEditable() || _story.timing) return;
  stopStoryListen();
  var making = _story.making = {};
  // Closed, or cancelled before the recording began.
  function gone() { return !_story || _story.making !== making; }
  var Ctx = window.AudioContext || window.webkitAudioContext;
  if (!_audioContext) _audioContext = new Ctx();
  // First, while the tap still counts as a gesture: browsers keep audio
  // suspended until the page is touched.
  try { await _audioContext.resume(); } catch (e) {}
  if (gone()) return;
  _story.phase = 'loading';
  _story.waking = false;
  _story.error = '';
  renderStoryDialog();
  try {
    var buffer = await loadStoryAudio(track);
    if (gone()) return;
    if (!_storyScene || _storyScene.trackId !== track.id) await prepareStoryScene(track);
    if (gone()) return;
    // The real length may differ from the stored one.
    _story.start = Math.min(_story.start, Math.max(0, buffer.duration - _story.length));
    if (_storyWarm && _storyWarm.busy) {
      _story.waking = true;
      renderStoryDialog();
      await _storyWarm.ready;
      if (gone()) return;
      _story.waking = false;
    }
    var end = storyClipEnd();
    _story.seconds = end.length;
    // The preview still, words half sung, becomes the finished video's
    // poster and its picture in the list.
    drawStoryPreview();
    var still = await storyStillBlob(document.getElementById('story-canvas'));
    if (gone()) return;
    _story.phase = 'recording';
    _story.progress = 0;
    renderStoryDialog();
    var result = await recordStoryClip(buffer, _storyScene, _story.start, end);
    if (gone()) return;
    _storyRun = null;
    _story.url = URL.createObjectURL(result.blob);
    _story.file = new File([result.blob], storyFileName(track.title, result.format.ext), { type:result.blob.type });
    _story.poster = still ? URL.createObjectURL(still) : '';
    _story.ownPoster = !!still;
    _story.phase = 'done';
    renderStoryDialog();
    var kept = await keepStoryClip(_story.file, still, {
      trackId:track.id, title:track.title || 'Untitled', start:_story.start, length:Math.round(_story.seconds),
      ext:result.format.ext, type:_story.file.type, size:_story.file.size, at:new Date().toISOString()
    });
    if (_story && kept && _story.phase === 'done' && !_story.viewing) _story.clipId = kept.id;
  } catch (e) {
    if (gone()) return;
    _storyRun = null;
    if (e && e.cancelled) {
      _story.phase = 'setup';
    } else {
      console.warn('Story clip failed:', e);
      _story.phase = 'error';
      _story.error = (e && e.message) || 'The clip couldn’t be made.';
    }
  }
  renderStoryDialog();
  if (_story && _story.phase === 'setup') drawStoryPreview();
}

function cancelStoryClip() {
  if (_storyRun) { _storyRun.cancel(); return; }
  if (!_story || _story.phase !== 'loading') return;
  _story.making = null;
  _story.phase = 'setup';
  renderStoryDialog();
  drawStoryPreview();
}

function makeAnotherStoryClip() {
  if (!_story) return;
  releaseStoryResult();
  _story.phase = 'setup';
  renderStoryDialog();
  drawStoryPreview();
}

function canShareStoryClip() {
  try {
    return !!(_story && _story.file && navigator.canShare && navigator.canShare({ files:[_story.file] }));
  } catch (e) {
    return false;
  }
}

function shareStoryClip() {
  if (!canShareStoryClip()) { saveStoryClip(); return; }
  var track = storyTrack();
  var title = _story.viewing ? _story.viewing.title : (track && track.title);
  navigator.share({ files:[_story.file], title:title || 'SonicVault' }).catch(function(e) {
    if (e && e.name !== 'AbortError') showToast('Couldn’t share the clip. Save it instead.');
  });
}

function saveStoryClip() {
  if (!_story || !_story.url) return;
  var link = document.createElement('a');
  link.href = _story.url;
  link.download = _story.file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

// ── The song's link ───────────────────────────────────────────────────

// The song the clip on show came from: a kept clip may be another song's.
function storyLinkTrack() {
  return _story ? getVaultTrack(_story.viewing ? _story.viewing.trackId : _story.trackId) : null;
}

// A video can't be tapped through to the song, so its link goes beside it.
// Copying a private song's link means making the song public, which is
// asked first and happens only once the public page is really there.
async function copyStorySongLink() {
  var track = storyLinkTrack();
  if (!track || _story.linking) return;
  if (track.shared) { copyStoryLink(track.id, false); return; }
  var title = track.title || 'Untitled';
  if (_coverDemoActive) { showToast('The demo’s songs can’t be shared.'); return; }
  if (!syncOwnerReady() || !window.fbPublishShare) { showToast('Sign in to make a link for this song.'); return; }
  if (navigator.onLine === false) { showToast('You’re offline. Connect to make a link for this song.'); return; }
  if (revokingShares.has('track:' + track.id)) { showToast('This song’s link is still being taken down.'); return; }
  if (!confirm('“' + title + '” is private. Make it public?\n\nAnyone with the link will be able to play it and read its lyrics. You can take the link down again from the song’s menu.')) return;
  var dialog = _story;
  dialog.linking = true;
  renderStoryLink();
  try {
    await window.fbPublishShare('track', track.id, buildTrackSharePayload(Object.assign({}, track, { shared:true })));
  } catch (e) {
    console.error('Track share publish failed:', e);
    showToast('Couldn’t make the link, so the song is still private.');
    return;
  } finally {
    dialog.linking = false;
    renderStoryLink();
  }
  // The page is up whatever happened here meanwhile, so the song says so.
  track = getVaultTrack(track.id);
  if (!track) return;
  track.shared = true;
  persistTracks();
  rememberShareSignature(track);
  renderTracks();
  renderStoryLink();
  copyStoryLink(track.id, true);
}

// justMade: some browsers refuse to copy once the tap is a few seconds old.
// The link is there by then, so a second tap copies it.
function copyStoryLink(id, justMade) {
  copyText(buildShareURL('track', id)).then(function() {
    showToast(justMade ? 'The song is public now, and its link is copied' : 'Song link copied');
  }, function() {
    showToast(justMade ? 'The link is ready. Tap Copy song link once more to copy it.' : 'Couldn’t copy the link in this browser.');
  });
}

function storyLinkHTML() {
  var track = storyLinkTrack();
  if (!track) return '';
  var busy = _story.linking;
  return '<div class="story-label">Song link</div>'
    + '<p class="story-note">' + (track.shared
        ? 'People can’t tap from a video to the song. Add its link as a link sticker, or in your caption.'
        : 'This song is private, so it has no link yet. You’ll be asked before it is made public.') + '</p>'
    + '<button type="button" class="story-chip story-act"' + (busy ? ' disabled' : '') + ' onclick="copyStorySongLink()">'
    + (busy ? 'Making the link…' : 'Copy song link') + '</button>';
}

function renderStoryLink() {
  var box = document.getElementById('story-link');
  if (box) box.innerHTML = storyLinkHTML();
}

// ── Kept clips ────────────────────────────────────────────────────────

function getStoryClips() {
  if (_storyClips) return _storyClips;
  try { _storyClips = JSON.parse(localStorage.getItem('sv_clips') || '[]'); } catch (e) { _storyClips = []; }
  if (!Array.isArray(_storyClips)) _storyClips = [];
  return _storyClips;
}

function saveStoryClipList() {
  try { localStorage.setItem('sv_clips', JSON.stringify(getStoryClips())); } catch (e) {}
}

function storyClipVideoKey(id) {
  return './__clips/video/' + encodeURIComponent(id);
}

function storyClipStillKey(id) {
  return './__clips/still/' + encodeURIComponent(id);
}

// The preview at half size as a JPEG: the finished clip's poster and its
// picture in the list.
function storyStillBlob(canvas) {
  return new Promise(function(resolve) {
    try {
      var small = storyCanvas(STORY_WIDTH / 2, STORY_HEIGHT / 2);
      small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
      small.toBlob(function(blob) { resolve(blob || null); }, 'image/jpeg', .82);
    } catch (e) {
      resolve(null);
    }
  });
}

// Keeps a finished clip on this device and lets the oldest past STORY_KEEP
// go. Returns its entry, or null when the browser wouldn't store it (a
// private window, or the device is full): the clip on screen still works.
async function keepStoryClip(file, still, meta) {
  if (!('caches' in window)) return null;
  var clip = Object.assign({ id:'clip-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) }, meta);
  try {
    var cache = await caches.open(STORY_CLIP_CACHE);
    await cache.put(storyClipVideoKey(clip.id), new Response(file, { headers:{ 'Content-Type':file.type } }));
    if (still) await cache.put(storyClipStillKey(clip.id), new Response(still, { headers:{ 'Content-Type':'image/jpeg' } }));
    var result = keepRecentClip(getStoryClips(), clip, STORY_KEEP);
    _storyClips = result.kept;
    saveStoryClipList();
    await Promise.all(result.dropped.map(function(old) {
      forgetStoryStill(old.id);
      return Promise.all([cache.delete(storyClipVideoKey(old.id)), cache.delete(storyClipStillKey(old.id))]);
    }));
    // Ask the browser not to clear this site's storage when space runs low.
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function() {});
    return clip;
  } catch (e) {
    console.warn('Couldn’t keep the clip on this device:', e);
    return null;
  }
}

function forgetStoryStill(id) {
  if (_storyStills[id]) URL.revokeObjectURL(_storyStills[id]);
  delete _storyStills[id];
}

async function storyStillURL(id) {
  if (_storyStills[id]) return _storyStills[id];
  try {
    var response = await (await caches.open(STORY_CLIP_CACHE)).match(storyClipStillKey(id));
    if (!response) return '';
    _storyStills[id] = URL.createObjectURL(await response.blob());
    return _storyStills[id];
  } catch (e) {
    return '';
  }
}

// Drops list entries whose video the browser has since cleared.
async function syncKeptStoryClips() {
  if (!('caches' in window) || !getStoryClips().length) return;
  try {
    var cache = await caches.open(STORY_CLIP_CACHE);
    var present = await Promise.all(getStoryClips().map(function(clip) { return cache.match(storyClipVideoKey(clip.id)); }));
    var before = getStoryClips().length;
    _storyClips = getStoryClips().filter(function(clip, i) { return !!present[i]; });
    if (_storyClips.length !== before) {
      saveStoryClipList();
      renderKeptStoryClips();
    }
  } catch (e) {}
}

async function openKeptStoryClip(id) {
  if (!_story || _story.phase === 'loading' || _story.phase === 'recording') return;
  var clip = getStoryClips().find(function(item) { return item.id === id; });
  if (!clip) return;
  var response = null;
  try { response = await (await caches.open(STORY_CLIP_CACHE)).match(storyClipVideoKey(id)); } catch (e) {}
  if (!_story) return;
  if (!response) {
    _storyClips = getStoryClips().filter(function(item) { return item.id !== id; });
    saveStoryClipList();
    showToast('That clip is no longer on this device.');
    renderKeptStoryClips();
    return;
  }
  var blob = await response.blob();
  var poster = await storyStillURL(id);
  if (!_story || _story.phase === 'loading' || _story.phase === 'recording') return;
  stopStoryListen();
  releaseStoryResult();
  _story.url = URL.createObjectURL(blob);
  _story.file = new File([blob], storyFileName(clip.title, clip.ext), { type:clip.type || blob.type || 'video/mp4' });
  _story.poster = poster;
  _story.clipId = id;
  _story.viewing = clip;
  _story.phase = 'done';
  renderStoryDialog();
}

async function deleteKeptStoryClip(id) {
  _storyClips = getStoryClips().filter(function(clip) { return clip.id !== id; });
  saveStoryClipList();
  var showing = _story && _story.phase === 'done' && _story.clipId === id;
  if (showing && _story.viewing) {
    makeAnotherStoryClip();
  } else {
    if (showing) _story.clipId = '';   // made just now: it stays on screen, no longer kept
    renderStoryDialog();
  }
  forgetStoryStill(id);
  try {
    var cache = await caches.open(STORY_CLIP_CACHE);
    await Promise.all([cache.delete(storyClipVideoKey(id)), cache.delete(storyClipStillKey(id))]);
  } catch (e) {}
}

function renderKeptStoryClips() {
  var box = document.getElementById('story-kept');
  if (!box || !_story) return;
  var clips = getStoryClips();
  box.hidden = !clips.length;
  if (!clips.length) { box.innerHTML = ''; return; }
  var busy = _story.phase === 'loading' || _story.phase === 'recording';
  var current = _story.phase === 'done' ? _story.clipId : '';
  box.innerHTML = '<div class="story-label">Recent clips on this device</div>'
    + '<div class="story-kept-list">' + clips.map(function(clip) {
        var meta = 'From ' + fmtTime(clip.start) + ' · ' + clip.length + 's · ' + storyClipAge(clip.at);
        var here = clip.id === current;
        return '<div class="story-kept-row' + (here ? ' is-current' : '') + '">'
          + '<button type="button" class="story-kept-open"' + (busy ? ' disabled' : '') + (here ? ' aria-current="true"' : '')
          +   ' aria-label="' + attr('Open the clip of ' + clip.title + ', ' + meta) + '" onclick="openKeptStoryClip(' + jsq(clip.id) + ')">'
          +   '<span class="story-kept-thumb"><img alt="" data-clip-still="' + attr(clip.id) + '" hidden></span>'
          +   '<span class="story-kept-copy"><span class="story-kept-title">' + esc(clip.title) + '</span>'
          +   '<span class="story-kept-meta">' + esc(meta) + '</span></span>'
          + '</button>'
          + '<button type="button" class="story-kept-del"' + (busy ? ' disabled' : '')
          +   ' aria-label="' + attr('Delete the clip of ' + clip.title + ' from this device') + '" title="Delete from this device"'
          +   ' onclick="deleteKeptStoryClip(' + jsq(clip.id) + ')">' + icon('x') + '</button>'
          + '</div>';
      }).join('') + '</div>';
  box.querySelectorAll('img[data-clip-still]').forEach(function(img) {
    storyStillURL(img.getAttribute('data-clip-still')).then(function(url) {
      if (!url) return;
      img.src = url;
      img.hidden = false;
    });
  });
}

// ── The dialog ────────────────────────────────────────────────────────

function setStoryLength(seconds) {
  if (!storyEditable()) return;
  var wasBest = isBestStoryStart();
  _story.length = seconds;
  if (wasBest) pickBestStoryStart();
  else _story.start = Math.min(_story.start, Math.max(0, storyDuration(storyTrack()) - seconds));
  renderStoryDialog();
  drawStoryPreview();
  restartStoryListen();
}

function onStoryStartInput(value) {
  if (!_story) return;
  _story.start = Number(value) || 0;
  renderStoryWhen();
  drawStoryPreview();
  restartStoryListen();
}

function useBestStoryStart() {
  if (!_story || !_story.best) return;
  _story.start = _story.best.start;
  var slider = document.getElementById('story-start');
  if (slider) slider.value = _story.start;
  renderStoryWhen();
  drawStoryPreview();
  restartStoryListen();
}

var STORY_REASONS = {
  chorus:['the first chorus', 'Back to the chorus'],
  hook:['the line sung most', 'Back to the hook'],
  'first-line':['where the singing starts', 'Back to where the singing starts'],
  middle:['a third of the way in', 'Back to the suggested start']
};

function renderStoryWhen() {
  var when = document.getElementById('story-when');
  var best = document.getElementById('story-best');
  if (!when || !_story) return;
  var reason = _story.best && STORY_REASONS[_story.best.reason];
  var onBest = isBestStoryStart();
  when.innerHTML = esc(fmtTime(_story.start)) + (onBest && reason ? ' <span>· ' + esc(reason[0]) + '</span>' : '');
  if (best) {
    best.hidden = onBest || !reason;
    if (reason) best.textContent = reason[1];
  }
  if (storyEditable() && _story.phase === 'setup') document.getElementById('story-note').textContent = storyNote(storyTrack());
}

function renderStoryProgress(t, total) {
  paintStoryProgress(t / total);
  var note = document.getElementById('story-note');
  if (note) note.textContent = 'Recording… ' + fmtTime(Math.min(t, total)) + ' of ' + fmtTime(total) + '. Keep this screen open until it finishes.';
}

function storyNote(track) {
  var phase = _story.phase;
  if (phase === 'setup' && _story.timing) return 'Timing the lyrics first, so the words land when they’re sung. About half a minute.';
  if (phase === 'loading') return _story.waking ? 'Getting the recorder ready…' : 'Getting the song…';
  if (phase === 'error') return _story.error;
  if (phase === 'done') {
    var ext = _story.file.name.split('.').pop().toUpperCase();
    var shown = _story.viewing;
    var what = 'a ' + (shown ? shown.length : Math.round(_story.seconds)) + '-second ' + ext + ', ' + formatFileSize(_story.file.size) + '.';
    var note = shown
      ? 'Made ' + storyClipAge(shown.at) + ', from ' + fmtTime(shown.start) + ' of the song: ' + what
      : 'Ready: ' + what + (_story.clipId ? ' A copy stays on this device with your last ' + STORY_KEEP + ' clips.' : '');
    if (ext === 'WEBM') note += ' This browser can only record WebM, which iPhones and Instagram may not open; Safari or a recent Chrome makes MP4.';
    return note;
  }
  if (!hasLyrics(track)) return 'An instrumental: the clip shows the cover, the title and the sound.';
  if (!storyTimes(track)) {
    return getTrackSummary(track)
      ? 'These lyrics aren’t timed yet, so the clip shows what the song is about instead.'
      : 'These lyrics aren’t timed yet, so the clip shows the cover and the sound.';
  }
  var end = storyClipEnd();
  var runs = Math.round(end.length);
  if (!storyLineWindow(storyTimes(track), _story.start, end.length)) return 'Nothing is sung in this part, so the clip shows the cover and the sound.';
  return 'The lyrics light up word by word as they’re sung.'
    + (end.clean && runs !== _story.length ? ' It runs ' + runs + ' seconds, to end on a finished line.' : '');
}

function renderStoryDialog() {
  if (!_story) return;
  var track = storyTrack();
  if (!track) return;
  var phase = _story.phase;
  var busy = phase === 'loading' || phase === 'recording' || _story.timing;
  var done = phase === 'done';
  var canvas = document.getElementById('story-canvas');
  var video = document.getElementById('story-video');
  canvas.hidden = done;
  video.hidden = !done;
  if (done && video.getAttribute('src') !== _story.url) {
    video.poster = _story.poster || '';
    video.src = _story.url;
  }
  if (!done && video.getAttribute('src')) {
    video.pause();
    video.removeAttribute('src');
    video.removeAttribute('poster');
    video.load();
  }
  var progress = document.getElementById('story-progress');
  progress.hidden = phase !== 'recording';
  progress.querySelector('span').style.width = Math.round((_story.progress || 0) * 100) + '%';
  document.getElementById('story-song').textContent = (_story.viewing ? _story.viewing.title : track.title) || 'Untitled';

  var maxStart = Math.max(0, storyDuration(track) - _story.length);
  var locked = !storyEditable() || _story.timing;
  document.getElementById('story-controls').innerHTML = done ? '<div class="story-field" id="story-link">' + storyLinkHTML() + '</div>' :
      '<div class="story-field">'
    +   '<div class="story-label" id="story-length-label">Length</div>'
    +   '<div class="story-chips" role="group" aria-labelledby="story-length-label">'
    +     STORY_LENGTHS.map(function(seconds) {
            return '<button type="button" class="story-chip" aria-pressed="' + (seconds === _story.length) + '"'
              + (locked ? ' disabled' : '') + ' onclick="setStoryLength(' + seconds + ')">' + seconds + ' seconds</button>';
          }).join('')
    +   '</div>'
    + '</div>'
    + '<div class="story-field">'
    +   '<label class="story-label" for="story-start">Starts at</label>'
    +   '<div class="story-when" id="story-when"></div>'
    +   '<input type="range" class="vol-slider story-start" id="story-start" min="0" max="' + maxStart + '" step="0.5" value="' + _story.start + '"'
    +     (locked || !maxStart ? ' disabled' : '') + ' oninput="onStoryStartInput(this.value)">'
    +   '<div class="story-start-row">'
    +     '<button type="button" class="story-chip story-act" id="story-listen"' + (locked ? ' disabled' : '') + ' onclick="toggleStoryListen()"></button>'
    +     '<button type="button" class="story-best" id="story-best"' + (locked ? ' disabled' : '') + ' onclick="useBestStoryStart()" hidden></button>'
    +   '</div>'
    + '</div>';
  renderStoryWhen();
  renderStoryListen();

  var note = document.getElementById('story-note');
  note.textContent = storyNote(track);
  note.classList.toggle('is-error', phase === 'error');
  if (phase === 'recording') renderStoryProgress(_story.progress * _story.seconds, _story.seconds);

  var actions;
  if (phase === 'loading' || phase === 'recording') {
    actions = '<button class="sec-action" onclick="cancelStoryClip()">Cancel</button>';
  } else if (done) {
    actions = '<button class="sec-action" onclick="makeAnotherStoryClip()">' + (_story.viewing ? 'New clip' : 'Make another') + '</button>'
      + '<button class="sec-action' + (canShareStoryClip() ? '' : ' primary') + '" onclick="saveStoryClip()">Save video</button>'
      + (canShareStoryClip() ? '<button class="sec-action primary" onclick="shareStoryClip()">Share&hellip;</button>' : '');
  } else {
    actions = '<button class="sec-action" onclick="closeStoryClip()">Close</button>'
      + '<button class="sec-action primary" onclick="makeStoryClip()"' + (busy ? ' disabled' : '') + '>'
      + (phase === 'error' ? 'Try again' : 'Make the clip') + '</button>';
  }
  document.getElementById('story-actions').innerHTML = actions;
  renderKeptStoryClips();
}
