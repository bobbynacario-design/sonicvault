"use strict";
// The release cover dialog (js/features/release-cover.js): painting several
// ideas at once, and keeping every picture.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const IDEAS = ["closeup", "place", "figure", "abstract"].map((kind, i) => ({
  kind, look: "photo", scene: "A " + kind + ".", colours: "blue " + i, space: i % 2 ? "bottom" : "top"
}));

function app({ paint, store = {}, images = new Map() } = {}) {
  const field = (value) => ({ value, classList: { toggle() {} } });
  const fields = {
    "rc-scene": field(IDEAS[0].scene), "rc-look": field("photo"), "rc-colours": field(IDEAS[0].colours),
    "rc-title": field("Pauwi"), "rc-text": field("both"), "rc-place": field("bottom"), "rc-size": field("large"),
    "rc-note": field(""), "rc-make": {}, "rc-make-all": {}, "rc-apply": {}, "rc-fine": {}, "release-cover-strip": {}
  };
  const sent = [];
  let serial = 0;
  const ctx = vm.createContext({
    Blob, Response, Promise, Date, Math, Number, console, setTimeout, clearTimeout,
    window: { caches: true },
    caches: { async open() { return {
      async put(key, response) { images.set(key, await response.blob()); },
      async match(key) { return images.has(key) ? new Response(images.get(key)) : undefined; },
      async delete(key) { return images.delete(key); }
    }; } },
    localStorage: { getItem: (key) => store[key] || null, setItem(key, value) { store[key] = value; } },
    URL: { createObjectURL: () => "blob:" + ++serial, revokeObjectURL() {} },
    document: { getElementById: (id) => fields[id] || null },
    getVaultTrack: (id) => ({ id, title: "Pauwi", mood: "Warm" }),
    _aiConfig: { endpoint: "https://worker.test" }, appSettings: {},
    base64ToBytes: (text) => new TextEncoder().encode(text), sniffImageMime: () => "image/jpeg",
    async workerRequest(route, body) {
      sent.push(body);
      const answer = await (paint || (() => ({ image: body.scene, seed: 1 })))(body, sent.length);
      return { ok: !answer.error, json: async () => answer };
    },
    workerError: async (response) => (await response.json()).error
  });
  for (const file of ["util", "tracks", "release-cover"]) vm.runInContext(read("js/data/" + file + ".js"), ctx);
  vm.runInContext(read("js/features/tools.js"), ctx);
  vm.runInContext(read("js/features/release-cover.js"), ctx);
  ctx.blobToImage = async (blob) => ({ naturalWidth: 1536, naturalHeight: 1536, src: "blob:" + ++serial, text: await blob.text() });
  ctx.drawReleaseCover = async () => {};
  const state = ctx._releaseCover = ctx.newReleaseCoverState("t1");
  state.ideas = IDEAS.map((idea) => ({ ...idea }));
  const meta = () => JSON.parse(store.sv_release_covers || "{}").t1 || {};
  return { ctx, state, fields, sent, store, images, meta };
}

test("painting all four sends each idea its own look, colours and space, and keeps every picture", async () => {
  const { ctx, state, sent, images, meta, fields } = app();
  await ctx.makeReleaseCoverPictures();
  assert.deepEqual(sent.map((b) => [b.scene, b.colours, b.space, b.fine]), IDEAS.map((i) => [i.scene, i.colours, i.space, false]));
  assert.ok(sent.every((b) => b.style === undefined && b.mood === ""), "no raw Suno style");
  assert.equal(state.pictures.length, 4);
  assert.equal(images.size, 4);
  assert.equal(meta().pictures.length, 4);
  assert.equal(meta().chosen, state.chosen);
  assert.equal(state.busy, false);
  assert.match(fields["rc-note"].textContent, /Pick one/);
  assert.equal(fields["rc-place"].value, state.pictures.find((p) => p.key === state.chosen).place, "the words go where the picture left space");
});

test("going back to a picture brings its idea with it", async () => {
  const { ctx, state, fields, meta } = app();
  await ctx.makeReleaseCoverPictures();
  const figure = state.pictures.find((p) => p.kind === "figure");
  ctx.chooseReleaseCoverPicture(figure.key);
  assert.equal(state.idea, 2);
  assert.equal(fields["rc-scene"].value, "A figure.");
  assert.equal(fields["rc-colours"].value, "blue 2");
  assert.equal(meta().chosen, figure.key);
});

test("one that fails doesn't cost the others, and says why", async () => {
  const { ctx, state, fields } = app({ paint: (body, n) => n === 2 ? { error: "Today's allowance is used up." } : { image: body.scene } });
  await ctx.makeReleaseCoverPictures();
  assert.equal(state.pictures.length, 3);
  assert.equal(state.error, true);
  assert.equal(fields["rc-note"].textContent, "3 of 4 painted. Today's allowance is used up.");
});

test("painting one paints what the box says now, in the finer model when asked, and none for no words", async () => {
  const { ctx, sent, fields } = app();
  fields["rc-scene"].value = "A red barn.";
  fields["rc-colours"].value = "";
  fields["rc-text"].value = "none";
  await ctx.makeReleaseCoverPicture(true);
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].scene, sent[0].colours, sent[0].mood, sent[0].space, sent[0].fine], ["A red barn.", "", "Warm", "none", true]);
});

test("a picture that lands after the dialog moved to another song is still kept for its own", async () => {
  let land;
  const { ctx, state, images, meta } = app({ paint: (body) => new Promise((resolve) => { land = () => resolve({ image: body.scene }); }) });
  const painting = ctx.makeReleaseCoverPicture();
  const other = ctx._releaseCover = ctx.newReleaseCoverState("t2");
  land();
  await painting;
  assert.equal(meta().pictures.length, 1);
  assert.equal(images.size, 1);
  assert.equal(other.pictures.length + Object.keys(other.urls).length, 0);
  assert.equal(other.image, null);
  assert.equal(state.busy, false);
});

test("the picture from before 2026-12-25 comes back, beside new ones", async () => {
  const store = { sv_release_covers: JSON.stringify({ t1: { scene: "a field", look: "painting", place: "top", at: "2026-10-14" } }) };
  const images = new Map([["./__covers/t1", new Blob(["old"], { type: "image/jpeg" })]]);
  const { ctx, state, meta } = app({ store, images });
  state.pictures = ctx.coverPictures(meta());
  await ctx.loadReleaseCoverPictures("t1", undefined);
  assert.equal(state.image.text, "old");
  await ctx.makeReleaseCoverPicture();
  assert.deepEqual(meta().pictures.map((p) => p.scene), ["a field", "A closeup."]);
  assert.ok(images.has("./__covers/t1"), "the old file is not overwritten");
});

test("moving the words is remembered with the picture, not written over ones painted since", async () => {
  const { ctx, state, fields, store, meta } = app();
  await ctx.makeReleaseCoverPicture();
  const map = JSON.parse(store.sv_release_covers);
  map.t1.pictures.push({ key: "later", place: "bottom" });
  store.sv_release_covers = JSON.stringify(map);
  fields["rc-place"].value = "bottom";
  ctx.scheduleReleaseCoverDraw();
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.deepEqual(meta().pictures.map((p) => p.place), ["bottom", "bottom"]);
  assert.equal(meta().pictures[1].key, "later");
  assert.equal(state.pictures[0].place, "bottom");
});
