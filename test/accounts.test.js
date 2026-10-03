"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), http = require("node:http");
const express = require("express");
const { createAccounts } = require("../server/accounts");
const { createAuth } = require("../server/auth");
const PASSWORD = "a long test password";
async function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "privaproxy-accounts-"));
  const accounts = createAccounts({ directory, ...options });
  const auth = createAuth(undefined, { accounts }); auth.setBareEndpoints(["/bare/"]);
  const app = express(); auth.mount(app);
  app.get(["/baremux/worker.js", "/baremod/index.mjs", "/scramjet/scramjet.wasm.wasm"], (_req, res) => res.type("application/javascript").send("/* public runtime */"));
  app.get("/api/private", (_req, res) => res.send("private"));
  app.get("/api/proxies", (req, res) => res.json({ endpoint: auth.bareEndpoint(req, "/bare/") }));
  app.get("/bare/v3/", (_req, res) => res.send("bare"));
  app.use((e, _req, res, _next) => res.status(e.status || 500).json({ message: e.message }));
  const server = http.createServer(app); await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); fs.rmSync(directory, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function signup(name, token) {
    const res = await fetch(`${origin}/register`, { method: "POST", redirect: "manual", headers: { origin, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ username: name, password: PASSWORD, confirmPassword: PASSWORD, invite: token || "" }) });
    assert.equal(res.status, 303, await res.clone().text());
    const cookie = res.headers.get("set-cookie").split(";")[0];
    const response = await fetch(`${origin}/api/account/bootstrap.js`, { headers: { cookie } });
    assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
    const boot = JSON.parse((await response.text()).replace(/^window.PrivaAccountBootstrap=/, "").slice(0, -1));
    return { cookie, ...boot };
  }
  async function patch(user, changes, extra = {}) {
    return fetch(`${origin}/api/account/profile`, { method: "PATCH", headers: { origin, cookie: user.cookie, "Content-Type": "application/json", "X-CSRF-Token": user.csrf, "X-Account-Id": user.user.id, ...extra }, body: JSON.stringify({ changes }) });
  }
  return { directory, accounts, auth, origin, signup, patch };
}

test("invite-only accounts separate persistent settings and recommendations; sessions cannot choose another user", async t => {
  const f = await fixture(t);
  assert.equal((await fetch(`${f.origin}/api/private`)).status, 401);
  assert.equal((await fetch(`${f.origin}/api/account/bootstrap.js`)).status, 401);
  assert.equal((await fetch(`${f.origin}/register`)).status, 403);
  const setup = f.accounts.invite({ admin: true });
  const alice = await f.signup("Alice", setup.token);
  assert.equal(alice.user.username, "alice"); assert.equal(alice.user.admin, true);
  assert.equal((await fetch(`${f.origin}/register?invite=${setup.token}`)).status, 403, "invite consumed");
  const bob = await f.signup("Bob", f.accounts.invite().token);
  const aliceData = { ytRecommendations: JSON.stringify({ searches: [{ query: "alice only" }] }), ytHistory: '[{"id":"aaaaaaaaaaa"}]', ytQuality: "720", browserBookmarks: "[]" };
  assert.equal((await f.patch(alice, aliceData)).status, 200);
  assert.equal((await f.patch(bob, { ytRecommendations: '{"searches":[]}', ytQuality: "1080" })).status, 200);
  for (const [user, quality] of [[alice, "720"], [bob, "1080"]]) {
    const res = await fetch(`${f.origin}/api/account/profile?userId=${alice.user.id}`, { headers: { cookie: user.cookie } });
    const body = await res.json(); assert.equal(body.user.id, user.user.id); assert.equal(body.data.ytQuality, quality);
  }
  assert.equal((await f.patch(alice, { ytQuality: "480" }, { "X-Account-Id": bob.user.id })).status, 409);
  assert.equal((await f.patch(alice, { ytQuality: "480" }, { cookie: bob.cookie })).status, 403, "old-tab csrf cannot write into new login");
  assert.equal((await f.patch(alice, { ytQuality: "480" }, { "X-CSRF-Token": "wrong" })).status, 403);
  assert.equal((await f.patch(alice, { ytQuality: "480" }, { origin: "https://foreign.example" })).status, 403);
  assert.equal((await f.patch(alice, JSON.parse('{"__proto__":"bad"}'))).status, 400);
  assert.equal((await f.patch(alice, { unknown: "bad" })).status, 400);
  assert.equal((await f.patch(alice, { ytQuality: {} })).status, 400);
  assert.equal((await f.patch(alice, { ytSavedLists: "x".repeat(1024 * 1024) })).status, 413);
  const reopened = createAccounts({ directory: f.directory });
  assert.deepEqual(reopened.profile(alice.user.id), aliceData);
  assert.equal((await reopened.login("ALICE", PASSWORD)).id, alice.user.id);
  const disk = fs.readFileSync(path.join(f.directory, "accounts.json"), "utf8");
  assert.ok(!disk.includes(PASSWORD)); assert.ok(!disk.includes(setup.token));
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(f.directory, "accounts.json")).mode & 0o777, 0o600);
  const invites = user => fetch(`${f.origin}/api/account/invites`, { method: "POST", headers: { cookie: user.cookie, origin: f.origin, "X-CSRF-Token": user.csrf, "Content-Type": "application/json" }, body: "{}" });
  assert.equal((await invites(bob)).status, 403); assert.equal((await invites(alice)).status, 201);
});

test("password changes require current credentials and revoke every session and bare token", async t => {
  const f = await fixture(t);
  const user = await f.signup("owner", f.accounts.invite({ admin: true }).token);
  const endpoint = (await (await fetch(`${f.origin}/api/proxies`, { headers: { cookie: user.cookie } })).json()).endpoint;
  assert.equal((await fetch(`${f.origin}${endpoint}v3/`)).status, 200);
  const change = currentPassword => fetch(`${f.origin}/api/account/password`, { method: "POST", headers: { cookie: user.cookie, origin: f.origin, "Content-Type": "application/json", "X-CSRF-Token": user.csrf }, body: JSON.stringify({ currentPassword, newPassword: "a different long password" }) });
  assert.equal((await change("wrong password")).status, 401);
  assert.equal((await change(PASSWORD)).status, 200);
  assert.equal((await fetch(`${f.origin}/api/private`, { headers: { cookie: user.cookie } })).status, 401);
  assert.equal((await fetch(`${f.origin}${endpoint}v3/`)).status, 401);
  assert.equal(await f.accounts.login("owner", PASSWORD), null);
  assert.ok(await f.accounts.login("owner", "a different long password"));
});

test("invite claims and usernames are single use under concurrent signup; public signup never grants admin", async t => {
  const f = await fixture(t, { publicSignup: false });
  const token = f.accounts.invite().token;
  const results = await Promise.allSettled([f.accounts.register("first", PASSWORD, token), f.accounts.register("second", PASSWORD, token)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(results.find(r => r.status === "rejected").reason.status, 403);
  await assert.rejects(f.accounts.register("../unsafe", PASSWORD, token), { status: 400 });
  await assert.rejects(f.accounts.register("short", "short", f.accounts.invite().token), { status: 400 });
  const publicAccounts = createAccounts({ directory: path.join(f.directory, "public"), publicSignup: true });
  const user = await publicAccounts.register("visitor", PASSWORD);
  assert.equal(user.admin, false);
  await assert.rejects(publicAccounts.register("VISITOR", PASSWORD), { status: 409 });
});

test("HTTPS cookies, cross-origin login prevention, logout, and bare access remain protected", async t => {
  const f = await fixture(t);
  const invite = f.accounts.invite().token;
  const post = (origin, proto = "https") => fetch(`${f.origin}/register`, { method: "POST", redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Forwarded-For": "203.0.113.5", "X-Forwarded-Proto": proto, ...(origin ? { origin } : {}) }, body: new URLSearchParams({ username: "visitor", password: PASSWORD, confirmPassword: PASSWORD, invite }) });
  assert.equal((await post("https://other.example")).status, 403);
  assert.equal((await post(null)).status, 403);
  assert.equal((await post(f.origin, "http")).status, 403);
  const res = await post(f.origin.replace("http:", "https:")); assert.equal(res.status, 303);
  assert.match(res.headers.get("set-cookie"), /Secure/); assert.match(res.headers.get("set-cookie"), /HttpOnly/);
  const user = await f.signup("another", f.accounts.invite().token);
  const logout = csrf => fetch(`${f.origin}/logout`, { method: "POST", redirect: "manual", headers: { cookie: user.cookie, origin: f.origin, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ csrf }) });
  assert.equal((await logout("wrong")).status, 403);
  assert.equal((await logout(user.csrf)).status, 303);
  assert.equal((await fetch(`${f.origin}/api/private`, { headers: { cookie: user.cookie } })).status, 401);
  assert.equal((await fetch(`${f.origin}/bare/v3/`)).status, 401);
});

test("profile write limits are enforced per account", async t => {
  const f = await fixture(t);
  const alice = await f.signup("alice", f.accounts.invite().token);
  const bob = await f.signup("bob", f.accounts.invite().token);
  for (let i = 0; i < 120; i++) assert.equal((await f.patch(alice, { ytQuality: "720" })).status, 200);
  assert.equal((await f.patch(alice, { ytQuality: "1080" })).status, 429);
  assert.equal((await f.patch(bob, { ytQuality: "1080" })).status, 200);
});


test("worker runtime imports can omit cookies while personal APIs and bare traffic stay protected", async t => {
  const f = await fixture(t);
  for (const file of ["/baremux/worker.js", "/baremod/index.mjs", "/scramjet/scramjet.wasm.wasm"]) {
    const response = await fetch(f.origin + file, { credentials: "omit" });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /public runtime/);
  }
  for (const endpoint of ["/api/private", "/api/account/profile", "/api/account/bootstrap.js", "/bare/v3/"]) {
    assert.equal((await fetch(f.origin + endpoint, { credentials: "omit" })).status, 401);
  }
  assert.equal((await fetch(f.origin + "/baremux/worker.js", { method: "POST" })).status, 401);
});
