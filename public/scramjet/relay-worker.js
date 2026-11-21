"use strict";

function startRelayWorker(api, key, ui) {
  importScripts(new URL("scramjet.all.js", self.location.href).href,
    new URL("relay-storage.js", self.location.href).href,
    new URL("relay-transport.js", self.location.href).href,
    new URL("request-body.js", self.location.href).href);

  const { ScramjetServiceWorker } = $scramjetLoadWorker();
  const scramjet = new ScramjetServiceWorker();
  const request = relayTransport(api, key);
  const siteStorage = new URL("storage", api).href;
  const encoder = new TextEncoder();
  const hmac = crypto.subtle.importKey("raw", encoder.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  const tokenFor = async origin => Array.from(new Uint8Array(
    await crypto.subtle.sign("HMAC", await hmac, encoder.encode(origin)),
  ), byte => byte.toString(16).padStart(2, "0")).join("");
  async function validToken(token, origin) {
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return false;
    const signature = Uint8Array.from(token.match(/../g), hex => parseInt(hex, 16));
    return crypto.subtle.verify("HMAC", await hmac, signature, encoder.encode(origin));
  }
  const scope = new URL(self.registration.scope);
  const safeJson = value => JSON.stringify(value).replace(/</g, "\\u003c");

  async function storage(message) {
    const response = await fetch(siteStorage, {
      method: "POST", credentials: "omit", redirect: "error",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify(message),
    });
    if (!response.ok) throw new Error("Site storage unavailable.");
    return response.json();
  }

  self.addEventListener("message", event => {
    const message = event.data;
    const port = event.ports[0];
    if (!port || message?.privaproxy !== "storage" || !["read", "write", "cookie"].includes(message.operation)) return;
    event.waitUntil((async () => {
      try {
        const source = new URL(event.source.url);
        if (source.origin !== scope.origin || !source.pathname.startsWith(scope.pathname)) throw new Error();
        const target = new URL(decodeURIComponent(source.pathname.slice(scope.pathname.length)));
        if (!await validToken(message.token, target.origin)) throw new Error();
        const command = { operation: message.operation };
        if (message.operation === "cookie") Object.assign(command, { url: target.href, value: message.value });
        if (message.operation === "write") Object.assign(command, { base: message.base, clear: message.clear, changes: message.changes });
        const snapshot = await storage({ ...command, origin: target.origin });
        port.postMessage({ ok: true, snapshot });
      } catch {
        port.postMessage({ ok: false });
      }
    })());
  });

  async function relay(event) {
    const headers = Object.fromEntries(new Headers(event.requestHeaders));
    const site = headers["sec-fetch-site"];
    const sameSite = site === "same-origin" || site === "same-site" ? "strict" :
      (event.destination === "document" || headers["sec-fetch-dest"] === "document") && ["GET", "HEAD"].includes(event.method) ? "lax" : "none";
    const navigation = event.destination === "document" || event.destination === "iframe";
    const snapshot = navigation ? storage({ operation: "read", origin: event.url.origin }).catch(() => null) : null;
    const response = await request(event.url, { method: event.method, headers, body: event.body, sameSite });
    const initialStorage = await snapshot;
    if (initialStorage) response.privaproxyStorage = { snapshot: initialStorage, token: await tokenFor(event.url.origin) };
    return response;
  }

  scramjet.addEventListener("request", event => { event.response = relay(event); });
  scramjet.addEventListener("handleResponse", event => {
    const initialStorage = event.rawResponse.privaproxyStorage;
    if (!initialStorage || typeof event.responseBody !== "string") return;
    const pattern = /(<script src="data:application\/javascript;base64,)([A-Za-z0-9+/=]+)("><\/script>)/;
    const { token, snapshot } = initialStorage;
    event.responseBody = event.responseBody.replace(pattern, (_match, prefix, script, tail) => {
      const original = new TextDecoder().decode(Uint8Array.from(atob(script), c => c.charCodeAt(0)));
      const code = "{const bridge=navigator.serviceWorker;" + original + "\n(" +
        installRelayStorage.toString() + ")(bridge," + safeJson(token) + "," + safeJson(snapshot) + "," + safeJson(event.rawResponse.privaproxyCookies) + "," + safeJson(ui) + ");" +
        "parent.postMessage(" + safeJson({ privaproxy: "navigation", url: event.url.href }) + "," + safeJson(ui) + ");}";
      let binary = "";
      for (const byte of new TextEncoder().encode(code)) binary += String.fromCharCode(byte);
      return prefix + btoa(binary) + tail;
    });
  });
  self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
  self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
  self.addEventListener("fetch", event => {
    event.respondWith((async () => {
      await scramjet.loadConfig();
      if (!scramjet.route(event)) return fetch(event.request);
      try {
        await recoverScramjetRequestBody(event.request, 16 * 1024 * 1024);
      } catch (error) {
        return new Response(error.message, { status: 400, headers: { "Content-Type": "text/plain" } });
      }
      return scramjet.fetch(event);
    })());
  });
}
