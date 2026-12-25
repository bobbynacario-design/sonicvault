"use strict";
// Chosen covers, the same on every device: js/features/song-covers.js and
// artwork.js as the page runs them, on simulated devices that share one
// vault and one picture host.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const g = require("./helpers/data-scripts.js").loadDataScripts();

const HOST = "https://res.cloudinary.com/dtw4em0ob/image/upload/";
const at = (track) => ({ url: track.coverURL, at: track.coverAt });

function cloud() {
  return { tracks: [{ id: "t1", title: "Pauwi" }, { id: "t2", title: "One Hour Back" }], pictures: {}, uploads: 0, downloads: [] };
}

function device(world, opts = {}) {
  const store = opts.store || {}, images = opts.images || new Map();
  let clock = opts.clock || 1000000000000, urls = 0;
  const ctx = vm.createContext({
    Blob, File, AbortSignal, Response, Promise, Math, Map, console: { warn() {} }, clearTimeout() {}, setTimeout() { return 1; },
    Date: class extends Date { static now() { return ++clock; } },
    window: { caches: true, addEventListener() {}, _tracksFromServer: true },
    caches: { async open() { return {
      async put(key, response) { images.set(key, await response.blob()); },
      async match(key) { return images.has(key) ? new Response(images.get(key)) : undefined; },
      async delete(key) { return images.delete(key); }
    }; } },
    localStorage: { getItem: (k) => store[k] || null, setItem(k, v) { if (ctx.full) throw new Error("Quota"); store[k] = v; } },
    URL: { createObjectURL: () => "blob:" + ++urls, revokeObjectURL() {} },
    document: { getElementById: () => null, querySelectorAll: () => [] },
    navigator: { onLine: true }, _currentTrack: null, _coverDemoActive: false, messages: [],
    showToast(m) { ctx.messages.push(m); },
    getTrackPalette: () => ({}), signedIn: true, syncOwnerReady: () => ctx.signedIn,
    tracks: opts.empty ? [] : structuredClone(world.tracks), shared: [], getPublicTrackPool: () => ctx.shared,
    getVaultTrack: (id) => ctx.tracks.find((t) => t.id === id) || null,
    persistTracks() { if (!ctx.loseWrites) world.tracks = structuredClone(ctx.tracks); },
    async uploadToCloudinary(file) {
      if (ctx.beforeUpload) await ctx.beforeUpload();
      if (ctx.uploadFails) throw new Error("Network error.");
      const url = HOST + "v1/sonicvault-bob/audio/" + ++world.uploads + ".jpg";
      world.pictures[url] = await file.text();
      return url;
    },
    async fetch(url) {
      world.downloads.push(url);
      if (ctx.beforeFetch) await ctx.beforeFetch();
      const small = url.includes("c_limit,w_1200");
      const text = world.pictures[url.replace("c_limit,w_1200,q_auto:good,f_jpg/", "")];
      if (text === undefined || (small && ctx.noCopies)) return new Response("no", { status: 404 });
      return new Response((small ? "small " : "") + text, { headers: { "Content-Type": "image/jpeg" } });
    }
  });
  for (const file of ["data/covers", "features/artwork", "features/song-covers"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/" + file + ".js"), "utf8"), ctx);
  }
  ctx.paletteFromBlob = async () => ({ a: "#111111" });
  ctx.pull = () => { ctx.tracks = structuredClone(world.tracks); return ctx.syncSongCovers(); };
  ctx.choose = (id, text) => ctx.useSongCoverBlob(id, new Blob([text], { type: "image/jpeg" })).then(() => ctx.syncSongCovers(id));
  ctx.shows = async (id) => { const entry = ctx.getSongCoverIndex()[id]; return entry ? images.get(entry.key).text() : ""; };
  return Object.assign(ctx, { store, images });
}

test("what to do about one song's cover", () => {
  const url = HOST + "v1/a.jpg", other = HOST + "v1/b.jpg";
  const step = (track, entry, inVault = true) => g.songCoverStep(track, entry, inVault);
  assert.equal(step({}, null), "");
  assert.equal(step({ coverURL: url }, null), "fetch");
  assert.equal(step({ coverURL: url }, null, false), "fetch", "visitors get it too");
  assert.equal(step({}, { key: "k", at: 5 }), "upload");
  assert.equal(step({}, { key: "k", at: 5 }, false), "", "only the vault's own songs are written to");
  assert.equal(step({ coverURL: url, coverAt: 9 }, { key: "k", at: 5 }), "fetch", "chosen later elsewhere");
  assert.equal(step({ coverURL: url, coverAt: 5 }, { key: "k", at: 9 }), "upload", "chosen later here");
  assert.equal(step({ coverURL: url, coverAt: 5 }, { key: "k", src: url, at: 5 }), "");
  assert.equal(step({ coverURL: other, coverAt: 3 }, { key: "k", src: url, at: 5 }), "fetch", "the vault is right");
  assert.equal(step({ coverURL: other, coverAt: 3 }, { key: "k", src: url, at: 5 }, false), "", "a share record may be old");
  assert.equal(step({}, { key: "k", src: url, at: 5 }), "relink", "a cover is never dropped");
  assert.equal(step({ coverURL: "https://evil.example/x.jpg" }, null), "");
  // Covers from before they were kept online: the time is in the cache key.
  assert.equal(g.chosenCoverAt({ key: "./__art/selected/t1/1798160000000-ab12" }), 1798160000000);
  assert.equal(g.songCoverCopyURL(url), HOST + "c_limit,w_1200,q_auto:good,f_jpg/v1/a.jpg");
});

test("of several share records of a song, the newest cover counts, and the vault's record beats them all", () => {
  const rows = g.songCoverRecords([{ id: "a", coverAt: 1 }], [{ id: "a", coverAt: 9 }, { id: "b", coverAt: 1 }, { id: "b", coverAt: 4 }, { id: "b", coverAt: 2 }]);
  assert.deepEqual(rows.map((r) => [r.track.id, r.track.coverAt, r.inVault]), [["a", 1, true], ["b", 4, false]]);
});

test("a cover chosen on one device shows on the next, which downloads the small copy", async () => {
  const world = cloud(), laptop = device(world), phone = device(world);
  await laptop.choose("t1", "cover A");
  assert.equal(world.uploads, 1);
  assert.equal(world.pictures[world.tracks[0].coverURL], "cover A", "the full-size file goes online");
  assert.ok(world.tracks[0].coverAt > 0);
  assert.equal(await laptop.shows("t1"), "small cover A", "and the copy replaces it on this device");
  assert.equal(laptop.images.size, 1, "nothing left behind");
  assert.deepEqual(laptop.messages, [], "the dialog reports on its own song");
  await phone.pull();
  assert.equal(await phone.shows("t1"), "small cover A");
  assert.equal(await phone.shows("t2"), "");
  const before = world.downloads.length;
  await phone.pull();
  await laptop.pull();
  assert.equal(world.downloads.length, before, "nothing is fetched twice");
  assert.equal(world.uploads, 1);
  // A new choice on the phone replaces it on the laptop.
  await phone.choose("t1", "cover B");
  await laptop.pull();
  assert.equal(await laptop.shows("t1"), "small cover B");
});

test("covers made before this go online by themselves, and the later of two stays", async () => {
  const world = cloud();
  const old = (time, text) => {
    const key = "./__art/selected/t1/" + time + "-x";
    return { store: { sv_song_covers: JSON.stringify({ t1: { key, palette: { a: "#222222" } } }) }, images: new Map([[key, new Blob([text], { type: "image/jpeg" })]]) };
  };
  const first = device(world, old(1798160000000, "earlier"));
  await first.syncSongCovers();
  assert.equal(world.tracks[0].coverAt, 1798160000000);
  assert.deepEqual(first.messages, ["A song cover is now saved online"]);
  const second = device(world, old(1798170000000, "later"));
  await second.syncSongCovers();
  assert.equal(world.pictures[world.tracks[0].coverURL], "later");
  const third = device(world, old(1798150000000, "earliest"));
  await third.syncSongCovers();
  assert.equal(world.uploads, 2, "an older cover does not replace a newer one");
  assert.equal(await third.shows("t1"), "small later");
  await first.pull();
  assert.equal(await first.shows("t1"), "small later");
});

test("nothing is sent unless the owner is signed in with the vault as the cloud has it", async () => {
  for (const setup of [(d) => { d.signedIn = false; }, (d) => { d.window._tracksFromServer = false; }, (d) => { d._coverDemoActive = true; }, (d) => { d.navigator.onLine = false; }]) {
    const world = cloud(), d = device(world);
    setup(d);
    await d.choose("t1", "cover A");
    assert.equal(world.uploads, 0);
    assert.equal(await d.shows("t1"), "cover A", "it still shows here");
    assert.equal(d.songCoversWaiting().length, 1);
    Object.assign(d, { signedIn: true, _coverDemoActive: false });
    d.window._tracksFromServer = d.navigator.onLine = true;
    await d.syncSongCovers();
    assert.equal(world.uploads, 1);
    assert.equal(d.songCoversWaiting().length, 0);
  }
});

test("a failed upload keeps the cover, waits before trying again, and goes at once when asked", async () => {
  const world = cloud(), d = device(world);
  d.uploadFails = true;
  await d.choose("t1", "cover A");
  assert.equal(await d.shows("t1"), "cover A");
  assert.equal(d._songCovers.errors.t1, "Network error.");
  d.uploadFails = false;
  await d.syncSongCovers();
  assert.equal(world.uploads, 0, "not hammered on every sync");
  await d.syncSongCovers("t1");
  assert.equal(world.uploads, 1);
  assert.equal(d._songCovers.errors.t1, undefined);
});

test("a cover picked while another is going up or coming down is the one that stays", async () => {
  const world = cloud(), d = device(world);
  d.beforeUpload = async () => { d.beforeUpload = null; await d.useSongCoverBlob("t1", new Blob(["cover B"], { type: "image/jpeg" })); };
  await d.choose("t1", "cover A");
  assert.equal(world.pictures[world.tracks[0].coverURL], "cover B");
  assert.equal(await d.shows("t1"), "small cover B");
  assert.equal(d.images.size, 1);
  const phone = device(world, { clock: 1000000500000 });
  phone.beforeFetch = async () => { phone.beforeFetch = null; await phone.useSongCoverBlob("t1", new Blob(["cover C"], { type: "image/jpeg" })); };
  await phone.pull();
  assert.equal(await phone.shows("t1"), "cover C", "the download does not overwrite it");
  await phone.syncSongCovers();
  assert.equal(world.pictures[world.tracks[0].coverURL], "cover C");
});

test("a request made just as a run finishes is not missed", async () => {
  const world = cloud(), d = device(world);
  await d.useSongCoverBlob("t1", new Blob(["cover A"], { type: "image/jpeg" }));
  const run = d.runSongCovers;
  let runs = 0;
  d.runSongCovers = async () => { runs++; await run(); if (runs === 1) d._songCovers.again = true; };
  await d.syncSongCovers();
  assert.equal(runs, 2);
  assert.equal(d._songCovers.run, null);
  d.runSongCovers = async () => { runs++; throw new Error("broken"); };
  await d.syncSongCovers();
  assert.equal(runs, 3, "a run that breaks is not started over and over");
});

test("a lost save, an older backup or full storage never loses a cover or sends it twice", async () => {
  const world = cloud(), d = device(world);
  await d.choose("t1", "cover A");
  const saved = at(world.tracks[0]);
  world.tracks = cloud().tracks;                 // restored from before the cover
  await d.pull();
  assert.deepEqual(at(world.tracks[0]), saved, "the address is given back");
  assert.equal(world.uploads, 1);
  await d.useSongCoverBlob("t2", new Blob(["cover D"], { type: "image/jpeg" }));
  d.full = true;                                 // storage fills up after choosing
  await d.syncSongCovers("t2");
  assert.equal(world.uploads, 2);
  assert.ok(world.tracks[1].coverURL);
  await d.syncSongCovers("t2");
  assert.equal(world.uploads, 2, "not sent again");
  assert.equal(await d.shows("t2"), "cover D");
});

test("a visitor sees the shared cover, falls back to the original file, and writes nothing", async () => {
  const world = cloud(), owner = device(world);
  await owner.choose("t1", "cover A");
  const visitor = device(world, { empty: true });
  Object.assign(visitor, { signedIn: false, noCopies: true, shared: [structuredClone(world.tracks[0])] });
  const before = JSON.stringify(world.tracks);
  await visitor.syncSongCovers();
  assert.equal(await visitor.shows("t1"), "cover A");
  assert.equal(JSON.stringify(world.tracks), before);
  assert.equal(world.uploads, 1);
  // The page is something else than a picture: keep what is there.
  const odd = device(world, { empty: true });
  Object.assign(odd, { signedIn: false, shared: [structuredClone(world.tracks[0])], fetch: async () => new Response("<p>sign in</p>", { headers: { "Content-Type": "text/html" } }) });
  await odd.syncSongCovers();
  assert.equal(await odd.shows("t1"), "");
});
