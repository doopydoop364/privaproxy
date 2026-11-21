"use strict";

function installRelayStorage(bridge, token, snapshot, cookieHeader, ui) {
  const values = new Map(Object.entries(snapshot.entries));
  let revision = snapshot.revision;
  let pending = new Map();
  let clear = false;
  let running = false;
  let timer;
  function notify(state) {
    parent.postMessage({ privaproxy: "site-sync", state }, ui);
  }

  function schedule(delay = 100) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      flush();
    }, delay);
  }

  async function request(message) {
    const channel = new MessageChannel();
    let deadline;
    try {
      return await new Promise((resolve, reject) => {
        deadline = setTimeout(() => reject(new Error("Site sync timed out.")), 7000);
        channel.port1.onmessage = ({ data }) => {
          if (data?.ok) resolve(data.snapshot);
          else reject(new Error("Site sync unavailable."));
        };
        bridge.controller.postMessage({ privaproxy: "storage", token, ...message }, [channel.port2]);
      });
    } finally {
      clearTimeout(deadline);
      channel.port1.close();
    }
  }

  function apply(entries) {
    const incoming = new Map(Object.entries(entries));
    for (const key of new Set([...values.keys(), ...incoming.keys()])) {
      const oldValue = values.get(key) ?? null;
      const newValue = incoming.get(key) ?? null;
      if (pending.has(key) || oldValue === newValue) continue;
      if (newValue === null) values.delete(key);
      else values.set(key, newValue);
      dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue }));
    }
  }

  async function flush() {
    if (running || !clear && !pending.size || !bridge?.controller) return;
    running = true;
    const changes = pending;
    const cleared = clear;
    pending = new Map();
    clear = false;
    try {
      const result = await request({
        operation: "write", base: revision, changes: Object.fromEntries(changes), clear: cleared,
      });
      revision = result.revision;
      if (!clear) apply(result.entries);
      notify(result.conflict ? "conflict" : "saved");
    } catch {
      if (!clear) {
        clear = cleared;
        pending = new Map([...changes, ...pending]);
      }
      notify("pending");
      schedule(3000);
    } finally {
      running = false;
    }
    if (!timer && (clear || pending.size)) schedule();
  }

  function change(key, value) {
    key = String(key);
    if (value === null) values.delete(key);
    else values.set(key, value);
    pending.set(key, value);
    schedule();
  }

  const methods = {
    getItem: key => values.get(String(key)) ?? null,
    setItem: (key, value) => change(key, String(value)),
    removeItem: key => change(key, null),
    key: index => [...values.keys()][Number(index) >>> 0] ?? null,
    clear() {
      values.clear();
      pending.clear();
      clear = true;
      schedule();
    },
  };
  const storage = new Proxy({}, {
    get(_target, key) {
      if (key === "length") return values.size;
      if (key === Symbol.toStringTag) return "Storage";
      if (Object.hasOwn(methods, key)) return methods[key];
      return values.get(key);
    },
    set(_target, key, value) { change(key, String(value)); return true; },
    deleteProperty(_target, key) { change(key, null); return true; },
    has(_target, key) { return key === "length" || Object.hasOwn(methods, key) || values.has(key); },
    ownKeys() { return [...values.keys()]; },
    getOwnPropertyDescriptor(_target, key) {
      return values.has(key) ? { value: values.get(key), writable: true, enumerable: true, configurable: true } : undefined;
    },
  });
  Object.defineProperty(window, "localStorage", { configurable: true, get: () => storage });
  let cookies = cookieHeader;
  let queuedCookieWrites = Promise.resolve();
  Object.defineProperty(document, "cookie", {
    configurable: true,
    get: () => cookies,
    set(value) {
      value = String(value);
      if (!bridge?.controller || value.length > 4096) return;
      queuedCookieWrites = queuedCookieWrites.then(async () => {
        try { cookies = (await request({ operation: "cookie", value })).cookies; }
        catch { notify("pending"); }
      });
    },
  });
  addEventListener("pagehide", flush);
  addEventListener("focus", async () => {
    if (running || clear || pending.size || !bridge?.controller) return;
    const before = revision;
    try {
      const result = await request({ operation: "read" });
      if (running || clear || pending.size || revision !== before) return;
      revision = result.revision;
      apply(result.entries);
    } catch { /* Temporary network failure. Keep the current storage snapshot. */ }
  });
}
