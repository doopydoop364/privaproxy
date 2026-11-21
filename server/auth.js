"use strict";
const crypto = require("node:crypto");
const express = require("express");
const { basePath, appPath, htmlPaths, splitHtml, currentBasePath } = require("./paths");
const { clientKey } = require("./client-key");
const { createWorkerAccess } = require("./worker-access");
const { protectApiOrigin } = require("./api-origin");
const escape = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const page = (title, body) => htmlPaths(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · PrivaProxy</title><style>body{font:1rem system-ui;background:#16191f;color:#eee;max-width:32rem;margin:8vh auto;padding:1rem}input,select,button{box-sizing:border-box;padding:.7rem;margin:.5rem 0;font:inherit}input,select{display:block;width:100%}button{cursor:pointer}a{color:#93baff}label{display:block}p{line-height:1.5}#message{white-space:pre-wrap}textarea{width:100%;box-sizing:border-box}#siteDataList{list-style:none;padding:0}#siteDataList li{display:flex;justify-content:space-between;align-items:center;gap:1rem;border-top:1px solid #38414a;padding:.7rem 0}#siteDataList button{flex:0 0 auto}</style></head><body><h1>${title}</h1>${body}</body></html>`);
function createAuth(password = process.env.PRIVAPROXY_PASSWORD, { accounts, apiOrigin } = {}) {
  const enabled = !!accounts || typeof password === "string" && password.length > 0;
  const sessions = new Map(), bareTokens = new Map(), attempts = new Map(), profileWrites = new Map();
  const workerAccess = apiOrigin?.browse ? createWorkerAccess() : null;
  const internalBareToken = crypto.randomBytes(32).toString("hex");
  let bareEndpoints = [];
  const channelOf = req => req.privaChannel === "next" ? "next" : "stable";
  const cookieName = req => apiOrigin
    ? channelOf(req) === "next" ? "__Host-privaproxy_next_session" : "__Host-privaproxy_session"
    : channelOf(req) === "next" ? "privaproxy_next_session" : "privaproxy_session";
  const cookiePath = req => apiOrigin ? "/" : currentBasePath() || "/";
  const isLoopback = address => /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/.test(address || "");
  const secureRequest = req => req.socket.encrypted || isLoopback(req.socket.remoteAddress) && req.headers["x-forwarded-proto"] === "https";
  const canLogin = req => secureRequest(req) || isLoopback(req.socket.remoteAddress) && !req.headers["x-forwarded-for"];
  function sameOrigin(req) {
    if (apiOrigin) return req.headers.origin === apiOrigin.ui.origin;
    if (!req.headers.origin) return !accounts || isLoopback(req.socket.remoteAddress) && !req.headers["x-forwarded-for"];
    try { return new URL(req.headers.origin).origin === `${secureRequest(req) ? "https" : "http"}://${req.headers.host}`; }
    catch { return false; }
  }
  const validOrigin = req => {
    if (req.headers.upgrade?.toLowerCase() !== "websocket" || !req.headers.origin) return true;
    try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; }
  };
  const sessionToken = req => new RegExp("(?:^|;\\s*)" + cookieName(req) + "=([a-f0-9]{64})(?:;|$)").exec(req.headers.cookie || "")?.[1];
  const deviceId = token => crypto.createHash("sha256").update(token).digest("hex");
  function revoke(token) {
    const s = sessions.get(token);
    if (s) bareTokens.delete(s.bareToken);
    workerAccess?.revoke(token);
    sessions.delete(token);
  }
  function findSession(token) {
    const s = sessions.get(token);
    if (!s) return null;
    if (s.expiry <= Date.now() || accounts && !accounts.userById(s.user.id)) { revoke(token); return null; }
    return s;
  }
  const session = req => {
    const active = findSession(sessionToken(req));
    if (active && active.channel !== channelOf(req)) return null;
    if (active) active.lastSeenAt = Date.now();
    return active;
  };
  function authorized(req) { return !enabled || validOrigin(req) && !!session(req); }
  function setBareEndpoints(endpoints) { bareEndpoints = endpoints.filter(p => typeof p === "string" && /^\/[A-Za-z0-9_-]+\/$/.test(p)); }
  function bareEndpoint(req, endpoint) {
    if (!bareEndpoints.includes(endpoint)) return endpoint;
    const s = enabled ? session(req) : null;
    return appPath(s ? `${endpoint}_auth/${s.bareToken}/` : endpoint);
  }
  function internalBareEndpoint(endpoint) { return bareEndpoints.includes(endpoint) ? appPath(enabled ? `${endpoint}_auth/${internalBareToken}/` : endpoint) : endpoint; }
  function rewriteBare(req) {
    if (!enabled || !validOrigin(req)) return false;
    for (const endpoint of bareEndpoints) {
      const prefix = `${endpoint}_auth/`;
      if (!req.url.startsWith(prefix)) continue;
      const match = /^([a-f0-9]{64})\/(.*)$/.exec(req.url.slice(prefix.length));
      if (!match) return false;
      if (match[1] !== internalBareToken) {
        const token = bareTokens.get(match[1]), s = sessions.get(token);
        if (!s || s.channel !== channelOf(req) || s.expiry <= Date.now() || accounts && !accounts.userById(s.user.id)) { revoke(token); return false; }
      }
      req.url = endpoint + match[2]; return true;
    }
    return false;
  }
  function createSession(req, res, user) {
    const now = Date.now();
    revoke(sessionToken(req));
    for (const [token, s] of sessions) if (s.expiry <= now) revoke(token);
    // Bound memory use; a noisy account cannot evict every other user's sessions.
    const channel = channelOf(req);
    const own = [...sessions].filter(([, s]) => s.user?.id === user?.id && s.channel === channel);
    if (own.length >= 10) revoke(own[0][0]);
    if (sessions.size >= 5000) throw Object.assign(new Error("Session capacity reached. Try later."), { status: 503 });
    const token = crypto.randomBytes(32).toString("hex"), bareToken = crypto.randomBytes(32).toString("hex");
    sessions.set(token, { expiry: now + 7 * 24 * 60 * 60_000, signedInAt: now, lastSeenAt: now, lastSyncAt: now, browser: (req.headers["user-agent"] || "").slice(0, 160), bareToken, user, channel, csrf: crypto.randomBytes(32).toString("hex") });
    bareTokens.set(bareToken, token);
    if (basePath && !apiOrigin) res.clearCookie(cookieName(req), { path: "/", sameSite: "strict", secure: !!secureRequest(req) });
    res.cookie(cookieName(req), token, { httpOnly: true, sameSite: "strict", secure: !!secureRequest(req), path: cookiePath(req), maxAge: 7 * 24 * 60 * 60_000 });
  }
  function limited(req, res) {
    const ip = clientKey(req), now = Date.now();
    for (const [key, s] of attempts) if (now - s.since > 15 * 60_000) attempts.delete(key);
    if (!attempts.has(ip) && attempts.size >= 5000) { res.status(429).send("Too many sign-in attempts. Try later."); return true; }
    const state = attempts.get(ip) || { count: 0, since: now };
    if (state.count >= 10) { res.status(429).send("Too many sign-in attempts. Try later."); return true; }
    state.count++; attempts.set(ip, state); return false;
  }
  function allowProfileWrite(id) {
    const now = Date.now();
    const prior = profileWrites.get(id);
    const state = prior && now - prior.since < 60_000 ? prior : { count: 0, since: now };
    if (state.count >= 120) return false;
    state.count++;
    profileWrites.set(id, state);
    return true;
  }
  function safeMutation(req, res, csrf = false) {
    if (!canLogin(req) || !sameOrigin(req)) { res.status(403).json({ message: "Use HTTPS on this site to continue." }); return false; }
    if (csrf && req.headers["x-csrf-token"] !== session(req)?.csrf) { res.status(403).json({ message: "Reload the page before trying again." }); return false; }
    return true;
  }
  function clearCookie(req, res) {
    res.clearCookie(cookieName(req), { path: cookiePath(req), sameSite: "strict", secure: !!secureRequest(req) });
    if (basePath && !apiOrigin) res.clearCookie(cookieName(req), { path: "/", sameSite: "strict", secure: !!secureRequest(req) });
  }
  function mountWorkerRelay(app) {
    if (!workerAccess) return;
    const relayPath = "/api/browse/relay";
    const storagePath = "/api/browse/storage";
    app.use([relayPath, storagePath], (req, res, next) => {
      if (req.headers.host !== apiOrigin.api.host || req.headers.origin !== apiOrigin.browse.origin || !secureRequest(req)) {
        return res.sendStatus(403);
      }
      res.vary("Origin");
      res.set({
        "Access-Control-Allow-Origin": apiOrigin.browse.origin,
        "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Headers": "Authorization, Content-Type, X-PrivaProxy-Request",
        "Access-Control-Expose-Headers": "X-PrivaProxy-Response",
        "Cache-Control": "no-store",
      });
      if (req.method === "OPTIONS") return res.sendStatus(204);
      if (req.method !== "POST") return res.sendStatus(405);
      next();
    });
    function workerSession(req) {
      const key = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || "")?.[1];
      const credential = workerAccess.authorize(key);
      const active = credential && findSession(credential.sessionId);
      if (!active || active.channel !== channelOf(req)) return null;
      if (active.channel === "next" && !["copied", "fresh", "kept"].includes(accounts.channelCopyState(active.user.id).state)) return null;
      return { ...credential, user: active.user, channel: active.channel };
    }
    app.post(storagePath, express.json({ limit: "520kb" }), (req, res, next) => {
      const active = workerSession(req);
      if (!active) return res.sendStatus(401);
      if (active.engine !== "scramjet") return res.sendStatus(403);
      try {
        if (!req.body?.operation || typeof req.body.origin !== "string") return res.sendStatus(400);
        if (req.body.operation === "read") return res.json(accounts.readSite(active.user.id, req.body.origin, active.channel));
        if (req.body.operation === "cookie") {
          let url;
          try { url = new URL(req.body.url); } catch { return res.sendStatus(400); }
          if (url.origin !== req.body.origin || typeof req.body.value !== "string" || Buffer.byteLength(req.body.value) > 4096) return res.sendStatus(400);
          if (!allowProfileWrite(active.user.id)) return res.sendStatus(429);
          accounts.siteCookies.record(active.user.id, url, [req.body.value], "strict", { http: false }, active.channel);
          return res.json({ cookies: accounts.siteCookies.visible(active.user.id, url, active.channel) });
        }
        if (req.body.operation !== "write") return res.sendStatus(400);
        if (!allowProfileWrite(active.user.id)) return res.sendStatus(429);
        res.json(accounts.updateSite(active.user.id, req.body.origin, req.body, active.channel));
      } catch (error) { next(error); }
    });
    app.post(relayPath, async (req, res) => {
      const active = workerSession(req);
      if (!active) return res.sendStatus(401);
      let metadata;
      try {
        const encoded = req.headers["x-privaproxy-request"];
        if (!encoded || encoded.length > 12_000) throw new Error();
        metadata = JSON.parse(Buffer.from(encoded, "base64url").toString());
        if (!metadata.headers || typeof metadata.headers !== "object" || Array.isArray(metadata.headers)) throw new Error();
      } catch { return res.sendStatus(400); }
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      try {
        const result = await accounts.siteRelayFor(active.channel).request(active.user.id, metadata.url, {
          method: metadata.method, headers: metadata.headers, sameSiteContext: metadata.sameSite,
          deviceLocal: active.engine === "uv",
          body: ["GET", "HEAD"].includes(metadata.method) ? null : req,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]),
        });
        if (!findSession(active.sessionId)) {
          result.body.destroy();
          return res.sendStatus(401);
        }
        const envelope = Buffer.from(JSON.stringify({
          status: result.status, headers: result.headers, cookies: result.visibleCookies,
        })).toString("base64url");
        if (envelope.length > 12_000) {
          result.body.destroy();
          return res.sendStatus(502);
        }
        res.set("X-PrivaProxy-Response", envelope);
        res.type("application/octet-stream");
        result.body.on("error", () => res.destroy());
        result.body.pipe(res);
      } catch (error) {
        if (!res.headersSent && !res.destroyed) res.sendStatus(error.status >= 400 && error.status < 500 ? error.status : 502);
      }
    });
  }

  function redeemWorker(req, engine = "scramjet") {
    if (!workerAccess || req.headers["sec-fetch-dest"] !== "serviceworker" || !secureRequest(req)) return null;
    const entry = workerAccess.redeem(req.query.grant, engine);
    const active = entry && findSession(entry.sessionId);
    if (!active || active.channel !== channelOf(req)) return null;
    return entry.key;
  }

  const accountPage = () => page("Your account", '<p id="identity"></p><p>Your settings, watch history, subscriptions, saved lists, and recommendations are private to your account and saved on this server.</p><a href="/?view=privacy">Open the Privacy dashboard</a><h2>Search settings</h2><label>Search engine<select id="accountSearchEngine" disabled><option value="duckduckgo">DuckDuckGo</option><option value="google">Google</option><option value="bing">Bing</option><option value="brave">Brave Search</option><option value="ecosia">Ecosia</option><option value="privasearch" disabled>PrivaSearch</option></select></label><p>Used for web searches and search terms entered in the browser address bar.</p><p id="searchConfigStatus" role="status"></p><p id="accountSync" role="status"></p><h2>Devices</h2><ul id="accountDevices"></ul><p id="deviceStatus" role="status"></p><h2>Change password</h2><form id="passwordForm"><label>Current password<input name="currentPassword" type="password" required maxlength="256" autocomplete="current-password"></label><label>New password<input name="newPassword" type="password" required minlength="12" maxlength="256" autocomplete="new-password"></label><label>Confirm new password<input name="confirmPassword" type="password" required minlength="12" maxlength="256" autocomplete="new-password"></label><button>Change password</button></form><section id="invites" hidden><h2>Invite someone</h2><p>Each invitation can be used once and expires after 24 hours.</p><button id="createInvite">Create signup link</button><p><input id="inviteLink" readonly aria-label="Signup link" hidden></p></section><p id="message" role="status"></p><form method="post" action="/logout" id="accountLogout"><button>Sign out</button></form><script src="/api/account/bootstrap.js"></script><script src="/js/account-storage.js"></script><script src="/js/account-page.js"></script>');

  function mount(app, { ui = false } = {}) {
    if (!ui) mountWorkerRelay(app);
    if (apiOrigin && !ui) app.use(protectApiOrigin(apiOrigin));
    // No authenticated page or personal response may be cached across accounts.
    if (enabled) app.use((_req, res, next) => { res.set({ "Cache-Control": "no-store", "Referrer-Policy": "strict-origin", "X-Content-Type-Options": "nosniff" }); next(); });
    if (ui) {
      app.use((req, res, next) => {
        if (!["GET", "HEAD"].includes(req.method)) return res.sendStatus(405);
        if (["/login", "/register", "/account"].includes(req.path)) {
          const send = res.send.bind(res);
          res.send = body => typeof body === "string" ? send(splitHtml(body, apiOrigin)) : send(body);
        }
        next();
      });
    }
    if (enabled) {
      app.get("/login", (_req, res) => res.type("html").send(page("Sign in", `<form method="post" action="/login">${accounts ? '<label>Username<input name="username" required maxlength="32" autocomplete="username"></label>' : ""}<label>Password<input type="password" name="password" required maxlength="256" autocomplete="current-password"></label><button>Sign in</button></form>${accounts ? `<p>${accounts.publicSignup ? '<a href="/register">Create an account</a>' : "To create an account, ask the administrator for an invitation."}</p>` : ""}`)));
      app.post("/login", express.urlencoded({ extended: false, limit: "2kb" }), async (req, res, next) => {
        if (!safeMutation(req, res) || limited(req, res)) return;
        try {
          const supplied = typeof req.body?.password === "string" ? req.body.password : "";
          let user = null, correct;
          if (accounts) { user = await accounts.login(req.body?.username, supplied); correct = !!user; }
          else correct = crypto.timingSafeEqual(crypto.createHash("sha256").update(supplied).digest(), crypto.createHash("sha256").update(password).digest());
          if (!correct) return res.status(401).type("html").send(page("Sign in failed", '<p>Invalid username or password.</p><a href="/login">Try again</a>'));
          // Preserve legacy behavior while bounding successful account login traffic too.
          if (!accounts) attempts.delete(clientKey(req));
          createSession(req, res, user);
          if (apiOrigin) return res.sendStatus(204);
          res.redirect(303, appPath("/"));
        } catch (e) { next(e); }
      });
    }
    if (accounts) {
      app.get("/register", (req, res) => {
        const invite = typeof req.query.invite === "string" ? req.query.invite : "";
        if (!accounts.publicSignup && !accounts.invitation(invite)) return res.status(403).type("html").send(page("Invitation required", '<p>This invitation is missing, expired, or already used. Ask the administrator for a new one.</p><a href="/login">Sign in</a>'));
        res.type("html").send(page("Create account", `<form method="post" action="/register"><input type="hidden" name="invite" value="${escape(invite)}"><label>Username<input name="username" required pattern="[A-Za-z0-9_]{3,32}" minlength="3" maxlength="32" autocomplete="username"></label><p>3–32 letters, numbers, or underscores.</p><label>Password<input type="password" name="password" required minlength="12" maxlength="256" autocomplete="new-password"></label><label>Confirm password<input type="password" name="confirmPassword" required minlength="12" maxlength="256" autocomplete="new-password"></label><p>Use at least 12 characters.</p><button>Create account</button></form><a href="/login">Already have an account?</a>`));
      });
      app.post("/register", express.urlencoded({ extended: false, limit: "3kb" }), async (req, res, next) => {
        if (!safeMutation(req, res) || limited(req, res)) return;
        try {
          if (req.body?.password !== req.body?.confirmPassword) return res.status(400).send("Passwords do not match. Go back and try again.");
          const user = await accounts.register(req.body?.username, req.body?.password, req.body?.invite);
          createSession(req, res, user);
          if (apiOrigin) return res.sendStatus(204);
          res.redirect(303, appPath("/"));
        } catch (e) { next(e); }
      });
    }
    if (ui) {
      app.get("/account", (_req, res) => res.type("html").send(accountPage()));
      return;
    }
    if (enabled) {
      app.post("/logout", express.urlencoded({ extended: false, limit: "2kb" }), (req, res) => {
        if (!authorized(req)) return res.sendStatus(401);
        if (!safeMutation(req, res)) return;
        if (accounts && req.body?.csrf !== session(req)?.csrf && req.headers["x-csrf-token"] !== session(req)?.csrf) return res.sendStatus(403);
        revoke(sessionToken(req)); clearCookie(req, res);
        if (apiOrigin) return res.sendStatus(204);
        res.redirect(303, appPath("/login"));
      });
      app.use((req, res, next) => {
        // Worker imports can omit cookies. These paths serve only public runtime
        // files; personal APIs, the app HTML, and bare transports still need auth.
        const publicAsset = /^(?:GET|HEAD)$/.test(req.method) &&
          /^\/(?:css|js|uv|scramjet|baremux|baremod|vendor)\/[^?]*\.(?:js|mjs|css|wasm|map)$/.test(req.path);
        if (publicAsset || rewriteBare(req) || authorized(req)) return next();
        if (req.method === "GET" && !req.path.startsWith("/api/") && !req.path.startsWith("/bare")) return res.redirect(303, appPath("/login"));
        res.status(401).json({ error: "unauthorized", message: "Sign in first." });
      });
      app.use((req, res, next) => {
        const active = session(req);
        if (active?.channel === "next" && !["copied", "fresh", "kept"].includes(accounts.channelCopyState(active.user.id).state) &&
            !["/api/account/bootstrap.js", "/api/account/channel-copy"].includes(req.path)) {
          return res.status(428).json({ error: "next_setup_required", message: "Choose how to set up PrivaProxy Next first." });
        }
        next();
      });
    }
    app.get("/api/account/bootstrap.js", (req, res) => {
      const s = accounts ? session(req) : null;
      const channel = channelOf(req);
      res.set({ "Cache-Control": "no-store", "Cross-Origin-Resource-Policy": "same-origin" }).type("application/javascript").send(`window.PrivaAccountBootstrap=${JSON.stringify(s ? { enabled: true, channel, channelCopy: channel === "next" ? accounts.channelCopyState(s.user.id) : null, user: s.user, csrf: s.csrf, browserSession: workerAccess ? deviceId(sessionToken(req)) : undefined, data: accounts.profile(s.user.id, channel) } : { enabled: false, channel }).replace(/</g, "\\u003c")};`);
    });
    if (!accounts) return;
    app.get("/account", (_req, res) => res.type("html").send(accountPage()));
    if (workerAccess) app.post("/api/account/browser-grant", (req, res) => {
      if (!safeMutation(req, res, true)) return;
      const id = sessionToken(req);
      res.json({ grant: workerAccess.issue(id, "scramjet"), uvGrant: workerAccess.issue(id, "uv") });
    });
    app.get("/api/account/profile", (req, res) => {
      const active = session(req);
      active.lastSyncAt = Date.now();
      res.json({ user: active.user, data: accounts.profile(active.user.id, channelOf(req)) });
    });
    app.patch("/api/account/profile", express.json({ limit: "1100kb" }), (req, res, next) => {
      if (!safeMutation(req, res, true)) return;
      // Bind queued writes to their original session; an old tab must never write to a new user.
      if (req.headers["x-account-id"] !== session(req).user.id) return res.status(409).json({ message: "The signed-in account changed. Reload the page." });
      const id = session(req).user.id;
      if (!allowProfileWrite(id)) return res.status(429).json({ message: "Too many profile updates. Saving will retry shortly." });
      try {
        const channel = channelOf(req);
        const profile = accounts.patchProfile(id, req.body?.changes, req.body?.tabBase, channel);
        session(req).lastSyncAt = Date.now();
        const tabsKey = Object.keys(req.body?.changes || {}).find(key => key === "browserTabs" || /^profile:[a-zA-Z0-9-]{1,64}:browserTabs$/.test(key));
        res.json(req.body?.tabBase === undefined ? { ok: true } : { ok: true, browserTabs: tabsKey ? profile[tabsKey] : undefined });
      } catch (e) { next(e); }
    });
    if (apiOrigin) {
      app.get("/api/account/channel-copy", (req, res) => {
        if (channelOf(req) !== "next") return res.sendStatus(404);
        res.json(accounts.channelCopyState(session(req).user.id));
      });
      app.post("/api/account/channel-copy", express.json({ limit: "1kb" }), (req, res, next) => {
        if (channelOf(req) !== "next") return res.sendStatus(404);
        if (!safeMutation(req, res, true)) return;
        const active = session(req);
        if (req.headers["x-account-id"] !== active.user.id) return res.sendStatus(409);
        if (!allowProfileWrite(active.user.id)) return res.sendStatus(429);
        try { res.json(accounts.decideNextData(active.user.id, req.body?.choice)); }
        catch (error) { next(error); }
      });
      app.get("/api/account/sites", async (req, res, next) => {
        try { res.json({ sites: await accounts.listSiteData(session(req).user.id, channelOf(req)) }); }
        catch (error) { next(error); }
      });
      app.delete("/api/account/site-data", async (req, res, next) => {
        if (!safeMutation(req, res, true)) return;
        const active = session(req);
        if (req.headers["x-account-id"] !== active.user.id) return res.sendStatus(409);
        if (!allowProfileWrite(active.user.id)) return res.sendStatus(429);
        try {
          if (req.query.all === "1") return res.json(accounts.clearAllSiteData(active.user.id, channelOf(req)));
          res.json(await accounts.clearSiteData(active.user.id, req.query.origin, channelOf(req)));
        }
        catch (error) { next(error); }
      });
      app.get("/api/account/site-storage", (req, res, next) => {
        try { res.json(accounts.readSite(session(req).user.id, req.query.origin, channelOf(req))); }
        catch (error) { next(error); }
      });
      app.patch("/api/account/site-storage", express.json({ limit: "520kb" }), (req, res, next) => {
        if (!safeMutation(req, res, true)) return;
        const id = session(req).user.id;
        if (req.headers["x-account-id"] !== id) return res.sendStatus(409);
        if (!allowProfileWrite(id)) return res.sendStatus(429);
        try { res.json(accounts.updateSite(id, req.query.origin, req.body, channelOf(req))); }
        catch (error) { next(error); }
      });
    }
    app.get("/api/account/devices", (req, res) => {
      const current = sessionToken(req);
      const user = session(req).user;
      const devices = [];
      for (const [token, entry] of sessions) {
        if (entry.expiry <= Date.now() || entry.user?.id !== user.id || entry.channel !== channelOf(req)) continue;
        devices.push({ id: deviceId(token), current: token === current, signedInAt: entry.signedInAt, lastSeenAt: entry.lastSeenAt || entry.signedInAt, lastSyncAt: entry.lastSyncAt || null, browser: entry.browser });
      }
      res.json({ devices });
    });
    app.delete("/api/account/devices/:id", (req, res) => {
      if (!safeMutation(req, res, true)) return;
      const current = sessionToken(req);
      const user = session(req).user;
      for (const [token, entry] of sessions) {
        if (token !== current && entry.user?.id === user.id && entry.channel === channelOf(req) && deviceId(token) === req.params.id) {
          revoke(token);
          break;
        }
      }
      res.sendStatus(204);
    });
    app.post("/api/account/invites", express.json({ limit: "1kb" }), (req, res, next) => {
      if (!safeMutation(req, res, true)) return;
      if (!session(req).user.admin) return res.sendStatus(403);
      try { const i = accounts.invite(); res.status(201).json({ path: appPath(`/register?invite=${i.token}`), expiresAt: i.expiry }); } catch (e) { next(e); }
    });
    app.post("/api/account/password", express.json({ limit: "3kb" }), async (req, res, next) => {
      if (!safeMutation(req, res, true) || limited(req, res)) return;
      try {
        const user = session(req).user;
        await accounts.changePassword(user.id, req.body?.currentPassword, req.body?.newPassword);
        for (const [token, s] of sessions) if (s.user.id === user.id) revoke(token);
        clearCookie(req, res); res.json({ ok: true });
      } catch (e) { next(e); }
    });
  }
  return { enabled, authorized, session, bareEndpoint, internalBareEndpoint, rewriteBare, setBareEndpoints, mount, redeemWorker };
}
module.exports = { createAuth };
