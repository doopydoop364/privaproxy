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
  const pending = new Map();
  let tabBase;
  let timer = null, running = null, stopped = false;
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(`privaproxy-profile-${boot.user.id}`) : null;
  function status(message) { const node = document.getElementById("accountSync"); if (node) node.textContent = message; }
  function expired() {
    stopped = true; pending.clear(); clearTimeout(timer);
    status("Your account session changed. Sign in again.");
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
    if (!pending.size) { status("Saved to your account"); return true; }
    const batch = new Map(pending);
    const batchTabBase = tabBase;
    tabBase = undefined;
    pending.clear();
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
        channel?.postMessage({ changes: { ...Object.fromEntries(batch), ...(data?.browserTabs ? { browserTabs: data.browserTabs } : {}) } });
        status(pending.size ? "Saving…" : "Saved to your account");
        return true;
      } catch (e) {
        if (batchTabBase !== undefined) tabBase = batchTabBase;
        for (const [key, value] of batch) if (!pending.has(key)) pending.set(key, value);
        status(e.message || "Could not save your account. Retrying…");
        schedule(5000);
        return false;
      }
    })();
    const ok = await running;
    running = null;
    if (ok && pending.size) return flush();
    return ok;
  }
  function changed(key, value) {
    if (stopped) throw new Error("Sign in again to save settings.");
    if (value === null) values.delete(key); else values.set(key, value);
    pending.set(key, value); status("Unsaved changes"); schedule();
  }
  function notifyStorage(key, oldValue, newValue) {
    const event = new Event("storage");
    Object.assign(event, { key, oldValue, newValue });
    window.dispatchEvent(event);
  }
  const storage = window.PrivaStorage = {
    getItem: key => values.has(String(key)) ? values.get(String(key)) : null,
    setItem: (key, value) => changed(String(key), String(value)),
    removeItem: key => changed(String(key), null),
    clear: () => { for (const key of values.keys()) changed(key, null); },
    key: index => [...values.keys()][index] ?? null,
    get length() { return values.size; },
  };
  window.PrivaAccount = { user: boot.user, flush, saveTabs(value, base) {
    tabBase ??= base ?? '{"tabs":[]}';
    changed("browserTabs", value);
  } };
  function merge(changes) {
    for (const [key, value] of Object.entries(changes)) {
      if (pending.has(key) || running || storage.getItem(key) === value) continue;
      const oldValue = storage.getItem(key);
      if (value === null) values.delete(key); else values.set(key, value);
      notifyStorage(key, oldValue, value);
    }
  }
  if (channel) channel.onmessage = event => { if (event.data?.changes) merge(event.data.changes); };
  async function refresh() {
    if (stopped || running || pending.size || document.hidden) return;
    try {
      const res = await request(window.PrivaPath("/api/account/profile"));
      if (res.status === 401) return expired();
      if (!res.ok) return;
      const body = await res.json();
      if (body.user.id !== boot.user.id) return expired();
      merge({ ...Object.fromEntries([...values.keys()].map(k => [k, null])), ...body.data });
    } catch { /* keep this account's current data during a temporary outage */ }
  }
  window.addEventListener("focus", refresh);
  setInterval(refresh, 30000);
  window.addEventListener("beforeunload", event => {
    if (stopped || !pending.size && !running) return;
    flush(); event.preventDefault(); event.returnValue = "";
  });
  window.addEventListener("DOMContentLoaded", () => {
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
