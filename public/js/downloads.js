"use strict";
(() => {
  const KEY = "privaproxy.downloadActivity." + (window.PrivaBasePath || "/");
  const list = document.getElementById("downloadsList");
  const seenDocuments = new WeakSet();
  function read() {
    try {
      const value = JSON.parse(localStorage.getItem(KEY) || "[]");
      return Array.isArray(value) ? value.slice(0, 50) : [];
    } catch { return []; }
  }
  function render() {
    const records = read(); list.replaceChildren();
    if (!records.length) { const empty = document.createElement("li"); empty.className = "status-muted"; empty.textContent = "No download links recorded."; list.append(empty); return; }
    for (const record of records) {
      const row = document.createElement("li"); row.className = "privacy-device-row";
      const label = document.createElement("span"); label.textContent = `${record.name} · ${record.host} · handed to browser ${new Date(record.at).toLocaleString()}`;
      const open = document.createElement("button"); open.type = "button"; open.textContent = "Open in proxy";
      open.addEventListener("click", () => window.dispatchEvent(new CustomEvent("privaproxy-open-url", { detail: { url: record.url } })));
      row.append(label, open); list.append(row);
    }
  }
  function record(url, name) {
    try {
      const parsed = new URL(url);
      if (!/^https?:$/.test(parsed.protocol)) return;
      const records = read();
      records.unshift({ url: parsed.href, name: String(name || parsed.pathname.split("/").pop() || "Download").slice(0, 180), host: parsed.hostname, at: Date.now() });
      localStorage.setItem(KEY, JSON.stringify(records.slice(0, 50))); render();
    } catch { /* storage may be disabled */ }
  }
  function attach(doc, decode) {
    if (!doc || seenDocuments.has(doc)) return;
    seenDocuments.add(doc);
    doc.addEventListener("click", event => {
      const anchor = event.target?.closest?.("a[href]");
      if (!anchor) return;
      let target;
      try { target = decode(anchor.href); } catch { return; }
      if (!target) return;
      const parsed = new URL(target);
      const extension = /\.(?:pdf|zip|7z|rar|gz|tar|exe|dmg|pkg|apk|msi|docx?|xlsx?|pptx?|csv|mp[34]|webm|png|jpe?g)$/i.test(parsed.pathname);
      if (anchor.hasAttribute("download") || extension) record(target, anchor.getAttribute("download") || anchor.textContent.trim() || parsed.pathname.split("/").pop());
    }, true);
  }
  document.getElementById("downloadsClear").addEventListener("click", () => { localStorage.removeItem(KEY); render(); });
  window.PrivaDownloads = { attach };
  render();
})();
