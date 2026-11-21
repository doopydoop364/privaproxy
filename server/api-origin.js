"use strict";

function httpsOrigin(value, name) {
  if (!value) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" || value !== url.origin) {
    throw new Error(name + " must be an HTTPS origin without a path.");
  }
  return url;
}

function apiOriginConfig(env = process.env) {
  const api = httpsOrigin(env.PRIVAPROXY_API_ORIGIN, "PRIVAPROXY_API_ORIGIN");
  const ui = httpsOrigin(env.PRIVAPROXY_UI_ORIGIN, "PRIVAPROXY_UI_ORIGIN");
  const browse = httpsOrigin(env.PRIVAPROXY_BROWSE_ORIGIN, "PRIVAPROXY_BROWSE_ORIGIN");
  if (!api && !ui && !browse) return null;
  if (!api || !ui || api.hostname === ui.hostname) {
    throw new Error("PrivaProxy API and UI origins must use different hostnames.");
  }
  if (browse && (browse.origin === ui.origin || browse.hostname === api.hostname)) {
    throw new Error("The browsing origin must be separate from the UI origin and API hostname.");
  }
  return { api, ui, browse };
}

function protectApiOrigin(config) {
  return (req, res, next) => {
    if (req.headers.host !== config.api.host || req.headers.origin !== config.ui.origin) {
      return res.sendStatus(403);
    }
    res.vary("Origin");
    res.set({
      "Access-Control-Allow-Origin": config.ui.origin,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Expose-Headers": "Accept-Ranges, Content-Range",
      "Cache-Control": "no-store",
    });
    if (req.method === "OPTIONS") {
      res.set({
        "Access-Control-Allow-Methods": "GET, HEAD, POST, PATCH, DELETE",
        "Access-Control-Allow-Headers": "Content-Type, Range, X-CSRF-Token, X-Account-Id",
      });
      return res.sendStatus(204);
    }
    next();
  };
}

module.exports = { apiOriginConfig, protectApiOrigin };
