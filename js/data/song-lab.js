// Song lab (js/features/song-lab.js): which of the vault's songs Claude
// learns the songwriter's voice from, how each is put to it, and the drafts
// it writes back -- sized for Suno's boxes, and matched to the song once it
// has been made and imported.
// Pure: tracks in, plain values out.

var SONG_LAB_EXAMPLES = 6;
var SONG_LAB_DRAFTS = 12;
var SONG_LAB_LANGUAGES = ['Like my songs', 'English', 'Tagalog', 'Bikol', 'Taglish'];
// What Suno's boxes take: Style of Music 1000 characters, lyrics 5000,
// a title 80.
var SUNO_LIMITS = { title:80, style:1000, lyrics:5000 };
// About me, the songwriter's life in their own words: as long as the
// worker reads.
var SONG_LAB_ABOUT_MAX = 3000;

function songLabWordCount(text) {
  var words = String(text || '').trim().match(/\S+/g);
  return words ? words.length : 0;
}

// How loved a song is, for choosing examples: its plays over all its takes.
// The songs played most (150 to 184 plays, rhymed pairs about the
// songwriter's own days) are what they love to hear; when the examples left
// them out, the drafts stopped rhyming and "won't register" (2026-10-11).
function songLabPlays(takes) {
  return (takes || []).reduce(function(sum, track) { return sum + (Number(track && track.plays) || 0); }, 0);
}

// When a song was made: the moment Suno stamped in its file (track.madeAt),
// else when it reached the vault. A batch imported in October can hold
// songs made in August.
function songLabMadeTime(track) {
  var at = track && track.madeAt ? Date.parse(track.madeAt) : NaN;
  return isNaN(at) ? trackTimestamp(track) : at;
}

function compareMadeNewestFirst(a, b) {
  return (songLabMadeTime(b) - songLabMadeTime(a)) || compareNewestFirst(a, b);
}

// A song's sound in words: the style it was made from, else what its AI
// description says (watcher imports arrive without a prompt).
function songLabSound(track) {
  var prompt = String(track && track.prompt || '').trim();
  if (prompt) return prompt;
  return uniqueStrings([
    track && (track.aiGenre || track.genre),
    track && (track.aiMood || track.mood),
    getTrackAIInstruments(track).join(', '),
    track && track.aiVocalStyle,
    track && track.aiEra,
    track && track.aiEnergy ? track.aiEnergy + ' energy' : ''
  ].filter(function(value) { return value && value !== 'Other'; })).join(', ');
}

// The songs to learn from, one take of each with lyrics: the newest by the
// day Suno made them -- where the songwriter's writing is going -- then the
// most played, what they love to hear. Songs that began as Song lab drafts
// (drafts, matched by their words) are Claude's writing, not the
// songwriter's, so they are left out. A song chosen by name (seedId) leads,
// lyrics or not.
var SONG_LAB_NEWEST = 3;
function pickSongLabExamples(list, now, seedId, count, drafts) {
  var all = list || [];
  var collapsed = collapseVersions(all, all);
  var withLyrics = collapsed.list.filter(function(track) {
    return hasLyrics(track) && !(drafts || []).some(function(draft) { return songLabFromDraft(track.lyrics, draft); });
  });
  var newest = withLyrics.slice().sort(compareMadeNewestFirst).slice(0, SONG_LAB_NEWEST);
  var loved = withLyrics.filter(function(track) { return newest.indexOf(track) === -1; }).map(function(track) {
    return { track:track, plays:songLabPlays(collapsed.versions[track.id] || [track]) };
  }).sort(function(a, b) {
    return b.plays - a.plays || compareMadeNewestFirst(a.track, b.track);
  });
  var picked = newest.concat(loved.map(function(item) { return item.track; }));
  var seed = seedId ? all.filter(function(track) { return track.id === seedId; })[0] : null;
  if (seed) {
    var key = versionKey(seed);
    picked = [seed].concat(picked.filter(function(track) {
      return track.id !== seed.id && !(key && versionKey(track) === key);
    }));
  }
  return picked.slice(0, count || SONG_LAB_EXAMPLES);
}

// One example as the worker takes it, with how often it has been played
// and the day it was made, read as the release check reads it
// (js/data/release.js): Suno's stamp, else the day it reached the vault.
function songLabExample(track) {
  return {
    title:String(track && track.title || '').trim(),
    made:releaseMadeDay(track).day,
    plays:Number(track && track.plays) || 0,
    sound:songLabSound(track).slice(0, 800),
    lyrics:getTrackLyrics(track).slice(0, 2500)
  };
}

// A draft as the vault keeps it: what Claude wrote, and what it was told --
// what happened, who it's for, how it should feel. Drafts from before
// 2026-10-11 have an idea instead, often empty.
function songLabDraft(raw, request, now) {
  var ask = request || {};
  return {
    id:'draft-' + now.getTime(),
    title:String(raw && raw.title || '').trim().slice(0, 120),
    style:String(raw && raw.style || '').trim().slice(0, 1000),
    lyrics:String(raw && raw.lyrics || '').trim().slice(0, 6000),
    about:String(raw && raw.about || '').trim().slice(0, 600),
    what:String(ask.what || '').trim().slice(0, 1000),
    who:String(ask.who || '').trim().slice(0, 160),
    feel:String(ask.feel || '').trim().slice(0, 160),
    change:String(ask.change || '').trim().slice(0, 500),
    language:String(ask.language || ''),
    from:(ask.from || []).map(function(title) { return String(title || ''); }).filter(Boolean).slice(0, 8),
    at:now.toISOString()
  };
}

// Kept drafts, newest first, at most SONG_LAB_DRAFTS. Anything that isn't
// a draft with lyrics is dropped on the way.
function addSongLabDraft(list, draft) {
  var rest = (Array.isArray(list) ? list : []).filter(function(item) {
    return item && typeof item === 'object' && item.lyrics && item.id !== draft.id;
  });
  return [draft].concat(rest).slice(0, SONG_LAB_DRAFTS);
}

// A sheet's sung lines, each reduced to its words (versionLyricsText), so a
// re-tagged or re-punctuated line still matches.
function sungLineWords(lyrics) {
  return String(lyrics || '').split(/\r\n?|\n/).map(versionLyricsText).filter(Boolean);
}

// Whether a song's words came from a draft: six lines or more, and at least
// eight in ten of them lines of the draft. Exact sheets miss a song where
// Suno sang a line twice, or a section was dropped.
function songCameFromDraft(songLyrics, draftLyrics) {
  var lines = sungLineWords(songLyrics);
  if (lines.length < 6) return false;
  var draftLines = {};
  sungLineWords(draftLyrics).forEach(function(line) { draftLines[line] = true; });
  var shared = lines.filter(function(line) { return draftLines[line]; }).length;
  return shared >= 0.8 * lines.length;
}

// Whether a song's words came from a draft, as written or as last copied
// for Suno with the pronunciation fixes in (draft.sung): Suno writes the
// sheet it was given into the MP3.
function songLabFromDraft(songLyrics, draft) {
  if (!draft) return false;
  return songCameFromDraft(songLyrics, draft.lyrics) || (!!draft.sung && songCameFromDraft(songLyrics, draft.sung));
}

// An explicit link survives later corrections to the recording's words.
function recordingMatchesLab(track,draft) {
  if (!track || !draft) return false;
  var link = track.importLink;
  if (link) return link.status === 'linked' && !!link.labId && link.labId === draft.id;
  return songLabFromDraft(track.lyrics,draft);
}

// The song a draft became, once it is in the vault: a track whose words
// came from the draft (Suno writes the sheet it sang into the MP3, and the
// watcher reads it from there). Null for one not made yet, or made with
// the words largely changed.
function songLabMadeAs(draft, list) {
  var songs = list || [];
  return songs.find(function(track) { return track && track.importLink && recordingMatchesLab(track,draft); })
    || songs.find(function(track) { return recordingMatchesLab(track,draft); }) || null;
}

// Pronunciation fixes for Suno, which sings by spelling and gets some
// Tagalog and Bikol words wrong (2026-10-11). The songwriter writes them a
// line each, "mga = manga": the word, then how Suno should see it. Only
// their ears can tell which words fail, so nothing is filled in for them.
var SONG_LAB_SAY_MAX = 2000;
function parseSongLabSay(text) {
  var seen = {};
  return String(text || '').split(/\r?\n/).map(function(line) {
    var at = line.indexOf('=');
    if (at < 1) return null;
    var word = line.slice(0, at).trim();
    var say = line.slice(at + 1).trim();
    if (!word || !say || seen[word.toLowerCase()]) return null;
    seen[word.toLowerCase()] = true;
    return { word:word, say:say };
  }).filter(Boolean);
}

// The lyrics as Suno should get them: each fixed word, whole and in any
// case, respelled in every sung line; section tags are left alone.
// { text, count } -- count is how many words were respelled.
function songLabSungLyrics(lyrics, fixes) {
  var count = 0;
  var text = String(lyrics || '');
  if (!fixes || !fixes.length) return { text:text, count:0 };
  text = text.split('\n').map(function(line) {
    if (/^\s*\[[^\]]*\]\s*$/.test(line)) return line;
    return fixes.reduce(function(out, fix) {
      var word = fix.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      var pattern = new RegExp('(^|[^\\p{L}\\p{N}])(' + word + ')(?=$|[^\\p{L}\\p{N}])', 'giu');
      return out.replace(pattern, function(match, before, found) {
        count++;
        var say = /^\p{Lu}/u.test(found) ? fix.say.charAt(0).toUpperCase() + fix.say.slice(1) : fix.say;
        return before + say;
      });
    }, line);
  }).join('\n');
  return { text:text, count:count };
}

// The newest drafts as a line each -- title and what it says -- so the
// ideas Song lab offers aren't the songs it just wrote.
function songLabRecentList(drafts, count) {
  return (Array.isArray(drafts) ? drafts : []).filter(function(draft) {
    return draft && draft.title;
  }).slice(0, count || 6).map(function(draft) {
    var about = draft.about || draft.what || draft.idea || '';
    return trimText(draft.title + (about ? ': ' + about : ''), 360);
  });
}

// The words a draft was asked for, in a line: what happened, else the idea
// a draft from before the questions had.
function songLabAsked(draft) {
  return String(draft && (draft.what || draft.idea) || '').trim();
}

// The fields too long for Suno's boxes: [{ field, length, limit }].
function sunoOverflow(draft) {
  return ['title', 'style', 'lyrics'].map(function(field) {
    return { field:field, length:String(draft && draft[field] || '').length, limit:SUNO_LIMITS[field] };
  }).filter(function(item) { return item.length > item.limit; });
}
