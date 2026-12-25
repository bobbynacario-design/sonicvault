// A song's way to Spotify (js/features/release-page.js): what is still to
// do before it can go to a distributor, the answers its upload form asks
// for, the dates that matter, and where the release stands. What the
// songwriter decides or ticks off is kept on the song (track.release), so
// it follows them to every device and into backups.
//
// Checked in December 2026. Suno's terms (in force since 3 September 2026)
// give release rights to songs downloaded while subscribed, for good.
// Spotify takes a pitch only before release, at least 7 days ahead for its
// playlist editors and followers' Release Radar. DistroKid asks separately
// about AI in the lyrics, the music and the audio.
// Pure: a track and plain values in, plain values out.

var RELEASE_PITCH_DAYS = 7;
var RELEASE_UPLOAD_DAYS = 14;   // room for the distributor's review before the pitch
var RELEASE_AIM_DAYS = 28;
var RELEASE_WORDS = [
  { id:'me', label:'I wrote them' },
  { id:'both', label:'I wrote them with AI’s help' },
  { id:'ai', label:'AI wrote them' }
];
// What only the songwriter can say is done. `rights` and `clash` answer a
// finding of releaseCheck's.
var RELEASE_TICKS = ['rights', 'clash', 'wav', 'uploaded', 'pitch', 'lyrics'];

function isReleaseDay(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) return false;
  var at = new Date(day + 'T00:00:00Z');
  return !isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
}

// The song's address on Spotify, tidied; '' for anything else. Copied links
// carry a country and a tracking code.
function spotifyLink(text) {
  var m = String(text || '').trim().match(/^(?:https?:\/\/)?open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|album)\/([A-Za-z0-9]{22})(?:[/?#].*)?$/);
  return m ? 'https://open.spotify.com/' + m[1] + '/' + m[2] : '';
}

// track.release as the rest of the app can rely on it, whatever is stored.
function releaseRecord(track) {
  var saved = track && track.release;
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {};
  var ticks = {};
  RELEASE_TICKS.forEach(function(key) {
    var at = saved.ticks && Number(saved.ticks[key]);
    if (at > 0) ticks[key] = at;
  });
  return {
    started:Number(saved.started) > 0 ? Number(saved.started) : 0,
    day:isReleaseDay(saved.day) ? saved.day : '',
    words:RELEASE_WORDS.some(function(option) { return option.id === saved.words; }) ? saved.words : '',
    explicit:typeof saved.explicit === 'boolean' ? saved.explicit : null,
    ticks:ticks,
    url:spotifyLink(saved.url)
  };
}

// The record to store after a change. Ticks are added to; a tick of 0 is
// taken off again.
function releaseChange(track, change, now) {
  var record = releaseRecord(track);
  var next = Object.assign({}, record, change, {
    started:record.started || now,
    ticks:Object.assign({}, record.ticks, change.ticks)
  });
  return releaseRecord({ release:next });
}

function addDays(day, count) {
  return new Date(Date.parse(day + 'T00:00:00Z') + count * 86400000).toISOString().slice(0, 10);
}

function releaseDayLabel(day) {
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(day + 'T00:00:00Z').getUTCDay()] + ' ' + askDate(day);
}

// New music comes out on Fridays: the first one with time for the upload,
// its review and a pitch.
function suggestReleaseDay(today) {
  var day = addDays(today, RELEASE_AIM_DAYS);
  while (new Date(day + 'T00:00:00Z').getUTCDay() !== 5) day = addDays(day, 1);
  return day;
}

// The days that count back from the release, and what to say about it.
function releaseDates(day, today) {
  if (!day) return null;
  var left = daysBetween(today, day);
  return { left:left, uploadBy:addDays(day, -RELEASE_UPLOAD_DAYS), pitchBy:addDays(day, -RELEASE_PITCH_DAYS), canPitch:left >= RELEASE_PITCH_DAYS, passed:left < 0 };
}

// The lyrics as a lyric service wants them: the sung lines, a gap between
// sections, no [Verse] tags.
function releaseLyrics(lyrics) {
  var out = [];
  parseLyricSheet(unflattenLyrics(lyrics)).forEach(function(row) {
    if (row.kind === 'line') out.push(row.text.trim());
    else if (out.length && out[out.length - 1]) out.push('');
  });
  return out.join('\n').trim();
}

// What to answer when the form asks about AI, one line per question.
function releaseAIAnswers(track, words) {
  var hasWords = hasLyrics(track);
  var made = !!(track.madeAt || track.sunoId) || ['Suno', 'Udio', 'Lyria'].indexOf(track.source) !== -1;
  var lyrics = !hasWords ? '' : words === 'me' ? 'No, you wrote them' : words === 'both' ? 'Yes, AI helped' : words === 'ai' ? 'Yes' : '';
  if (!made) {
    return (lyrics ? [{ label:'Lyrics', value:lyrics }] : [])
      .concat({ label:'Music and audio', value:'Only if AI made part of the recording' });
  }
  return (hasWords ? [{ label:'Lyrics', value:lyrics || 'Say who wrote them, above' }] : [])
    .concat({ label:'Music', value:'Yes' }, { label:'Audio', value:'Yes, all of it' });
}

// Everything the form asks for, as text to keep beside it.
function releaseSheet(track, info) {
  var lines = [
    'Title: ' + info.title,
    'Artist: ' + (info.artist || '(not set)'),
    'Songwriter: ' + (info.songwriter || '(not set)'),
    'Genre: ' + (track.genre || '(not set)'),
    info.language ? 'Language: ' + info.language : '',
    'Explicit: ' + (info.explicit ? 'Yes' : 'No'),
    info.day ? 'Release date: ' + releaseDayLabel(info.day) : ''
  ].filter(Boolean);
  releaseAIAnswers(track, info.words).forEach(function(answer) {
    lines.push('AI, ' + answer.label.toLowerCase() + ': ' + answer.value);
  });
  return lines.join('\n');
}

// Where the release stands. ctx: { check: releaseCheck's answer, cover:
// whether a cover is chosen, artist, songwriter, today: 'YYYY-MM-DD' }.
// { stage, label, blocked, open: findings still to settle, steps: { name:
// done }, done, total, next }. Explicit words are settled with the other
// answers for the form, not among the findings.
function releasePlan(track, ctx) {
  var record = releaseRecord(track);
  var items = ctx.check.items;
  var lyrics = hasLyrics(track);
  var flagged = items.some(function(item) { return item.key === 'explicit'; });
  var blocked = items.some(function(item) { return item.level === 'block'; });
  var open = items.filter(function(item) {
    return item.level === 'block' || item.level === 'fix'
      || (item.level === 'check' && item.key !== 'explicit' && !record.ticks[item.key]);
  });
  var dates = releaseDates(record.day, ctx.today);
  var uploaded = !!record.ticks.uploaded || !!record.url;
  var steps = {
    checks:!open.length,
    cover:!!ctx.cover,
    audio:!!record.ticks.wav || /\.(wav|flac|aiff?)$/i.test(String(track.fileName || '')),
    details:!!(ctx.artist && ctx.songwriter && (!lyrics || record.words) && (!flagged || record.explicit !== null)),
    day:!!record.day && (uploaded || !dates.passed),
    uploaded:uploaded,
    link:!!record.url
  };
  if (lyrics) steps.lyrics = !!record.ticks.lyrics;
  var names = Object.keys(steps);
  var next = blocked ? '' : names.filter(function(name) { return !steps[name]; })[0] || '';
  var prepared = steps.checks && steps.cover && steps.audio && steps.details;
  var stage = record.url ? 'out' : uploaded ? 'uploaded' : blocked ? 'blocked' : prepared ? 'ready' : 'preparing';
  var label = {
    out:'Out on Spotify',
    uploaded:!record.day ? 'Uploaded' : dates.left > 0 ? 'Uploaded, out ' + releaseDayLabel(record.day) : 'Uploaded, due out ' + releaseDayLabel(record.day),
    blocked:'Can’t be released',
    ready:'Ready to upload',
    preparing:'Getting ready'
  }[stage];
  return {
    record:record, stage:stage, label:label, blocked:blocked, open:open, flagged:flagged, dates:dates, steps:steps, next:next,
    done:names.filter(function(name) { return steps[name]; }).length, total:names.length
  };
}
