"use strict";
// Insights cards as one line each on a phone, and Home's rails as tabs.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
const css = read("styles/app.css");

function load(files) {
  const nodes = {};
  const v = {
    _coverDemoActive: false,
    nodes, document: { getElementById: (id) => nodes[id] || null, querySelector: () => null, querySelectorAll: () => [] },
    esc: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"), attr: (s) => String(s).replace(/"/g, "&quot;"),
    jsq: (s) => "'" + s + "'", jsv: JSON.stringify, icon: (name) => "<svg " + name + ">", _currentTrack: null, buildCoverArt: (track) => "<song>" + track.id + "</song>"
  };
  vm.createContext(v);
  for (const file of files) vm.runInContext(read("js/features/" + file + ".js"), v);
  return v;
}

// Just enough of an element for one card.
function card() {
  const sum = { textContent: "" }, head = { attrs: {}, setAttribute: (k, x) => { head.attrs[k] = x; } }, classes = new Set();
  return { sum, head, classes, hidden: false, classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) }, querySelector: (s) => (s === ".fold-sum" ? sum : head) };
}

test("a card starts closed with its answer on the line, and an opened one is drawn open again after a sync", () => {
  const v = load(["folds"]);
  const closed = v.foldHTML("costs", "AI usage & cost", "<b>body</b>", "$1 <today>");
  assert.match(closed, /class="fold" id="fold-costs"/);
  assert.match(closed, /aria-expanded="false" aria-controls="fold-body-costs"/);
  assert.match(closed, /AI usage &amp; cost/);
  assert.match(closed, /\$1 &lt;today>/);
  assert.match(closed, /id="fold-body-costs"><b>body<\/b>/);
  v.nodes["fold-costs"] = card();
  v.toggleFold("costs");
  assert.ok(v.nodes["fold-costs"].classes.has("is-open"));
  assert.equal(v.nodes["fold-costs"].head.attrs["aria-expanded"], "true");
  assert.match(v.foldHTML("costs", "AI usage & cost", "", ""), /class="fold is-open".*aria-expanded="true"/);
  v.toggleFold("costs");
  assert.match(v.foldHTML("costs", "AI usage & cost", "", ""), /class="fold" .*aria-expanded="false"/);
});

test("a card opened before Insights is drawn opens with it", () => {
  const v = load(["folds"]);
  v.setFoldOpen("tidy", true);
  assert.match(v.foldHTML("tidy", "Tidy up", ""), /class="fold is-open"/);
});

test("a card with nothing to show leaves no line, and returns when it has something", () => {
  const v = load(["folds"]);
  const fold = v.nodes["fold-shares"] = card();
  v.setFoldSummary("shares", null);
  assert.equal(fold.hidden, true);
  v.setFoldSummary("shares", "4 songs · 12 plays");
  assert.equal(fold.hidden, false);
  assert.equal(fold.sum.textContent, "4 songs · 12 plays");
  v.setFoldSummary("not-drawn", "fine");
});

test("the genres line names the common ones, and one song's label only when there is nothing else", () => {
  const v = load(["insights"]);
  assert.equal(v.topShares({ Pop: 2, Synthwave: 5, "Indie Folk": 4, Rock: 3, Jazz: 1 }, 20), "Synthwave 25% · Indie Folk 20% · Rock 15%");
  assert.equal(v.topShares({ Energetic: 8, "Calm, focused": 1, Uplifting: 1 }, 10), "Energetic 80%");
  assert.equal(v.topShares({ Calm: 1, Bright: 1 }, 2), "Calm 50%");
});

test("Home keeps the chosen tab, and falls back to the first when its songs are gone", () => {
  const v = load(["home"]);
  const shelves = (most) => [{ name: "On repeat", list: [] }, { name: "Recently added", list: [{ id: "a" }] }, { name: "Most played", list: most }];
  const chosen = (html) => [html.match(/aria-pressed="true"[^>]*>([^<]+)</)[1], html.match(/rail-card is-chosen" data-shelf="([^"]+)"/)[1]];
  const first = v.shelvesHTML(shelves([{ id: "b" }]));
  assert.deepEqual(chosen(first), ["Recently added", "Recently added"]);
  assert.doesNotMatch(first, /On repeat/);
  assert.match(first, /<song>a<\/song>[\s\S]*<song>b<\/song>/, "wide screens still get every shelf");
  v.chooseShelf("Most played");
  assert.deepEqual(chosen(v.shelvesHTML(shelves([{ id: "b" }]))), ["Most played", "Most played"]);
  assert.deepEqual(chosen(v.shelvesHTML(shelves([]))), ["Recently added", "Recently added"]);
});

test("demo shelves change covers while the regular library still plays songs", () => {
  const v = load(["home"]);
  const card = () => v.buildMiniTrackCard({id:"a", title:"Neon"}, "Recent", ["a"]);
  assert.match(card(), /startPlayback/);
  v._coverDemoActive = true;
  assert.match(card(), /Change cover for Neon/);
  assert.match(card(), /cycleTrackCover/);
  assert.doesNotMatch(card(), /startPlayback|Play Neon/);
});

test("closing cards and hiding rails happens on phones only", () => {
  const start = css.indexOf("/* ── One line on a phone");
  const phone = css.indexOf("@media (max-width:640px){", start);
  const wide = css.slice(start, phone);
  assert.ok(start > 0 && phone > start);
  assert.match(wide, /\.fold-head\{display:none\}/);
  assert.match(wide, /\.shelf-tabs\{display:none\}/);
  for (const rule of [".fold:not(.is-open) .fold-body{display:none}", ".shelves .rail-card:not(.is-chosen){display:none}"]) {
    assert.equal(css.split(rule.split("{")[0]).length, 2, "one rule: " + rule);
    assert.ok(css.indexOf(rule.split("{")[0]) > phone);
  }
});
