// Release covers (js/features/release-cover.js): the words that go with the
// picture -- what it shows, the sound it takes its colours from -- and how
// the title is set on a 3000 x 3000 cover. Distributors allow only the
// release's own title and artist name on a cover: no handles, links or
// logos.
// Pure: tracks and measurements in, plain values out.

// The looks a picture can take; the worker holds the words each one is asked
// for in (RELEASE_COVER_LOOKS).
var COVER_LOOKS = [
  { id:'painting', label:'Oil painting' },
  { id:'watercolour', label:'Watercolour' },
  { id:'photo', label:'Photograph' },
  { id:'film', label:'Film photograph' },
  { id:'illustration', label:'Illustration' },
  { id:'print', label:'Print' },
  { id:'abstract', label:'Abstract' }
];
// The four ideas Claude gives a song, one of each kind.
var COVER_KINDS = { closeup:'Close-up', place:'A place', figure:'A figure', abstract:'Abstract' };
var COVER_TEXT_MODES = [
  { id:'both', label:'Title and artist' },
  { id:'title', label:'Title only' },
  { id:'none', label:'No words' }
];
// Where the words go. At the top, for a picture whose subject stands low
// down -- the figure on a rooftop under a wide sky that the title would
// otherwise cover (You Were the Weather, 2026-10-12). Each idea says which
// third it leaves quiet, and the words start there.
var COVER_PLACES = [
  { id:'bottom', label:'At the bottom' },
  { id:'top', label:'At the top' }
];
var COVER_SIZES = [
  { id:'large', label:'Large', scale:1 },
  { id:'medium', label:'Medium', scale:0.76 },
  { id:'small', label:'Small', scale:0.55 }
];

// How the title can be set. Every cover once had the app's own Syne, at one
// size in one corner, and they all looked like the app (2026-12-25). Claude
// picks one for the song; the songwriter can pick another. Sizes are pixels
// on a 3000 cover, tracking and leading in ems. The fonts are all under the
// Open Font License, which allows them on a release.
var COVER_LETTERING = [
  { id:'wide', label:'Wide', font:'Syne', weight:700, align:'left', maxSize:330, minSize:150, leading:1.04, tracking:0,
    artistFont:'Space Grotesk', artistWeight:500, artistSize:116, artistTracking:0.14, artistUpper:true },
  { id:'serif', label:'Serif', font:'Fraunces', weight:700, align:'center', maxSize:350, minSize:160, leading:1.06, tracking:-0.01,
    artistFont:'Fraunces', artistWeight:500, artistSize:136, artistTracking:0.02 },
  { id:'poster', label:'Poster', font:'Anton', weight:400, align:'left', maxSize:620, minSize:220, leading:1.14, tracking:0.005, upper:true,
    artistFont:'Space Grotesk', artistWeight:700, artistSize:120, artistTracking:0.1, artistUpper:true },
  { id:'quiet', label:'Quiet', font:'Space Grotesk', weight:500, align:'left', maxSize:176, minSize:120, leading:1.22, tracking:0,
    artistFont:'Space Grotesk', artistWeight:400, artistSize:108, artistTracking:0.02 },
  { id:'hand', label:'Handwritten', font:'Caveat', weight:700, align:'center', maxSize:480, minSize:220, leading:0.88, tracking:0,
    artistFont:'Caveat', artistWeight:500, artistSize:190, artistTracking:0.01 }
];
var COVER_MARGIN = 190;

function coverLettering(id) {
  return COVER_LETTERING.filter(function(style) { return style.id === id; })[0] || COVER_LETTERING[0];
}

// The lettering to start from when Claude hasn't chosen one: by the song's
// genre, mood and Suno style.
function coverLetteringFor(track) {
  var sound = lower([track && track.genre, track && track.mood, track && track.prompt].filter(Boolean).join(' '));
  if (/ambient|lo-?fi|chill|drone|new age/.test(sound)) return 'quiet';
  if (/folk|acoustic|ballad|country|jazz|soul|classical|gospel|kundiman/.test(sound)) return 'serif';
  if (/rock|hip.?hop|rap|edm|dance|house|punk|metal|funk|trap/.test(sound)) return 'poster';
  return 'wide';
}

// How bright a patch of picture is, from RGBA bytes as canvas getImageData
// gives them: the mean of its pixels' light, 0 (black) to 255 (white), and
// how dark and how bright its extremes are (a tenth of it is darker than
// low, a tenth brighter than high).
function coverLight(rgba) {
  var data = rgba || [];
  var lights = [];
  for (var i = 0; i + 2 < data.length; i += 4) {
    lights.push(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
  }
  if (!lights.length) return { mean:0, low:0, high:0 };
  lights.sort(function(a, b) { return a - b; });
  var at = function(share) { return lights[Math.min(lights.length - 1, Math.floor(lights.length * share))]; };
  return { mean:lights.reduce(function(sum, light) { return sum + light; }, 0) / lights.length, low:at(0.1), high:at(0.9) };
}

// The ink for the words over that patch: white over a dark shade, or dark
// over a light veil, whichever needs less of it -- and only as much as makes
// the words readable (about 4.5 to 1), so a calm dark or pale picture gets
// none. { title, artist, shade: 'r,g,b', alpha, glow }.
var COVER_WHITE_INK_BACK = 112;
var COVER_DARK_INK_BACK = 142;
function coverInk(light) {
  var forWhite = light.high > COVER_WHITE_INK_BACK ? 1 - COVER_WHITE_INK_BACK / light.high : 0;
  var forDark = light.low < COVER_DARK_INK_BACK ? (COVER_DARK_INK_BACK - light.low) / (255 - light.low) : 0;
  if (forDark < forWhite) {
    return { title:'#18202c', artist:'rgba(24,32,44,0.88)', shade:'255,255,255', alpha:Math.round(forDark * 100) / 100, glow:'rgba(255,255,255,0.35)' };
  }
  return { title:'#ffffff', artist:'rgba(255,255,255,0.92)', shade:'0,0,0', alpha:Math.round(forWhite * 100) / 100, glow:'rgba(0,0,0,0.3)' };
}

// What the picture shows, to start from: a scene of the title, and what
// the song is about when Claude has said. A summary describes the song, not
// a picture, so it is offered beside the field rather than put in it.
function releaseCoverScene(track) {
  var title = baseSongTitle(String(track && track.title || '').trim());
  var theme = getTrackAITheme(track);
  if (!title) return theme ? 'A scene about ' + theme.toLowerCase() : '';
  return 'A scene of ' + title.toLowerCase() + (theme ? ', about ' + theme.toLowerCase() : '');
}

// The ideas a worker sent, or that were kept, as the app uses them. An idea
// with no scene is dropped.
function normalizeCoverIdeas(ideas) {
  return (Array.isArray(ideas) ? ideas : []).map(function(idea) {
    var look = String(idea && idea.look || '');
    return {
      kind:idea && COVER_KINDS[idea.kind] ? idea.kind : 'place',
      look:COVER_LOOKS.some(function(known) { return known.id === look; }) ? look : 'painting',
      scene:String(idea && idea.scene || '').trim(),
      colours:String(idea && idea.colours || '').trim(),
      space:idea && idea.space === 'top' ? 'top' : 'bottom'
    };
  }).filter(function(idea) { return idea.scene; }).slice(0, 4);
}

// "Close-up · Photograph"
function coverIdeaLabel(idea) {
  var look = COVER_LOOKS.filter(function(known) { return known.id === (idea && idea.look); })[0];
  var kind = COVER_KINDS[idea && idea.kind] || '';
  if (!look || look.label === kind) return kind || 'Picture';
  return (kind ? kind + ' · ' : '') + look.label;
}

// The pictures kept for a song. Before 2026-12-25 there was one, kept under
// the song's own key with its details loose in the song's entry; it stays,
// as the picture with no key of its own.
var COVER_PICTURES_KEPT = 12;
function coverPictures(meta) {
  if (meta && Array.isArray(meta.pictures)) return meta.pictures;
  if (!meta || !meta.at) return [];
  return [{ key:'', scene:meta.scene || '', look:meta.look || 'painting', place:meta.place || 'bottom', seed:meta.seed, own:!!meta.own, at:meta.at }];
}

// The list with one more picture, and those that made way for it: the
// oldest, but never the one in use.
function addCoverPicture(pictures, picture, chosen, max) {
  var list = (pictures || []).concat([picture]);
  var dropped = [];
  while (list.length > max) {
    var index = list.findIndex(function(item) { return item.key !== chosen && item.key !== picture.key; });
    if (index < 0) break;
    dropped.push(list.splice(index, 1)[0]);
  }
  return { pictures:list, dropped:dropped };
}

// A picture of any shape as the square a cover needs: the largest square
// from its middle -- of what is left inside a margin, when it has one.
// { sx, sy, side } in the picture's own pixels.
function coverSquareCrop(width, height, margin) {
  var w = Math.max(0, Number(width) || 0);
  var h = Math.max(0, Number(height) || 0);
  var m = margin || { top:0, right:0, bottom:0, left:0 };
  var innerW = w * (1 - m.left - m.right);
  var innerH = h * (1 - m.top - m.bottom);
  var side = Math.min(innerW, innerH);
  return { sx:Math.round(w * m.left + (innerW - side) / 2), sy:Math.round(h * m.top + (innerH - side) / 2), side:Math.round(side) };
}

// The plain light margin round a painted picture, as a share of each side:
// asked for watercolour or oils, the model sometimes paints the sheet of
// paper too. From an n x n copy's RGBA bytes. Null when there is none: the
// corners differ or aren't light, a side has no margin, or a side stays
// plain so far in that it is the picture's own background.
function coverMargin(rgba, n) {
  function pixel(x, y) {
    var i = (y * n + x) * 4;
    return [rgba[i], rgba[i + 1], rgba[i + 2]];
  }
  var last = n - 1;
  var corners = [pixel(0, 0), pixel(last, 0), pixel(0, last), pixel(last, last)];
  var paper = [0, 1, 2].map(function(c) { return corners.reduce(function(sum, p) { return sum + p[c]; }, 0) / 4; });
  function near(p) {
    return Math.max(Math.abs(p[0] - paper[0]), Math.abs(p[1] - paper[1]), Math.abs(p[2] - paper[2])) <= 12;
  }
  if (Math.min(paper[0], paper[1], paper[2]) < 225 || !corners.every(near)) return null;
  var cap = Math.floor(n * 0.14);
  function depth(at) {
    for (var d = 0; d <= cap; d++) {
      var plain = 0;
      for (var i = 0; i < n; i++) if (near(at(d, i))) plain++;
      if (plain < n * 0.5) return d;
    }
    return -1;
  }
  var sides = {
    top:depth(function(d, i) { return pixel(i, d); }),
    right:depth(function(d, i) { return pixel(last - d, i); }),
    bottom:depth(function(d, i) { return pixel(i, last - d); }),
    left:depth(function(d, i) { return pixel(d, i); })
  };
  var names = Object.keys(sides);
  if (names.some(function(name) { return sides[name] < 1; })) return null;
  // A little further in, past the margin's rough edge.
  names.forEach(function(name) { sides[name] = (sides[name] + n * 0.015) / n; });
  return sides;
}

// What to know about a picture of the songwriter's own (one made in Suno, a
// photo): how big it is against the cover's size, and whether its sides
// are cut to make it square. Suno's own file pictures are 360 x 360.
function ownCoverNote(width, height, px) {
  var w = Math.round(Number(width) || 0);
  var h = Math.round(Number(height) || 0);
  var side = Math.min(w, h);
  var notes = ['Your picture is ' + w.toLocaleString() + ' × ' + h.toLocaleString() + '.'];
  if (w !== h) notes.push('Its middle is used, cut to a square.');
  if (side >= px) notes.push('That’s big enough to stay sharp at ' + px.toLocaleString() + ' × ' + px.toLocaleString() + '.');
  else if (side >= px / 2) notes.push('Scaled up to ' + px.toLocaleString() + ' × ' + px.toLocaleString() + ', it will look a little soft.');
  else notes.push('Scaled up to ' + px.toLocaleString() + ' × ' + px.toLocaleString() + ', it will look blurry. A picture ' + px.toLocaleString() + ' pixels wide, or close, stays sharp.');
  return notes.join(' ');
}

// The sound Claude takes the song's feeling from: its own Suno style, else
// its genre, mood, theme and tags.
function releaseCoverStyle(track) {
  var prompt = String(track && track.prompt || '').replace(/\s+/g, ' ').trim();
  if (prompt) return trimText(prompt, 400);
  var tags = Array.isArray(track && track.aiTags) ? track.aiTags.slice(0, 5) : [];
  return [track && track.genre !== 'Other' ? track.genre : '', track && track.mood, getTrackAITheme(track)]
    .concat(tags).filter(Boolean).join(', ');
}

// Words into lines no wider than maxWidth. width(text) measures a line. A
// single word wider than the line keeps a line of its own. Two lines are
// split where they come out most even -- "Fresh Cup, / Clean Slate", not
// "Fresh Cup, Clean / Slate" -- and more are filled greedily.
function wrapCoverWords(words, width, maxWidth) {
  var lines = [];
  var line = '';
  words.forEach(function(word) {
    var next = line ? line + ' ' + word : word;
    if (line && width(next) > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  });
  if (line) lines.push(line);
  if (lines.length !== 2) return lines;
  var best = lines;
  var widest = Infinity;
  for (var i = 1; i < words.length; i++) {
    var split = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
    var span = Math.max(width(split[0]), width(split[1]));
    if (span < widest) { widest = span; best = split; }
  }
  return best;
}

// The title as large as it goes: at most maxLines lines (2) no wider than
// maxWidth -- and, given maxHeight, no taller, at `leading` ems a line --
// from maxSize down by 4% a step to minSize. measure(text, size) gives a
// line's width at a size. { size, lines }; at minSize the lines are
// whatever fits, however many.
function fitCoverTitle(title, measure, opts) {
  var words = String(title || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return { size:0, lines:[] };
  var maxLines = opts.maxLines || 2;
  var maxHeight = opts.maxHeight || Infinity;
  for (var size = opts.maxSize; size > opts.minSize; size = Math.floor(size * 0.96)) {
    var at = size;
    var lines = wrapCoverWords(words, function(text) { return measure(text, at); }, opts.maxWidth);
    if (lines.length <= maxLines && lines.length * at * (opts.leading || 1) <= maxHeight
      && lines.every(function(line) { return measure(line, at) <= opts.maxWidth; })) {
      return { size:size, lines:lines };
    }
  }
  return { size:opts.minSize, lines:wrapCoverWords(words, function(text) { return measure(text, opts.minSize); }, opts.maxWidth) };
}

// Where each line sits on a cover `size` pixels square: the title's lines
// and the artist under them, as one block against the top or bottom margin.
// Baselines, with capitals taken as 0.72 em tall. { x, top, bottom,
// lines: [y], artist: y }.
function coverTextLayout(opts) {
  var style = opts.style;
  var count = opts.lines || 0;
  var cap = 0.72;
  var titleHeight = count ? opts.titleSize * (cap + (count - 1) * style.leading) : 0;
  var gap = count && opts.artist ? opts.titleSize * 0.26 + style.artistSize * 0.42 : 0;
  var height = titleHeight + gap + (opts.artist ? style.artistSize * cap : 0);
  var top = opts.place === 'top' ? COVER_MARGIN : opts.size - COVER_MARGIN - height;
  var lines = [];
  for (var i = 0; i < count; i++) lines.push(Math.round(top + opts.titleSize * (cap + i * style.leading)));
  return {
    x:style.align === 'center' ? opts.size / 2 : COVER_MARGIN,
    top:Math.round(top),
    bottom:Math.round(top + height),
    lines:lines,
    artist:Math.round(top + height)
  };
}

// "Pauwi - cover.jpg", without the characters Windows refuses in a name.
function coverFileName(title) {
  var name = String(title || '').replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return (name ? name + ' - ' : '') + 'cover.jpg';
}
