"use strict";
// Story clips: which part of a song a clip uses, how its words wrap, and
// what it is recorded in.
const test = require("node:test");
const assert = require("node:assert/strict");
const g = require("./helpers/data-scripts.js").loadDataScripts();

const SHEET = [
  "[Verse 1]",
  "Woke up September with the radio on",
  "Counted out the quiet years",
  "[Pre-Chorus]",
  "And I know, I know",
  "[Chorus]",
  "Still in, still in",
  "Never folding on a Sunday",
  "[Verse 2]",
  "My brother bet the farm",
  "[Chorus]",
  "Still in, still in"
].join("\n");

// Each sung line four seconds long, the first at 10s.
function evenTimes(count) {
  return Array.from({ length: count }, (_, i) => [10 + i * 4, 14 + i * 4]);
}

test("a clip starts just before the first chorus, not the pre-chorus", () => {
  const rows = g.parseLyricSheet(SHEET);
  const pick = g.pickStoryStart(rows, evenTimes(7), 180, 15);
  // "Still in, still in" is the fourth sung line: 10 + 3 * 4 = 22s.
  assert.deepEqual(pick, { start: 21.2, reason: "chorus" });
});

test("without a chorus label, the line sung most; then where the singing starts", () => {
  const hook = g.parseLyricSheet("Walking home\nOh my love\nRain again\nOh, my love!\nThe end");
  assert.deepEqual(g.pickStoryStart(hook, evenTimes(5), 180, 15), { start: 13.2, reason: "hook" });
  const plain = g.parseLyricSheet("One line\nAnother line\nA third");
  assert.deepEqual(g.pickStoryStart(plain, evenTimes(3), 180, 15), { start: 9.2, reason: "first-line" });
});

test("untimed songs start a third of the way in, and no clip runs past the end", () => {
  const rows = g.parseLyricSheet(SHEET);
  assert.deepEqual(g.pickStoryStart(rows, null, 180, 15), { start: 60, reason: "middle" });
  assert.deepEqual(g.pickStoryStart([], null, 0, 15), { start: 0, reason: "middle" });
  // A chorus at 2:55 of a three-minute song: the clip ends with the song.
  const late = g.pickStoryStart(rows, evenTimes(7).map(([a, b]) => [a + 160, b + 160]), 190, 15);
  assert.deepEqual(late, { start: 175, reason: "chorus" });
  assert.equal(g.pickStoryStart(rows, null, 20, 30).start, 0);
});

test("a clip ends on a finished line near the length asked for", () => {
  // A breath after each line: the clip that would stop at 15s, halfway
  // through the fourth line, stops after the third with room to fade.
  const lines = [[0.8, 4], [5, 8], [9, 12.5], [14, 18.4], [20, 24]];
  assert.deepEqual(g.pickStoryEnd(lines, 0, 15, 180), { length: 13.3, fade: 0.8, clean: true });
  // The pause after 18.4 is as real as the one before it, but further off.
  assert.equal(g.pickStoryEnd(lines, 0, 17, 180).length, 19.2);
  // Line straight into line: fade over the join.
  assert.deepEqual(g.pickStoryEnd([[0, 5], [5, 10], [10, 15.5], [15.5, 21]], 0, 15, 180), { length: 15.65, fade: 0.4, clean: true });
});

test("long lines may stretch a clip further, and no clip passes the song's end", () => {
  const long = [[0.8, 10.2], [10.4, 19.2], [21, 30]];
  assert.deepEqual(g.pickStoryEnd(long, 0, 15, 180), { length: 20, fade: 0.8, clean: true });
  assert.deepEqual(g.pickStoryEnd([[0.8, 30]], 0, 15, 180), { length: 15, fade: 0.8, clean: false });
  assert.deepEqual(g.pickStoryEnd(null, 100, 15, 180), { length: 15, fade: 0.8, clean: false });
  assert.deepEqual(g.pickStoryEnd(null, 170, 15, 180), { length: 10, fade: 0.8, clean: false });
  const last = g.pickStoryEnd([[166, 170], [171, 179.8]], 165, 15, 180);
  assert.equal(last.length, 15);
  assert.ok(last.clean && last.fade >= 0.35);
});

test("a clip shows its own lines, not the tail of the one before", () => {
  const times = [[10, 14], [14.5, 18], [18, 22], [29, 33]];
  // Opening 0.8s before the second line, the first is nearly over.
  assert.deepEqual(g.storyLineWindow(times, 13.7, 15), { first: 1, last: 2 });
  // Moved by hand to early in a line: it is still worth showing.
  assert.deepEqual(g.storyLineWindow(times, 11, 8), { first: 0, last: 2 });
  assert.equal(g.storyLineWindow(times, 40, 15), null);
  assert.equal(g.storyLineWindow(null, 0, 15), null);
});

test("the first line waits from the first frame; later ones come with the voice", () => {
  const times = [[10, 14], [14.5, 18], [18, 22], [29, 33]];
  const shown = { first: 1, last: 3 };
  assert.deepEqual(g.storyLineAt(times, shown, 13.7), { index: 1, since: -Infinity });
  assert.deepEqual(g.storyLineAt(times, shown, 17.8), { index: 1, since: -Infinity });
  assert.deepEqual(g.storyLineAt(times, shown, 17.9), { index: 2, since: 17.85 });
  // A seven-second break: the next line comes up early and waits.
  assert.equal(g.storyLineAt(times, shown, 23).index, 2);
  assert.deepEqual(g.storyLineAt(times, shown, 24), { index: 3, since: 23.5 });
});

test("timed words keep their times as they wrap into rows", () => {
  const words = [{ text: "still", start: 1, end: 2 }, { text: "in", start: 2, end: 3 }, { text: "never", start: 3, end: 4 }];
  const rows = g.wrapStoryWords(words, (s) => s.length * 10, 100);
  assert.deepEqual(rows, [
    [{ text: "still", start: 1, end: 2, x: 0, width: 50 }, { text: "in", start: 2, end: 3, x: 60, width: 20 }],
    [{ text: "never", start: 3, end: 4, x: 0, width: 50 }]
  ]);
  assert.deepEqual(g.wrapStoryWords([], (s) => s.length, 100), []);
});

test("short lines are set bigger than long ones, and every line fits", () => {
  const measure = (s) => s.length * 58;   // at 100px
  const short = g.pickStoryLyricSize(["God, I was slow", "Still in"], measure, 880, 500);
  const long = g.pickStoryLyricSize(["God, I was slow", "By day it's someone else's loss, by night the stack is mine"], measure, 880, 500);
  assert.equal(short, 132);
  assert.ok(long < short && long >= 74);
  // One word too wide for the big sizes brings the size down, not the word.
  const word = g.pickStoryLyricSize(["pinakamahalaga"], measure, 880, 500);
  assert.ok(measure("pinakamahalaga") * word / 100 <= 880);
});

test("words wrap to the width, with an ellipsis past the last line", () => {
  const measure = (s) => s.length * 10;
  assert.deepEqual(g.wrapStoryText("still in still in never folding", measure, 150, 3), ["still in still", "in never", "folding"]);
  assert.deepEqual(g.wrapStoryText("still in still in never folding", measure, 150, 2), ["still in still", "in never…"]);
  assert.deepEqual(g.wrapStoryText("  ", measure, 160, 2), []);
  assert.deepEqual(g.wrapStoryText("supercalifragilistic word", measure, 100, 3), ["supercalifragilistic", "word"]);
});

test("clips record in MP4 where the browser can, else WebM", () => {
  assert.equal(g.pickStoryFormat((t) => t.startsWith("video/mp4")).ext, "mp4");
  assert.equal(g.pickStoryFormat((t) => t === "video/webm;codecs=vp9,opus").type, "video/webm;codecs=vp9,opus");
  assert.equal(g.pickStoryFormat(() => false), null);
  assert.equal(g.pickStoryFormat(() => { throw new Error("no"); }), null);
});

test("file names keep the title and drop what file systems refuse", () => {
  assert.equal(g.storyFileName("Still In (1)", "mp4"), "Still In (1) - SonicVault clip.mp4");
  assert.equal(g.storyFileName('AC/DC: "Live"?', "webm"), "ACDC Live - SonicVault clip.webm");
  assert.equal(g.storyFileName("", ""), "Song - SonicVault clip.mp4");
});

test("bars follow the analyser, from silence to full", () => {
  assert.deepEqual(g.storyBarLevels(null, 4), [0, 0, 0, 0]);
  const quiet = g.storyBarLevels(new Uint8Array(512), 28);
  assert.equal(quiet.length, 28);
  assert.ok(quiet.every((v) => v === 0));
  const loud = g.storyBarLevels(new Uint8Array(512).fill(255), 28);
  assert.ok(loud.every((v) => v === 1));
  const bass = new Uint8Array(512);
  bass.fill(200, 0, 12);
  const levels = g.storyBarLevels(bass, 28);
  assert.ok(levels[0] > 0.5 && levels[27] === 0, "low notes light the first bars only");
});

test("the first frame is at full strength, and the clip goes out at the end", () => {
  assert.equal(g.storyFade(0, 15), 1);
  assert.equal(g.storyFade(7, 15), 1);
  assert.equal(g.storyFade(15, 15), 0);
  assert.ok(g.storyFade(14.7, 15) > 0 && g.storyFade(14.7, 15) < 1);
});

test("palette colours take an opacity for gradients", () => {
  assert.equal(g.hslWithAlpha("hsl(200 80% 62%)", 0.5), "hsla(200, 80%, 62%, 0.5)");
  assert.equal(g.hslWithAlpha("hsla(230, 14%, 70%, .1)", 0), "hsla(230, 14%, 70%, 0)");
  assert.equal(g.hslWithAlpha("#fff", 0.2), "rgba(255, 255, 255, 0.2)");
});

test("the device keeps the newest clips, and says which files to let go", () => {
  const list = [1, 2, 3, 4, 5].map((n) => ({ id: "c" + n }));
  const result = g.keepRecentClip(list, { id: "c9" }, 5);
  assert.deepEqual(result.kept.map((c) => c.id), ["c9", "c1", "c2", "c3", "c4"]);
  assert.deepEqual(result.dropped.map((c) => c.id), ["c5"]);
  // Keeping one again moves it to the front instead of listing it twice.
  assert.deepEqual(g.keepRecentClip(list, { id: "c3" }, 5).kept.map((c) => c.id), ["c3", "c1", "c2", "c4", "c5"]);
  assert.deepEqual(g.keepRecentClip(null, { id: "a" }).kept.map((c) => c.id), ["a"]);
  assert.deepEqual(g.keepRecentClip([null, { title: "no id" }], { id: "a" }).kept.map((c) => c.id), ["a"]);
});

test("a kept clip's age reads like speech", () => {
  const now = Date.parse("2026-10-04T12:00:00Z");
  const ago = (s) => new Date(now - s * 1000).toISOString();
  assert.equal(g.storyClipAge(ago(20), now), "just now");
  assert.equal(g.storyClipAge(ago(60), now), "1 minute ago");
  assert.equal(g.storyClipAge(ago(3 * 3600 + 5), now), "3 hours ago");
  assert.equal(g.storyClipAge(ago(30 * 3600), now), "yesterday");
  assert.equal(g.storyClipAge(ago(3 * 86400), now), "3 days ago");
  assert.equal(g.storyClipAge(ago(15 * 86400), now), "2 weeks ago");
  assert.equal(g.storyClipAge(ago(60 * 86400), now), "over a month ago");
  assert.equal(g.storyClipAge("not a date", now), "");
});
