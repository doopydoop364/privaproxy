"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { El, tick } = require("./helpers/fakeDom");
const A = { id: "a", name: "A", bareEndpoint: "/bare/", online: true };
const B = { id: "b", name: "B", bareEndpoint: "/bare2/", online: true };

async function boot({ abortSignal = AbortSignal, transport, timers } = {}) {
  const elements = new Map(["proxyPicker", "proxyDot", "enginePicker", "proxyStatus", "proxyRetry"].map(id => [id, new El("select")]));
  const calls = [];
  const context = vm.createContext({
    document: { querySelectorAll: () => [], getElementById: id => elements.get(id), createElement: tag => new El(tag) },
    window: { PrivaPath: path => path },
    location: { origin: "http://localhost:3000" }, URL, AbortSignal: abortSignal, AbortController,
    setTimeout: timers ? (fn, ms) => { const id = {}; timers.set(id, { fn, ms }); return id; } : setTimeout,
    clearTimeout: timers ? id => timers.delete(id) : clearTimeout, setInterval() {},
    console: { error() {} },
    fetch: async () => ({ ok: true, json: async () => [A, B] }),
    BareMuxConnection: class {
      async setTransport(_module, args) { calls.push(args[0]); if (transport) return transport(); if (context.hold) await context.hold; }
    },
  });
  const source = fs.readFileSync(path.join(__dirname, "../public/js/app.js"), "utf8")
    .replace(/^const \{ BareMuxConnection \} = await import[^\n]*\n/, "").split("// Registration can resolve")[0];
  vm.runInContext(source + "\nglobalThis.api = { switchToProxy, refreshProxies, fetchProxies, transportReady };", context);
  await tick();
  calls.length = 0;
  return { context, calls, elements };
}

test("proxy transport changes are serialized and a later selection remains applied", async () => {
  const { context, calls } = await boot();
  let release;
  context.hold = new Promise(resolve => { release = resolve; });
  const first = context.api.switchToProxy(B);
  const last = context.api.switchToProxy(A);
  await tick();
  assert.deepEqual(calls, ["http://localhost:3000/bare2/"]);
  context.hold = null;
  release();
  await Promise.all([first, last]);
  assert.deepEqual(calls, ["http://localhost:3000/bare2/", "http://localhost:3000/bare/"]);
  await context.api.switchToProxy({ id: "remote", bareEndpoint: "https://remote.example/bare/" });
  assert.equal(calls.at(-1), "https://remote.example/bare/");
});

test("an older proxy-list response cannot replace the newest selection", async () => {
  const { context, calls, elements } = await boot();
  let release, count = 0;
  const old = new Promise(resolve => { release = resolve; });
  context.fetch = async () => ++count === 1 ? old : { ok: true, json: async () => [B] };
  const first = context.api.refreshProxies();
  await context.api.refreshProxies();
  release({ ok: true, json: async () => [A] });
  await first;
  assert.equal(elements.get("proxyPicker").value, "b");
  assert.deepEqual(calls, ["http://localhost:3000/bare2/"]);
});

test("malformed address-bar URLs become valid searches for either engine", () => {
  const source = fs.readFileSync(path.join(__dirname, "../public/js/app.js"), "utf8");
  const normalize = "function normalizeUrl(raw) {" + source.split("function normalizeUrl(raw) {")[1].split("\nfunction hostnameOf")[0];
  const context = vm.createContext({ URL, encodeURIComponent });
  vm.runInContext(normalize + "\nglobalThis.normalize = normalizeUrl;", context);
  for (const raw of ["http://", "https://[broken]", "example.com:invalid"]) {
    const url = new URL(context.normalize(raw));
    assert.equal(url.hostname, "duckduckgo.com");
    assert.equal(url.searchParams.get("q"), raw);
  }
  assert.equal(context.normalize("HTTPS://Example.com"), "https://example.com/");
});


test("proxy startup works in browsers without AbortSignal.timeout", async () => {
  const { context } = await boot({ abortSignal: {} });
  assert.equal(await context.api.transportReady, true);
  assert.equal((await context.api.fetchProxies()).length, 2);
});

test("a stalled proxy worker ends loading and offers retry", async () => {
  const timers = new Map();
  const { context, elements } = await boot({ timers, transport: () => new Promise(() => {}) });
  const timeout = [...timers.values()].find(timer => timer.ms === 10000);
  assert.ok(timeout, "worker timeout scheduled");
  timeout.fn();
  assert.equal(await context.api.transportReady, false);
  assert.equal(elements.get("proxyRetry").hidden, false);
  assert.match(elements.get("proxyStatus").textContent, /Could not connect/);
});

test("a refreshed transport credential is applied even when the backend ID stays the same", async () => {
  const { context, calls } = await boot();
  await context.api.switchToProxy({ ...A, bareEndpoint: "/bare/_auth/new-session/" });
  assert.equal(calls.at(-1), "http://localhost:3000/bare/_auth/new-session/");
});
