"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const { createSiteCookies } = require("./site-cookies");
const { createSiteRelay } = require("./site-relay");
const scrypt = promisify(crypto.scrypt);
const KEYS = new Set(["browserTabs", "browserBookmarks", "browserBookmarkFolders", "browserProfiles", "privaproxy.searchEngine", "privaproxy.searchHistory", "statusInterval", "ytHistory", "ytRecommendations", "ytChannelInfo", "ytHomeAlgo", "ytSubs", "ytSavedLists", "ytQuality", "ytCaptionLang", "ytCaptionStyle", "ytSponsor", "ytResume", "ytTheater", "ytHlsChoice", "ytVolume", "ytMuted", "ytSpeed"]);
const PROFILE_KEYS = new Set([...KEYS].filter(key => key !== "browserProfiles"));
const validProfileKey = key => KEYS.has(key) || (() => { const match = /^profile:([a-zA-Z0-9-]{1,64}):([a-zA-Z0-9_.-]{1,80})$/.exec(key); return !!match && PROFILE_KEYS.has(match[2]); })();
const MAX_PROFILE_BYTES = 1024 * 1024;
const hashToken = token => crypto.createHash("sha256").update(token).digest("hex");
class AccountError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function createAccounts({ directory = process.env.PRIVAPROXY_DATA_DIR || path.join(__dirname, "../data/accounts"), publicSignup = process.env.PRIVAPROXY_PUBLIC_SIGNUP === "1" } = {}) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const filename = path.join(directory, "accounts.json");
  let state = fs.existsSync(filename) ? JSON.parse(fs.readFileSync(filename, "utf8")) : { version: 1, users: [], invites: [] };
  if (state.version !== 1 || !Array.isArray(state.users) || !Array.isArray(state.invites)) throw new Error("Invalid accounts database.");
  // Atomic replacement keeps a failed write from destroying the previous file.
  function write(file, value) {
    const temp = `${file}.${crypto.randomBytes(8).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
      fs.renameSync(temp, file);
    } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
  }
  function commit(next) { write(filename, next); state = next; }
  const userById = id => state.users.find(u => u.id === id);
  const publicUser = user => ({ id: user.id, username: user.username, admin: user.admin === true });
  const username = input => typeof input === "string" && /^[a-zA-Z0-9_]{3,32}$/.test(input) ? input.toLowerCase() : null;
  function passwordValid(input) { return typeof input === "string" && input.length >= 12 && input.length <= 256; }
  let hashing = 0;
  async function derive(password, salt) {
    if (hashing >= 4) throw new AccountError(503, "Sign-in is busy. Try again shortly.");
    hashing++;
    try { return (await scrypt(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 })).toString("hex"); }
    finally { hashing--; }
  }
  async function makeHash(password) {
    if (!passwordValid(password)) throw new AccountError(400, "Use a password between 12 and 256 characters.");
    const salt = crypto.randomBytes(16).toString("hex");
    return { salt, hash: await derive(password, salt) };
  }
  async function verify(user, password) {
    if (typeof password !== "string" || password.length > 256) return false;
    // Unknown users still pay the same hashing cost to avoid username timing leaks.
    const hash = await derive(password, user?.salt || "0".repeat(32));
    return !!user && crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(user.hash, "hex"));
  }
  async function login(name, password) {
    const user = state.users.find(u => u.username === username(name));
    return await verify(user, password) && userById(user.id)?.hash === user.hash ? publicUser(user) : null;
  }
  function invite({ admin = false } = {}) {
    const now = Date.now();
    const invites = state.invites.filter(i => i.expiry > now);
    if (invites.length >= 100) throw new AccountError(429, "Too many pending invitations.");
    if (admin && state.users.some(u => u.admin) || admin && invites.some(i => i.admin)) throw new AccountError(409, "An administrator or setup invitation already exists.");
    const token = crypto.randomBytes(32).toString("hex");
    const expiry = now + 24 * 60 * 60_000;
    commit({ ...state, invites: [...invites, { hash: hashToken(token), expiry, admin }] });
    return { token, expiry };
  }
  function invitation(token) {
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return null;
    return state.invites.find(i => i.hash === hashToken(token) && i.expiry > Date.now());
  }
  async function register(name, password, token) {
    const normalized = username(name);
    if (!normalized) throw new AccountError(400, "Usernames must have 3–32 letters, numbers, or underscores.");
    if (!invitation(token) && !publicSignup) throw new AccountError(403, "A valid invitation is required.");
    const credentials = await makeHash(password);
    // Recheck after hashing: concurrent registrations cannot reuse an invite or username.
    const claim = invitation(token);
    if (!claim && !publicSignup) throw new AccountError(403, "This invitation has expired or was already used.");
    if (state.users.some(u => u.username === normalized)) throw new AccountError(409, "That username is unavailable.");
    if (state.users.length >= 500) throw new AccountError(503, "Account capacity reached. Contact the administrator.");
    const user = { id: crypto.randomUUID(), username: normalized, ...credentials, admin: claim?.admin === true, createdAt: Date.now() };
    commit({ ...state, users: [...state.users, user], invites: state.invites.filter(i => i !== claim && i.expiry > Date.now()) });
    return publicUser(user);
  }
  async function changePassword(id, current, next) {
    const user = userById(id);
    if (!await verify(user, current)) throw new AccountError(401, "Current password is incorrect.");
    const credentials = await makeHash(next);
    if (userById(id)?.hash !== user.hash) throw new AccountError(409, "Password changed elsewhere. Sign in again.");
    commit({ ...state, users: state.users.map(u => u.id === id ? { ...u, ...credentials } : u) });
  }
  function profileFile(id, channel = "stable") {
    if (!userById(id)) throw new AccountError(401, "Account no longer exists.");
    if (!new Set(["stable", "next"]).has(channel)) throw new AccountError(400, "Invalid data channel.");
    // Only database-generated IDs are used as filenames, never request parameters.
    return path.join(directory, channel === "stable" ? `${id}.json` : `${id}.next.json`);
  }
  function profile(id, channel = "stable") {
    const file = profileFile(id, channel);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  }
  function readTabs(value) {
    try {
      const { tabs } = JSON.parse(value);
      if (!Array.isArray(tabs) || tabs.length > 20) throw new Error();
      return new Map(tabs.map((tab, index) => {
        const syncId = tab.syncId ?? "legacy-" + index;
        if (typeof syncId !== "string" || !/^[a-zA-Z0-9-]{1,64}$/.test(syncId)) throw new Error();
        return [syncId, { ...tab, syncId }];
      }));
    } catch { throw new AccountError(400, "Invalid synced tabs."); }
  }

  function mergeTabs(current, base, desired) {
    const tabs = current ? readTabs(current) : new Map();
    const before = readTabs(base);
    const after = readTabs(desired);
    for (const id of before.keys()) {
      if (!after.has(id)) tabs.delete(id);
    }
    for (const [id, tab] of after) {
      const previous = before.get(id);
      if (previous && (!tabs.has(id) || JSON.stringify(tab) === JSON.stringify(previous))) continue;
      tabs.set(id, tab);
    }
    const existingOrder = [...before.keys()].filter(id => after.has(id));
    const desiredOrder = [...after.keys()].filter(id => before.has(id));
    if (existingOrder.some((id, index) => id !== desiredOrder[index])) {
      const ordered = desiredOrder.filter(id => tabs.has(id)).map(id => tabs.get(id));
      for (const id of tabs.keys()) {
        if (before.has(id) && after.has(id)) tabs.set(id, ordered.shift());
      }
    }
    return JSON.stringify({ tabs: [...tabs.values()].slice(-20) });
  }

  function patchProfile(id, changes, tabBase, channel = "stable") {
    if (!changes || typeof changes !== "object" || Array.isArray(changes) || Object.keys(changes).length > 1000) throw new AccountError(400, "Invalid profile changes.");
    const next = profile(id, channel);
    for (const [key, value] of Object.entries(changes)) {
      if (!validProfileKey(key) || value !== null && typeof value !== "string") throw new AccountError(400, "Invalid profile setting.");
      if ((key === "browserTabs" || /:browserTabs$/.test(key)) && tabBase !== undefined) next[key] = mergeTabs(next[key], tabBase, value);
      else if (value === null) delete next[key];
      else next[key] = value;
    }
    if (Buffer.byteLength(JSON.stringify(next)) > MAX_PROFILE_BYTES) throw new AccountError(413, "Your saved profile exceeds the 1 MB limit. Remove some saved data and try again.");
    write(profileFile(id, channel), next);
    return next;
  }
  function siteFile(id, channel = "stable") {
    if (!userById(id)) throw new AccountError(401, "Sign in first.");
    if (!new Set(["stable", "next"]).has(channel)) throw new AccountError(400, "Invalid data channel.");
    return path.join(directory, id + (channel === "stable" ? "" : ".next") + ".sites.json");
  }

  function readSites(id, channel = "stable") {
    const file = siteFile(id, channel);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { revision: 0, origins: {} };
  }

  function siteOrigin(value) {
    try {
      const url = new URL(value);
      if (!["https:", "http:"].includes(url.protocol) || value !== url.origin || value.length > 512) throw new Error();
      return url.origin;
    } catch { throw new AccountError(400, "Invalid site origin."); }
  }

  function siteSnapshot(site, revision) {
    return {
      revision,
      entries: Object.fromEntries(Object.entries(site?.entries || {})
        .filter(([, entry]) => entry.value !== null)
        .map(([key, entry]) => [key, entry.value])),
    };
  }

  function readSite(id, origin, channel = "stable") {
    const state = readSites(id, channel);
    return siteSnapshot(state.origins[siteOrigin(origin)], state.revision);
  }

  function updateSite(id, origin, { base, changes, clear = false } = {}, channel = "stable") {
    origin = siteOrigin(origin);
    const state = readSites(id, channel);
    if (!Number.isSafeInteger(base) || base < 0 || base > state.revision ||
        typeof clear !== "boolean" || !changes || typeof changes !== "object" || Array.isArray(changes)) {
      throw new AccountError(400, "Invalid site data changes.");
    }
    const operations = Object.entries(changes);
    if (operations.length > 256 || operations.some(([key, value]) =>
        key.length > 4096 || value !== null && (typeof value !== "string" || value.length > 262144))) {
      throw new AccountError(400, "Invalid site storage entry.");
    }
    const site = state.origins[origin] || { clearedAt: 0, entries: {} };
    const entries = new Map(Object.entries(site.entries));
    const revision = state.revision + 1;
    let conflict = false;
    let changed = false;
    if (clear) {
      if (site.clearedAt > base || [...entries.values()].some(entry => entry.revision > base)) {
        return { ...siteSnapshot(site, state.revision), conflict: true };
      }
      entries.clear();
      site.clearedAt = revision;
      changed = true;
    }
    for (const [key, value] of operations) {
      if (!clear && Math.max(site.clearedAt, entries.get(key)?.revision || 0) > base) {
        conflict = true;
        continue;
      }
      entries.set(key, { value, revision });
      changed = true;
    }
    if (!changed) return { ...siteSnapshot(site, state.revision), conflict };
    site.entries = Object.fromEntries(entries);
    state.origins[origin] = site;
    state.revision = revision;
    if (Buffer.byteLength(JSON.stringify(site)) > 512 * 1024 ||
        Buffer.byteLength(JSON.stringify(state)) > 8 * 1024 * 1024) {
      throw new AccountError(413, "Synced site storage quota exceeded.");
    }
    write(siteFile(id, channel), state);
    return { ...siteSnapshot(site, revision), conflict };
  }
  const siteCookies = createSiteCookies({ directory, write, userById });
  async function listSiteData(id, channel = "stable") {
    const state = readSites(id, channel);
    const sites = new Map();
    const add = origin => {
      if (!sites.has(origin)) sites.set(origin, { origin, storageEntries: 0, cookies: 0, bytes: 0 });
      return sites.get(origin);
    };
    for (const [origin, site] of Object.entries(state.origins)) {
      const entry = add(siteOrigin(origin));
      for (const [key, value] of Object.entries(site.entries || {})) {
        if (value.value === null) continue;
        entry.storageEntries++;
        entry.bytes += Buffer.byteLength(key) + Buffer.byteLength(value.value);
      }
    }
    const cookieDomains = await siteCookies.listDomains(id, channel);
    for (const { domain, hostOnly, count } of cookieDomains) {
      const origin = (domain === "localhost" || /^\d+(?:\.\d+){3}$/.test(domain) ? "http://" : "https://") + domain;
      add(origin).cookies += count;
      const host = new URL(origin).hostname;
      for (const entry of sites.values()) {
        if (entry.origin === origin) continue;
        const siteHost = new URL(entry.origin).hostname;
        if (siteHost !== host && (hostOnly || !siteHost.endsWith("." + host))) continue;
        entry.cookies += count;
      }
    }
    return [...sites.values()]
      .filter(site => site.storageEntries || site.cookies)
      .sort((a, b) => a.origin.localeCompare(b.origin));
  }
  async function clearSiteData(id, value, channel = "stable") {
    const origin = siteOrigin(value);
    const state = readSites(id, channel);
    const storage = updateSite(id, origin, { base: state.revision, changes: {}, clear: true }, channel);
    const cookies = await siteCookies.clearForHost(id, new URL(origin).hostname, channel);
    return { origin, revision: storage.revision, cookiesRemoved: cookies };
  }
  function clearAllSiteData(id, channel = "stable") {
    let state = readSites(id, channel);
    const origins = Object.keys(state.origins);
    for (const origin of origins) {
      state = readSites(id, channel);
      updateSite(id, origin, { base: state.revision, changes: {}, clear: true }, channel);
    }
    return { originsCleared: origins.length, cookiesRemoved: siteCookies.clearAll(id, channel) };
  }
  const relayByChannel = new Map();
  function siteRelayFor(channel = "stable") {
    if (!relayByChannel.has(channel)) {
      const cookies = Object.fromEntries(["header", "visible", "record"].map(method => [method, (...args) => siteCookies[method](args[0], ...args.slice(1), channel)]));
      relayByChannel.set(channel, createSiteRelay(cookies));
    }
    return relayByChannel.get(channel);
  }
  function channelCopyStateFile(id) { if (!userById(id)) throw new AccountError(401, "Sign in first."); return path.join(directory, id + ".next-copy.json"); }
  function channelCopyState(id) {
    const file = channelCopyStateFile(id);
    if (!fs.existsSync(file)) {
      const hasData = [profileFile(id, "next"), siteFile(id, "next")].some(candidate => fs.existsSync(candidate)) ||
        fs.existsSync(path.join(directory, id + ".next.cookies.json"));
      return { state: hasData ? "existing" : "pending" };
    }
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    return ["copying", "copied", "fresh", "kept"].includes(saved.state) ? saved : { state: "pending" };
  }
  function decideNextData(id, choice) {
    if (!["copy", "fresh", "keep"].includes(choice)) throw new AccountError(400, "Choose whether to copy stable data or start fresh.");
    const current = channelCopyState(id);
    if (["copied", "fresh", "kept"].includes(current.state)) return { state: current.state, alreadyDecided: true };
    if (current.state === "existing" && choice === "copy") throw new AccountError(409, "Next already has data. It was left untouched.");
    if (choice === "keep") {
      if (current.state !== "existing") throw new AccountError(400, "There is no existing Next data to keep.");
    } else if (choice === "copy") {
      write(channelCopyStateFile(id), { state: "copying", startedAt: Date.now() });
      const profile = profileFile(id, "stable"), nextProfile = profileFile(id, "next");
      const stableSites = siteFile(id, "stable"), nextSites = siteFile(id, "next");
      if (fs.existsSync(profile)) write(nextProfile, JSON.parse(fs.readFileSync(profile, "utf8")));
      if (fs.existsSync(stableSites)) write(nextSites, JSON.parse(fs.readFileSync(stableSites, "utf8")));
      siteCookies.copy(id, "stable", "next");
    } else {
      for (const candidate of [profileFile(id, "next"), siteFile(id, "next")]) if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
      siteCookies.remove(id, "next");
    }
    const state = choice === "copy" ? "copied" : choice === "keep" ? "kept" : "fresh";
    write(channelCopyStateFile(id), { state, decidedAt: Date.now() });
    return { state, alreadyDecided: false };
  }
  return { login, register, invite, invitation, changePassword, profile, patchProfile, readSite, updateSite, listSiteData, clearSiteData, clearAllSiteData, channelCopyState, decideNextData, siteCookies, siteRelayFor, publicSignup, publicUser, userById, directory };
}
module.exports = { createAccounts, AccountError, KEYS };
