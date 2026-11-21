"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), vm = require("node:vm"), fs = require("node:fs");
const SOURCE = fs.readFileSync(require.resolve("../public/js/account-storage.js"), "utf8");
function boot({ data = {}, enabled = true, bootstrap = true, respond = async () => ({ status: 200 }), userId = "alice", activeProfile = null } = {}) {
  const listeners = {}, calls = [], timers = new Map(), intervals = [];
  let next = 0, replaced;
  const local = { getItem: key => key.startsWith("privaproxy.activeProfile.") ? activeProfile : "SHARED PRIVATE DATA", setItem() { throw new Error("must not use localStorage"); } };
  const message = { textContent: "" };
  const sandbox = { PrivaPath: path => path, console, Map, Object, String, Error, Event, AbortController, Promise, JSON,
    localStorage: local, document: { hidden: false, getElementById: id => id === "accountSync" ? message : null, querySelectorAll: () => [] },
    location: { replace: url => { replaced = url; } },
    setTimeout: (fn, ms) => { const id = ++next; timers.set(id, { fn, ms }); return id; }, clearTimeout: id => timers.delete(id),
    setInterval: fn => intervals.push(fn),
    addEventListener: (type, fn) => (listeners[type] ||= []).push(fn), dispatchEvent: event => { for (const fn of listeners[event.type] || []) fn(event); },
    fetch: async (url, options) => { calls.push({ url, options }); const res = await respond(url, options); return { ok: res.status < 400, status: res.status, json: async () => res.body }; },
  };
  if (bootstrap) sandbox.PrivaAccountBootstrap = { enabled, user: { id: userId, username: userId }, csrf: `${userId}-csrf`, data };
  sandbox.window = sandbox;
  vm.createContext(sandbox); vm.runInContext(SOURCE, sandbox);
  return { sandbox, calls, timers, intervals, message, replaced: () => replaced, event: async type => { for (const fn of listeners[type] || []) await fn({}); } };
}

test("browser profiles read and write only their own namespaced preferences", async () => {
  const alpha = boot({ activeProfile: "alpha", data: { "profile:alpha:ytHistory": "alpha history", "profile:beta:ytHistory": "beta history" } });
  assert.equal(alpha.sandbox.PrivaStorage.getItem("ytHistory"), "alpha history");
  alpha.sandbox.PrivaStorage.setItem("ytQuality", "1080");
  assert.equal(await alpha.sandbox.PrivaAccount.flush(), true);
  assert.deepEqual(JSON.parse(alpha.calls[0].options.body), { changes: { "profile:alpha:ytQuality": "1080" } });
  const beta = boot({ activeProfile: "beta", data: { "profile:alpha:ytHistory": "alpha history", "profile:beta:ytHistory": "beta history" } });
  assert.equal(beta.sandbox.PrivaStorage.getItem("ytHistory"), "beta history");
});

test("account storage starts with only its user's data and binds writes to account and CSRF token", async () => {
  const alice = boot({ data: { ytHistory: "alice history", ytQuality: "720" } });
  const bob = boot({ userId: "bob", data: {} });
  assert.equal(alice.sandbox.PrivaStorage.getItem("ytHistory"), "alice history");
  assert.equal(bob.sandbox.PrivaStorage.getItem("ytHistory"), null);
  alice.sandbox.PrivaStorage.setItem("ytQuality", 1080);
  assert.equal(await alice.sandbox.PrivaAccount.flush(), true);
  const call = alice.calls[0];
  assert.equal(call.options.headers["X-Account-Id"], "alice"); assert.equal(call.options.headers["X-CSRF-Token"], "alice-csrf");
  assert.deepEqual(JSON.parse(call.options.body), { changes: { ytQuality: "1080" } });
  assert.equal(alice.timers.size, 0, "save and request timers cleaned up");
});

test("failed saves keep pending data and retry without overwriting newer changes", async () => {
  let fail = true;
  const env = boot({ respond: async () => ({ status: fail ? 503 : 200, body: { message: "temporary failure" } }) });
  env.sandbox.PrivaStorage.setItem("ytQuality", "720");
  assert.equal(await env.sandbox.PrivaAccount.flush(), false);
  assert.equal(env.sandbox.PrivaStorage.getItem("ytQuality"), "720");
  assert.match(env.message.textContent, /temporary failure/);
  fail = false; env.sandbox.PrivaStorage.setItem("ytQuality", "1080");
  assert.equal(await env.sandbox.PrivaAccount.flush(), true);
  assert.deepEqual(JSON.parse(env.calls.at(-1).options.body), { changes: { ytQuality: "1080" } });
});

test("writes during an in-flight save are persisted in order and deletions are sent", async () => {
  let finish; const held = new Promise(resolve => { finish = resolve; });
  let first = true;
  const env = boot({ respond: async () => { if (first) { first = false; await held; } return { status: 200 }; } });
  env.sandbox.PrivaStorage.setItem("ytHistory", "old");
  const saving = env.sandbox.PrivaAccount.flush();
  env.sandbox.PrivaStorage.setItem("ytHistory", "new");
  env.sandbox.PrivaStorage.removeItem("ytQuality"); finish();
  assert.equal(await saving, true); assert.equal(env.calls.length, 2);
  assert.deepEqual(JSON.parse(env.calls[1].options.body), { changes: { ytHistory: "new", ytQuality: null } });
});

test("a switched or expired session drops queued writes and sends the old tab to sign in", async () => {
  for (const code of [401, 403, 409]) {
    const env = boot({ respond: async () => ({ status: code }) });
    env.sandbox.PrivaStorage.setItem("ytHistory", "alice");
    assert.equal(await env.sandbox.PrivaAccount.flush(), false);
    assert.equal(env.replaced(), "/login");
    assert.throws(() => env.sandbox.PrivaStorage.setItem("ytQuality", "720"), /Sign in/);
    assert.equal(await env.sandbox.PrivaAccount.flush(), false); assert.equal(env.calls.length, 1);
  }
});

test("a failed bootstrap never loads shared browser history; optional account mode keeps legacy storage", async () => {
  const failed = boot({ bootstrap: false });
  assert.equal(failed.sandbox.PrivaStorage.getItem("ytHistory"), null);
  assert.throws(() => failed.sandbox.PrivaStorage.setItem("ytQuality", "1080"), /Account failed/);
  const legacy = boot({ enabled: false });
  assert.equal(legacy.sandbox.PrivaStorage.getItem("ytHistory"), "SHARED PRIVATE DATA");
});

test("other-device refreshes update this profile but cannot import a different user's data", async () => {
  let id = "alice";
  const env = boot({ data: { ytQuality: "720", ytHistory: "old" }, respond: async () => ({ status: 200, body: { user: { id }, data: { ytQuality: "1080" } } }) });
  await env.event("focus");
  assert.equal(env.sandbox.PrivaStorage.getItem("ytQuality"), "1080"); assert.equal(env.sandbox.PrivaStorage.getItem("ytHistory"), null);
  id = "bob"; await env.event("focus");
  assert.equal(env.replaced(), "/login");
});
