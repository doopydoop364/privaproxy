"use strict";

const http = require("node:http");
const https = require("node:https");
const { isIP } = require("node:net");
const { lookup, isPublicAddress } = require("./youtube/hlsUpstream");

const blockedHeaders = new Set([
  "connection", "content-length", "cookie", "host",
  "keep-alive", "proxy-authenticate", "proxy-authorization", "set-cookie", "set-cookie2",
  "te", "trailer", "transfer-encoding", "upgrade",
]);
const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

function relayTarget(target) {
  let url;
  try { url = new URL(target); } catch { throw Object.assign(new Error("Invalid site URL."), { status: 400 }); }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port ||
      (isIP(hostname) && !isPublicAddress(hostname))) {
    throw Object.assign(new Error("Unsupported site destination."), { status: 400 });
  }
  return url;
}

function forwardedHeaders(headers) {
  const entries = Object.entries(headers);
  const nominated = entries.filter(([name]) => name.toLowerCase() === "connection")
    .flatMap(([, value]) => String(value).toLowerCase().split(",").map(item => item.trim()));
  return Object.fromEntries(entries.filter(([name]) => {
    name = name.toLowerCase();
    return !blockedHeaders.has(name) && !nominated.includes(name) && !name.startsWith("x-forwarded-");
  }));
}

function createSiteRelay(siteCookies) {
  function request(id, target, { method, headers, body, sameSiteContext, signal, deviceLocal = false }) {
    const url = relayTarget(target);
    if (!methods.has(method)) throw Object.assign(new Error("Unsupported site request method."), { status: 405 });
    const outgoing = { ...forwardedHeaders(headers), "accept-encoding": "identity" };
    const cookie = deviceLocal
      ? Object.entries(headers).find(([name]) => name.toLowerCase() === "cookie")?.[1]
      : siteCookies.header(id, url, sameSiteContext);
    if (cookie) outgoing.cookie = cookie;
    return new Promise((resolve, reject) => {
      const transport = url.protocol === "https:" ? https : http;
      const upstream = transport.request(url, { method, headers: outgoing, lookup, agent: false, signal }, response => {
        try {
          const values = response.headers["set-cookie"] || [];
          if (!deviceLocal) siteCookies.record(id, url, values, sameSiteContext);
          const safeHeaders = forwardedHeaders(response.headers);
          safeHeaders["cache-control"] = "no-store";
          const visibleCookies = deviceLocal ? values : siteCookies.visible(id, url);
          resolve({ status: response.statusCode, headers: safeHeaders, visibleCookies, body: response });
        } catch (error) {
          response.destroy();
          reject(error);
        }
      });
      upstream.setTimeout(15_000, () => upstream.destroy(new Error("Site request timed out.")));
      upstream.on("error", reject);
      if (body) {
        body.once("error", error => upstream.destroy(error));
        body.pipe(upstream);
      } else upstream.end();
    });
  }

  return { request };
}

function createRelayStatus() {
  // Probe the same HTTP transport as browsing without loading any account data.
  const relay = createSiteRelay({
    header: () => "", visible: () => "", record() {},
  });
  let status = { online: null, latencyMs: null, checkedAt: null };
  let pending;

  async function probe() {
    const started = Date.now();
    let online = false;
    try {
      const response = await relay.request(null, "https://example.com/", {
        method: "HEAD", headers: {}, sameSiteContext: "none",
        signal: AbortSignal.timeout(8000),
      });
      response.body.on("error", () => {});
      response.body.resume();
      online = response.status >= 200 && response.status < 400;
    } catch { /* The next status refresh can retry a failed probe. */ }
    status = { online, latencyMs: online ? Date.now() - started : null, checkedAt: Date.now() };
  }

  return async () => {
    if (!status.checkedAt || Date.now() - status.checkedAt >= 15000) {
      pending ??= probe().finally(() => { pending = null; });
      await pending;
    }
    return {
      id: "site-relay",
      name: "Browsing relay",
      description: "Used by Scramjet and Ultraviolet in split-origin mode.",
      ...status,
    };
  };
}

module.exports = { createSiteRelay, createRelayStatus, relayTarget };
