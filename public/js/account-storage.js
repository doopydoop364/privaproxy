"use strict";
(() => {
  const boot = window.PrivaAccountBootstrap;
  // A failed account bootstrap must never fall back to another person's local data.
  if (!boot) {
    window.PrivaStorage = { getItem: () => null, setItem() { throw new Error("Account failed to load. Reload the page."); }, removeItem() {} };
    window.addEventListener("DOMContentLoaded", () => { document.getElementById("accountSync").textContent = "Account failed to load. Reload the page."; });
    return;
  }
  if (!boot.enabled) { window.PrivaStorage = localStorage; return; }
  const values = new Map(Object.entries(boot.data));
  const PROFILED_KEYS = new Set(["browserTabs", "browserBookmarks", "browserBookmarkFolders", "ytHistory", "ytRecommendations", "ytChannelInfo", "ytHomeAlgo", "ytSubs", "ytSavedLists", "ytQuality", "ytCaptionLang", "ytCaptionStyle", "ytSponsor", "ytResume", "ytTheater", "ytHlsChoice", "ytVolume", "ytMuted", "ytSpeed"]);
  const PROFILE_SELECTION_KEY = "privaproxy.activeProfile." + (boot.channel === "next" ? "next" : "stable");
  let activeProfile = "default";
  try { const selected = localStorage.getItem(PROFILE_SELECTION_KEY); if (/^[a-zA-Z0-9-]{1,64}$/.test(selected || "")) activeProfile = selected; } catch {}
  const actualKey = key => PROFILED_KEYS.has(key) && activeProfile !== "default" ? `profile:${activeProfile}:${key}` : key;
  const logicalKey = key => {
    const match = /^profile:([a-zA-Z0-9-]{1,64}):(.+)$/.exec(key);
    return match && match[1] === activeProfile && PROFILED_KEYS.has(match[2]) ? match[2] : key;
  };
  const pending = new Map();
  let tabBase;
  let timer = null, running = null, stopped = false;
  let uploading = 0, refreshing = false, lastSyncAt = Date.now(), lastAttemptAt = null, lastError = null;
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(`privaproxy-profile-${boot.user.id}-${boot.channel || "stable"}`) : null;
  function status(message) { const node = document.getElementById("accountSync"); if (node) node.textContent = message; }
  function syncSnapshot() {
    return {
      state: stopped ? "expired" : running || refreshing ? "syncing" : lastError ? "error" : pending.size || uploading ? "pending" : "saved",
      pendingChanges: pending.size + uploading,
      lastSyncAt,
      lastAttemptAt,
      error: lastError,
    };
  }
  function publishSync() {
    const event = new Event("privaproxy-sync-state");
    Object.assign(event, { detail: syncSnapshot() });
    window.dispatchEvent(event);
  }
  function expired() {
    stopped = true; pending.clear(); clearTimeout(timer);
    status("Your account session changed. Sign in again.");
    publishSync();
    location.replace(window.PrivaPath("/login"));
  }
  async function request(url, options = {}) {
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15000);
    try { return await fetch(url, { ...options, cache: "no-store", signal: controller.signal }); }
    finally { clearTimeout(timeout); }
  }
  function schedule(delay = 600) {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(() => { timer = null; flush(); }, delay);
  }
  async function flush() {
    clearTimeout(timer); timer = null;
    if (running) { const ok = await running; return ok && pending.size ? flush() : ok; }
    if (stopped) return false;
    if (!pending.size) { status("Saved to your account"); publishSync(); return true; }
    const batch = new Map(pending);
    const batchTabBase = tabBase;
    tabBase = undefined;
    pending.clear();
    uploading = batch.size;
    lastAttemptAt = Date.now();
    status("Saving…");
    running = (async () => {
      try {
        const res = await request(window.PrivaPath("/api/account/profile"), { method: "PATCH", headers: { "Content-Type": "application/json", "X-CSRF-Token": boot.csrf, "X-Account-Id": boot.user.id }, body: JSON.stringify({ changes: Object.fromEntries(batch), tabBase: batchTabBase }) });
        if ([401, 403, 409].includes(res.status)) { expired(); return false; }
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.message || "Could not save your account. Retrying…");
        }
        const data = batchTabBase === undefined ? null : await res.json();
        if (data?.browserTabs && !pending.has("browserTabs")) {
          const oldValue = values.get("browserTabs");
          values.set("browserTabs", data.browserTabs);
          if (oldValue !== data.browserTabs) notifyStorage("browserTabs", oldValue ?? null, data.browserTabs);
        }
        lastSyncAt = Date.now();
        lastError = null;
        channel?.postMessage({ changes: { ...Object.fromEntries(batch), ...(data?.browserTabs ? { browserTabs: data.browserTabs } : {}) } });
        status(pending.size ? "Saving…" : "Saved to your account");
        publishSync();
        return true;
      } catch (e) {
        if (batchTabBase !== undefined) tabBase = batchTabBase;
        for (const [key, value] of batch) if (!pending.has(key)) pending.set(key, value);
        lastError = e.message || "Could not save your account. Retrying…";
        status(lastError);
        publishSync();
        schedule(5000);
        return false;
      } finally { uploading = 0; }
    })();
    publishSync();
    const ok = await running;
    running = null;
    publishSync();
    if (ok && pending.size) return flush();
    return ok;
  }
  function changed(key, value) {
    if (stopped) throw new Error("Sign in again to save settings.");
    if (value === null) values.delete(key); else values.set(key, value);
    pending.set(key, value); status("Unsaved changes"); publishSync(); schedule();
  }
  function notifyStorage(key, oldValue, newValue) {
    const event = new Event("storage");
    Object.assign(event, { key, oldValue, newValue });
    window.dispatchEvent(event);
  }
  const storage = window.PrivaStorage = {
    getItem: key => { const name = String(key), stored = actualKey(name); if (values.has(stored)) return values.get(stored); return activeProfile === "default" && PROFILED_KEYS.has(name) ? values.get(name) ?? null : null; },
    setItem: (key, value) => changed(actualKey(String(key)), String(value)),
    removeItem: key => changed(actualKey(String(key)), null),
    clear: () => { for (const key of values.keys()) { const active = logicalKey(key); if (active === key || PROFILED_KEYS.has(active)) changed(key, null); } },
    key: index => [...new Set([...values.keys()].map(logicalKey).filter(key => !key.startsWith("profile:")))][index] ?? null,
    get length() { return new Set([...values.keys()].map(logicalKey).filter(key => !key.startsWith("profile:"))).size; },
  };
  window.PrivaAccount = { user: boot.user, flush, saveTabs(value, base) {
    tabBase ??= base ?? '{"tabs":[]}';
    changed(actualKey("browserTabs"), value);
  } };
  window.PrivaProfiles = {
    active: () => activeProfile,
    list: () => { try { const items = JSON.parse(storage.getItem("browserProfiles") || "[]"); return Array.isArray(items) && items.length ? items : [{ id: "default", name: "Default" }]; } catch { return [{ id: "default", name: "Default" }]; } },
    async create(name) {
      const profiles = this.list();
      if (profiles.length >= 10) throw new Error("You can create up to 10 profiles.");
      const id = crypto.randomUUID(); profiles.push({ id, name }); storage.setItem("browserProfiles", JSON.stringify(profiles));
      await flush(); localStorage.setItem(PROFILE_SELECTION_KEY, id); location.reload();
    },
    async switchTo(id) {
      if (!this.list().some(profile => profile.id === id)) return;
      if (id === activeProfile) return;
      if (!await flush()) throw new Error("Profile changes are still saving. Try again.");
      localStorage.setItem(PROFILE_SELECTION_KEY, id); location.reload();
    },
  };
  window.PrivaAccountSync = {
    getSnapshot: syncSnapshot,
    retry: async () => {
      if (stopped || !await flush()) return false;
      return refresh(true);
    },
  };
  function merge(changes) {
    for (const [key, value] of Object.entries(changes)) {
      if (pending.has(key) || running || values.get(key) === value) continue;
      const exposedKey = logicalKey(key);
      const oldValue = PROFILED_KEYS.has(exposedKey) ? storage.getItem(exposedKey) : values.get(key) ?? null;
      if (value === null) values.delete(key); else values.set(key, value);
      if (exposedKey === key || PROFILED_KEYS.has(exposedKey)) notifyStorage(exposedKey, oldValue, value);
    }
  }
  if (channel) channel.onmessage = event => { if (event.data?.changes) merge(event.data.changes); };
  async function refresh(force = false) {
    if (stopped || running || refreshing || pending.size || !force && document.hidden) return false;
    refreshing = true;
    lastAttemptAt = Date.now();
    publishSync();
    try {
      const res = await request(window.PrivaPath("/api/account/profile"));
      if (res.status === 401) return expired();
      if (!res.ok) throw new Error("Could not download synced account data. Try again.");
      const body = await res.json();
      if (body.user.id !== boot.user.id) return expired();
      merge({ ...Object.fromEntries([...values.keys()].map(k => [k, null])), ...body.data });
      lastSyncAt = Date.now();
      lastError = null;
      status("Saved to your account");
      publishSync();
      return true;
    } catch (error) {
      lastError = error.message || "Could not download synced account data. Try again.";
      publishSync();
      return false;
    } finally {
      refreshing = false;
      publishSync();
    }
  }
  window.addEventListener("focus", () => refresh());
  setInterval(() => refresh(), 30000);
  window.addEventListener("beforeunload", event => {
    if (stopped || !pending.size && !running) return;
    flush(); event.preventDefault(); event.returnValue = "";
  });
  window.addEventListener("DOMContentLoaded", () => {
    const profileControls = document.getElementById("profileControls");
    const profilePicker = document.getElementById("profilePicker");
    if (profileControls && profilePicker && window.PrivaProfiles) {
      profileControls.hidden = false;
      function renderProfiles() {
        const active = window.PrivaProfiles.active();
        profilePicker.replaceChildren();
        for (const profile of window.PrivaProfiles.list()) {
          const option = document.createElement("option"); option.value = profile.id; option.textContent = profile.name; profilePicker.append(option);
        }
        profilePicker.value = active;
      }
      renderProfiles();
      profilePicker.addEventListener("change", async () => {
        profilePicker.disabled = true;
        try { await window.PrivaProfiles.switchTo(profilePicker.value); }
        catch (error) { status(error.message); renderProfiles(); }
        finally { profilePicker.disabled = false; }
      });
      document.getElementById("profileAdd")?.addEventListener("click", async () => {
        const name = prompt("Name this browser profile")?.trim();
        if (!name) return;
        if (name.length > 32 || window.PrivaProfiles.list().some(profile => profile.name.toLowerCase() === name.toLowerCase())) { status("Choose a unique profile name up to 32 characters."); return; }
        try { await window.PrivaProfiles.create(name); }
        catch (error) { status(error.message); }
      });
    }
    const link = document.getElementById("accountLink");
    if (link) {
      document.getElementById("accountControls").hidden = false;
      document.getElementById("accountName").textContent = boot.user.username;
      document.getElementById("accountAvatar").textContent = boot.user.username.slice(0, 1).toUpperCase();
      link.setAttribute("aria-label", `Manage account for ${boot.user.username}`);
    }
    status("Saved to your account");
    for (const form of document.querySelectorAll(`form[action="${window.PrivaBasePath || ""}/logout"]`)) {
      const input = document.createElement("input"); input.type = "hidden"; input.name = "csrf"; input.value = boot.csrf; form.appendChild(input);
      form.addEventListener("submit", async event => { event.preventDefault(); if (await flush()) { stopped = true; form.submit(); } });
    }
  });
})();
