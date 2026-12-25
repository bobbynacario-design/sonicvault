"use strict";
// Release covers: what the picture shows, and how the title is set.
const test = require("node:test");
const assert = require("node:assert/strict");
const g = require("./helpers/data-scripts.js").loadDataScripts();

// A stand-in for measureText: every character half the font size wide.
const measure = (text, size) => text.length * size * 0.5;

test("the picture starts as a scene of the title, and of its theme when known", () => {
  assert.equal(g.releaseCoverScene({ title: "Still In (2)" }), "A scene of still in");
  assert.equal(g.releaseCoverScene({ title: "Pauwi", aiTheme: "Homecoming" }), "A scene of pauwi, about homecoming");
  assert.equal(g.releaseCoverScene({ title: "", aiTheme: "Rain" }), "A scene about rain");
  assert.equal(g.releaseCoverScene({}), "");
});

test("its colours come from the Suno style, else the song's genre, mood, theme and tags", () => {
  assert.equal(g.releaseCoverStyle({ prompt: "  acoustic folk,\n mandolin  " }), "acoustic folk, mandolin");
  assert.equal(g.releaseCoverStyle({ genre: "Folk", mood: "Warm", aiTheme: "home", aiTags: ["dusk", "road"] }), "Folk, Warm, home, dusk, road");
  assert.equal(g.releaseCoverStyle({ genre: "Other", mood: "Chill" }), "Chill", "the placeholder genre is left out");
});

test("a short title is set large on one line", () => {
  const fit = g.fitCoverTitle("Pauwi", measure, { maxWidth: 2580, maxSize: 330, minSize: 150 });
  assert.deepEqual(fit, { size: 330, lines: ["Pauwi"] });
});

test("a title that fits two lines keeps its size; a longer one shrinks until it does", () => {
  assert.deepEqual(g.fitCoverTitle("Mama Holds the Phone Too Low", measure, { maxWidth: 2580, maxSize: 330, minSize: 150 }),
    { size: 330, lines: ["Mama Holds the", "Phone Too Low"] });
  const title = "Turns Out You Were the Weather I Lived In";
  const fit = g.fitCoverTitle(title, measure, { maxWidth: 2580, maxSize: 330, minSize: 150 });
  assert.equal(fit.lines.length, 2);
  assert.ok(fit.size < 330 && fit.size >= 150);
  fit.lines.forEach((line) => assert.ok(measure(line, fit.size) <= 2580, line));
  assert.equal(fit.lines.join(" "), title);
});

test("past the smallest size, the words wrap as they must", () => {
  const long = "One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen";
  const fit = g.fitCoverTitle(long, measure, { maxWidth: 2580, maxSize: 330, minSize: 150 });
  assert.equal(fit.size, 150);
  assert.ok(fit.lines.length > 2);
  assert.deepEqual(g.fitCoverTitle("  ", measure, { maxWidth: 100, maxSize: 30, minSize: 10 }), { size: 0, lines: [] });
});

test("the file is named after the title, without characters Windows refuses", () => {
  assert.equal(g.coverFileName("Pauwi"), "Pauwi - cover.jpg");
  assert.equal(g.coverFileName('What? "Now": a/b'), "What Now ab - cover.jpg");
  assert.equal(g.coverFileName(""), "cover.jpg");
});

test("a picture of any shape is cut to the square from its middle", () => {
  assert.deepEqual(g.coverSquareCrop(1536, 1536), { sx: 0, sy: 0, side: 1536 });
  assert.deepEqual(g.coverSquareCrop(1920, 1080), { sx: 420, sy: 0, side: 1080 });
  assert.deepEqual(g.coverSquareCrop(1000, 1500), { sx: 0, sy: 250, side: 1000 });
  assert.deepEqual(g.coverSquareCrop(undefined, 10), { sx: 0, sy: 5, side: 0 });
});

test("a picture of your own says how it will look at full size", () => {
  assert.match(g.ownCoverNote(3000, 3000, 3000), /3,000 × 3,000\. That’s big enough to stay sharp/);
  assert.match(g.ownCoverNote(1536, 1536, 3000), /it will look a little soft/);
  assert.match(g.ownCoverNote(360, 360, 3000), /it will look blurry/, "a Suno file's own picture");
  assert.match(g.ownCoverNote(4000, 3000, 3000), /Its middle is used, cut to a square\. That’s big enough/);
});

test("the words go at the bottom or the top", () => {
  assert.deepEqual(g.COVER_PLACES.map((p) => p.id), ["bottom", "top"]);
});

test("a band's light is its mean, with how dark and bright its extremes are", () => {
  const light = g.coverLight([255, 255, 255, 255, 0, 0, 0, 255]);
  assert.equal(Math.round(light.mean * 10) / 10, 127.5);
  assert.deepEqual([Math.round(light.low), Math.round(light.high)], [0, 255]);
  assert.equal(Math.round(g.coverLight([250, 240, 220, 255]).mean), 241, "a pale watercolour sky");
  assert.deepEqual(g.coverLight([]), { mean: 0, low: 0, high: 0 });
});

test("words take the ink that needs the least shade, and no more than makes them readable", () => {
  const night = g.coverInk({ mean: 30, low: 10, high: 60 });
  assert.deepEqual([night.title, night.alpha], ["#ffffff", 0], "a dark picture keeps its own dark");
  const sky = g.coverInk({ mean: 235, low: 220, high: 250 });
  assert.deepEqual([sky.title, sky.alpha], ["#18202c", 0], "a pale one keeps its light");
  const busy = g.coverInk({ mean: 90, low: 20, high: 200 });
  assert.equal(busy.title, "#ffffff");
  assert.equal(busy.shade, "0,0,0");
  assert.ok(200 * (1 - busy.alpha) <= 113, "its bright parts are brought down behind white words");
  const pale = g.coverInk({ mean: 200, low: 120, high: 250 });
  assert.equal(pale.shade, "255,255,255");
  assert.ok(120 + (255 - 120) * pale.alpha >= 141, "its dark parts are lifted behind dark words");
});

test("every lettering keeps a short and a long title inside the space the picture leaves", () => {
  assert.deepEqual(g.COVER_LETTERING.map((s) => s.id), ["wide", "serif", "poster", "quiet", "hand"], "the ids the worker offers Claude");
  for (const style of g.COVER_LETTERING) {
    for (const title of ["Pauwi", "Fresh Cup, Clean Slate"]) {
      for (const place of ["top", "bottom"]) {
        const fit = g.fitCoverTitle(title, measure, { maxWidth: 2620, maxHeight: 1050 - 190 - style.artistSize * 1.1, maxSize: style.maxSize, minSize: style.minSize, leading: style.leading, maxLines: 2 });
        const at = g.coverTextLayout({ size: 3000, place, style, titleSize: fit.size, lines: fit.lines.length, artist: true });
        const name = style.id + " " + title + " " + place;
        assert.ok(fit.lines.length <= 2, name);
        assert.ok(place === "top" ? at.top === 190 && at.bottom <= 1130 : at.bottom === 2810 && at.top >= 1870, name + " " + at.top + "-" + at.bottom);
        assert.ok(at.artist > at.lines[at.lines.length - 1], name + ": the artist is under the title");
        assert.equal(at.x, style.align === "center" ? 1500 : 190);
      }
    }
  }
});

test("two lines are split where they come out most even", () => {
  const opts = { maxWidth: 2620, maxSize: 350, minSize: 150 };
  assert.deepEqual(g.fitCoverTitle("Fresh Cup, Clean Slate", measure, opts).lines, ["Fresh Cup,", "Clean Slate"]);
  assert.deepEqual(g.fitCoverTitle("You Were the Weather", measure, opts).lines, ["You Were", "the Weather"]);
});

test("a title is set smaller where its lines would be too tall", () => {
  const tall = g.fitCoverTitle("Mama Holds the Phone Too Low", measure, { maxWidth: 2580, maxSize: 330, minSize: 150, maxHeight: 400, leading: 1 });
  assert.equal(tall.lines.length, 2);
  assert.ok(tall.size <= 200 && tall.size > 150);
});

test("without Claude's choice, the lettering follows the song's sound", () => {
  assert.equal(g.coverLetteringFor({ genre: "Folk" }), "serif");
  assert.equal(g.coverLetteringFor({ genre: "Other", prompt: "lo-fi acoustic" }), "quiet");
  assert.equal(g.coverLetteringFor({ genre: "Hip-Hop" }), "poster");
  assert.equal(g.coverLetteringFor({}), "wide");
  assert.equal(g.coverLettering("neon").id, "wide");
});

test("ideas are read safely, and named by what they are", () => {
  const ideas = g.normalizeCoverIdeas([
    { kind: "closeup", look: "photo", scene: " A cup. ", colours: "brown", space: "top" },
    { kind: "x", look: "neon", scene: "A road." }, { kind: "place", scene: " " }, null
  ]);
  assert.deepEqual(ideas, [
    { kind: "closeup", look: "photo", scene: "A cup.", colours: "brown", space: "top" },
    { kind: "place", look: "painting", scene: "A road.", colours: "", space: "bottom" }
  ]);
  assert.deepEqual(g.normalizeCoverIdeas(undefined), []);
  assert.equal(g.coverIdeaLabel(ideas[0]), "Close-up · Photograph");
  assert.equal(g.coverIdeaLabel({ kind: "abstract", look: "abstract" }), "Abstract");
  assert.equal(g.coverIdeaLabel({ look: "print" }), "Print");
});

test("a song's one picture from before is kept beside its new ones", () => {
  assert.deepEqual(g.coverPictures({ scene: "typed, never painted" }), []);
  const old = g.coverPictures({ scene: "a field", look: "painting", seed: 7, place: "top", at: "2026-10-14" });
  assert.deepEqual(old, [{ key: "", scene: "a field", look: "painting", place: "top", seed: 7, own: false, at: "2026-10-14" }]);
  assert.deepEqual(g.coverPictures({ at: "2026-10-14", pictures: [] }), []);
  const more = g.addCoverPicture(old, { key: "b" }, "", 12);
  assert.deepEqual(more.pictures.map((p) => p.key), ["", "b"]);
});

test("past a dozen, the oldest picture makes way, never the one in use", () => {
  const list = [{ key: "a" }, { key: "b" }, { key: "c" }];
  const kept = g.addCoverPicture(list, { key: "d" }, "a", 3);
  assert.deepEqual(kept.pictures.map((p) => p.key), ["a", "c", "d"]);
  assert.deepEqual(kept.dropped.map((p) => p.key), ["b"]);
  assert.deepEqual(list.map((p) => p.key), ["a", "b", "c"], "the list given is left alone");
});

// A 128 x 128 picture: `inside` with `paper` round it, `edge` pixels deep.
function sheet(edge, paper, inside) {
  const out = [];
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
    const rim = Math.min(x, y, 127 - x, 127 - y) < edge;
    out.push(...(rim ? paper : inside), 255);
  }
  return out;
}

test("the paper painted round a picture is found, and cut off", () => {
  const white = [253, 253, 252];
  const margin = g.coverMargin(sheet(6, white, [90, 110, 140]), 128);
  assert.ok(margin.top > 6 / 128 && margin.top < 9 / 128);
  const crop = g.coverSquareCrop(1536, 1536, margin);
  assert.ok(crop.sx >= 72 && crop.side <= 1536 - 144 && crop.side > 1250, JSON.stringify(crop));
  assert.equal(g.coverMargin(sheet(0, white, [90, 110, 140]), 128), null, "no margin");
  assert.equal(g.coverMargin(sheet(6, [40, 40, 40], [90, 110, 140]), 128), null, "a dark edge is part of the picture");
  assert.equal(g.coverMargin(sheet(40, white, [90, 110, 140]), 128), null, "a small subject on a plain light ground");
  const sky = sheet(0, white, [90, 110, 140]);
  for (let i = 0; i < 128 * 10 * 4; i++) sky[i] = 253;
  assert.equal(g.coverMargin(sky, 128), null, "a pale sky along the top alone");
});
