"use strict";
const crypto = require("node:crypto");
const express = require("express");
const { basePath, appPath, htmlPaths } = require("./paths");
const { clientKey } = require("./client-key");
const escape = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const page = (title, body) => htmlPaths(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · PrivaProxy</title><style>body{font:1rem system-ui;background:#16191f;color:#eee;max-width:32rem;margin:8vh auto;padding:1rem}input,select,button{box-sizing:border-box;padding:.7rem;margin:.5rem 0;font:inherit}input,select{display:block;width:100%}button{cursor:pointer}a{color:#93baff}label{display:block}p{line-height:1.5}#message{white-space:pre-wrap}textarea{width:100%;box-sizing:border-box}</style></head><body><h1>${title}</h1>${body}</body></html>`);
function createAuth(password = process.env.PRIVAPROXY_PASSWORD, { accounts } = {}) {
  const enabled = !!accounts || typeof password === "string" && password.length > 0;
  const sessions = new Map(), bareTokens = new Map(), attempts = new Map(), profileWrites = new Map();
  const internalBareToken = crypto.randomBytes(32).toString("hex");
  let bareEndpoints = [];
  const COOKIE = "privaproxy_session";
  const isLoopback = address => /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/.test(address || "");
  const secureRequest = req => req.socket.encrypted || isLoopback(req.socket.remoteAddress) && req.headers["x-forwarded-proto"] === "https";
  const canLogin = req => secureRequest(req) || isLoopback(req.socket.remoteAddress) && !req.headers["x-forwarded-for"];
  function sameOrigin(req) {
    if (!req.headers.origin) return !accounts || isLoopback(req.socket.remoteAddress) && !req.headers["x-forwarded-for"];
    try { return new URL(req.headers.origin).origin === `${secureRequest(req) ? "https" : "http"}://${req.headers.host}`; }
    catch { return false; }
  }
  const validOrigin = req => {
    if (req.headers.upgrade?.toLowerCase() !== "websocket" || !req.headers.origin) return true;
    try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; }
  };
  const sessionToken = req => /(?:^|;\s*)privaproxy_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || "")?.[1];
  function revoke(token) { const s = sessions.get(token); if (s) bareTokens.delete(s.bareToken); sessions.delete(token); }
  function session(req) {
    const token = sessionToken(req), s = sessions.get(token);
    if (!s) return null;
    if (s.expiry <= Date.now() || accounts && !accounts.userById(s.user.id)) { revoke(token); return null; }
    return s;
  }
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
        if (!s || s.expiry <= Date.now() || accounts && !accounts.userById(s.user.id)) { revoke(token); return false; }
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
    const own = [...sessions].filter(([, s]) => s.user?.id === user?.id);
    if (own.length >= 10) revoke(own[0][0]);
    if (sessions.size >= 5000) throw Object.assign(new Error("Session capacity reached. Try later."), { status: 503 });
    const token = crypto.randomBytes(32).toString("hex"), bareToken = crypto.randomBytes(32).toString("hex");
    sessions.set(token, { expiry: now + 7 * 24 * 60 * 60_000, bareToken, user, csrf: crypto.randomBytes(32).toString("hex") });
    bareTokens.set(bareToken, token);
    if (basePath) res.clearCookie(COOKIE, { path: "/", sameSite: "strict", secure: !!secureRequest(req) });
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: "strict", secure: !!secureRequest(req), path: basePath || "/", maxAge: 7 * 24 * 60 * 60_000 });
  }
  function limited(req, res) {
    const ip = clientKey(req), now = Date.now();
    for (const [key, s] of attempts) if (now - s.since > 15 * 60_000) attempts.delete(key);
    if (!attempts.has(ip) && attempts.size >= 5000) { res.status(429).send("Too many sign-in attempts. Try later."); return true; }
    const state = attempts.get(ip) || { count: 0, since: now };
    if (state.count >= 10) { res.status(429).send("Too many sign-in attempts. Try later."); return true; }
    state.count++; attempts.set(ip, state); return false;
  }
  function safeMutation(req, res, csrf = false) {
    if (!canLogin(req) || !sameOrigin(req)) { res.status(403).json({ message: "Use HTTPS on this site to continue." }); return false; }
    if (csrf && req.headers["x-csrf-token"] !== session(req)?.csrf) { res.status(403).json({ message: "Reload the page before trying again." }); return false; }
    return true;
  }
  function clearCookie(req, res) {
    res.clearCookie(COOKIE, { path: basePath || "/", sameSite: "strict", secure: !!secureRequest(req) });
    if (basePath) res.clearCookie(COOKIE, { path: "/", sameSite: "strict", secure: !!secureRequest(req) });
  }
  function mount(app) {
    // No authenticated page or personal response may be cached across accounts.
    if (enabled) app.use((_req, res, next) => { res.set({ "Cache-Control": "no-store", "Referrer-Policy": "strict-origin", "X-Content-Type-Options": "nosniff" }); next(); });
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
          createSession(req, res, user); res.redirect(303, appPath("/"));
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
          createSession(req, res, user); res.redirect(303, appPath("/"));
        } catch (e) { next(e); }
      });
    }
    if (enabled) {
      app.post("/logout", express.urlencoded({ extended: false, limit: "2kb" }), (req, res) => {
        if (!authorized(req)) return res.sendStatus(401);
        if (!safeMutation(req, res)) return;
        if (accounts && req.body?.csrf !== session(req)?.csrf && req.headers["x-csrf-token"] !== session(req)?.csrf) return res.sendStatus(403);
        revoke(sessionToken(req)); clearCookie(req, res);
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
    }
    app.get("/api/account/bootstrap.js", (req, res) => {
      const s = accounts ? session(req) : null;
      res.set({ "Cache-Control": "no-store", "Cross-Origin-Resource-Policy": "same-origin" }).type("application/javascript").send(`window.PrivaAccountBootstrap=${JSON.stringify(s ? { enabled: true, user: s.user, csrf: s.csrf, data: accounts.profile(s.user.id) } : { enabled: false }).replace(/</g, "\\u003c")};`);
    });
    if (!accounts) return;
    app.get("/account", (_req, res) => res.type("html").send(page("Your account", '<p id="identity"></p><p>Your settings, watch history, subscriptions, saved lists, and recommendations are private to your account and saved on this server.</p><a href="/">Back to PrivaProxy</a><h2>Search settings</h2><label>Search engine<select id="accountSearchEngine" disabled><option value="duckduckgo">DuckDuckGo</option><option value="google">Google</option><option value="bing">Bing</option><option value="brave">Brave Search</option><option value="ecosia">Ecosia</option><option value="privasearch" disabled>PrivaSearch</option></select></label><p>Used for web searches and search terms entered in the browser address bar.</p><p id="searchConfigStatus" role="status"></p><p id="accountSync" role="status"></p><h2>Change password</h2><form id="passwordForm"><label>Current password<input name="currentPassword" type="password" required maxlength="256" autocomplete="current-password"></label><label>New password<input name="newPassword" type="password" required minlength="12" maxlength="256" autocomplete="new-password"></label><label>Confirm new password<input name="confirmPassword" type="password" required minlength="12" maxlength="256" autocomplete="new-password"></label><button>Change password</button></form><section id="invites" hidden><h2>Invite someone</h2><p>Each invitation can be used once and expires after 24 hours.</p><button id="createInvite">Create signup link</button><p><input id="inviteLink" readonly aria-label="Signup link" hidden></p></section><p id="message" role="status"></p><form method="post" action="/logout" id="accountLogout"><button>Sign out</button></form><script src="/api/account/bootstrap.js"></script><script src="/js/account-storage.js"></script><script src="/js/account-page.js"></script>')));
    app.get("/api/account/profile", (req, res) => res.json({ user: session(req).user, data: accounts.profile(session(req).user.id) }));
    app.patch("/api/account/profile", express.json({ limit: "1100kb" }), (req, res, next) => {
      if (!safeMutation(req, res, true)) return;
      // Bind queued writes to their original session; an old tab must never write to a new user.
      if (req.headers["x-account-id"] !== session(req).user.id) return res.status(409).json({ message: "The signed-in account changed. Reload the page." });
      const id = session(req).user.id, now = Date.now();
      const previous = profileWrites.get(id);
      const state = previous && now - previous.since < 60_000 ? previous : { count: 0, since: now };
      if (state.count >= 120) return res.status(429).json({ message: "Too many profile updates. Saving will retry shortly." });
      state.count++; profileWrites.set(id, state);
      try { accounts.patchProfile(id, req.body?.changes); res.json({ ok: true }); } catch (e) { next(e); }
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
  return { enabled, authorized, bareEndpoint, internalBareEndpoint, rewriteBare, setBareEndpoints, mount };
}
module.exports = { createAuth };
