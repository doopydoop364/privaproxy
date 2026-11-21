"use strict";
(() => {
  const boot = window.PrivaAccountBootstrap;
  if (!boot?.enabled) return;
  const sitesNode = document.getElementById("privacySites");
  const summary = document.getElementById("privacySummary");
  const devicesNode = document.getElementById("privacyDevices");
  const deviceStatus = document.getElementById("privacyDeviceStatus");
  const sitesPath = window.PrivaPath("/api/account/sites");
  const devicesPath = window.PrivaPath("/api/account/devices");
  const clearPath = window.PrivaPath("/api/account/site-data");

  async function loadSites() {
    summary.textContent = "Loading synced site data…";
    try {
      const response = await fetch(sitesPath, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const { sites } = await response.json();
      sitesNode.replaceChildren();
      let entries = 0, bytes = 0, cookies = 0;
      for (const site of sites) {
        entries += site.storageEntries; bytes += site.bytes; cookies += site.cookies;
        const row = document.createElement("li"); row.className = "privacy-site-row";
        const info = document.createElement("div"); info.className = "privacy-site-info";
        const origin = document.createElement("strong"); origin.textContent = site.origin;
        const counts = document.createElement("small"); counts.textContent = `${site.storageEntries} storage entries · ${site.cookies} cookies · ${site.bytes.toLocaleString()} bytes`;
        info.append(origin, counts);
        const button = document.createElement("button"); button.type = "button"; button.textContent = "Clear";
        button.setAttribute("aria-label", `Clear synced data for ${site.origin}`);
        button.addEventListener("click", async () => {
          if (!confirm(`Clear synced local storage and applicable cookies for ${site.origin}? This may sign you out.`)) return;
          button.disabled = true;
          try {
            const result = await fetch(clearPath + "?origin=" + encodeURIComponent(site.origin), { method: "DELETE", headers: { "X-CSRF-Token": boot.csrf, "X-Account-Id": boot.user.id } });
            if (!result.ok) throw new Error();
            await loadSites();
          } catch { summary.textContent = "Could not clear site data. Try again."; button.disabled = false; }
        });
        row.append(info, button); sitesNode.append(row);
      }
      summary.textContent = sites.length ? `${sites.length} sites · ${entries} storage entries · ${cookies} cookies · ${bytes.toLocaleString()} bytes` : "No synced site data yet.";
    } catch { summary.textContent = "Could not load synced site data. Try refreshing."; }
  }

  async function loadDevices() {
    try {
      const response = await fetch(devicesPath, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const { devices } = await response.json(); devicesNode.replaceChildren();
      for (const device of devices) {
        const row = document.createElement("li"); row.className = "privacy-device-row";
        const label = document.createElement("span");
        const lastSync = device.lastSyncAt ? new Date(device.lastSyncAt).toLocaleString() : "No successful sync recorded";
        label.textContent = `${device.current ? "This browser" : (device.browser || "Other browser")} · Last sync: ${lastSync}`;
        if (!device.current) {
          const button = document.createElement("button"); button.type = "button"; button.textContent = "Sign out";
          button.addEventListener("click", async () => {
            button.disabled = true;
            try {
              const result = await fetch(devicesPath + "/" + encodeURIComponent(device.id), { method: "DELETE", headers: { "X-CSRF-Token": boot.csrf } });
              if (!result.ok) throw new Error();
              row.remove(); deviceStatus.textContent = "Browser signed out.";
            } catch { button.disabled = false; deviceStatus.textContent = "Could not sign out that browser."; }
          });
          row.append(label, button);
        } else row.append(label);
        devicesNode.append(row);
      }
      if (!devices.length) devicesNode.innerHTML = "<li>No signed-in browsers.</li>";
    } catch { devicesNode.innerHTML = "<li>Could not load signed-in browsers.</li>"; }
  }
  document.getElementById("privacyRefresh").addEventListener("click", () => { loadSites(); loadDevices(); });
  document.getElementById("privacyClearAll").addEventListener("click", async event => {
    if (!confirm("Clear all synced browser local storage and cookies for this account? This can sign you out of websites on every device.")) return;
    const button = event.currentTarget; button.disabled = true;
    try {
      const response = await fetch(clearPath + "?all=1", { method: "DELETE", headers: { "X-CSRF-Token": boot.csrf, "X-Account-Id": boot.user.id } });
      if (!response.ok) throw new Error();
      await loadSites();
    } catch { summary.textContent = "Could not clear all site data. Try again."; }
    finally { button.disabled = false; }
  });
  loadSites(); loadDevices();
})();
