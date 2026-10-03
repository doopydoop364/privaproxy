"use strict";
function normalizeBasePath(value = "") {
  if (!value || value === "/") return "";
  const result = value.replace(/\/$/, "");
  if (!/^(?:\/[A-Za-z0-9_-]+)+$/.test(result)) throw new Error("PRIVAPROXY_BASE_PATH must be a path such as /privaproxy.");
  return result;
}
const basePath = normalizeBasePath(process.env.PRIVAPROXY_BASE_PATH);
function appPath(value) {
  if (!value.startsWith("/") || value.startsWith("//")) return value;
  return value === "/" ? basePath || "/" : basePath + value;
}
function htmlPaths(html) {
  const links = html.replace(/\s*<base\s+href="[^"]*"\s*\/?>/i, "")
    .replace(/\b(href|src|action)="(\/(?!\/)[^"]*)"/g, (_all, attribute, value) => `${attribute}="${appPath(value)}"`);
  return links.replace("<head>", `<head><meta name="privaproxy-base" content="${basePath}"><script src="${appPath("/js/base-path.js")}"></script>`);
}
module.exports = { basePath, appPath, htmlPaths, normalizeBasePath };
