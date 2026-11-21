"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const https = require("node:https");
const { PassThrough, Readable } = require("node:stream");
const { createSiteRelay, relayTarget } = require("../server/site-relay");

test("relay target refuses local destinations and non-web URLs", () => {
  for (const value of ["file:///etc/passwd", "http://127.0.0.1/", "http://[::1]/", "https://user:pass@example.com/", "https://example.com:8443/"]) {
    assert.throws(() => relayTarget(value), { status: 400 });
  }
  assert.equal(relayTarget("https://example.com/path").pathname, "/path");
});

test("relay attaches the account jar only upstream and exposes only script-readable cookies", async t => {
  const values = ["sid=secret; HttpOnly; Secure", "theme=dark; Secure"];
  let recorded;
  const siteCookies = {
    header: () => "sid=old",
    visible: () => "theme=dark",
    record: (...args) => { recorded = args; },
  };
  t.mock.method(https, "request", (_url, opts, callback) => {
    assert.deepEqual(opts.headers, { accept: "text/html", "accept-encoding": "identity", cookie: "sid=old" });
    const request = new PassThrough();
    request.setTimeout = () => {};
    request.on("finish", () => {
      const upstream = Readable.from(["redirect"]);
      upstream.statusCode = 302;
      upstream.headers = { location: "/next", "set-cookie": values };
      callback(upstream);
    });
    return request;
  });
  const response = await createSiteRelay(siteCookies).request("account", "https://example.com/path", {
    method: "GET", sameSiteContext: "strict",
    headers: { accept: "text/html", cookie: "caller=secret", connection: "X-Other", "X-Other": "skip" },
  });
  assert.equal(response.status, 302);
  assert.deepEqual(response.headers, { location: "/next", "cache-control": "no-store" });
  assert.equal(response.visibleCookies, "theme=dark");
  assert.equal(recorded[0], "account");
  assert.deepEqual(recorded[2], values);
  assert.equal(recorded[3], "strict");
});
