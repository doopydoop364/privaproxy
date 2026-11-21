"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { relayEndpoint } = require("../server/browse-origin-paths");

test("browser worker relay endpoint preserves the matching channel base path", () => {
  assert.equal(relayEndpoint("https://api.example", "/privaproxy"), "https://api.example/privaproxy/api/browse/relay");
  assert.equal(relayEndpoint("https://api.example", "/privaproxy-next"), "https://api.example/privaproxy-next/api/browse/relay");
  assert.equal(relayEndpoint("https://api.example", "/"), "https://api.example/api/browse/relay");
});

test("one server serves separate stable and Next paths and protects both API routes", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "privaproxy-channels-"));
  const stablePublic = path.join(directory, "stable-public");
  fs.mkdirSync(stablePublic);
  fs.writeFileSync(path.join(stablePublic, "index.html"), '<!doctype html><html><head><script src="/api/account/bootstrap.js"></script></head><body>Stable fixture</body></html>');
  const child = spawn(process.execPath, ["server/index.js"], {
    cwd: path.resolve(__dirname, ".."),
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: "0",
      PRIVAPROXY_ACCOUNTS: "1",
      PRIVAPROXY_BASE_PATH: "/privaproxy",
      PRIVAPROXY_NEXT_BASE_PATH: "/privaproxy-next",
      PRIVAPROXY_DATA_DIR: path.join(directory, "accounts"),
      PRIVAPROXY_STABLE_PUBLIC_DIR: stablePublic,
      PRIVAPROXY_NEXT_PUBLIC_DIR: path.resolve(__dirname, "../public"),
      PRIVAPROXY_UI_ORIGIN: "https://app.example",
      PRIVAPROXY_API_ORIGIN: "https://api.example",
      PRIVAPROXY_BROWSE_ORIGIN: "https://browse.example:8443",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    child.kill("SIGTERM");
    await new Promise(resolve => child.once("exit", resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  let output = "";
  const portPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Channel test server did not start.")), 15_000);
    child.stdout.on("data", chunk => {
      output += chunk.toString();
      const match = /privaproxy running at http:\/\/127\.0\.0\.1:(\d+)/.exec(output);
      if (match) { clearTimeout(timeout); resolve(Number(match[1])); }
    });
    child.stderr.on("data", chunk => { output += chunk.toString(); });
    child.once("exit", code => { clearTimeout(timeout); reject(new Error("Channel server exited " + code + ": " + output)); });
  });
  const port = await portPromise;
  const get = (host, url, origin, extraHeaders = {}) => new Promise((resolve, reject) => {
    const request = http.request("http://127.0.0.1:" + port + url, { headers: { host, ...(origin ? { origin } : {}), ...extraHeaders } }, response => {
      let body = ""; response.setEncoding("utf8"); response.on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, text: async () => body }));
    });
    request.on("error", reject); request.end();
  });
  const stable = await get("app.example", "/privaproxy/");
  const next = await get("app.example", "/privaproxy-next/");
  const stableHtml = await stable.text();
  assert.equal(stable.status, 200, stableHtml);
  assert.match(stableHtml, /Stable fixture/);
  assert.equal(next.status, 200);
  const nextHtml = await next.text();
  assert.match(nextHtml, /name="privaproxy-base" content="\/privaproxy-next"/);
  assert.match(nextHtml, /https:\/\/api\.example\/privaproxy-next\/account\/bootstrap\.js/);
  assert.equal((await get("app.example", "/privaproxy-next/js/channel-copy.js")).status, 200);
  for (const prefix of ["/privaproxy", "/privaproxy-next"]) {
    const api = await get("api.example", prefix + "/api/proxies", "https://app.example");
    assert.equal(api.status, 401);
    assert.equal(api.headers["access-control-allow-origin"], "https://app.example");
    const setup = await get("browse.example:8443", prefix + "/scramjet/relay-setup", undefined, {
      "x-privanet-edge-port": "8443", "sec-fetch-dest": "iframe",
    });
    assert.equal(setup.status, 200);
    assert.match(await setup.text(), /relay-setup\.js/);
    assert.match(setup.headers["content-security-policy"], /frame-ancestors https:\/\/app\.example/);
  }
});
