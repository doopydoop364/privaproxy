"use strict";

function startLocalRelayWorker(api, key, ui) {
  importScripts("./uv.bundle.js", "./uv.config.js", "./uv.sw.js", "../scramjet/relay-transport.js");
  const uv = new UVServiceWorker();
  const request = relayTransport(api, key);
  uv.bareClient.fetch = async (target, options) => {
    if (String(target).startsWith("blob:")) {
      const response = await fetch(target);
      response.rawHeaders = Object.fromEntries(response.headers);
      return response;
    }
    const response = await request(target, options);
    if (response.privaproxyCookies.length) response.rawHeaders["set-cookie"] = response.privaproxyCookies;
    return response;
  };

  self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
  self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
  self.addEventListener("fetch", event => {
    if (!uv.route(event)) return;
    event.respondWith((async () => {
      const response = await uv.fetch(event);
      if (response.status !== 200 || !["document", "iframe"].includes(event.request.destination) ||
          !response.headers.get("content-type")?.startsWith("text/html")) return response;
      const encoded = new URL(event.request.url).pathname.slice(__uv$config.prefix.length);
      const url = __uv$config.decodeUrl(encoded);
      const message = JSON.stringify({ privaproxy: "navigation", url }).replace(/</g, "\\u003c");
      const script = "<script>parent.postMessage(" + message + "," + JSON.stringify(ui) + ")</script>";
      const original = await response.text();
      const html = original.replace(/<body\b[^>]*>/i, opening => opening + script);
      const headers = new Headers(response.headers);
      headers.delete("content-length");
      return new Response(html, { status: response.status, headers });
    })());
  });
}
