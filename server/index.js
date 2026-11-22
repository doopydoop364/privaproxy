const http = require("http");
const path = require("path");
const fs = require("node:fs");
const { basePath, nextBasePath, htmlPaths, splitHtml, requestContext } = require("./paths");
const express = require("express");
const cors = require("cors");

const proxyRegistry = require("./proxies/registry");
const youtubeRoutes = require("./youtube/routes");
const privasearch = require("./privasearch");
const accounts = process.env.PRIVAPROXY_ACCOUNTS === "1" ? require("./accounts").createAccounts() : null;
const apiOrigin = require("./api-origin").apiOriginConfig(process.env);
if (apiOrigin && !accounts) throw new Error("Split API mode requires PrivaProxy accounts.");
const auth = require("./auth").createAuth(undefined, { accounts, apiOrigin });
const relayStatus = apiOrigin?.browse ? require("./site-relay").createRelayStatus() : null;
auth.setBareEndpoints(proxyRegistry.listWithStatus().map((entry) => entry.bareEndpoint));

const app = express();
const site = express();
const defaultPublicDir = path.join(__dirname, "../public");
const stablePublicDir = process.env.PRIVAPROXY_STABLE_PUBLIC_DIR || defaultPublicDir;
const nextPublicDir = process.env.PRIVAPROXY_NEXT_PUBLIC_DIR || defaultPublicDir;
const stableStatic = express.static(stablePublicDir, { index: false });
const nextStatic = express.static(nextPublicDir, { index: false });
site.use(requestContext);
if (apiOrigin?.browse) {
  require("./browse-origin").mountBrowseOrigin(site, apiOrigin, auth, basePath || "/", "stable");
  require("./browse-origin").mountBrowseOrigin(site, apiOrigin, auth, nextBasePath, "next");
}
if (apiOrigin) {
  const ui = express.Router();
  auth.mount(ui, { ui: true });
  ui.get(["/", "/index.html"], (req, res) => {
    const publicDir = req.privaChannel === "next" ? nextPublicDir : stablePublicDir;
    const html = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
    res.type("html").send(splitHtml(htmlPaths(html), apiOrigin));
  });
  ui.get("/search.html", (req, res) => {
    const publicDir = req.privaChannel === "next" ? nextPublicDir : stablePublicDir;
    const html = fs.readFileSync(path.join(publicDir, "search.html"), "utf8");
    res.type("html").send(splitHtml(html, apiOrigin, req.privaBasePath));
  });
  ui.use("/vendor/hls", express.static(path.dirname(require.resolve("hls.js"))));
  ui.use((req, res, next) => (req.privaChannel === "next" ? nextStatic : stableStatic)(req, res, next));
  ui.use((_req, res) => res.sendStatus(404));
  site.use(nextBasePath, (req, res, next) => {
    if (req.headers.host !== apiOrigin.ui.host) return next();
    if (apiOrigin.browse?.hostname === apiOrigin.ui.hostname && !req.socket.encrypted &&
        req.headers["x-privanet-edge-port"] !== (apiOrigin.ui.port || "443")) {
      return res.sendStatus(403);
    }
    return ui(req, res, next);
  });
  site.use(basePath || "/", (req, res, next) => {
    if (req.headers.host !== apiOrigin.ui.host) return next();
    if (apiOrigin.browse?.hostname === apiOrigin.ui.hostname && !req.socket.encrypted &&
        req.headers["x-privanet-edge-port"] !== (apiOrigin.ui.port || "443")) {
      return res.sendStatus(403);
    }
    return ui(req, res, next);
  });
  app.use((req, _res, next) => {
    if (/^\/(?:account|youtube|privasearch|auth)(?:\/|\?|$)|^\/proxies(?:\?|$)/.test(req.url) &&
        req.path !== "/account") req.url = "/api" + req.url;
    next();
  });
}
if (basePath) {
  site.use(nextBasePath, app);
  site.use(basePath, app);
  site.get("/", (_req, res) => res.redirect(302, basePath));
} else {
  site.use(nextBasePath, app);
  site.use(app);
}
const server = http.createServer(site);
// Express strips the mount path for HTTP; upgrades need the same treatment.
if (typeof server.prependListener === "function") server.prependListener("upgrade", (req, socket) => {
  const original = req.url.split("?", 1)[0];
  const prefix = original === nextBasePath || original.startsWith(nextBasePath + "/") ? nextBasePath : basePath;
  if (prefix && !original.startsWith(prefix + "/")) { socket.destroy(); return; }
  req.privaChannel = prefix === nextBasePath ? "next" : "stable";
  req.privaBasePath = prefix;
  if (prefix) req.url = req.url.slice(prefix.length);
});

auth.mount(app);
app.get("/search.html", (req, res) => {
  const publicDir = req.privaChannel === "next" ? nextPublicDir : stablePublicDir;
  const html = fs.readFileSync(path.join(publicDir, "search.html"), "utf8");
  res.type("html").send(htmlPaths(html, req.privaBasePath));
});
if (!auth.enabled) app.use(cors());

// --- API routes ---
app.get("/api/auth/status", (_req, res) => res.json({ enabled: auth.enabled }));
app.get("/api/proxies", async (req, res) => {
  if (auth.enabled) res.set("Cache-Control", "no-store");
  if (relayStatus) return res.json([await relayStatus()]);
  res.json(proxyRegistry.listWithStatus().map(entry => ({
    ...entry, bareEndpoint: auth.bareEndpoint(req, entry.bareEndpoint),
  })));
});

app.use("/api/youtube", youtubeRoutes);
app.use("/api/reader", require("./reader").createReaderRouter({ auth, accounts }));

// --- PrivaSearch engine (PRIVASEARCH_URL / PRIVASEARCH_TOKEN stay on the server; the browser only sees /api/privasearch) ---
const privasearchConfig = privasearch.readConfig();
if (privasearchConfig.error) console.error(JSON.stringify({ event: "privasearch.config_invalid", reason: privasearchConfig.error }));
app.use("/api/privasearch", privasearch.createRouter({ config: privasearchConfig.error ? { url: null } : privasearchConfig }));

// --- Proxy providers (Ultraviolet etc.) mount themselves here ---
proxyRegistry.mountAll(app, server, auth);

// --- hls.js (adaptive YouTube playback), served from node_modules ---
// Resolve the installed entry point; dependencies may be hoisted by npm.
app.use("/vendor/hls/", express.static(path.dirname(require.resolve("hls.js"))));

// --- Static frontend ---
app.get(["/", "/index.html"], (_req, res) => res.type("html").send(htmlPaths(fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8"))));
app.use((req, res, next) => (req.privaChannel === "next" ? nextStatic : stableStatic)(req, res, next));

// Send actionable errors without exposing stack traces or private database paths.
app.use((err, _req, res, _next) => {
  const status = ((Number.isInteger(err.status) && err.status >= 400 && err.status < 500) || err.status === 503) ? err.status : 500;
  if (status === 500) console.error("Request failed:", err);
  res.status(status).json({ error: "request_failed", message: status === 500 ? "Unexpected server error." : err.message });
});

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || "127.0.0.1";
server.listen(PORT, HOST, () => {
  const address = server.address();
  const host = address.address.includes(":") ? `[${address.address}]` : address.address;
  console.log(`privaproxy running at http://${host}:${address.port}`);
  // Latency checks hit the server's own bare endpoints over loopback, so
  // this has to start after we're actually listening.
  const loopback = address.family === "IPv6" ? "[::1]" : "127.0.0.1";
  const checkHost = address.address === "0.0.0.0" || address.address === "::" ? loopback : host;
  if (!relayStatus) proxyRegistry.startLatencyChecks(`http://${checkHost}:${address.port}`, auth);
});

// The command-line launcher uses the server to report bind errors.
module.exports = { app, server };
