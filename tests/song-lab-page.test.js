"use strict";
// The Create page as it is drawn: which drafts show, and Lyria only when it is on.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
require("./helpers/data-scripts.js").loadDataScripts();

const nodes = {};
const node = (id) => (nodes[id] = nodes[id] || { id, innerHTML: "", textContent: "", value: "", hidden: false, options: [], classList: { toggle() {} } });
["lab-drafts", "lab-setup", "create-lyria-card", "project-workspace"].forEach(node);
const lyrics = (name) => "[Verse 1]\n" + ["one", "two", "three", "four", "five", "six"].map((n) => name + " sings about line " + n + " tonight").join("\n");
const draft = (name) => ({ id: "d-" + name, title: name, style: "Folk", lyrics: lyrics(name), at: 1760000000000 });
const saved = [];
Object.assign(globalThis, {
  window: globalThis, document: { getElementById: (id) => nodes[id] || null }, _aiConfig: { endpoint: "https://worker.test", token: "" },
  tracks: [], appSettings: {}, _coverDemoActive: false, onPlayerEvent(){}, _audio: { addEventListener() {} }, Audio: class { addEventListener() {} pause() {} },
  addEventListener() {}, icon: () => "", showToast() {}, save: (key, value) => saved.push([key, JSON.parse(JSON.stringify(value))]),
  projectButton: (label) => "<button>" + label + "</button>", renderProjects() {}, setFoldSummary() {}, buildCoverArt: () => ""
});
for (const file of ["create", "song-lab"]) vm.runInThisContext(fs.readFileSync(path.join(__dirname, "..", "js", "features", file + ".js"), "utf8"), { filename: file });

const html = () => nodes["lab-drafts"].innerHTML;
const names = (part) => [...part.matchAll(/lab-draft-title">([^<]+)</g)].map((m) => m[1]);
const setDrafts = (list) => { appSettings = window.appSettings = Object.assign({}, appSettings, { songLab: { drafts: list } }); };

test("drafts wait closed, and those already songs sit behind one line", () => {
  setDrafts(["Ana", "Ben", "Cora"].map(draft));
  tracks = [{ id: "t-1", title: "Ben, sung", lyrics: lyrics("Ben") }];
  renderSongLabDrafts();
  assert.deepEqual(names(html()), ["Ana", "Cora", "Already songs", "Ben"]);
  assert.doesNotMatch(html(), /<details[^>]* open/);
  assert.match(html(), /Your drafts <span class="tidy-count">2</);
  assert.match(html(), /1 draft is in your vault/);
  assert.match(html(), /In your vault as “Ben, sung”/);
});

test("the one just written opens alone, and what is open is drawn open again", () => {
  _songLab.open = { "d-Cora": true };
  renderSongLabDrafts("d-Ana");
  assert.equal(html().match(/<details class="lab-draft" open/g).length, 1);
  renderSongLabDrafts();
  assert.match(html(), /<details class="lab-draft" open ontoggle="_songLab\.open\[&quot;d-Ana&quot;\] = this\.open">/);
  // Rewriting a draft that is already a song shows it where it stands.
  renderSongLabDrafts("d-Ben");
  assert.match(html(), /lab-drafts-made" open/);
  _songLab.open = {}; _songLab.made = false;
});

test("five drafts show, the rest on asking", () => {
  setDrafts(["Ana", "Ben", "Cora", "Dan", "Eve", "Fay", "Gil"].map(draft));
  tracks = [];
  renderSongLabDrafts();
  assert.equal(names(html()).length, 5);
  assert.match(html(), /Show all 7/);
  assert.doesNotMatch(html(), /Already songs/);
  toggleAllSongLabDrafts();
  assert.equal(names(html()).length, 7);
  toggleAllSongLabDrafts();
  setDrafts([]);
  renderSongLabDrafts();
  assert.equal(html(), "");
});

test("Lyria stays out of sight, and is not asked for, until it is switched on", async () => {
  const asked = [];
  globalThis.workerRequest = async (route) => { asked.push(route); return new Response('{"error":"Describe the song."}', { status: 400 }); };
  globalThis.renderSongLab = () => renderSongLabDrafts();
  setDrafts([draft("Ana")]);
  renderCreate();
  assert.equal(nodes["create-lyria-card"].hidden, true);
  assert.doesNotMatch(html(), /Lyria/);
  assert.deepEqual(asked, []);
  setLyriaOn(true);
  assert.deepEqual(saved.at(-1)[1].lyria, { on: true }, "kept with the vault's settings");
  assert.equal(saved.at(-1)[1].songLab.drafts.length, 1, "beside everything else in them");
  renderCreate();
  assert.equal(nodes["create-lyria-card"].hidden, false);
  assert.match(html(), /Use with Lyria/);
  assert.deepEqual(asked, ["/generate"]);
  setLyriaOn(false);
  renderCreate();
  assert.equal(nodes["create-lyria-card"].hidden, true);
});
