"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Cookie, CookieJar } = require("tough-cookie");

const MAX_COOKIE_BYTES = 4096;
const MAX_JAR_BYTES = 512 * 1024;

function createSiteCookies({ directory, write, userById }) {
  const keyFile = path.join(directory, ".site-cookies.key");

  function loadKey(create) {
    if (create) {
      try {
        fs.writeFileSync(keyFile, crypto.randomBytes(32), { mode: 0o600, flag: "wx" });
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
    const key = fs.readFileSync(keyFile);
    if (key.length !== 32) throw new Error("Invalid site cookie encryption key.");
    return key;
  }

  function cookieFile(id, channel = "stable") {
    if (!userById(id)) throw Object.assign(new Error("Sign in first."), { status: 401 });
    if (!new Set(["stable", "next"]).has(channel)) throw Object.assign(new Error("Invalid data channel."), { status: 400 });
    return path.join(directory, id + (channel === "stable" ? "" : ".next") + ".cookies.json");
  }

  function aad(id, channel) { return Buffer.from(channel === "stable" ? id : `${id}:${channel}`); }
  function load(file, id, channel = "stable") {
    if (!fs.existsSync(file)) return new CookieJar(undefined, { allowSecureOnLocal: false });
    const { nonce, tag, data } = JSON.parse(fs.readFileSync(file, "utf8"));
    const decipher = crypto.createDecipheriv("aes-256-gcm", loadKey(false), Buffer.from(nonce, "base64"));
    decipher.setAAD(aad(id, channel));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    const plaintext = Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]);
    return CookieJar.deserializeSync(plaintext.toString("utf8"));
  }

  function save(file, id, jar, channel = "stable") {
    const payload = JSON.stringify(jar.serializeSync());
    if (Buffer.byteLength(payload) > MAX_JAR_BYTES) {
      throw Object.assign(new Error("Synced cookie storage quota exceeded."), { status: 413 });
    }
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", loadKey(true), nonce);
    cipher.setAAD(aad(id, channel));
    const data = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]);
    write(file, {
      nonce: nonce.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      data: data.toString("base64"),
    });
  }

  function cookieUrl(target) {
    const url = new URL(target);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw Object.assign(new Error("Invalid cookie URL."), { status: 400 });
    }
    return url;
  }

  function context(value) {
    if (!["strict", "lax", "none"].includes(value)) throw new Error("Cookie request context is required.");
    return value;
  }

  function header(id, target, sameSiteContext, channel = "stable") {
    const file = cookieFile(id, channel);
    return load(file, id, channel).getCookieStringSync(cookieUrl(target), { sameSiteContext: context(sameSiteContext) });
  }

  function visible(id, target, channel = "stable") {
    const file = cookieFile(id, channel);
    return load(file, id, channel).getCookieStringSync(cookieUrl(target), { http: false });
  }

  function record(id, target, values, sameSiteContext, { http = true } = {}, channel = "stable") {
    const file = cookieFile(id, channel);
    const url = cookieUrl(target);
    const options = { http, sameSiteContext: context(sameSiteContext), ignoreError: true };
    const jar = load(file, id, channel);
    let changed = false;
    for (const value of values.slice(0, 128)) {
      if (typeof value !== "string" || Buffer.byteLength(value) > MAX_COOKIE_BYTES) continue;
      const cookie = Cookie.parse(value);
      if (!cookie || cookie.sameSite === "none" && !cookie.secure || cookie.secure && url.protocol !== "https:") continue;
      // Browsers default omitted SameSite to Lax when sending cookies.
      cookie.sameSite ||= "lax";
      if (jar.setCookieSync(cookie, url, options)) changed = true;
    }
    if (changed) save(file, id, jar, channel);
  }

  function allCookies(jar) {
    return new Promise((resolve, reject) => jar.store.getAllCookies((error, cookies) => error ? reject(error) : resolve(cookies)));
  }

  function cookieDomain(value) {
    return String(value || "").replace(/^\./, "").toLowerCase();
  }

  function appliesToHost(cookie, host) {
    const domain = cookieDomain(cookie.domain);
    return host === domain || cookie.hostOnly !== true && host.endsWith("." + domain);
  }

  async function listDomains(id, channel = "stable") {
    const file = cookieFile(id, channel);
    const cookies = await allCookies(load(file, id, channel));
    const counts = new Map();
    for (const cookie of cookies) {
      const domain = cookieDomain(cookie.domain);
      if (!domain) continue;
      const key = domain + "\0" + String(cookie.hostOnly === true);
      const count = counts.get(key) || { domain, hostOnly: cookie.hostOnly === true, count: 0 };
      count.count++;
      counts.set(key, count);
    }
    return [...counts.values()];
  }

  async function clearForHost(id, hostname, channel = "stable") {
    const file = cookieFile(id, channel);
    const host = String(hostname || "").toLowerCase();
    const jar = load(file, id, channel);
    const cookies = await allCookies(jar);
    let removed = 0;
    for (const cookie of cookies) {
      if (!appliesToHost(cookie, host)) continue;
      await new Promise((resolve, reject) => jar.store.removeCookie(cookie.domain, cookie.path, cookie.key, error => error ? reject(error) : resolve()));
      removed++;
    }
    if (removed) save(file, id, jar, channel);
    return removed;
  }

  function clearAll(id, channel = "stable") {
    const file = cookieFile(id, channel);
    const jar = load(file, id, channel);
    const count = jar.serializeSync().cookies.length;
    if (count) {
      jar.removeAllCookiesSync();
      save(file, id, jar, channel);
    }
    return count;
  }

  function copy(id, from, to) {
    const source = cookieFile(id, from), destination = cookieFile(id, to);
    if (!fs.existsSync(source)) return;
    save(destination, id, load(source, id, from), to);
  }

  function remove(id, channel = "stable") {
    const file = cookieFile(id, channel);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }

  return { header, visible, record, listDomains, clearForHost, clearAll, copy, remove };
}

module.exports = { createSiteCookies };
