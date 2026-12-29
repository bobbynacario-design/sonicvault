"use strict";
// Story clips: copying the song's link never makes a song public unasked,
// and Listen and Make share one download of the song.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function dialog({ shared = false, yes = true, owner = true, online = true, publish, copy } = {}) {
  const log = [];
  const app = vm.createContext({
    console: { error() {}, warn() {} }, setTimeout, clearTimeout, URL,
    navigator: { onLine: online }, _coverDemoActive: false, _audioContext: {},
    document: { getElementById: () => null, querySelector: () => null },
    tracks: [{ id: "a", title: "Still In", shared }],
    revokingShares: new Set(),
    getVaultTrack: (id) => app.tracks.find((t) => t.id === id) || null,
    buildShareURL: (kind, id) => "https://share.test/s/" + kind + "/" + id,
    buildTrackSharePayload: (track) => ({ id: track.id, shared: track.shared }),
    syncOwnerReady: () => owner,
    confirm: (text) => { log.push(["asked", text]); return yes; },
    fbPublishShare: publish || (async (kind, id, data) => { log.push(["published", id, data.shared, app.tracks[0].shared]); }),
    copyText: async (text) => { if (copy) return copy(text); log.push(["copied", text]); },
    persistTracks: () => log.push(["saved", app.tracks[0].shared]),
    rememberShareSignature() {}, renderTracks() {},
    showToast: (text) => log.push(["said", text])
  });
  app.window = app;
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/features/story.js"), "utf8"), app);
  app._story = { trackId: "a", phase: "done" };
  return { app, log, did: (name) => log.filter((entry) => entry[0] === name) };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("a public song's link is copied straight away", async () => {
  const d = dialog({ shared: true });
  await d.app.copyStorySongLink();
  await settle();
  assert.deepEqual(d.did("copied"), [["copied", "https://share.test/s/track/a"]]);
  assert.equal(d.did("asked").length + d.did("published").length, 0);
});

test("a private song is made public only after a yes, and marked once its page is up", async () => {
  const d = dialog();
  await d.app.copyStorySongLink();
  await settle();
  assert.match(d.did("asked")[0][1], /private.*public.*read its lyrics/s);
  // Published as shared while the vault still had it private.
  assert.deepEqual(d.did("published"), [["published", "a", true, false]]);
  assert.deepEqual(d.did("saved"), [["saved", true]]);
  assert.equal(d.did("copied").length, 1);
  assert.deepEqual(d.log.map((e) => e[0]), ["asked", "published", "saved", "copied", "said"]);
});

test("a no, being signed out, or being offline leaves the song private", async () => {
  for (const options of [{ yes: false }, { owner: false }, { online: false }]) {
    const d = dialog(options);
    await d.app.copyStorySongLink();
    await settle();
    assert.equal(d.app.tracks[0].shared, false);
    assert.equal(d.did("published").length + d.did("saved").length + d.did("copied").length, 0);
  }
});

test("a link that couldn't be made leaves the song private and says so", async () => {
  const d = dialog({ publish: async () => { throw new Error("denied"); } });
  await d.app.copyStorySongLink();
  await settle();
  assert.equal(d.app.tracks[0].shared, false);
  assert.equal(d.did("saved").length, 0);
  assert.match(d.did("said")[0][1], /still private/);
  assert.equal(d.app._story.linking, false);
});

test("a browser that refuses the late copy leaves a link one tap away", async () => {
  let refuse = true;
  const d = dialog({ copy: async (text) => { if (refuse) throw new Error("no gesture"); d.log.push(["copied", text]); } });
  await d.app.copyStorySongLink();
  await settle();
  assert.equal(d.app.tracks[0].shared, true);
  assert.match(d.did("said")[0][1], /once more/);
  refuse = false;
  await d.app.copyStorySongLink();
  await settle();
  assert.equal(d.did("asked").length, 1, "not asked twice");
  assert.equal(d.did("copied").length, 1);
});

test("closing the dialog mid-publish still records that the song is public", async () => {
  let done;
  const d = dialog({ publish: () => new Promise((resolve) => { done = resolve; }) });
  const copying = d.app.copyStorySongLink();
  await d.app.copyStorySongLink();   // a second tap does nothing
  d.app._story = null;
  done();
  await copying;
  assert.equal(d.did("asked").length, 1);
  assert.equal(d.app.tracks[0].shared, true);
  assert.deepEqual(d.did("saved"), [["saved", true]]);
});

test("a kept clip copies its own song's link, and a deleted song has none", () => {
  const d = dialog({ shared: true });
  d.app.tracks.push({ id: "b", title: "Pauwi", shared: false });
  d.app._story.viewing = { trackId: "b" };
  assert.equal(d.app.storyLinkTrack().id, "b");
  d.app._story.viewing = { trackId: "gone" };
  assert.equal(d.app.storyLinkHTML(), "");
});

test("Listen and Make share one download, and a failed one can be retried", async () => {
  const d = dialog();
  let calls = 0;
  let fail = true;
  d.app.fetchStoryAudio = async () => { calls++; if (fail) throw new Error("offline"); return { duration: 180 }; };
  const track = d.app.tracks[0];
  const both = await Promise.allSettled([d.app.loadStoryAudio(track), d.app.loadStoryAudio(track)]);
  assert.deepEqual(both.map((r) => r.status), ["rejected", "rejected"]);
  assert.equal(calls, 1);
  fail = false;
  await Promise.all([d.app.loadStoryAudio(track), d.app.loadStoryAudio(track)]);
  await d.app.loadStoryAudio(track);
  assert.equal(calls, 2);
});
