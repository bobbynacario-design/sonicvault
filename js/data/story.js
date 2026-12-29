// Story clips: a song as a short vertical video (1080x1920) to post as an
// Instagram, Facebook or TikTok story -- the cover, the lines as they are
// sung, and the sound moving under them. This file is the arithmetic: which
// part of the song to use, how text wraps, what the browser can record.
// js/features/story.js draws and records.
// Pure: numbers and strings in, plain values out.

var STORY_WIDTH = 1080;
var STORY_HEIGHT = 1920;
var STORY_LENGTHS = [15, 30];
var STORY_LEAD_IN = .8;   // seconds of music before the first line, so the voice doesn't start on frame one

// Where a clip starts: just before the first chorus when the lyrics are
// timed, else just before the line sung most, else where the singing
// starts. With no timings, a third of the way in, where a Suno song is
// usually past its intro.
// rows: parseLyricSheet(lyrics); times: [[start, end]...] per sung line,
// real timings only (null when the lyrics are not timed).
// Returns { start, reason: 'chorus' | 'hook' | 'first-line' | 'middle' }.
function pickStoryStart(rows, times, duration, length) {
  var latest = Math.max(0, (Number(duration) || 0) - (Number(length) || 15));
  function at(t, reason) {
    return { start:Math.round(Math.min(latest, Math.max(0, t)) * 10) / 10, reason:reason };
  }
  if (times && times.length) {
    var section = '';
    var i;
    for (i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (row.kind === 'header') section = row.text;
      else if (row.kind === 'line' && times[row.index] && /chorus|hook|refrain/i.test(section) && !/(pre|post)-?chorus/i.test(section)) {
        return at(times[row.index][0] - STORY_LEAD_IN, 'chorus');
      }
    }
    var seen = {};
    var best = -1;
    var bestCount = 1;
    rows.forEach(function(row) {
      if (row.kind !== 'line') return;
      var key = lyricWordsOf(row.text).join(' ');
      if (!key) return;
      if (!seen[key]) seen[key] = { first:row.index, count:0 };
      seen[key].count++;
      if (seen[key].count > bestCount) {
        bestCount = seen[key].count;
        best = seen[key].first;
      }
    });
    if (best >= 0 && times[best]) return at(times[best][0] - STORY_LEAD_IN, 'hook');
    if (times[0]) return at(times[0][0] - STORY_LEAD_IN, 'first-line');
  }
  return at((Number(duration) || 0) / 3, 'middle');
}

// How long the clip really runs. A clip cut at exactly 15 seconds usually
// stops in the middle of a sung line, so it may run up to STORY_FLEX shorter
// or longer to end on a finished one: nearest the asked length first,
// leaning towards a real pause in the singing. Long lines may leave no end
// that close, and then up to STORY_FLEX_FAR.
// times: as for pickStoryStart; start, length and duration in seconds.
// Returns { length, fade, clean }: fade is how long the sound takes to go,
// starting as the last word ends; clean is false when no line ends nearby.
var STORY_FLEX = 3;
var STORY_FLEX_FAR = 5;
var STORY_FADE = .8;

function pickStoryEnd(times, start, length, duration) {
  var from = Number(start) || 0;
  var total = Number(duration) || Infinity;
  var want = from + (Number(length) || 15);
  var best = null;
  (times || []).forEach(function(span, i) {
    var sung = span[1];
    var next = times[i + 1] ? times[i + 1][0] : Infinity;
    var pause = next - sung;
    // Straight into the next line: fade across the join, gone before the
    // next line can be made out.
    var tight = pause < .35;
    var end = Math.min(tight ? next + .15 : Math.min(sung + STORY_FADE, next), total);
    var off = Math.abs(end - want);
    if (off > STORY_FLEX_FAR || span[0] < from - .3 || end - from < 1) return;
    var score = off + (tight ? 1 : 0) - (pause > 1.2 ? .75 : 0) + (off > STORY_FLEX ? 10 : 0);
    if (!best || score < best.score) best = { score:score, end:end, fade:tight ? .4 : Math.max(.35, end - sung) };
  });
  if (!best) return { length:Math.max(1, Math.min(want, total) - from), fade:STORY_FADE, clean:false };
  return { length:Math.round((best.end - from) * 100) / 100, fade:Math.round(best.fade * 100) / 100, clean:true };
}

// The sung lines a clip shows, first and last. A line already under way when
// the clip starts counts only if there is enough of it left to read, so a
// clip that opens just before the chorus opens on the chorus's own words.
// Returns null when nothing is sung in the clip.
function storyLineWindow(times, start, length) {
  var end = start + length;
  var first = -1;
  var last = -1;
  (times || []).forEach(function(span, i) {
    if (span[0] >= end - .4) return;
    if (span[0] < start - .1 && span[1] - start < 1.2) return;
    if (first === -1) first = i;
    last = i;
  });
  return first === -1 ? null : { first:first, last:last };
}

// The line on screen at songT, and since when. The first line is there from
// the first frame, waiting to be sung; each later one arrives with the
// voice, or waits on screen through a break in the singing.
function storyLineAt(times, lines, songT) {
  var at = { index:lines.first, since:-Infinity };
  for (var i = lines.first + 1; i <= lines.last; i++) {
    var before = times[i - 1][1];
    var since = times[i][0] - before > 3.5 ? Math.max(before + 1.5, times[i][0] - 6) : times[i][0] - .15;
    if (since > songT) break;
    at = { index:i, since:since };
  }
  return at;
}

// Timed words (karaokeWords) into rows no wider than maxWidth, each word
// with its place on the row: [[{ text, start, end, x, width }...]...].
function wrapStoryWords(words, measure, maxWidth) {
  var rows = [];
  var x = 0;
  var gap = measure(' ');
  (words || []).forEach(function(word) {
    var width = measure(word.text);
    if (!rows.length || (x > 0 && x + width > maxWidth)) {
      rows.push([]);
      x = 0;
    }
    rows[rows.length - 1].push({ text:word.text, start:word.start, end:word.end, x:x, width:width });
    x += width + gap;
  });
  return rows;
}

// One type size for the whole clip: the largest at which every line it shows
// fits the width and height it has. measure is taken at 100px and scaled.
var STORY_LYRIC_SIZES = [132, 120, 108, 96, 84, 74];
var STORY_LYRIC_LEADING = 1.16;

function pickStoryLyricSize(lines, measure, maxWidth, maxHeight) {
  for (var i = 0; i < STORY_LYRIC_SIZES.length; i++) {
    var size = STORY_LYRIC_SIZES[i];
    var scaled = function(text) { return measure(text) * size / 100; };
    var fits = lines.every(function(line) {
      var rows = wrapStoryText(line, scaled, maxWidth);
      return rows.length * size * STORY_LYRIC_LEADING <= maxHeight
        && rows.every(function(row) { return scaled(row) <= maxWidth; });
    });
    if (fits) return size;
  }
  return STORY_LYRIC_SIZES[STORY_LYRIC_SIZES.length - 1];
}

// Words into lines no wider than maxWidth, by the caller's measure (a
// canvas's measureText). Past maxLines the last line ends in an ellipsis.
// A single word wider than the line keeps a line to itself.
function wrapStoryText(text, measure, maxWidth, maxLines) {
  var words = String(text || '').trim().split(/\s+/).filter(Boolean);
  var lines = [];
  var line = '';
  words.forEach(function(word) {
    var next = line ? line + ' ' + word : word;
    if (!line || measure(next) <= maxWidth) {
      line = next;
      return;
    }
    lines.push(line);
    line = word;
  });
  if (line) lines.push(line);
  if (!maxLines || lines.length <= maxLines) return lines;
  var kept = lines.slice(0, maxLines);
  var last = kept[maxLines - 1];
  while (last.indexOf(' ') !== -1 && measure(last + '…') > maxWidth) last = last.replace(/\s+\S+$/, '');
  kept[maxLines - 1] = last + '…';
  return kept;
}

// What to record in, best first. MP4 leads because Instagram and the
// iPhone's Photos app won't take WebM; Chrome records MP4 from version 126,
// Safari only records MP4.
var STORY_FORMATS = [
  { type:'video/mp4;codecs=avc1,mp4a.40.2', ext:'mp4' },
  { type:'video/mp4;codecs=avc1.640028,mp4a.40.2', ext:'mp4' },
  { type:'video/mp4;codecs=avc1,opus', ext:'mp4' },
  { type:'video/mp4', ext:'mp4' },
  { type:'video/webm;codecs=vp9,opus', ext:'webm' },
  { type:'video/webm;codecs=vp8,opus', ext:'webm' },
  { type:'video/webm', ext:'webm' }
];

function pickStoryFormat(isTypeSupported) {
  for (var i = 0; i < STORY_FORMATS.length; i++) {
    try {
      if (isTypeSupported(STORY_FORMATS[i].type)) return STORY_FORMATS[i];
    } catch (e) {}
  }
  return null;
}

function storyFileName(title, ext) {
  var base = String(title || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return (base || 'Song') + ' - SonicVault clip.' + (ext || 'mp4');
}

// An analyser's frequency bins (0-255 each) as `count` bar heights from 0
// to 1, low notes first. Bars are spaced more finely at the low end, where
// the music is, and lifted a little so quiet passages still move.
function storyBarLevels(freq, count) {
  var n = freq ? freq.length : 0;
  var out = [];
  var lo = 2;
  var hi = Math.max(lo + count, Math.floor(n * .6));
  for (var i = 0; i < count; i++) {
    if (!n) { out.push(0); continue; }
    var a = Math.floor(lo + (hi - lo) * Math.pow(i / count, 1.8));
    var b = Math.max(a + 1, Math.floor(lo + (hi - lo) * Math.pow((i + 1) / count, 1.8)));
    var sum = 0;
    var used = 0;
    for (var j = a; j < b && j < n; j++) { sum += freq[j]; used++; }
    var v = used ? sum / used / 255 : 0;
    out.push(Math.min(1, Math.pow(v, 1.5) * 1.3));
  }
  return out;
}

// Opacity of the whole frame. It opens at full strength, since the first
// frame is what a feed shows before the clip plays, and goes to black at the
// end as the sound fades.
function storyFade(t, length) {
  return Math.max(0, Math.min(1, (length - t) / .45));
}

// 'hsl(200 80% 62%)' or 'hsla(200, 80%, 62%, .5)' at another opacity, for
// gradients that fade a colour out rather than through grey.
function hslWithAlpha(color, alpha) {
  var m = /hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%/i.exec(String(color || ''));
  if (!m) return 'rgba(255, 255, 255, ' + alpha + ')';
  return 'hsla(' + m[1] + ', ' + m[2] + '%, ' + m[3] + '%, ' + alpha + ')';
}

// Clips kept on this device (js/features/story.js): the last few, newest
// first. Returns { kept, dropped }; the caller deletes the dropped files.
var STORY_KEEP = 5;

function keepRecentClip(list, clip, max) {
  var rest = (Array.isArray(list) ? list : []).filter(function(item) { return item && item.id && item.id !== clip.id; });
  var all = [clip].concat(rest);
  var limit = max || STORY_KEEP;
  return { kept:all.slice(0, limit), dropped:all.slice(limit) };
}

// "just now", "5 minutes ago", "yesterday", "3 weeks ago".
function storyClipAge(at, now) {
  var secs = ((now || Date.now()) - new Date(at).getTime()) / 1000;
  if (!isFinite(secs)) return '';
  if (secs < 60) return 'just now';
  var mins = Math.floor(secs / 60);
  if (mins < 60) return mins + (mins === 1 ? ' minute ago' : ' minutes ago');
  var hours = Math.floor(mins / 60);
  if (hours < 24) return hours + (hours === 1 ? ' hour ago' : ' hours ago');
  var days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return days + ' days ago';
  var weeks = Math.floor(days / 7);
  if (weeks < 5) return weeks + (weeks === 1 ? ' week ago' : ' weeks ago');
  return 'over a month ago';
}
