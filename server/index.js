const http = require("http");
const path = require("path");
const express = require("express");
const cors = require("cors");

const proxyRegistry = require("./proxies/registry");
const youtubeRoutes = require("./youtube/routes");
const privasearch = require("./privasearch");
const accounts = process.env.PRIVAPROXY_ACCOUNTS === "1" ? require("./accounts").createAccounts() : null;
const auth = require("./auth").createAuth(undefined, { accounts });
auth.setBareEndpoints(proxyRegistry.listWithStatus().map((entry) => entry.bareEndpoint));

const app = express();
const server = http.createServer(app);

auth.mount(app);
if (!auth.enabled) app.use(cors());

// --- API routes ---
app.get("/api/auth/status", (_req, res) => res.json({ enabled: auth.enabled }));
app.get("/api/proxies", (req, res) => {
  if (auth.enabled) res.set("Cache-Control", "no-store");
  res.json(proxyRegistry.listWithStatus().map((entry) => auth.enabled ? {
    ...entry, bareEndpoint: auth.bareEndpoint(req, entry.bareEndpoint),
  } : entry));
});

app.use("/api/youtube", youtubeRoutes);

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
app.use(express.static(path.join(__dirname, "../public")));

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
  proxyRegistry.startLatencyChecks(`http://${checkHost}:${address.port}`, auth);
});

// The command-line launcher uses the server to report bind errors.
module.exports = { app, server };
