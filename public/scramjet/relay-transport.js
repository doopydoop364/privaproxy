"use strict";

function relayTransport(api, key) {
  function encode(value) {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function decode(value) {
    const bytes = Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  async function boundedUpload(body) {
    const reader = new Response(body).body.getReader();
    const chunks = [];
    let length = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return new Blob(chunks);
        length += value.byteLength;
        if (length > 16 * 1024 * 1024) throw new Error("Uploads larger than 16 MB are unavailable in synced browsing.");
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
  }

  return async (url, { method = "GET", headers = {}, body: requestBody, sameSite = "none" } = {}) => {
    headers = Object.fromEntries(new Headers(headers));
    url = new URL(url);
    const body = requestBody && !["GET", "HEAD"].includes(method)
      ? await boundedUpload(requestBody) : null;
    const result = await fetch(api, {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + key,
        "X-PrivaProxy-Request": encode({ url: url.href, method: method, headers, sameSite }),
      },
      body,
    });
    const metadata = result.headers.get("X-PrivaProxy-Response");
    if (!result.ok || !metadata) throw new Error("PrivaProxy site relay unavailable (" + result.status + ").");
    const reply = decode(metadata);
    const empty = ["HEAD"].includes(method) || [204, 205, 304].includes(reply.status);
    const headersOut = new Headers();
    for (const [name, values] of Object.entries(reply.headers)) {
      for (const value of Array.isArray(values) ? values : [values]) headersOut.append(name, value);
    }
    const response = new Response(empty ? null : result.body, { status: reply.status, headers: headersOut });
    response.rawHeaders = { ...reply.headers };
    response.finalURL = url.href;
    response.privaproxyCookies = reply.cookies;
    return response;
  };
}
