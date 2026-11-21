"use strict";

const express = require("express");
const fs = require("node:fs");
const path = require("node:path");
const scramjet = require("./proxies/scramjet");
const ultraviolet = require("./proxies/ultraviolet");
const { relayEndpoint } = require("./browse-origin-paths");

function mountBrowseOrigin(site, config, auth, prefix, channel) {
  if (!config?.browse) return;
  const base = prefix === "/" ? "" : prefix;
  const relayUrl = relayEndpoint(config.api.origin, prefix);
  const app = express.Router();
  const sources = Object.fromEntries(["scramjet", "uv"].map(engine => [
    engine, fs.readFileSync(path.join(__dirname, "../public", engine, "relay-worker.js"), "utf8"),
  ]));
  app.get("/scramjet/relay-setup", (req, res) => {
    if (!["document", "iframe"].includes(req.headers["sec-fetch-dest"])) return res.sendStatus(403);
    const ui = config.ui.origin + (base || "/") + "?browser=ready";
    res.set({
      "Cache-Control": "no-store",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Content-Security-Policy": `default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'self'; worker-src 'self'; frame-ancestors ${config.ui.origin}; base-uri 'none'`,
      "Referrer-Policy": "no-referrer",
    });
    res.type("html").send(`<!doctype html><html data-return-url="${ui}"><head><meta charset="utf-8"><title>PrivaProxy setup</title><script defer src="./scramjet.all.js"></script><script defer src="./relay-setup.js"></script></head><body><p>Starting the PrivaProxy browser…</p></body></html>`);
  });
  app.get(["/scramjet/relay-worker.js", "/uv/relay-worker.js"], (req, res) => {
    const engine = req.path.startsWith("/uv/") ? "uv" : "scramjet";
    const key = auth.redeemWorker(req, engine);
    if (!key) return res.sendStatus(403);
    const endpoint = relayUrl;
    res.set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
    const start = engine === "uv" ? "startLocalRelayWorker" : "startRelayWorker";
    res.type("application/javascript").send(sources[engine] + "\n" + start + "(" + JSON.stringify(endpoint) + ", " + JSON.stringify(key) + ", " + JSON.stringify(config.ui.origin) + ");");
  });
  ultraviolet.mountAssets(app);
  scramjet.mount(app);
  app.use((_req, res) => res.sendStatus(404));
  site.use(prefix, (req, res, next) => {
    if (req.headers.host !== config.browse.host) return next();
    if (req.privaChannel !== channel) return next();
    if (!req.socket.encrypted && (req.socket.remoteAddress !== "127.0.0.1" &&
      req.socket.remoteAddress !== "::ffff:127.0.0.1" && req.socket.remoteAddress !== "::1" ||
      req.headers["x-privanet-edge-port"] !== (config.browse.port || "443"))) {
      return res.sendStatus(403);
    }
    return app(req, res, next);
  });
}

module.exports = { mountBrowseOrigin };
