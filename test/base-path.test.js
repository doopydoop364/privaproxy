"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), vm = require("node:vm");
const { execFileSync } = require("node:child_process");
const { normalizeBasePath } = require("../server/paths");

test("mount paths are validated before they can reach HTML or routing", () => {
  assert.equal(normalizeBasePath("/privaproxy/"), "/privaproxy");
  assert.equal(normalizeBasePath("/"), "");
  for (const path of ["//other.example", "/../private", '/foo"bar', "/foo?bar", "relative"]) assert.throws(() => normalizeBasePath(path));
});

test("browser paths and safe media URLs stay within the app mount", () => {
  const window = {}, sandbox = { window, document: { querySelector: () => ({ content: "/privaproxy" }) }, self: window, URL, Set, Map, Number, Math, Date, String, Object, Array, RegExp };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(require.resolve("../public/js/base-path.js"), "utf8"), sandbox);
  assert.equal(window.PrivaPath("/"), "/privaproxy");
  assert.equal(window.PrivaPath("/api/proxies"), "/privaproxy/api/proxies");
  assert.equal(window.PrivaPath("/privaproxy/api/proxies"), "/privaproxy/api/proxies");
  assert.equal(window.PrivaPath("https://other.example/"), "https://other.example/");
  vm.runInContext(fs.readFileSync(require.resolve("../public/js/ytpure.js"), "utf8"), sandbox);
  const pure = window.YtPure;
  assert.equal(pure.thumbnailPath("aaaaaaaaaaa"), "/privaproxy/api/youtube/thumbnail/aaaaaaaaaaa/mqdefault.jpg");
  assert.equal(pure.safeImageUrl("/api/youtube/thumbnail/aaaaaaaaaaa/mqdefault.jpg"), "/privaproxy/api/youtube/thumbnail/aaaaaaaaaaa/mqdefault.jpg");
  assert.equal(pure.safeImageUrl("/privaproxy/api/youtube/thumbnail/aaaaaaaaaaa/mqdefault.jpg"), "/privaproxy/api/youtube/thumbnail/aaaaaaaaaaa/mqdefault.jpg");
  assert.equal(pure.safeImageUrl("https://evil.example/image.jpg"), "");
});

test("server redirects, HTML links, invites, cookies and internal bare URLs use the configured mount", () => {
  const script = `
    const assert = require('node:assert/strict');
    const {appPath,htmlPaths,splitHtml,requestContext} = require('./server/paths');
    const {createAuth} = require('./server/auth');
    assert.equal(appPath('/login'), '/privaproxy/login');
    assert.equal(require('./server/youtube/hls').SEG_PREFIX, '/privaproxy/api/youtube/hls/seg/');
    const html=htmlPaths('<html><head></head><body><a href="/account">Account</a><script src="/js/app.js"></script><form action="/logout"></form></body></html>');
    assert.ok(html.includes('href="/privaproxy/account"'));
    assert.ok(html.includes('src="/privaproxy/js/app.js"'));
    assert.ok(html.includes('action="/privaproxy/logout"'));
    assert.ok(html.includes('name="privaproxy-base" content="/privaproxy"'));
    const nextRequest={originalUrl:'/privaproxy-next/?view=privacy',url:'/?view=privacy'};
    requestContext(nextRequest,{},()=>{
      assert.equal(nextRequest.privaChannel,'next');
      assert.equal(appPath('/login'),'/privaproxy-next/login');
      const nextHtml=splitHtml(htmlPaths('<html><head></head><body><script src="/api/account/bootstrap.js"></script></body></html>'),{api:new URL('https://api.example'),browse:new URL('https://browse.example')});
      assert.ok(nextHtml.includes('name="privaproxy-base" content="/privaproxy-next"'));
      assert.ok(nextHtml.includes('https://api.example/privaproxy-next/account/bootstrap.js'));
    });
    const auth=createAuth('password'); auth.setBareEndpoints(['/bare/']);
    assert.ok(auth.internalBareEndpoint('/bare/').startsWith('/privaproxy/bare/_auth/'));
    const plain=createAuth(''); plain.setBareEndpoints(['/bare/']);
    assert.equal(plain.internalBareEndpoint('/bare/'),'/privaproxy/bare/');
    assert.equal(plain.bareEndpoint({},'/bare/'),'/privaproxy/bare/');
  `;
  execFileSync(process.execPath, ["-e", script], { cwd: require("node:path").resolve(__dirname, ".."), env: { ...process.env, PRIVAPROXY_BASE_PATH: "/privaproxy" } });
});
