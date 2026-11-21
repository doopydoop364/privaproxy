"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

test("split browser keeps a live BareMux bridge and can restore it without rotating worker grants", () => {
  const app = fs.readFileSync(require.resolve("../public/js/app.js"), "utf8");
  const setup = fs.readFileSync(require.resolve("../public/scramjet/relay-setup.js"), "utf8");
  assert.match(app, /registerWorkers\s*=\s*sessionStorage\.getItem\(workerSessionKey\)\s*!==\s*boot\.browserSession/);
  assert.match(app, /else\s+setup\.set\("bridge",\s*"1"\)/);
  assert.match(app, /if\s*\(error\)\s*\{\s*frame\.remove\(\)/);
  assert.match(app, /Keep this same-origin bridge alive/);
  assert.ok(setup.indexOf("await controller.init()") < setup.indexOf("if (bridgeOnly)"));
  assert.match(setup, /if\s*\(bridgeOnly\)[\s\S]*?ready:\s*true/);
  assert.match(setup, /new BareMuxConnection\(new URL\("\.\.\/baremux\/worker\.js", location\.href\)\.pathname\)/);
  assert.match(setup, /bareMux\.setTransport\(new URL\("\.\/psl-transport\.js", location\.href\)\.href, \[\]\)/);
  const transport = fs.readFileSync(require.resolve("../public/scramjet/psl-transport.js"), "utf8");
  assert.match(transport, /publicsuffix\.org/);
  assert.match(transport, /public_suffix_list\.dat/);
  assert.match(transport, /only serves public suffix data/);
});
