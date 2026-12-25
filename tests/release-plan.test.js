"use strict";
// A song's release page: what is left to do, the dates and the answers.
const test = require("node:test");
const assert = require("node:assert/strict");
const g = require("./helpers/data-scripts.js").loadDataScripts();

const TODAY = "2026-12-25";   // a Friday
const URL22 = "4uLU6hMCjMI75M1A2tKUQC";
const song = (extra) => Object.assign({ id: "t-1", title: "Pauwi", source: "Suno", madeAt: "2026-08-31T12:00:00Z", duration: 168, genre: "Indie Folk", fileName: "pauwi.mp3",
  lyrics: "[Verse 1]\nUuwi na ako\nsa inyo\n\n[Chorus]\nPauwi na" }, extra);
const plan = (track, ctx) => g.releasePlan(track, Object.assign({
  check: g.releaseCheck(track, { planSince: "2026-02-21", timed: true, ...(ctx && ctx.facts) }), cover: true, artist: "A Name", songwriter: "B Name", today: TODAY
}, ctx));

test("a Spotify link is tidied, and nothing else passes for one", () => {
  const clean = "https://open.spotify.com/track/" + URL22;
  assert.equal(g.spotifyLink(" " + clean + "?si=abc123 "), clean);
  assert.equal(g.spotifyLink("open.spotify.com/intl-de/track/" + URL22), clean);
  assert.equal(g.spotifyLink("https://open.spotify.com/album/" + URL22 + "/"), "https://open.spotify.com/album/" + URL22);
  for (const bad of ["", null, "https://open.spotify.com/artist/" + URL22, "https://open.spotify.com/track/short", "https://evil.example/open.spotify.com/track/" + URL22,
    "javascript:alert(1)//open.spotify.com/track/" + URL22, clean + "\" onclick=\"x"]) assert.equal(g.spotifyLink(bad), "", String(bad));
});

test("whatever is stored, the record can be relied on", () => {
  const empty = { started: 0, day: "", words: "", explicit: null, ticks: {}, url: "" };
  for (const saved of [undefined, null, "x", [], 7, { day: "2027-02-31", words: "<b>", explicit: "yes", ticks: { wav: "x", hack: 5, uploaded: -1 }, url: "http://x", started: "no" }, { ticks: null }]) {
    assert.deepEqual(g.releaseRecord({ release: saved }), empty);
  }
  assert.deepEqual(g.releaseRecord(null), empty);
});

test("changes add up, a tick comes off again, and the start stays", () => {
  const track = song();
  track.release = g.releaseChange(track, { ticks: { wav: 100 } }, 100);
  track.release = g.releaseChange(track, { day: "2027-01-22", words: "me" }, 200);
  track.release = g.releaseChange(track, { ticks: { uploaded: 300 } }, 300);
  assert.deepEqual(track.release, { started: 100, day: "2027-01-22", words: "me", explicit: null, ticks: { wav: 100, uploaded: 300 }, url: "" });
  track.release = g.releaseChange(track, { ticks: { uploaded: 0 } }, 400);
  assert.deepEqual(track.release.ticks, { wav: 100 });
  assert.doesNotThrow(() => JSON.stringify(track.release));
});

test("a release goes from getting ready to out, one step at a time", () => {
  const track = song();
  const at = (change) => { track.release = g.releaseChange(track, change, 1); return plan(track); };
  let now = plan(track, { cover: false });
  assert.equal(now.stage, "preparing");
  assert.equal(now.next, "cover");
  assert.deepEqual([now.done, now.total], [1, 8]);
  assert.equal(plan(track).next, "audio");
  assert.equal(at({ ticks: { wav: 1 } }).next, "details");
  now = at({ words: "me" });
  assert.equal(now.stage, "ready");
  assert.equal(now.next, "day");
  assert.equal(at({ day: "2027-01-22" }).next, "uploaded");
  now = at({ ticks: { uploaded: 1 } });
  assert.equal(now.label, "Uploaded, out Fri 22 Jan 2027");
  assert.equal(now.next, "link");
  now = at({ url: "https://open.spotify.com/track/" + URL22 });
  assert.equal(now.stage, "out");
  assert.equal(now.next, "lyrics");
  now = at({ ticks: { lyrics: 1 } });
  assert.deepEqual([now.next, now.done], ["", now.total]);
});

test("an instrumental has no words to answer for, and a WAV in the vault is enough", () => {
  const track = song({ lyrics: "", aiVocalStyle: "Instrumental", fileName: "Your Own Anchor.wav" });
  const now = plan(track);
  assert.equal(now.stage, "ready");
  assert.ok(!("lyrics" in now.steps));
  assert.deepEqual(g.releaseAIAnswers(track, "").map((a) => a.label), ["Music", "Audio"]);
});

test("findings are settled one by one; a blocked song and an unset plan date can't be ticked away", () => {
  const twin = { facts: { clashes: [{ id: "t-2" }] } };
  const track = song();
  assert.deepEqual(plan(track, twin).open.map((item) => item.key), ["clash"]);
  track.release = g.releaseChange(track, { ticks: { clash: 1 } }, 1);
  assert.ok(plan(track, twin).steps.checks);
  assert.ok(!plan(track, { facts: { planSince: "2026-08-31" } }).steps.checks, "the tick answers only its own finding");
  track.release = { ticks: { rights: 1, clash: 1, plan: 1 } };
  assert.ok(!plan(track, { facts: { planSince: "" } }).steps.checks);
  const blocked = plan(track, { facts: { planSince: "2026-09-15" } });
  assert.equal(blocked.stage, "blocked");
  assert.equal(blocked.next, "");
  track.release.url = "https://open.spotify.com/track/" + URL22;
  assert.equal(plan(track, { facts: { planSince: "2026-09-15" } }).stage, "out", "a song that is out stays out");
});

test("words that may be explicit wait for an answer, either one", () => {
  const track = song({ lyrics: "[Verse]\nputang ina", release: { words: "me" } });
  assert.ok(plan(track).flagged);
  assert.ok(plan(track).steps.checks, "it is asked with the form's answers, not twice");
  assert.ok(!plan(track).steps.details);
  for (const answer of [true, false]) {
    track.release = g.releaseChange(track, { explicit: answer }, 1);
    assert.ok(plan(track).steps.details);
  }
});

test("dates: a Friday four weeks out, the days before it, and days that are too soon or gone", () => {
  assert.equal(g.suggestReleaseDay(TODAY), "2027-01-22");
  assert.equal(g.suggestReleaseDay("2026-12-26"), "2027-01-29");
  assert.equal(g.releaseDayLabel("2027-01-22"), "Fri 22 Jan 2027");
  assert.deepEqual(g.releaseDates("2027-01-22", TODAY), { left: 28, uploadBy: "2027-01-08", pitchBy: "2027-01-15", canPitch: true, passed: false });
  assert.equal(g.releaseDates("2027-01-01", TODAY).canPitch, true, "seven days is enough");
  assert.equal(g.releaseDates("2026-12-31", TODAY).canPitch, false);
  assert.equal(g.releaseDates("", TODAY), null);
  const late = song({ release: { day: "2026-12-20" } });
  assert.equal(plan(late).steps.day, false, "a day that has passed is no release date");
  late.release.ticks = { uploaded: 1 };
  assert.equal(plan(late).label, "Uploaded, due out Sun 20 Dec 2026");
  assert.ok(plan(late).steps.day);
});

test("lyrics go out as sung: no section tags, one gap between sections", () => {
  assert.equal(g.releaseLyrics("[Intro]\n\n[Verse 1]\n  One \nTwo\n\n\n[Chorus]\nThree (oh)\n[End]"), "One\nTwo\n\nThree (oh)");
  assert.equal(g.releaseLyrics(""), "");
});

test("the AI answers follow who made what", () => {
  const says = (track, words) => g.releaseAIAnswers(track, words).map((a) => a.label + ": " + a.value);
  assert.deepEqual(says(song(), "me"), ["Lyrics: No, you wrote them", "Music: Yes", "Audio: Yes, all of it"]);
  assert.match(says(song(), "both")[0], /AI helped/);
  assert.match(says(song(), "")[0], /Say who wrote them/);
  const own = song({ source: "Original", madeAt: "" });
  assert.deepEqual(says(own, "me"), ["Lyrics: No, you wrote them", "Music and audio: Only if AI made part of the recording"]);
  assert.match(says(song({ source: "Original" }), "me")[1], /Yes/, "Suno's stamp settles it");
});

test("the sheet holds every answer", () => {
  const sheet = g.releaseSheet(song(), { title: "Pauwi", artist: "A Name", songwriter: "", language: "Tagalog", explicit: false, day: "2027-01-22", words: "me" });
  assert.equal(sheet, ["Title: Pauwi", "Artist: A Name", "Songwriter: (not set)", "Genre: Indie Folk", "Language: Tagalog", "Explicit: No", "Release date: Fri 22 Jan 2027",
    "AI, lyrics: No, you wrote them", "AI, music: Yes", "AI, audio: Yes, all of it"].join("\n"));
});
