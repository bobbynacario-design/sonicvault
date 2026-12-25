"use strict";
// The Ready for Spotify card and a song's release page, as they are drawn.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const g = require("./helpers/data-scripts.js").loadDataScripts();

const song = (extra) => Object.assign({ id: "t-1", title: "Pauwi", source: "Suno", madeAt: "2026-08-31T12:00:00Z", created: "2026-08-31", duration: 168, genre: "Indie Folk", fileName: "pauwi.mp3",
  lyrics: "[Verse 1]\nUuwi na ako sa inyo\nmamaya pa ang bus\nhintay lang" }, extra);
const nodes = {};
const node = (id) => (nodes[id] = nodes[id] || { id, innerHTML: "", textContent: "", value: "", contains: () => false, querySelectorAll: () => [], focus() {}, classList: { toggle() {} } });
Object.assign(globalThis, {
  window: globalThis, document: { getElementById: (id) => (id in nodes ? node(id) : null), activeElement: null },
  tracks: [], appSettings: { release: { sunoPlanSince: "2026-02-21" } }, _coverDemoActive: false, _activeView: "insights",
  memoVersionKey: undefined, getVersionGroup: () => null, hasUsableLyricTimes: () => false, getSongCoverIndex: () => ({}),
  getVaultTrack: (id) => tracks.find((t) => t.id === id) || null, releaseArtistName: () => String(appSettings.release.artistName || ""),
  tidyRow: (track, facts, actions, extra) => "<row>" + g.esc(track.title) + facts + actions + (extra || "") + "</row>", tidyButton: (label, call) => "<button onclick=\"" + call + "\">" + label + "</button>",
  buildCoverArt: () => "", switchView: (view) => { globalThis._activeView = view; if (view === "release") drawReleasePage(); }, scrollTo() {},
  saves: 0, persistTracks: () => { saves++; }, save: (key, value) => { globalThis.savedSettings = value; }, showToast: (text) => { globalThis.toast = text; }, confirm: () => true,
  copyText: async (text) => { globalThis.copied = text; }
});
for (const file of ["folds", "release", "release-page"]) vm.runInThisContext(fs.readFileSync(path.join(__dirname, "..", "js", "features", file + ".js"), "utf8"), { filename: file });
["release-card", "release-page", "rp-link", "rp-link-note"].forEach(node);

test("the card lists songs with no other take, and a release leaves the lists for its own", () => {
  tracks = [song(), song({ id: "t-2", title: "Open This Later", lyrics: "" })];
  renderRelease();
  assert.doesNotMatch(nodes["release-card"].innerHTML, /Your releases/);
  assert.equal(nodes["release-card"].innerHTML.match(/<row>/g).length, 2);
  tracks[0].release = { started: 1, day: "2099-01-02", words: "me" };
  renderRelease();
  const html = nodes["release-card"].innerHTML;
  assert.equal(html.match(/<row>/g).length, 2, "each song once");
  assert.match(html, /Your releases.*Pauwi<strong>Getting ready<\/strong> · planned for Fri 2 Jan 2099 · next: choose a cover/s);
  // Its other take leaves with it.
  const group = [tracks[0], tracks[1]];
  globalThis.getVersionGroup = () => group;
  assert.equal(releaseState().groups.ready.length, 0);
  globalThis.getVersionGroup = () => null;
});

test("opening the page saves nothing; answering does, and clearing leaves the song as it was", () => {
  tracks = [song()];
  const before = JSON.stringify(tracks[0]);
  saves = 0;
  openReleasePage("t-1");
  assert.equal(saves, 0);
  assert.match(nodes["release-page"].innerHTML, /1 of 8 done\. Next: choose a cover\./);
  assert.doesNotMatch(nodes["release-page"].innerHTML, /Clear this release page/);
  tickRelease("wav", true);
  setReleaseWords("me");
  assert.equal(saves, 2);
  assert.match(nodes["release-page"].innerHTML, /2 of 8 done/);
  removeRelease();
  assert.equal(JSON.stringify(tracks[0]), before);
});

test("only a Spotify link is taken, and then the song is out", () => {
  tracks = [song()];
  openReleasePage("t-1");
  nodes["rp-link"].value = "https://example.org/song";
  saveReleaseLink();
  assert.equal(tracks[0].release, undefined);
  assert.match(nodes["rp-link-note"].textContent, /isn’t a Spotify song/);
  nodes["rp-link"].value = "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=1";
  saveReleaseLink();
  assert.equal(tracks[0].release.url, "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC");
  assert.match(nodes["release-page"].innerHTML, /Out on Spotify/);
});

test("a song that can't go out shows why, and offers nothing to fill in", () => {
  tracks = [song({ madeAt: "2026-01-05T12:00:00Z" })];
  openReleasePage("t-1");
  const html = nodes["release-page"].innerHTML;
  assert.match(html, /Can’t be released/);
  assert.doesNotMatch(html, /rp-day|rp-link|done\. Next/);
});

test("names go to the private settings, and nothing typed can become markup", async () => {
  tracks = [song({ title: "<img src=x>", genre: "\"><b>", release: { url: "javascript:alert(1)", day: "<i>" } })];
  appSettings.release.artistName = "\"><script>";
  setReleaseSongwriter("  <b>Name</b> ");
  assert.equal(savedSettings.release.songwriter, "<b>Name</b>");
  assert.equal(savedSettings.release.sunoPlanSince, "2026-02-21", "the rest is kept");
  openReleasePage("t-1");
  assert.doesNotMatch(nodes["release-page"].innerHTML, /<img|<script|<b>|<i>|javascript:/);
  await copyReleaseText("songwriter");
  assert.equal(copied, "<b>Name</b>");
});

test("the demo has no release pages", () => {
  _coverDemoActive = true;
  assert.equal(releaseMenuItem(song()), "");
  _activeView = "library";
  openReleasePage("t-1");
  assert.equal(_activeView, "library");
  _coverDemoActive = false;
});
