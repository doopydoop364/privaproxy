"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), http = require("node:http");
const express = require("express");
const { createAccounts } = require("../server/accounts");
const { createAuth } = require("../server/auth");
const { requestContext } = require("../server/paths");
const PASSWORD = "a long test password";
async function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "privaproxy-accounts-"));
  const accounts = createAccounts({ directory, ...options });
  const auth = createAuth(undefined, { accounts, apiOrigin: options.apiOrigin }); auth.setBareEndpoints(["/bare/"]);
  const app = express();
  if (options.channels) {
    app.use(requestContext);
    const next = express.Router(), stable = express.Router();
    auth.mount(next); auth.mount(stable);
    app.use("/privaproxy-next", next);
    app.use(stable);
  }
  if (options.apiOrigin?.browse) app.get("/test-worker", (req, res) => {
    const key = auth.redeemWorker(req);
    return key ? res.json({ key }) : res.sendStatus(403);
  });
  if (!options.channels) auth.mount(app);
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
  f.accounts.patchProfile(alice.user.id, { "privaproxy.searchHistory": '["hi"]' });
  assert.equal(f.accounts.profile(alice.user.id)["privaproxy.searchHistory"], '["hi"]');
  for (let i = 0; i < 120; i++) assert.equal((await f.patch(alice, { ytQuality: "720" })).status, 200);
  assert.equal((await f.patch(alice, { ytQuality: "1080" })).status, 429);
  assert.equal((await f.patch(bob, { ytQuality: "1080" })).status, 200);
  f.accounts.patchProfile(alice.user.id, { "profile:device-a:browserBookmarks": "[]" });
  assert.equal(f.accounts.profile(alice.user.id)["profile:device-a:browserBookmarks"], "[]");
  assert.throws(() => f.accounts.patchProfile(alice.user.id, { "profile:device-a:passwordHash": "nope" }), /Invalid profile setting/);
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

test("device sign-out revokes only the selected session and its bare token", async t => {
  const f = await fixture(t);
  const owner = await f.signup("owner", f.accounts.invite().token);
  const other = await f.signup("other", f.accounts.invite().token);
  const login = await fetch(f.origin + "/login", {
    method: "POST", redirect: "manual",
    headers: { origin: f.origin, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username: "owner", password: PASSWORD }),
  });
  assert.equal(login.status, 303);
  const second = login.headers.get("set-cookie").split(";")[0];
  const get = (pathname, cookie) => fetch(f.origin + pathname, { headers: { cookie } });
  const bare = (await (await get("/api/proxies", second)).json()).endpoint;
  const { devices } = await (await get("/api/account/devices", owner.cookie)).json();
  assert.equal(devices.length, 2);
  assert.ok(devices.every(device => Number.isFinite(device.lastSyncAt) && Number.isFinite(device.lastSeenAt)));
  const path = "/api/account/devices/" + devices.find(device => !device.current).id;
  const remove = (user, csrf = user.csrf) => fetch(f.origin + path, {
    method: "DELETE", headers: { origin: f.origin, cookie: user.cookie, "X-CSRF-Token": csrf },
  });
  assert.equal((await remove(owner, "wrong")).status, 403);
  assert.equal((await remove(other)).status, 204);
  assert.equal((await get("/api/private", second)).status, 200);
  assert.equal((await remove(owner)).status, 204);
  assert.equal((await get("/api/private", second)).status, 401);
  assert.equal((await get(bare + "v3/", "")).status, 401);
  assert.equal((await get("/api/private", owner.cookie)).status, 200);
});

test("concurrent tab updates preserve other tabs and stale edits cannot reopen a closed tab", async t => {
  const f = await fixture(t);
  const owner = await f.signup("owner", f.accounts.invite().token);
  const encode = (...tabs) => JSON.stringify({ tabs });
  const a = { syncId: "a", url: "https://example.com/first", engine: "scramjet" };
  const b = { syncId: "b", url: "https://example.com/second", engine: "scramjet" };
  const save = async (base, tabs) => {
    const response = await fetch(f.origin + "/api/account/profile", {
      method: "PATCH",
      headers: { origin: f.origin, cookie: owner.cookie, "Content-Type": "application/json",
        "X-CSRF-Token": owner.csrf, "X-Account-Id": owner.user.id },
      body: JSON.stringify({ changes: { browserTabs: tabs }, tabBase: base }),
    });
    assert.equal(response.status, 200);
    return JSON.parse((await response.json()).browserTabs).tabs;
  };
  await save(encode(), encode(a));
  assert.deepEqual(await save(encode(), encode(b)), [a, b]);
  assert.deepEqual(await save(encode(a), encode()), [b]);
  assert.deepEqual(await save(encode(a), encode({ ...a, url: "https://example.com/stale" })), [b]);
});

test("site storage revisions preserve independent edits and reject stale writes after a clear", async t => {
  const f = await fixture(t);
  const alice = await f.signup("alice", f.accounts.invite().token);
  const bob = await f.signup("bob", f.accounts.invite().token);
  const origin = "https://example.com";
  const first = f.accounts.updateSite(alice.user.id, origin, { base: 0, changes: { one: "first" } });
  const second = f.accounts.updateSite(alice.user.id, origin, { base: 0, changes: { one: "stale", two: "second" } });
  assert.deepEqual(second.entries, { one: "first", two: "second" });
  assert.equal(second.conflict, true);
  assert.deepEqual(f.accounts.readSite(bob.user.id, origin).entries, {});
  assert.deepEqual(f.accounts.readSite(alice.user.id, "https://other.example").entries, {});
  assert.equal(f.accounts.updateSite(alice.user.id, origin, { base: first.revision, changes: {}, clear: true }).conflict, true);
  const cleared = f.accounts.updateSite(alice.user.id, origin, { base: second.revision, changes: {}, clear: true });
  assert.deepEqual(cleared.entries, {});
  assert.equal(f.accounts.updateSite(alice.user.id, origin, { base: first.revision, changes: { one: "stale" } }).conflict, true);
  assert.deepEqual(createAccounts({ directory: f.directory }).readSite(alice.user.id, origin).entries, {});
});

test("site data controls list synced storage and cookies, then clear only cookies applicable to that host", async t => {
  const f = await fixture(t);
  const user = await f.signup("owner", f.accounts.invite().token);
  const origin = "https://shop.example.com";
  const before = f.accounts.updateSite(user.user.id, origin, { base: 0, changes: { cart: "saved" } });
  f.accounts.siteCookies.record(user.user.id, origin + "/", [
    "session=shop; Secure; Path=/",
    "shared=parent; Secure; Domain=example.com; Path=/",
  ], "strict");
  const sites = await f.accounts.listSiteData(user.user.id);
  const shop = sites.find(site => site.origin === origin);
  assert.equal(shop.storageEntries, 1);
  assert.equal(shop.cookies, 2);
  assert.equal(sites.find(site => site.origin === "https://example.com").cookies, 1);
  const result = await f.accounts.clearSiteData(user.user.id, origin);
  assert.equal(result.cookiesRemoved, 2);
  assert.deepEqual(f.accounts.readSite(user.user.id, origin).entries, {});
  assert.equal(f.accounts.siteCookies.header(user.user.id, origin + "/", "strict"), "");
  const stale = f.accounts.updateSite(user.user.id, origin, { base: before.revision, changes: { stale: "must not return" } });
  assert.equal(stale.conflict, true);
  assert.deepEqual(stale.entries, {});
  const other = "https://another.example";
  f.accounts.updateSite(user.user.id, other, { base: stale.revision, changes: { pref: "x" } });
  f.accounts.siteCookies.record(user.user.id, other + "/", ["sid=other; Secure; Path=/"], "strict");
  const all = f.accounts.clearAllSiteData(user.user.id);
  assert.equal(all.originsCleared, 2);
  assert.equal(all.cookiesRemoved, 1);
  assert.deepEqual(await f.accounts.listSiteData(user.user.id), []);
});

test("stable and Next data are separate after a one-time account copy", async t => {
  const f = await fixture(t);
  const user = await f.signup("channeluser", f.accounts.invite().token);
  const origin = "https://shop.example.com";
  f.accounts.patchProfile(user.user.id, { ytQuality: "720", browserBookmarks: "stable bookmarks" });
  f.accounts.updateSite(user.user.id, origin, { base: 0, changes: { cart: "stable cart" } });
  f.accounts.siteCookies.record(user.user.id, origin + "/", ["session=stable-cookie; Secure; Path=/; HttpOnly"], "strict");
  assert.equal(f.accounts.channelCopyState(user.user.id).state, "pending");
  assert.equal(f.accounts.decideNextData(user.user.id, "copy").state, "copied");
  assert.equal(f.accounts.profile(user.user.id, "next").ytQuality, "720");
  assert.equal(f.accounts.readSite(user.user.id, origin, "next").entries.cart, "stable cart");
  assert.match(f.accounts.siteCookies.header(user.user.id, origin + "/", "strict", "next"), /session=stable-cookie/);
  f.accounts.patchProfile(user.user.id, { ytQuality: "1080" }, undefined, "next");
  f.accounts.updateSite(user.user.id, origin, { base: 1, changes: { cart: "next cart" } }, "next");
  assert.equal(f.accounts.profile(user.user.id, "stable").ytQuality, "720");
  assert.equal(f.accounts.readSite(user.user.id, origin, "stable").entries.cart, "stable cart");
  assert.equal(f.accounts.decideNextData(user.user.id, "copy").alreadyDecided, true);
});

test("fresh Next setup skips stable data and existing Next data is never overwritten", async t => {
  const f = await fixture(t);
  const fresh = await f.signup("freshuser", f.accounts.invite().token);
  f.accounts.patchProfile(fresh.user.id, { ytQuality: "720" });
  assert.equal(f.accounts.decideNextData(fresh.user.id, "fresh").state, "fresh");
  assert.deepEqual(f.accounts.profile(fresh.user.id, "next"), {});
  const existing = await f.signup("existinguser", f.accounts.invite().token);
  f.accounts.patchProfile(existing.user.id, { ytQuality: "720" }, undefined, "next");
  assert.equal(f.accounts.channelCopyState(existing.user.id).state, "existing");
  assert.throws(() => f.accounts.decideNextData(existing.user.id, "copy"), /already has data/);
  assert.equal(f.accounts.profile(existing.user.id, "next").ytQuality, "720");
});

test("split API issues host-only session cookies and rejects the browsing origin", async t => {
  const api = new URL("https://api.example.com");
  const ui = new URL("https://app.example.com");
  const browse = new URL("https://app.example.com:8443");
  const f = await fixture(t, { apiOrigin: { api, ui, browse } });
  await f.accounts.register("pilot", PASSWORD, f.accounts.invite().token);
  const headers = { host: api.host, origin: ui.origin, "x-forwarded-proto": "https" };
  const request = (url, { method = "GET", headers, body }) => new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers: { ...headers, ...(body ? { "content-length": Buffer.byteLength(String(body)) } : {}) } }, res => {
      const get = name => {
        const value = res.headers[name];
        return Array.isArray(value) ? value[0] : value ?? null;
      };
      let payload = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { payload += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, headers: { get }, text: payload }));
    });
    req.on("error", reject);
    req.end(body && String(body));
  });
  const login = await request(f.origin + "/login", {
    method: "POST", headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username: "pilot", password: PASSWORD }),
  });
  assert.equal(login.status, 204);
  assert.equal(login.headers.get("access-control-allow-origin"), ui.origin);
  assert.equal(login.headers.get("access-control-allow-credentials"), "true");
  const value = login.headers.get("set-cookie");
  assert.match(value, /^__Host-privaproxy_session=/);
  assert.match(value, /; Path=\//);
  assert.match(value, /; Secure/);
  assert.match(value, /; HttpOnly/);
  assert.doesNotMatch(value, /; Domain=/i);
  const cookie = value.split(";")[0];
  const profile = f.origin + "/api/account/profile";
  assert.equal((await request(profile, { headers: { ...headers, cookie } })).status, 200);
  for (const origin of [ui.origin + ":8443", "null"]) {
    const denied = await request(profile, { headers: { ...headers, origin, cookie } });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get("access-control-allow-origin"), null);
  }
  const preflight = await request(profile, { method: "OPTIONS", headers });
  assert.equal(preflight.status, 204);
  assert.equal((await request(profile, { method: "OPTIONS", headers: { ...headers, origin: ui.origin + ":8443" } })).status, 403);
  const bootstrap = await request(f.origin + "/api/account/bootstrap.js", { headers: { ...headers, cookie } });
  assert.equal(bootstrap.status, 200);
  const site = f.origin + "/api/account/site-storage?origin=https%3A%2F%2Fexample.com";
  assert.equal((await request(site, { headers: { ...headers, cookie } })).status, 200);
  assert.equal((await request(site, { headers: { ...headers, cookie, origin: ui.origin + ":8443" } })).status, 403);
  assert.equal((await request(site, { method: "PATCH", headers: { ...headers, cookie } })).status, 403);

  const boot = JSON.parse(bootstrap.text.slice("window.PrivaAccountBootstrap=".length, -1));
  const grantResponse = await request(f.origin + "/api/account/browser-grant", {
    method: "POST", headers: { ...headers, cookie, "x-csrf-token": boot.csrf },
  });
  assert.equal(grantResponse.status, 200);
  const { grant } = JSON.parse(grantResponse.text);
  const workerUrl = f.origin + "/test-worker?grant=" + grant;
  assert.equal((await request(workerUrl, { headers })).status, 403);
  const workerHeaders = { ...headers, "sec-fetch-dest": "serviceworker" };
  const worker = await request(workerUrl, { headers: workerHeaders });
  assert.equal(worker.status, 200);
  const { key } = JSON.parse(worker.text);
  assert.notEqual(key, cookie.split("=")[1]);
  assert.equal((await request(workerUrl, { headers: workerHeaders })).status, 403);
  const relay = (origin, key) => request(f.origin + "/api/browse/relay", {
    method: "POST", headers: { ...headers, origin, authorization: "Bearer " + key },
  });
  assert.equal((await relay(ui.origin, key)).status, 403);
  assert.equal((await relay(browse.origin, "0".repeat(64))).status, 401);
  assert.equal((await relay(browse.origin, key)).status, 400, "valid worker reached request parser");
  assert.equal((await request(f.origin + "/logout", {
    method: "POST", headers: { ...headers, cookie, "x-csrf-token": boot.csrf },
  })).status, 204);
  assert.equal((await relay(browse.origin, key)).status, 401, "logout revoked worker access");

});

test("stable and Next endpoints keep separate sessions and require a one-time data choice", async t => {
  const api = new URL("https://api.example.com"), ui = new URL("https://app.example.com");
  const f = await fixture(t, { apiOrigin: { api, ui, browse: null }, channels: true });
  const user = await f.accounts.register("channels", PASSWORD, f.accounts.invite().token);
  const request = (pathname, { method = "GET", headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const payload = body === undefined ? null : String(body);
    const req = http.request(f.origin + pathname, { method, headers: {
      host: api.host, origin: ui.origin, "x-forwarded-proto": "https",
      ...(payload ? { "content-length": Buffer.byteLength(payload) } : {}), ...headers,
    } }, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", chunk => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", reject); req.end(payload);
  });
  const login = async pathname => {
    const response = await request(pathname, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ username: "channels", password: PASSWORD }) });
    assert.equal(response.status, 204);
    const value = Array.isArray(response.headers["set-cookie"]) ? response.headers["set-cookie"][0] : response.headers["set-cookie"];
    return value.split(";")[0];
  };
  const stableCookie = await login("/login");
  const nextCookie = await login("/privaproxy-next/login");
  assert.match(stableCookie, /^__Host-privaproxy_session=/);
  assert.match(nextCookie, /^__Host-privaproxy_next_session=/);
  const boot = async (path, cookie) => {
    const response = await request(path, { headers: { cookie } });
    assert.equal(response.status, 200);
    return JSON.parse(response.text.replace(/^window.PrivaAccountBootstrap=/, "").slice(0, -1));
  };
  const stable = await boot("/api/account/bootstrap.js", stableCookie);
  const next = await boot("/privaproxy-next/api/account/bootstrap.js", nextCookie);
  assert.equal(next.channel, "next");
  const patch = (path, cookie, csrf, value) => request(path, {
    method: "PATCH", headers: { cookie, "content-type": "application/json", "x-csrf-token": csrf, "x-account-id": user.id },
    body: JSON.stringify({ changes: { ytQuality: value } }),
  });
  assert.equal((await patch("/api/account/profile", stableCookie, stable.csrf, "720")).status, 200);
  assert.equal((await request("/privaproxy-next/api/account/profile", { headers: { cookie: nextCookie } })).status, 428);
  const copied = await request("/privaproxy-next/api/account/channel-copy", {
    method: "POST", headers: { cookie: nextCookie, "content-type": "application/json", "x-csrf-token": next.csrf, "x-account-id": user.id },
    body: JSON.stringify({ choice: "copy" }),
  });
  assert.equal(copied.status, 200, copied.text);
  assert.equal((await patch("/privaproxy-next/api/account/profile", nextCookie, next.csrf, "1080")).status, 200);
  assert.equal(f.accounts.profile(user.id).ytQuality, "720");
  assert.equal(f.accounts.profile(user.id, "next").ytQuality, "1080");
});

test("site cookie jars isolate accounts and keep HttpOnly values out of page-readable views", async t => {
  const f = await fixture(t);
  const alice = await f.signup("alice", f.accounts.invite().token);
  const bob = await f.signup("bob", f.accounts.invite().token);
  const target = "https://example.com/account/settings";
  const jar = f.accounts.siteCookies;
  jar.record(alice.user.id, target, [
    "sid=private-session-value; Secure; HttpOnly; Path=/account; SameSite=Strict",
    "theme=dark; Secure; Path=/",
  ], "strict");
  assert.equal(jar.header(alice.user.id, target, "strict"), "sid=private-session-value; theme=dark");
  assert.equal(jar.visible(alice.user.id, target), "theme=dark");
  assert.equal(jar.header(alice.user.id, target, "none"), "");
  assert.equal(jar.header(bob.user.id, target, "strict"), "");
  assert.equal(jar.header(alice.user.id, "https://other.example/account", "strict"), "");
  assert.equal(jar.header(alice.user.id, "https://example.com/", "strict"), "theme=dark");
  assert.equal(jar.header(alice.user.id, "http://example.com/account", "strict"), "");
  jar.record(alice.user.id, target, ["sid=script; Secure; Path=/account"], "strict", { http: false });
  const restored = createAccounts({ directory: f.directory }).siteCookies;
  assert.match(restored.header(alice.user.id, target, "strict"), /^sid=private-session-value;/);
  const stored = fs.readFileSync(path.join(f.directory, alice.user.id + ".cookies.json"), "utf8");
  assert.ok(!stored.includes("private-session-value"));
  restored.record(alice.user.id, target, ["sid=; Max-Age=0; Path=/account; Secure; HttpOnly"], "strict");
  assert.equal(jar.header(alice.user.id, target, "strict"), "theme=dark");
});
