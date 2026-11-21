"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../public/scramjet/request-body.js"), "utf8");
const recover = vm.runInNewContext(source + "\nrecoverScramjetRequestBody");

test("preserves Firefox form uploads when the request has no exposed stream", async () => {
  const payload = new Blob(["name=fixture&action=login"]);
  const request = { method: "POST", blob: async () => payload };
  await recover(request);
  assert.equal(request.body, payload);
  assert.equal(await request.body.text(), "name=fixture&action=login");
});

test("keeps existing streams and does not read GET bodies", async () => {
  const read = () => { throw new Error("Unexpected body read"); };
  const existing = { method: "POST", body: new ReadableStream(), blob: read };
  await recover(existing);
  assert.ok(existing.body instanceof ReadableStream);
  await recover({ method: "GET", blob: read });
});

test("rejects an oversized buffered upload before handing it to Scramjet", async () => {
  const request = { method: "POST", blob: async () => new Blob(["too big"]) };
  await assert.rejects(recover(request, 3), /Uploads larger/);
  assert.equal(request.body, undefined);
});
