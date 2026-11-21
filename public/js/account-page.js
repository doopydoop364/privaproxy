"use strict";
(() => {
  const boot = window.PrivaAccountBootstrap;
  if (!boot?.enabled) { location.replace(window.PrivaPath("/login")); return; }
  const message = document.getElementById("message");
  document.getElementById("identity").textContent = `Signed in as ${boot.user.username}${boot.user.admin ? " (administrator)" : ""}`;
  const engineKey = "privaproxy.searchEngine";
  const enginePicker = document.getElementById("accountSearchEngine");
  const configStatus = document.getElementById("searchConfigStatus");
  function syncEngine() {
    const saved = window.PrivaStorage.getItem(engineKey);
    enginePicker.value = [...enginePicker.options].some(option => option.value === saved) ? saved : "duckduckgo";
  }
  syncEngine();
  window.addEventListener("storage", event => { if (event.key === engineKey) syncEngine(); });
  enginePicker.addEventListener("change", async () => {
    window.PrivaStorage.setItem(engineKey, enginePicker.value);
    await window.PrivaAccount.flush();
  });
  (async () => {
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(window.PrivaPath("/api/privasearch/config"), { signal: controller.signal });
      if (!response.ok) throw new Error("Configuration unavailable");
      const enabled = (await response.json()).enabled === true;
      enginePicker.querySelector('[value="privasearch"]').disabled = !enabled;
      configStatus.textContent = enabled ? "" : "PrivaSearch is not configured on this server.";
    } catch {
      configStatus.textContent = "Could not check PrivaSearch availability. Reload to try again.";
    } finally { clearTimeout(timeout); enginePicker.disabled = false; }
  })();
  const devices = document.getElementById("accountDevices");
  const deviceStatus = document.getElementById("deviceStatus");
  const devicesPath = window.PrivaPath("/api/account/devices");

  async function loadDevices() {
    try {
      const response = await fetch(devicesPath, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const data = await response.json();
      devices.replaceChildren();
      for (const device of data.devices) {
        const item = document.createElement("li");
        const label = device.current ? "This browser" : device.browser || "Other browser";
        item.textContent = label + " · " + new Date(device.signedInAt).toLocaleString();
        if (!device.current) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = "Sign out";
          button.addEventListener("click", async () => {
            button.disabled = true;
            try {
              const response = await fetch(devicesPath + "/" + encodeURIComponent(device.id), {
                method: "DELETE",
                headers: { "X-CSRF-Token": boot.csrf },
              });
              if (!response.ok) throw new Error();
              item.remove();
              deviceStatus.textContent = "Browser signed out of PrivaProxy.";
            } catch {
              deviceStatus.textContent = "Could not sign out this browser.";
              button.disabled = false;
            }
          });
          item.appendChild(button);
        }
        devices.appendChild(item);
      }
    } catch {
      deviceStatus.textContent = "Could not load signed-in browsers.";
    }
  }
  loadDevices();

  async function post(path, body) {
    const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": boot.csrf }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.message || `Request failed (${res.status}). Reload or sign in again.`);
    return data;
  }
  document.getElementById("passwordForm").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget, button = form.querySelector("button");
    const fields = new FormData(form);
    if (fields.get("newPassword") !== fields.get("confirmPassword")) { message.textContent = "New passwords do not match."; return; }
    button.disabled = true;
    try { await post(window.PrivaPath("/api/account/password"), { currentPassword: fields.get("currentPassword"), newPassword: fields.get("newPassword") }); location.replace(window.PrivaPath("/login")); }
    catch (e) { message.textContent = e.message; }
    finally { button.disabled = false; }
  });
  document.getElementById("invites").hidden = !boot.user.admin;
  document.getElementById("createInvite").addEventListener("click", async event => {
    const button = event.currentTarget; button.disabled = true;
    try {
      const data = await post(window.PrivaPath("/api/account/invites"), {}), input = document.getElementById("inviteLink");
      input.value = new URL(data.path, location.origin).href; input.hidden = false; input.select();
      message.textContent = `Share this link with one person. It expires ${new Date(data.expiresAt).toLocaleString()}.`;
    } catch (e) { message.textContent = e.message; }
    finally { button.disabled = false; }
  });

})();
