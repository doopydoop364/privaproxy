"use strict";
const { AsyncLocalStorage } = require("node:async_hooks");
const pathContext = new AsyncLocalStorage();
function normalizeBasePath(value = "") {
  if (!value || value === "/") return "";
  const result = value.replace(/\/$/, "");
  if (!/^(?:\/[A-Za-z0-9_-]+)+$/.test(result)) throw new Error("PRIVAPROXY_BASE_PATH must be a path such as /privaproxy.");
  return result;
}
const basePath = normalizeBasePath(process.env.PRIVAPROXY_BASE_PATH);
const nextBasePath = normalizeBasePath(process.env.PRIVAPROXY_NEXT_BASE_PATH || "/privaproxy-next");
if (basePath && basePath === nextBasePath) throw new Error("Stable and Next must use different base paths.");
function requestContext(req, _res, next) {
  const pathname = req.originalUrl?.split("?", 1)[0] || req.url.split("?", 1)[0];
  const channel = pathname === nextBasePath || pathname.startsWith(nextBasePath + "/") ? "next" : "stable";
  const prefix = channel === "next" ? nextBasePath : basePath;
  req.privaChannel = channel;
  req.privaBasePath = prefix;
  pathContext.run({ channel, basePath: prefix }, next);
}
function currentBasePath() { return pathContext.getStore()?.basePath ?? basePath; }
function appPath(value) {
  if (!value.startsWith("/") || value.startsWith("//")) return value;
  const prefix = currentBasePath();
  return value === "/" ? prefix || "/" : prefix + value;
}
function htmlPaths(html, prefix = currentBasePath()) {
  const prefixPath = value => value === "/" ? prefix || "/" : prefix + value;
  const links = html.replace(/\s*<base\s+href="[^"]*"\s*\/?>/i, "")
    .replace(/\b(href|src|action)="(\/(?!\/)[^"]*)"/g, (_all, attribute, value) => `${attribute}="${prefixPath(value)}"`);
  return links.replace("<head>", `<head><meta name="privaproxy-base" content="${prefix}"><script src="${prefixPath("/js/base-path.js")}"></script>`);
}
function splitHtml(html, { api, browse }, prefix = currentBasePath()) {
  const prefixPath = value => value === "/" ? prefix || "/" : prefix + value;
  const apiMetadata = `<meta name="privaproxy-api" content="${api.origin}">`;
  const browseMetadata = browse ? `<meta name="privaproxy-browse" content="${browse.origin}">` : "";
  const baseScript = `<script src="${prefixPath("/js/base-path.js")}"></script>`;
  const settings = apiMetadata + browseMetadata + `<script src="${appPath("/js/split-api.js")}"></script>`;
  const legacyScripts = ["/uv/uv.bundle.js", "/uv/uv.config.js", "/scramjet/scramjet.all.js"];
  for (const source of legacyScripts) html = html.replace(`<script src="${prefixPath(source)}"></script>`, "");
  return html.replace(baseScript, baseScript + settings)
    .replace(`src="${prefixPath("/api/account/bootstrap.js")}"`, `src="${api.origin + prefixPath("/account/bootstrap.js")}" crossorigin="use-credentials"`);
}

module.exports = { basePath, nextBasePath, appPath, htmlPaths, normalizeBasePath, splitHtml, requestContext, currentBasePath };
