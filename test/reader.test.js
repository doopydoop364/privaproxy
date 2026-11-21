"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const express = require("express");
const { PassThrough } = require("node:stream");
const { extractArticle, createReaderRouter } = require("../server/reader");

test("reader extraction keeps article text and removes active or navigation content", () => {
  const result = extractArticle(`<!doctype html><title>News &amp; Updates</title><body><nav>Menu text</nav><article><h1>A &amp; B</h1><p>Useful <strong>page</strong> text.</p><script>steal()</script><p>Second&nbsp;paragraph.</p></article></body>`);
  assert.equal(result.title, "News & Updates");
  assert.deepEqual(result.blocks, [
    { type: "h1", text: "A & B" },
    { type: "p", text: "Useful page text." },
    { type: "p", text: "Second paragraph." },
  ]);
});

test("reader extraction falls back to body paragraphs and bounds blocks", () => {
  const result = extractArticle(`<body><p>First block</p><p>Second block</p></body>`);
  assert.deepEqual(result.blocks.map(block => block.text), ["First block", "Second block"]);
});

test("Reader control has room for its text label instead of inheriting the icon-button width", () => {
  const css = fs.readFileSync(require.resolve("../public/css/style.css"), "utf8");
  assert.match(css, /#readerModeBtn\s*\{[^}]*width:\s*auto;[^}]*white-space:\s*nowrap;/s);
});

test("reader route authenticates, bounds the target and returns text extracted through the account cookie relay", async t => {
  let allowed = true, relayCalls = 0;
  const auth = {
    authorized: () => allowed,
    session: () => ({ user: { id: "account-1" } }),
  };
  const accounts = {
    siteRelayFor: channel => ({
      async request(id, url, options) {
        relayCalls++;
        assert.equal(id, "account-1");
        assert.equal(channel, "next");
        assert.equal(new URL(url).hostname, "example.com");
        assert.equal(options.sameSiteContext, "lax");
        const body = new PassThrough();
        body.end("<title>Test page</title><article><p>Readable content</p></article>");
        return { status: 200, headers: { "content-type": "text/html" }, body };
      },
    }),
  };
  const app = express();
  app.use((req, _res, next) => { req.privaChannel = "next"; next(); });
  app.use("/api/reader", createReaderRouter({ auth, accounts }));
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/reader?url=`;
  const response = await fetch(base + encodeURIComponent("https://example.com/article"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    title: "Test page", blocks: [{ type: "p", text: "Readable content" }], url: "https://example.com/article",
  });
  allowed = false;
  assert.equal((await fetch(base + encodeURIComponent("https://example.com/article"))).status, 401);
  allowed = true;
  assert.equal((await fetch(base + encodeURIComponent("file:///etc/passwd"))).status, 400);
  assert.equal(relayCalls, 1);
});
