"use strict";
// The AI worker's token field: only the person at the keyboard changes it.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadDataScripts } = require("./helpers/data-scripts.js");

const read = (name) => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const SAVED = { endpoint: "https://w.example", token: "real", model: "", updatedAt: 5 };

function page({ open = false, saved = SAVED, respond } = {}) {
  const store = { sv_ai_config: JSON.stringify(saved) };
  const inputs = {};
  for (const field of ["endpoint", "token", "model"]) {
    inputs["ai-" + field] = { value: "", getClientRects: () => (open ? [{}] : []) };
  }
  const requests = [];
  const app = vm.createContext({
    URL, console, setTimeout: () => 0, clearTimeout() {},
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } },
    document: { activeElement: null, getElementById: (id) => inputs[id] || null, addEventListener() {} },
    fetch: async (url, options) => { requests.push(options); return respond; }
  });
  app.window = app;
  loadDataScripts(app);
  vm.runInContext(read("js/features/ai-metadata.js"), app);
  return { app, inputs, requests, stored: () => JSON.parse(store.sv_ai_config) };
}

test("startup fills the field with the saved token while Settings is closed", () => {
  const { app, inputs } = page();
  app.hydrateAIConfigInputs();
  assert.equal(inputs["ai-token"].value, "real");
  assert.equal(inputs["ai-endpoint"].value, "https://w.example");
});

test("a password filled into the closed page is not saved, and the token goes back", () => {
  const { app, inputs, stored } = page();
  inputs["ai-token"].value = "site password";
  app.updateAIConfigField("token", "site password");
  assert.equal(app._aiConfig.token, "real");
  assert.equal(inputs["ai-token"].value, "real");
  assert.deepEqual(stored(), SAVED);
});

test("a token typed or pasted with Settings open is saved", () => {
  const { app, stored } = page({ open: true });
  app.updateAIConfigField("token", " fresh ");
  assert.equal(app._aiConfig.token, "fresh");
  assert.equal(stored().token, "fresh");
  assert.ok(stored().updatedAt > SAVED.updatedAt);
});

test("the token field asks password managers to leave it alone", () => {
  const tag = read("index.html").match(/<input[^>]*id="ai-token"[^>]*>/)[0];
  assert.match(tag, /autocomplete="new-password"/);
  for (const name of ["data-1p-ignore", "data-lpignore", "data-bwignore", "data-form-type"]) assert.ok(tag.includes(name), name);
});

test("a refused token points to Settings, and the daily limit still stops a run", async () => {
  const refused = { ok: false, status: 401, json: async () => ({ error: "Unauthorized." }) };
  const wrong = page({ respond: refused });
  await assert.rejects(wrong.app.requestRemoteAIMetadata({}, {}), /refused the saved access token.*Settings/);
  assert.equal(wrong.requests[0].headers.Authorization, "Bearer real");
  const missing = page({ respond: refused, saved: { ...SAVED, token: "" } });
  await assert.rejects(missing.app.requestRemoteAIMetadata({}, {}), /No access token is saved/);
  const limited = page({ respond: { ok: false, status: 429, json: async () => ({ error: "Limit reached.", dailyLimit: true }) } });
  await assert.rejects(limited.app.requestRemoteAIMetadata({}, {}), (e) => e.message === "Limit reached." && e.dailyLimit === true);
});
