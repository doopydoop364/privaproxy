const splitBrowser = window.PrivaSplit?.browseOrigin;
const workerSessionKey = "privaproxy.worker-account." + (window.PrivaBasePath || "/");
const { BareMuxConnection } = splitBrowser ? {} : await import(window.PrivaPath("/baremux/index.mjs"));
const releaseBadge = document.getElementById("releaseChannelBadge");
const releaseChannel = window.PrivaAccountBootstrap?.channel === "next" || window.PrivaBasePath === "/privaproxy-next" ? "next" : "stable";
if (releaseBadge) {
  releaseBadge.textContent = releaseChannel === "next" ? "Next · beta" : "Stable";
  releaseBadge.dataset.channel = releaseChannel;
}

function reportBrowserIssue(message) {
  if (typeof CustomEvent !== "function" || typeof window.dispatchEvent !== "function") return;
  window.dispatchEvent(new CustomEvent("privaproxy-diagnostic", { detail: String(message).slice(0, 300) }));
}

// ---------- Tab switching ----------
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => {
      t.classList.remove("is-active");
      t.setAttribute("aria-selected", "false");
      t.tabIndex = -1;
    });
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("is-active"));
    tab.classList.add("is-active");
    tab.setAttribute("aria-selected", "true");
    tab.tabIndex = 0;
    document.getElementById(`view-${tab.dataset.view}`).classList.add("is-active");
  });
  tab.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = [...document.querySelectorAll(".tabs [role=tab]")];
    const current = items.indexOf(tab);
    const target = event.key === "Home" ? items[0] : event.key === "End" ? items.at(-1) : items[(current + (event.key === "ArrowRight" ? 1 : -1) + items.length) % items.length];
    target.focus();
    target.click();
  });
});
if (/(?:^\?|&)view=privacy(?:&|$)/.test(location.search || "")) {
  document.querySelector('.tab[data-view="privacy"]')?.click();
}

// ---------- Proxy dropdown + bare-mux setup ----------
// As of Ultraviolet v3, the service worker doesn't talk to a bare server
// directly -- it goes through bare-mux's SharedWorker, which needs a
// transport set *before* the service worker tries to use it. This is also
// what makes the proxy dropdown actually DO something: switching the
// selection just calls setTransport() again with a different backend.
const proxyPicker = document.getElementById("proxyPicker");
const proxyDot = document.getElementById("proxyDot");
const enginePicker = document.getElementById("enginePicker");

let bareMuxConnection = null;
let scramjetController = null;

const PROXY_REFRESH_MS = 5000;

function formatProxyLabel(p) {
  if (p.online === false) return `${p.name} (offline)`;
  if (typeof p.latencyMs === "number") return `${p.name} — ${p.latencyMs}ms`;
  return `${p.name} — checking…`;
}

function proxyMessage(message, retry = false) {
  const label = document.getElementById("proxyStatus");
  if (label) { label.textContent = message; label.hidden = !message; }
  const button = document.getElementById("proxyRetry");
  if (button) button.hidden = !retry;
  if (retry) reportBrowserIssue(message);
}

async function fetchProxies() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(window.PrivaPath("/api/proxies"), { signal: controller.signal, cache: "no-store" });
    if (res.status === 401) { location.replace(window.PrivaPath("/login")); throw new Error("Sign in again to use the proxy."); }
    if (!res.ok) throw new Error(`Proxy list returned ${res.status}.`);
    const proxies = await res.json();
    if (!Array.isArray(proxies)) throw new Error("Invalid proxy list.");
    return proxies;
  } finally { clearTimeout(timeout); }
}

// Renders the dropdown from the latest proxy list and returns whichever
// entry ends up selected (keeps the current selection if it's still
// online, otherwise falls back to the first online entry).
function renderProxyOptions(proxies) {
  const previousValue = proxyPicker.value;

  const sameBackends =
    proxyPicker.options.length === proxies.length &&
    proxies.every((p, i) => proxyPicker.options[i].value === p.id);

  if (sameBackends) {
    // Same backends as last time: just refresh the labels in place. Rebuilding
    // the <select> on every refresh would snap it shut if the person had it
    // open when one landed -- and refreshes now come every few seconds.
    proxies.forEach((p, i) => {
      const opt = proxyPicker.options[i];
      opt.textContent = formatProxyLabel(p);
      opt.disabled = p.online === false;
    });
  } else {
    proxyPicker.innerHTML = "";
    proxies.forEach((p) => {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = formatProxyLabel(p);
      opt.disabled = p.online === false;
      proxyPicker.appendChild(opt);
    });
  }

  const stillGood = proxies.some((p) => p.id === previousValue && p.online !== false);
  const wanted = stillGood
    ? previousValue
    : (proxies.find((p) => p.online !== false) || proxies[0] || {}).id;
  if (wanted !== undefined && proxyPicker.value !== wanted) proxyPicker.value = wanted;

  const anyOnline = proxies.some((p) => p.online);
  proxyDot.className = "proxy-dot " + (anyOnline ? "online" : "offline");

  return proxies.find((p) => p.id === proxyPicker.value) || null;
}

// id of the backend bare-mux is actually using right now. The dropdown can
// change without the person touching it (a backend going offline, or the
// first list load failing), so every refresh re-syncs the transport to
// whatever ends up selected instead of assuming the two agree.
let appliedProxyId = null;
let appliedBareEndpoint = null;
let transportStalled = false;
let transportSwitch = Promise.resolve();

function switchToProxy(proxy) {
  // Transport changes must finish in selection order, even when loading a
  // backend takes longer than the next dropdown change or health refresh.
  const next = transportSwitch.catch(() => {}).then(async () => {
    if (transportStalled) throw new Error("The proxy worker stopped responding. Retry to reconnect.");
    if (!bareMuxConnection || !proxy || proxy.id === appliedProxyId && proxy.bareEndpoint === appliedBareEndpoint) return;
    let timer;
    try {
      await Promise.race([
        bareMuxConnection.setTransport(window.PrivaPath("/baremod/index.mjs"), [new URL(proxy.bareEndpoint, location.origin).href]),
        new Promise((_resolve, reject) => { timer = setTimeout(() => {
          // Do not switch again while a timed-out worker operation is still alive.
          transportStalled = true;
          reject(new Error("The proxy worker stopped responding. Retry to reconnect."));
        }, 10000); }),
      ]);
    } finally { clearTimeout(timer); }
    appliedProxyId = proxy.id;
    appliedBareEndpoint = proxy.bareEndpoint;
  });
  transportSwitch = next;
  return next;
}

let proxyRefresh = 0;
async function refreshProxies() {
  const generation = ++proxyRefresh;
  try {
    const proxies = await fetchProxies();
    if (generation !== proxyRefresh) return null;
    const selected = renderProxyOptions(proxies);
    await switchToProxy(selected);
    return selected;
  } catch (err) {
    if (generation !== proxyRefresh) return null;
    console.error("Failed to load proxy list:", err);
    proxyDot.className = "proxy-dot offline";
    return null;
  }
}

proxyPicker.addEventListener("change", () => refreshProxies());
document.getElementById("proxyRetry")?.addEventListener("click", () => {
  if (splitBrowser) sessionStorage.removeItem(workerSessionKey);
  location.reload();
});

async function setupProxy() {
  bareMuxConnection = new BareMuxConnection(window.PrivaPath("/baremux/worker.js"));
  // A temporary API/transport failure during startup should recover without
  // requiring a page reload. Engine registration still awaits this setup.
  proxyMessage("Connecting…");
  let connected = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await refreshProxies()) { connected = true; break; }
    if (transportStalled) break;
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, PROXY_REFRESH_MS));
  }
  if (!connected) throw new Error("Could not connect to the proxy. Retry to reconnect.");
  proxyMessage("");

  // Keeps the latency figures fresh, and moves the transport if the selected
  // backend went offline and the dropdown fell back to another one. Matches how often
  // the server re-measures (DEFAULT_INTERVAL_MS in server/proxies/latency.js).
  setInterval(refreshProxies, PROXY_REFRESH_MS);
}
const transportReady = splitBrowser ? Promise.resolve(true) : setupProxy().then(() => true).catch((err) => {
  console.error("Proxy setup failed:", err);
  proxyMessage("Could not connect to the proxy.", true);
  proxyDot.className = "proxy-dot offline";
  return false;
});

// Registration can resolve while the worker is still installing. These workers
// control their iframe scopes, so navigator.serviceWorker.ready on the shell
// (outside either scope) is not a readiness check for them.
async function registerWorker(script, scope) {
  if (!("serviceWorker" in navigator)) throw new Error("Service workers are unavailable.");
  const registration = await navigator.serviceWorker.register(script, { scope });
  const worker = registration.active || registration.installing || registration.waiting;
  if (!worker) throw new Error("Service worker installation did not start.");
  if (worker.state === "activated") return;
  await new Promise((resolve, reject) => {
    const finish = (err) => {
      clearTimeout(timer);
      worker.removeEventListener("statechange", check);
      err ? reject(err) : resolve();
    };
    const check = () => {
      if (worker.state === "activated") finish();
      else if (worker.state === "redundant") finish(new Error("Service worker installation failed."));
    };
    const timer = setTimeout(() => finish(new Error("Service worker installation timed out.")), 15000);
    worker.addEventListener("statechange", check);
    check();
  });
}

const uvOption = enginePicker.querySelector('option[value="uv"]');
uvOption.disabled = true;
uvOption.textContent = "Ultraviolet (loading…)";
const uvReady = (async () => {
  if (splitBrowser) {
    uvOption.textContent = "Ultraviolet (device-local)";
    await Promise.resolve();
    return scramjetReady;
  }
  try {
    if (!await transportReady) throw new Error("Proxy transport is unavailable.");
    await registerWorker(window.PrivaPath("/uv/sw.js"), __uv$config.prefix);
    uvOption.disabled = false;
    uvOption.textContent = "Ultraviolet";
    return true;
  } catch (err) {
    console.error("Ultraviolet setup failed:", err);
    uvOption.textContent = "Ultraviolet (unavailable)";
    return false;
  }
})();

// ---------- Scramjet engine setup ----------
// Scramjet is a genuinely different rewriting engine (Rust/WASM instead of
// Ultraviolet's pure JS), but it uses the same bare-mux transport, so
// switchToProxy() above already covers it too -- no separate backend
// selection needed here.
// The option stays disabled until the controller is ready: a tab created
// earlier would otherwise silently fall back to Ultraviolet.
const scramjetOption = enginePicker.querySelector('option[value="scramjet"]');
scramjetOption.disabled = true;
scramjetOption.textContent = "Scramjet (loading…)";

async function setupScramjet() {
  try {
    if (splitBrowser) {
      const boot = window.PrivaAccountBootstrap;
      if (!boot?.user) return false;
      const current = new URL(location.href);
      if (current.searchParams.get("browser") === "ready") {
        current.searchParams.delete("browser");
        history.replaceState(null, "", current);
        sessionStorage.setItem(workerSessionKey, boot.browserSession);
      }
      const registerWorkers = sessionStorage.getItem(workerSessionKey) !== boot.browserSession;
      const setup = new URLSearchParams({ account: boot.user.id });
      if (registerWorkers) {
        const response = await fetch(window.PrivaPath("/api/account/browser-grant"), {
          method: "POST", headers: { "X-CSRF-Token": boot.csrf },
        });
        if (!response.ok) throw new Error("Could not start the synced browser.");
        const grants = await response.json();
        setup.set("grant", grants.grant);
        setup.set("uvGrant", grants.uvGrant);
      } else setup.set("bridge", "1");
      const frame = document.createElement("iframe");
      frame.hidden = true;
      frame.title = "PrivaProxy browser connection";
      frame.src = splitBrowser + window.PrivaPath("/scramjet/relay-setup") + "#" + setup;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error("Browser setup timed out.")), 20000);
        function finish(error) {
          clearTimeout(timer);
          window.removeEventListener("message", receive);
          if (error) { frame.remove(); reject(error); }
          else resolve();
        }
        function receive(event) {
          if (event.origin !== splitBrowser || event.source !== frame.contentWindow ||
              event.data?.privaproxy !== "browser-setup") return;
          finish(event.data.ready ? null : new Error(event.data.error || "Could not start the synced browser."));
        }
        window.addEventListener("message", receive);
        document.body.append(frame);
      });
      // Scramjet's browsing worker asks live window clients for a BareMux
      // MessagePort. Keep this same-origin bridge alive for the shell page's
      // lifetime so later navigations and reloads can answer that request.
      if (registerWorkers) sessionStorage.setItem(workerSessionKey, boot.browserSession);
      uvOption.disabled = false;
      scramjetOption.disabled = false;
      scramjetOption.textContent = "Scramjet";
      enginePicker.value = "scramjet";
      proxyPicker.hidden = true;
      proxyDot.hidden = true;
      return true;
    }
    if (!await transportReady) throw new Error("Proxy transport is unavailable.");
    const { ScramjetController } = $scramjetLoadController();
    scramjetController = new ScramjetController({
      prefix: window.PrivaPath("/scramjet/service/"),
      files: {
        wasm: window.PrivaPath("/scramjet/scramjet.wasm.wasm"),
        all: window.PrivaPath("/scramjet/scramjet.all.js"),
        sync: window.PrivaPath("/scramjet/scramjet.sync.js"),
      },
    });
    await scramjetController.init();

    await registerWorker(window.PrivaPath("/scramjet/sw.js"), window.PrivaPath("/scramjet/service/"));
    scramjetOption.disabled = false;
    scramjetOption.textContent = "Scramjet";
    return true;
  } catch (err) {
    console.error("Scramjet setup failed:", err);
    scramjetOption.textContent = "Scramjet (unavailable)";
    if (splitBrowser) proxyMessage("Could not start the synced browser.", true);
    scramjetController = null;
    return false;
  }
}
const scramjetReady = setupScramjet(); // awaited before restoring a saved Scramjet tab (see restoreTabs)

// ---------- Address bar / tabs -> proxied iframes ----------
const browseForm = document.getElementById("browseForm");
const urlInput = document.getElementById("urlInput");
const frameWrap = document.getElementById("frameWrap");
const browserEmpty = document.getElementById("browserEmpty");
const emptyDefault = document.getElementById("emptyDefault");
const bookmarksPanel = document.getElementById("bookmarksPanel");
const bookmarksGrid = document.getElementById("bookmarksGrid");
const bookmarkBtn = document.getElementById("bookmarkBtn");
const browserFullscreenBtn = document.getElementById("browserFullscreenBtn");
const browserFullscreenStatus = document.getElementById("browserFullscreenStatus");
const browserExitFullscreen = document.getElementById("browserExitFullscreen");

async function toggleBrowserFullscreen() {
  browserFullscreenStatus.hidden = true;
  try {
    if (document.fullscreenElement === frameWrap) await document.exitFullscreen();
    else if (getTab(activeTabId)?.realUrl) await frameWrap.requestFullscreen();
  } catch {
    browserFullscreenStatus.textContent = "Fullscreen could not open. Check your browser's fullscreen permissions and try again.";
    browserFullscreenStatus.hidden = false;
  }
}
browserFullscreenBtn.addEventListener("click", toggleBrowserFullscreen);
browserExitFullscreen.addEventListener("click", toggleBrowserFullscreen);
let browserWasFullscreen = false;
document.addEventListener("fullscreenchange", () => {
  const active = document.fullscreenElement === frameWrap;
  browserFullscreenBtn.setAttribute("aria-pressed", String(active));
  browserFullscreenBtn.title = active ? "Exit fullscreen" : "Fullscreen current tab";
  browserFullscreenBtn.setAttribute("aria-label", browserFullscreenBtn.title);
  if (active) browserExitFullscreen.focus();
  else if (browserWasFullscreen && !document.fullscreenElement) browserFullscreenBtn.focus();
  browserWasFullscreen = active;
});
const tabStrip = document.getElementById("tabStrip");
const newTabBtn = document.getElementById("newTabBtn");

function normalizeUrl(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // A space means a search phrase ("what is node.js"), never a URL.
  const looksLikeUrl = !/\s/.test(trimmed) && (/^https?:\/\//i.test(trimmed) || /^[\w-]+(\.[\w-]+)+/.test(trimmed));
  if (looksLikeUrl) {
    try {
      return new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`).href;
    } catch {
      // Malformed URL-shaped input remains a search instead of throwing in
      // Scramjet's URL constructor and leaving the tab stuck loading.
    }
  }
  // Treat it as a search query if it doesn't look like a URL.
  return globalThis.privasearchUi?.searchUrl(trimmed) || `https://duckduckgo.com/html/?q=${encodeURIComponent(trimmed)}`;
}

function isSearchPageUrl(value) {
  try {
    const target = new URL(value, location.href);
    const localSearch = new URL(window.PrivaPath("/search.html"), location.href);
    return target.origin === location.origin && target.pathname === localSearch.pathname;
  } catch { return false; }
}

function addressLabel(target) {
  if (!isSearchPageUrl(target)) return target;
  try { return new URL(target).searchParams.get("q") || "PrivaSearch"; }
  catch { return "PrivaSearch"; }
}

function hostnameOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

// Reads the CURRENT url the proxied page is actually on. Works because
// everything Ultraviolet loads is rewritten to live on our own origin, so
// the iframe is same-origin with us -- no CORS issue reading its location.
function decodeFrameUrl(win) {
  try {
    const { pathname, search, hash } = win.location;
    if (!pathname.startsWith(__uv$config.prefix)) return null;
    const encodedPart = pathname.slice(__uv$config.prefix.length);
    const decoded = __uv$config.decodeUrl(encodedPart + search);
    if (!hash) return decoded;
    const url = new URL(decoded);
    url.hash = hash;
    return url.href;
  } catch {
    return null;
  }
}

// A neutral placeholder shown until a tab's real favicon (if any) loads.
const DEFAULT_FAVICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='8' r='6.3' fill='none' stroke='%238592a0' stroke-width='1.3'/%3E%3Cline x1='2' y1='8' x2='14' y2='8' stroke='%238592a0' stroke-width='0.9'/%3E%3Cellipse cx='8' cy='8' rx='2.8' ry='6.3' fill='none' stroke='%238592a0' stroke-width='0.9'/%3E%3C/svg%3E";

let tabs = []; // { id, tabEl, iframeEl, realUrl, history, historyIndex, suppressHistoryPush }
let activeTabId = null;
let tabCounter = 0;
let draggedTabId = null;
const readerModeBtn = document.getElementById("readerModeBtn");
const readerPane = document.getElementById("readerPane");
const readerTitle = document.getElementById("readerTitle");
const readerContent = document.getElementById("readerContent");
const readerStatus = document.getElementById("readerStatus");
let readerOpen = false;

function closeReaderMode() {
  readerOpen = false;
  readerPane.hidden = true;
  const active = getTab(activeTabId);
  if (active) active.iframeEl.hidden = false;
  readerModeBtn.setAttribute("aria-pressed", "false");
  readerModeBtn.title = "Open Reader mode";
  readerModeBtn.setAttribute("aria-label", "Open Reader mode");
}

document.getElementById("readerClose").addEventListener("click", () => {
  closeReaderMode();
  getTab(activeTabId)?.iframeEl.focus();
});
readerModeBtn.addEventListener("click", async () => {
  const tab = getTab(activeTabId);
  if (!tab?.realUrl) return;
  if (readerOpen) { closeReaderMode(); return; }
  readerOpen = true;
  readerPane.hidden = false;
  tab.iframeEl.hidden = true;
  readerModeBtn.setAttribute("aria-pressed", "true");
  readerModeBtn.title = "Close Reader mode";
  readerModeBtn.setAttribute("aria-label", "Close Reader mode");
  readerTitle.textContent = "Reader mode";
  readerContent.replaceChildren();
  readerStatus.textContent = "Extracting readable content…";
  try {
    const response = await fetch(window.PrivaPath(`/api/reader?url=${encodeURIComponent(tab.realUrl)}`), { cache: "no-store" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || `Reader mode failed (HTTP ${response.status}).`);
    if (getTab(activeTabId) !== tab || !readerOpen) return;
    readerTitle.textContent = data.title || "Reader mode";
    const fragment = document.createDocumentFragment();
    for (const block of data.blocks || []) {
      const tag = /^h[1-6]$/.test(block.type) ? block.type : ["blockquote", "li", "pre"].includes(block.type) ? block.type : "p";
      const element = document.createElement(tag);
      element.textContent = block.text;
      fragment.append(element);
    }
    readerContent.replaceChildren(fragment);
    readerStatus.textContent = `${data.blocks.length} text blocks · Images and page controls are omitted.`;
    readerTitle.focus?.();
  } catch (error) {
    readerStatus.textContent = error.message || "Could not extract this page.";
  }
});

function getTab(id) {
  return tabs.find((t) => t.id === id);
}

// ---------- Drag-to-reorder tabs ----------
function attachDragHandlers(tabEl, id) {
  tabEl.addEventListener("dragstart", (e) => {
    draggedTabId = id;
    tabEl.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
  });
  tabEl.addEventListener("dragend", () => {
    tabEl.classList.remove("dragging");
    draggedTabId = null;
    tabStrip
      .querySelectorAll(".browser-tab")
      .forEach((el) => el.classList.remove("drag-over"));
  });
  tabEl.addEventListener("dragover", (e) => {
    if (draggedTabId === null || draggedTabId === id) return;
    e.preventDefault(); // required to allow a drop
    tabEl.classList.add("drag-over");
  });
  tabEl.addEventListener("dragleave", () => {
    tabEl.classList.remove("drag-over");
  });
  tabEl.addEventListener("drop", (e) => {
    e.preventDefault();
    tabEl.classList.remove("drag-over");
    if (draggedTabId === null || draggedTabId === id) return;

    const draggedEl = tabStrip.querySelector(`[data-tab-id="${draggedTabId}"]`);
    if (!draggedEl) return;

    // Drop on the left half of the target -> insert before it;
    // right half -> insert after it.
    const rect = tabEl.getBoundingClientRect();
    const insertAfter = e.clientX > rect.left + rect.width / 2;
    tabStrip.insertBefore(draggedEl, insertAfter ? tabEl.nextSibling : tabEl);

    syncTabOrderFromDom();
  });
}

// Keeps our `tabs` array's order matching the pills' actual DOM order after
// a drag-and-drop reorder (used e.g. by closeTab to pick a sensible
// neighboring tab).
function syncTabOrderFromDom() {
  const orderedIds = Array.from(tabStrip.querySelectorAll(".browser-tab")).map(
    (el) => el.dataset.tabId
  );
  tabs.sort((a, b) => orderedIds.indexOf(a.id) - orderedIds.indexOf(b.id));
  saveTabs();
}

// ---------- Restoring tabs after a reload ----------
// Persist tab order, selected engine and a bounded navigation history.
// Restoring a history entry loads a fresh document, as goHistory does.
const TABS_KEY = "browserTabs";
const TABS_MAX = 20;
const TAB_FOCUS_KEY = window.PrivaAccount ? "privaproxy.focusedTab." + window.PrivaAccount.user.id + "." + (window.PrivaBasePath || "/") : null;
const HISTORY_MAX = 50;
const closedTabs = [];
let restoringTabs = true;
let lastTabSnapshot;
const reopenTabBtn = document.getElementById("reopenTabBtn");

function tabSnapshot(t) {
  return {
    syncId: t.syncId, engine: t.engine, url: t.realUrl,
    history: t.history.slice(-HISTORY_MAX),
    historyIndex: Math.max(0, t.historyIndex - Math.max(0, t.history.length - HISTORY_MAX)),
  };
}

function safeSavedUrl(url) {
  if (typeof url !== "string" || url.length > 2048) return false;
  try { return ["http:", "https:"].includes(new URL(url).protocol); } catch { return false; }
}

function saveTabs() {
  try {
    const snapshot = tabs.filter((t) => t.realUrl).slice(-TABS_MAX);
    const activeIndex = snapshot.findIndex(t => t.id === activeTabId);
    const account = window.PrivaAccount;
    if (account) {
      if (restoringTabs) return;
      try {
        const selected = snapshot[activeIndex];
        if (selected?.syncId) sessionStorage.setItem(TAB_FOCUS_KEY, selected.syncId);
        else sessionStorage.removeItem(TAB_FOCUS_KEY);
      } catch { /* session storage can be unavailable */ }
      const next = JSON.stringify({ tabs: snapshot.map(tabSnapshot) });
      if (lastTabSnapshot !== next) {
        account.saveTabs(next, lastTabSnapshot);
        lastTabSnapshot = next;
      }
    } else {
      window.PrivaStorage.setItem(TABS_KEY, JSON.stringify({ tabs: snapshot.map(tabSnapshot), activeIndex }));
    }
  } catch {
    /* storage unavailable: tabs just won't persist */
  }
}

function readSavedTabs() {
  try {
    const data = JSON.parse(window.PrivaStorage.getItem(TABS_KEY) || "null");
    if (!data || !Array.isArray(data.tabs)) return null;
    const rawActiveIndex = Number.isInteger(data.activeIndex) ? data.activeIndex : -1;
    // Track the active tab's position THROUGH the filter below: our own writes never
    // produce an invalid entry, but a future schema change or a tampered/corrupted
    // value could, and dropping one would otherwise shift every later index without
    // shifting activeIndex to match, pointing it at the wrong (or no) restored tab.
    let activeIndex = -1;
    const list = [];
    data.tabs.forEach((t, i) => {
      if (!t || !safeSavedUrl(t.url) || (t.engine !== "uv" && t.engine !== "scramjet")) return;
      if (i === rawActiveIndex) activeIndex = list.length;
      const source = Array.isArray(t.history) ? t.history : [];
      const offset = Math.max(0, source.length - HISTORY_MAX);
      const history = source.slice(offset).filter(safeSavedUrl);
      const index = Number.isInteger(t.historyIndex) ? t.historyIndex - offset : history.length - 1;
      let historyIndex = Math.max(0, Math.min(index, history.length - 1));
      if (!history.length || history[historyIndex] !== t.url) {
        history.splice(historyIndex + 1); history.push(t.url); historyIndex = history.length - 1;
      }
      list.push({ syncId: t.syncId || "legacy-" + i, engine: t.engine, url: t.url, history, historyIndex });
    });
    const tabs = list.slice(0, TABS_MAX);
    if (!tabs.length) return null;
    return { tabs, activeIndex: activeIndex < tabs.length ? activeIndex : -1 };
  } catch {
    return null;
  }
}

async function addMissingSyncedTabs() {
  if (!window.PrivaAccount || restoringTabs) return;
  const saved = readSavedTabs()?.tabs || [];
  const missing = saved.filter(snapshot => !tabs.some(tab => tab.syncId === snapshot.syncId));
  if (!missing.length) return;
  if (splitBrowser && missing.some(snapshot => snapshot.engine === "scramjet")) await scramjetReady;
  await uvReady;
  for (const snapshot of missing) {
    if (tabs.some(tab => tab.syncId === snapshot.syncId)) continue;
    const engine = snapshot.engine === "scramjet" && scramjetOption.disabled ? "uv" : snapshot.engine;
    createTab(snapshot.url, engine, snapshot, false);
  }
}

window.addEventListener("storage", event => {
  if (event.key === TABS_KEY) addMissingSyncedTabs();
});

// Recreates the tabs open at the end of the last session, or -- if there's
// nothing saved, storage is unavailable, or it's the first visit -- falls
// back to the usual single empty tab.
async function restoreTabs() {
  if (splitBrowser && !await scramjetReady) return;
  const saved = readSavedTabs();
  if (!saved) {
    createTab();
    return;
  }
  // A saved Scramjet tab needs the controller ready first, or (see the
  // comment by scramjetOption above) it would silently open as Ultraviolet
  // instead. Restoring is the one place a tab's engine isn't the person's own
  // live choice, so this wait is worth it here even though picking Scramjet
  // from the dropdown itself doesn't block on it.
  if (saved.tabs.some((t) => t.engine === "scramjet")) await scramjetReady;
  await uvReady;

  const restored = saved.tabs.map((t) => {
    // Scramjet failed to set up since this was saved: fall back to Ultraviolet
    // rather than lose the tab.
    const engine = t.engine === "scramjet" && scramjetOption.disabled ? "uv" : t.engine;
    return createTab(t.url, engine, t);
  });

  let active = restored[saved.activeIndex];
  if (TAB_FOCUS_KEY) {
    try {
      const focused = sessionStorage.getItem(TAB_FOCUS_KEY);
      active = restored.find(tab => tab.syncId === focused) || active;
    } catch { /* keep the initial selection */ }
  }
  if (active) setActiveTab(active.id);
}

function applyDecodedUrl(tab, decoded) {
  tab.realUrl = decoded;
  tab.tabEl.querySelector(".browser-tab-title").textContent = hostnameOf(decoded);
  tab.tabEl.querySelector(".browser-tab-close").setAttribute("aria-label", `Close tab: ${hostnameOf(decoded)}`);
  if (tab.id === activeTabId) {
    urlInput.value = decoded;
    updateBookmarkBtn();
    readerModeBtn.disabled = false;
  }
  loadFavicon(tab, decoded); // fire-and-forget; updates the pill once it resolves
  saveTabs();
}

// ---------- Bookmarks + new-tab page ----------
// { url, title, favicon } per entry; favicon is whatever data: URI the tab was
// showing when bookmarked (DEFAULT_FAVICON, or a same-origin one loadFavicon()
// already fetched through the proxy -- never an external image URL, same as
// tab pills already only ever hold data: URIs here).
const BOOKMARKS_KEY = "browserBookmarks";
const BOOKMARK_FOLDERS_KEY = "browserBookmarkFolders";
const BOOKMARKS_MAX = 200;
let bookmarkFolderFilter = "all";

function readBookmarkFolders() {
  try {
    const folders = JSON.parse(window.PrivaStorage.getItem(BOOKMARK_FOLDERS_KEY) || "[]");
    return Array.isArray(folders) ? folders.filter(name => typeof name === "string").slice(0, 50) : [];
  } catch { return []; }
}

function writeBookmarkFolders(folders) {
  try { window.PrivaStorage.setItem(BOOKMARK_FOLDERS_KEY, JSON.stringify([...new Set(folders)].slice(0, 50))); } catch { /* storage unavailable */ }
}

function renderBookmarkFolders() {
  const filter = document.getElementById("bookmarkFolderFilter");
  if (!filter) return;
  const folders = readBookmarkFolders();
  filter.replaceChildren();
  for (const [value, label] of [["all", "All folders"], ["", "Unfiled"], ...folders.map(folder => [folder, folder])]) {
    const option = document.createElement("option"); option.value = value; option.textContent = label; filter.append(option);
  }
  if (!["all", "", ...folders].includes(bookmarkFolderFilter)) bookmarkFolderFilter = "all";
  filter.value = bookmarkFolderFilter;
}

document.getElementById("bookmarkFolderFilter")?.addEventListener("change", event => { bookmarkFolderFilter = event.target.value; renderBookmarks(); });
document.getElementById("bookmarkNewFolder")?.addEventListener("click", () => {
  const name = prompt("Name this bookmark folder")?.trim();
  if (!name) return;
  const folders = readBookmarkFolders();
  if (name.length > 40 || folders.some(folder => folder.toLowerCase() === name.toLowerCase())) { alert("Use a unique folder name of 40 characters or fewer."); return; }
  folders.push(name); writeBookmarkFolders(folders); bookmarkFolderFilter = name; renderBookmarkFolders(); renderBookmarks();
});

function readBookmarks() {
  try {
    const list = JSON.parse(window.PrivaStorage.getItem(BOOKMARKS_KEY) || "[]");
    return Array.isArray(list) ? list.filter((b) => b && typeof b.url === "string") : [];
  } catch {
    return [];
  }
}

function writeBookmarks(list) {
  try {
    window.PrivaStorage.setItem(BOOKMARKS_KEY, JSON.stringify(list.slice(0, BOOKMARKS_MAX)));
  } catch {
    /* storage unavailable: bookmarks just won't persist */
  }
}

const isBookmarked = (url) => !!url && readBookmarks().some((b) => b.url === url);

function toggleBookmark(tab) {
  if (!tab || !tab.realUrl) return;
  const list = readBookmarks();
  const idx = list.findIndex((b) => b.url === tab.realUrl);
  if (idx === -1) {
    list.unshift({
      url: tab.realUrl,
      title: tab.tabEl.querySelector(".browser-tab-title").textContent || hostnameOf(tab.realUrl),
      favicon: tab.tabEl.querySelector(".browser-tab-favicon").src,
    });
  } else {
    list.splice(idx, 1);
  }
  writeBookmarks(list);
  updateBookmarkBtn();
  if (!browserEmpty.hidden) renderBookmarks(); // the new-tab page is showing right now: keep it live
}

function updateBookmarkBtn() {
  const tab = getTab(activeTabId);
  bookmarkBtn.disabled = !(tab && tab.realUrl);
  const on = !!(tab && isBookmarked(tab.realUrl));
  bookmarkBtn.classList.toggle("is-bookmarked", on);
  bookmarkBtn.textContent = on ? "★" : "☆"; // filled / outline star
  bookmarkBtn.title = on ? "Remove bookmark" : "Bookmark this page";
}

// The empty-state page shown for a tab with nothing loaded: your bookmarks if
// you have any (click to open, × to remove), or the plain hint otherwise.
function renderBookmarks() {
  const all = readBookmarks();
  const list = all.filter(bookmark => bookmarkFolderFilter === "all" || (bookmark.folder || "") === bookmarkFolderFilter);
  emptyDefault.hidden = all.length > 0;
  bookmarksPanel.hidden = all.length === 0;
  renderBookmarkFolders();

  bookmarksGrid.replaceChildren();
  for (const b of list) {
    const card = document.createElement("div");
    card.className = "bookmark-card";
    card.tabIndex = 0;
    card.setAttribute("role", "group");
    card.title = b.url;

    const icon = document.createElement("img");
    icon.className = "bookmark-favicon";
    icon.alt = "";
    icon.src = b.favicon || DEFAULT_FAVICON;
    card.appendChild(icon);

    const text = document.createElement("span");
    text.className = "bookmark-text";
    const title = document.createElement("span");
    title.className = "bookmark-title";
    title.textContent = b.title || hostnameOf(b.url); // never innerHTML: page titles are untrusted
    const host = document.createElement("span");
    host.className = "bookmark-host";
    host.textContent = hostnameOf(b.url);
    text.append(title, host);
    card.appendChild(text);

    const open = document.createElement("button"); open.type = "button"; open.className = "bookmark-open";
    open.textContent = "Open"; open.addEventListener("click", () => navigateTab(activeTabId, b.url));
    card.addEventListener("keydown", event => { if (event.key === "Enter" && event.target === card) navigateTab(activeTabId, b.url); });

    const move = document.createElement("select"); move.className = "bookmark-move"; move.setAttribute("aria-label", `Folder for ${b.title || hostnameOf(b.url)}`);
    for (const [value, label] of [["", "Unfiled"], ...readBookmarkFolders().map(folder => [folder, folder])]) {
      const option = document.createElement("option"); option.value = value; option.textContent = label; move.append(option);
    }
    move.value = b.folder || "";
    move.addEventListener("change", () => { const updated = readBookmarks(); const item = updated.find(bookmark => bookmark.url === b.url); if (item) { item.folder = move.value; writeBookmarks(updated); renderBookmarks(); } });

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "bookmark-remove";
    remove.textContent = "×";
    remove.title = "Remove bookmark";
    remove.setAttribute("aria-label", "Remove bookmark");
    remove.addEventListener("click", (e) => {
      e.stopPropagation();
      writeBookmarks(readBookmarks().filter((x) => x.url !== b.url));
      updateBookmarkBtn();
      renderBookmarks();
    });
    card.append(open, move, remove);

    bookmarksGrid.appendChild(card);
  }
}
renderBookmarkFolders();

function createTab(initialTarget, engine, snapshot, activate = true) {
  const id = `tab-${++tabCounter}`;
  engine = engine || enginePicker.value || (splitBrowser ? "scramjet" : "uv"); // "uv" or "scramjet" -- fixed for this tab's life

  const tabEl = document.createElement("div");
  tabEl.className = "browser-tab tab-enter"; // starts hidden, animates in below
  tabEl.dataset.tabId = id;
  tabEl.draggable = true;
  tabEl.innerHTML =
    `<img class="browser-tab-favicon" src="${DEFAULT_FAVICON}" alt="" />` +
    `<span class="browser-tab-title">New Tab</span>` +
    `<button class="browser-tab-close" type="button" title="Close tab">&times;</button>`;
  tabEl.addEventListener("click", (e) => {
    if (e.target.closest(".browser-tab-close")) return;
    setActiveTab(id);
  });
  tabEl.querySelector(".browser-tab-close").addEventListener("click", (e) => {
    e.stopPropagation();
    closeTab(id);
  });
  attachDragHandlers(tabEl, id);
  tabStrip.insertBefore(tabEl, newTabBtn);

  // Two rAFs: first lets the "enter" (hidden) state actually paint, second
  // removes it so the transition to normal state is what animates -- doing
  // this in one frame would skip straight to the end state with no animation.
  requestAnimationFrame(() => {
    requestAnimationFrame(() => tabEl.classList.remove("tab-enter"));
  });

  let iframeEl;
  let scramjetFrame = null;

  if (splitBrowser) {
    iframeEl = document.createElement("iframe");
    iframeEl.className = "browser-frame";
    iframeEl.title = "Proxied browser tab (" + (engine === "uv" ? "Ultraviolet" : "Scramjet") + ")";
    iframeEl.setAttribute("sandbox", "allow-same-origin allow-scripts allow-forms allow-downloads allow-popups");
    iframeEl.hidden = true;
    frameWrap.appendChild(iframeEl);
    const go = url => {
      const target = new URL(url);
      const hash = target.hash ? "#" + encodeURIComponent(target.hash.slice(1)) : "";
      target.hash = "";
      let encoded = encodeURIComponent(target.href);
      if (engine === "uv") encoded = encodeURIComponent([...target.href].map((char, index) =>
        index % 2 ? String.fromCharCode(char.charCodeAt(0) ^ 2) : char).join(""));
      iframeEl.src = splitBrowser + window.PrivaPath("/" + engine + "/service/") + encoded + hash;
    };
    scramjetFrame = { frame: iframeEl, go, reload: () => go(getTab(id).realUrl) };
  } else if (engine === "scramjet" && scramjetController) {
    // Scramjet manages its own iframe creation/navigation/history via this
    // frame object -- .frame is the real underlying <iframe>, which we
    // treat the same as a plain UV iframe everywhere else (hide/show,
    // favicon lookup, removal).
    scramjetFrame = scramjetController.createFrame();
    iframeEl = scramjetFrame.frame;
    iframeEl.className = "browser-frame";
    iframeEl.title = "Proxied browser tab (Scramjet)";
    iframeEl.hidden = true;
    frameWrap.appendChild(iframeEl);
    scramjetFrame.addEventListener("urlchange", (e) => onScramjetUrlChange(id, e.url));
  } else {
    iframeEl = document.createElement("iframe");
    iframeEl.className = "browser-frame";
    iframeEl.title = "Proxied browser tab";
    iframeEl.hidden = true;
    frameWrap.appendChild(iframeEl);
  }
  iframeEl.addEventListener("load", () => onFrameLoad(id));

  const tab = {
    id,
    syncId: snapshot?.syncId || globalThis.crypto?.randomUUID?.(),
    tabEl,
    iframeEl,
    engine: splitBrowser ? engine : scramjetFrame ? "scramjet" : "uv",
    scramjetFrame,
    realUrl: null,
    history: snapshot?.history?.slice() || [],
    historyIndex: snapshot?.historyIndex ?? -1,
    suppressHistoryPush: false,
    loading: false,
  };
  tabs.push(tab);
  if (activate || !activeTabId) setActiveTab(id);

  if (initialTarget) navigateTab(id, initialTarget);
  return tab;
}

function setActiveTab(id) {
  if (readerOpen) closeReaderMode();
  activeTabId = id;
  tabs.forEach((t) => {
    const isActive = t.id === id;
    t.tabEl.classList.toggle("is-active", isActive);
    t.iframeEl.hidden = !isActive;
  });

  const tab = getTab(id);
  if (tab && tab.realUrl) {
    urlInput.value = addressLabel(tab.realUrl);
    browserEmpty.hidden = true;
    browserEmpty.style.display = "none";
  } else {
    urlInput.value = "";
    browserEmpty.hidden = false;
    browserEmpty.style.display = "";
    renderBookmarks();
  }
  updateNavButtons();
  updateBookmarkBtn();
  readerModeBtn.disabled = !(tab && tab.realUrl && !isSearchPageUrl(tab.realUrl));
  saveTabs();
}

bookmarkBtn.addEventListener("click", () => toggleBookmark(getTab(activeTabId)));

function closeTab(id) {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx === -1) return;

  const [tab] = tabs.splice(idx, 1); // remove from state immediately
  clearTimeout(tab.loadTimer);
  if (tab.realUrl && safeSavedUrl(tab.realUrl)) {
    closedTabs.push(tabSnapshot(tab));
    if (closedTabs.length > 10) closedTabs.shift();
    reopenTabBtn.disabled = false;
  }
  saveTabs();

  // Animate the pill out, then actually remove the DOM nodes once the
  // transition finishes (with a timeout fallback in case it doesn't fire).
  tab.tabEl.classList.add("tab-exit");
  const cleanup = () => {
    tab.tabEl.remove();
    tab.iframeEl.remove();
  };
  tab.tabEl.addEventListener("transitionend", cleanup, { once: true });
  setTimeout(cleanup, 220);

  if (tabs.length === 0) {
    createTab(); // always keep at least one tab open
    return;
  }
  if (activeTabId === id) {
    const next = tabs[idx] || tabs[idx - 1];
    setActiveTab(next.id);
  }
}

function setTabFavicon(tab, src) {
  const img = tab.tabEl.querySelector(".browser-tab-favicon");
  if (img) img.src = src;
}

// Marks a tab as loading (or not): drives the spinner ring around its favicon
// (pure CSS, see .browser-tab.is-loading) and, for the active tab, the
// Reload/Stop button. Only our own navigations (address bar, back/forward,
// reload) set this -- a link clicked *inside* a proxied page still updates the
// address bar and history once it lands (see onFrameLoad/onScramjetUrlChange),
// it just doesn't show a transient spinner for that step, the same for both
// engines.
function setTabLoading(tab, loading) {
  clearTimeout(tab.loadTimer);
  tab.loading = loading;
  tab.tabEl.classList.toggle("is-loading", loading);
  if (loading) tab.loadTimer = setTimeout(() => {
    if (!tab.loading) return;
    reportBrowserIssue("A page is still loading after 30 seconds. Check proxy health or try Reload.");
  }, 30000);
  if (tab.id === activeTabId) updateNavButtons();
}

function reloadTab(tab) {
  if (!tab || !tab.realUrl) return;
  setTabLoading(tab, true);
  if (isSearchPageUrl(tab.realUrl)) {
    tab.iframeEl.contentWindow.location.reload();
  } else if (splitBrowser || tab.engine === "scramjet") {
    tab.scramjetFrame.reload();
  } else {
    try {
      // Same-origin (UV proxies everything onto our own origin), and unlike
      // re-assigning iframeEl.src to the same string, this reliably reloads.
      tab.iframeEl.contentWindow.location.reload();
    } catch {
      // contentWindow was somehow inaccessible: re-assigning src to the SAME
      // encoded URL string is a no-op in most browsers (no navigation, no
      // 'load' event), which would leave setTabLoading(true) above stuck
      // forever. Force an actual navigation via a real URL change first.
      tab.iframeEl.src = "about:blank";
      setTimeout(() => {
        setTabLoading(tab, true); // the about:blank load already cleared it
        tab.iframeEl.src = __uv$config.prefix + __uv$config.encodeUrl(tab.realUrl);
      }, 0);
    }
  }
}

function stopTab(tab) {
  if (!tab) return;
  try {
    tab.iframeEl.contentWindow.stop();
  } catch {
    // Cross-origin or already gone; nothing more we can do.
  }
  setTabLoading(tab, false);
}

// Fetches the page's favicon from *inside* the already-proxied iframe
// context (not the parent page) so the request goes through the proxy
// like everything else, rather than the browser hitting the real site
// directly and leaking that the person is visiting it.
async function loadFavicon(tab, decodedUrl) {
  try {
    const doc = tab.iframeEl.contentDocument;
    const win = tab.iframeEl.contentWindow;
    if (!doc || !win) return;

    // Ultraviolet already rewrites <link rel="icon"> hrefs found in the
    // page to same-origin proxied URLs -- if one exists, it just works.
    let iconHref = doc.querySelector('link[rel~="icon"]')?.href;

    if (!iconHref) {
      // No explicit <link>; fall back to the conventional /favicon.ico,
      // encoding it the way whichever engine this tab uses expects.
      const fallbackReal = new URL("/favicon.ico", decodedUrl).href;
      if (tab.engine === "scramjet" && scramjetController) {
        iconHref = new URL(scramjetController.encodeUrl(fallbackReal), win.location.origin).href;
      } else {
        iconHref = new URL(
          __uv$config.prefix + __uv$config.encodeUrl(fallbackReal),
          win.location.origin
        ).href;
      }
    }

    const res = await win.fetch(iconHref);
    if (!res.ok) return;
    const blob = await res.blob();
    if (!blob.type.startsWith("image/")) return;

    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });

    // Guard against a slow fetch resolving after the tab already moved on
    // to a different page.
    if (tab.realUrl === decodedUrl) setTabFavicon(tab, dataUrl);
  } catch {
    // No favicon, blocked, or failed to fetch -- just keep the default.
  }
}

async function navigateTab(id, rawTarget) {
  if (readerOpen) closeReaderMode();
  const tab = getTab(id);
  if (!tab) return;
  const target = normalizeUrl(rawTarget);
  if (!target) return;
  const localSearch = isSearchPageUrl(target);
  // Also gates early address-bar submissions and bookmarks, not just restoration.
  const ready = localSearch || await (tab.engine === "scramjet" ? scramjetReady : uvReady);
  if (!ready || getTab(id) !== tab) return;

  const label = addressLabel(target);
  tab.tabEl.querySelector(".browser-tab-title").textContent = localSearch ? `Search: ${label}` : hostnameOf(target);
  tab.tabEl.querySelector(".browser-tab-close").setAttribute("aria-label", `Close tab: ${localSearch ? `Search: ${label}` : hostnameOf(target)}`);
  setTabFavicon(tab, DEFAULT_FAVICON);
  // Set before setTabLoading()/pushHistory() below (both can call updateNavButtons(),
  // which reads tab.realUrl to decide whether Reload/Stop is enabled): a brand-new
  // tab's realUrl is still null at this point otherwise, so the very first
  // navigation would show a Stop button the person can't actually click.
  tab.realUrl = target; // optimistic; corrected once the navigation actually resolves
  setTabLoading(tab, true);

  if (localSearch) {
    tab.iframeEl.src = target;
    pushHistory(tab, target);
  } else if (splitBrowser || tab.engine === "scramjet") {
    tab.scramjetFrame.go(target); // urlchange listener handles the rest
  } else {
    tab.iframeEl.src = __uv$config.prefix + __uv$config.encodeUrl(target);
    pushHistory(tab, target);
  }

  if (tab.id === activeTabId) {
    urlInput.value = localSearch ? label : target;
    browserEmpty.hidden = true;
    browserEmpty.style.display = "none";
    updateBookmarkBtn();
    readerModeBtn.disabled = localSearch;
  }
}

window.addEventListener("privaproxy-open-url", event => {
  if (typeof event.detail?.url === "string") navigateTab(activeTabId, event.detail.url);
});

// Our own per-tab history stack -- deliberately NOT using either engine's
// native back()/forward(). Browsers merge iframe navigations into the
// tab's overall "joint session history", so calling those natively bleeds
// past the proxy once a tab's own steps run out and starts navigating the
// real browser tab -- true for a raw iframe's history.back(), and equally
// true for Scramjet's ScramjetFrame.back()/forward(), which (checked in
// its source) just calls the same native contentWindow.history APIs under
// the hood. Tracking it ourselves avoids that entirely for both engines,
// at the minor cost of a fresh load (no scroll/state restore) each time
// you go back or forward.
function pushHistory(tab, url) {
  if (tab.history[tab.historyIndex] === url) return; // no-op re-navigation
  tab.history = tab.history.slice(0, tab.historyIndex + 1);
  tab.history.push(url);
  if (tab.history.length > HISTORY_MAX) tab.history.shift();
  tab.historyIndex = tab.history.length - 1;
  if (tab.id === activeTabId) updateNavButtons();
  saveTabs();
}

function goHistory(tab, direction) {
  const newIndex = tab.historyIndex + direction;
  if (newIndex < 0 || newIndex >= tab.history.length) return;
  tab.historyIndex = newIndex;

  const target = tab.history[newIndex];
  tab.suppressHistoryPush = true;
  const localSearch = isSearchPageUrl(target);
  const label = addressLabel(target);
  tab.tabEl.querySelector(".browser-tab-title").textContent = localSearch ? `Search: ${label}` : hostnameOf(target);
  tab.tabEl.querySelector(".browser-tab-close").setAttribute("aria-label", `Close tab: ${localSearch ? `Search: ${label}` : hostnameOf(target)}`);
  setTabFavicon(tab, DEFAULT_FAVICON);
  setTabLoading(tab, true);

  if (localSearch) {
    tab.iframeEl.src = target;
  } else if (splitBrowser || tab.engine === "scramjet") {
    tab.scramjetFrame.go(target); // NOT .back()/.forward() -- see comment above
  } else {
    tab.iframeEl.src = __uv$config.prefix + __uv$config.encodeUrl(target);
  }
  tab.realUrl = target;
  saveTabs();

  if (tab.id === activeTabId) {
    urlInput.value = localSearch ? label : target;
    updateNavButtons();
    updateBookmarkBtn();
  }
}

function updateNavButtons() {
  const tab = getTab(activeTabId);
  backBtn.disabled = !(tab && tab.historyIndex > 0);
  forwardBtn.disabled = !(tab && tab.historyIndex < tab.history.length - 1);

  reloadBtn.disabled = !(tab && tab.realUrl);
  browserFullscreenBtn.disabled = !(tab && tab.realUrl && frameWrap.requestFullscreen && document.fullscreenEnabled);
  const loading = !!(tab && tab.loading);
  reloadBtn.textContent = loading ? "✕" : "↻"; // stop (✕) / reload (↻)
  reloadBtn.title = loading ? "Stop" : "Reload";
}

// Fires on every navigation inside a UV-proxied page too (not just the
// first load), since the iframe re-fires "load" on internal navigation --
// this is what keeps the address bar in sync as the person clicks around.
function onFrameLoad(id) {
  const tab = getTab(id);
  if (!tab) return;
  setTabLoading(tab, false);

  const decoded = !splitBrowser && tab.engine === "uv" ? decodeFrameUrl(tab.iframeEl.contentWindow) : null;
  if (decoded) {
    applyDecodedUrl(tab, decoded);

    if (tab.suppressHistoryPush) {
      // This load was caused by our own goHistory(), not a real new
      // navigation -- don't push another entry for it.
      tab.suppressHistoryPush = false;
    } else {
      // Covers link clicks made *inside* the proxied page, which never go
      // through navigateTab() -- this is what makes in-page browsing
      // history work, not just address-bar navigations.
      pushHistory(tab, decoded);
    }
    // Fragment navigation does not reload an iframe; native history traversal
    // can also change its URL without a new document.
    const syncLocation = () => {
      const url = decodeFrameUrl(tab.iframeEl.contentWindow);
      if (url) { applyDecodedUrl(tab, url); pushHistory(tab, url); }
    };
    tab.iframeEl.contentWindow.addEventListener("hashchange", syncLocation);
    tab.iframeEl.contentWindow.addEventListener("popstate", syncLocation);
  }
  if (tab.engine === "scramjet" && tab.realUrl && !isSearchPageUrl(tab.realUrl)) loadFavicon(tab, tab.realUrl);

  try {
    const doc = tab.iframeEl.contentDocument;
    window.PrivaDownloads?.attach(doc, href => {
      const linked = new URL(href, location.origin);
      if (!splitBrowser && tab.engine === "uv" && linked.pathname.startsWith(__uv$config.prefix)) {
        return __uv$config.decodeUrl(linked.pathname.slice(__uv$config.prefix.length) + linked.search) + linked.hash;
      }
      if (tab.engine === "scramjet" && scramjetController?.decodeUrl) return scramjetController.decodeUrl(linked.href);
      return null;
    });
  } catch { /* Cross-origin browser frames cannot be inspected. */ }

  try {
    const title = tab.iframeEl.contentDocument?.title;
    if (title) {
      const label = isSearchPageUrl(tab.realUrl) ? `Search: ${addressLabel(tab.realUrl)}` : title;
      tab.tabEl.querySelector(".browser-tab-title").textContent = label;
      tab.tabEl.querySelector(".browser-tab-close").setAttribute("aria-label", `Close tab: ${label}`);
    }
  } catch {
    // Some pages briefly land on about:blank mid-navigation; ignore.
  }

  if (tab.id === activeTabId) updateNavButtons();
}

// Scramjet's equivalent of onFrameLoad -- it tells us the real URL
// directly via the event, so there's no manual decoding step. It also
// fires for programmatic navigation we triggered ourselves via goHistory(),
// so it needs the same suppressHistoryPush guard the UV path uses to
// avoid double-pushing into our own history stack (see the comment on
// pushHistory for why we maintain this ourselves rather than trusting
// Scramjet's native back()/forward()).
function onScramjetUrlChange(id, url) {
  const tab = getTab(id);
  if (!tab || !url) return;
  setTabLoading(tab, false);

  applyDecodedUrl(tab, url);

  if (tab.suppressHistoryPush) {
    tab.suppressHistoryPush = false;
  } else {
    pushHistory(tab, url);
  }

  try {
    const title = tab.iframeEl.contentDocument?.title;
    if (title) {
      tab.tabEl.querySelector(".browser-tab-title").textContent = title;
      tab.tabEl.querySelector(".browser-tab-close").setAttribute("aria-label", `Close tab: ${title}`);
    }
  } catch {
    // Ignore -- same mid-navigation edge case as the UV path.
  }

  if (tab.id === activeTabId) updateNavButtons();
}

if (splitBrowser) window.addEventListener("message", event => {
  if (event.origin !== splitBrowser) return;
  const tab = tabs.find(current => current.iframeEl.contentWindow === event.source);
  if (!tab) return;
  if (event.data?.privaproxy === "navigation" && safeSavedUrl(event.data.url)) {
    onScramjetUrlChange(tab.id, event.data.url);
  }
  if (event.data?.privaproxy === "site-sync" && tab.id === activeTabId) {
    if (event.data.state === "conflict") proxyMessage("This site changed on another device. The saved values were restored.");
    if (event.data.state === "pending") proxyMessage("Could not sync this site's data yet.");
    if (event.data.state === "saved") proxyMessage("");
  }
});

newTabBtn.addEventListener("click", () => createTab());
function reopenClosedTab() {
  const snapshot = closedTabs.pop();
  if (!snapshot) return;
  reopenTabBtn.disabled = closedTabs.length === 0;
  const engine = snapshot.engine === "scramjet" && scramjetOption.disabled ? "uv" : snapshot.engine;
  createTab(snapshot.url, engine, { ...snapshot, syncId: undefined });
}
reopenTabBtn.addEventListener("click", reopenClosedTab);
const tabSearchDialog = document.getElementById("tabSearchDialog");
const tabSearchInput = document.getElementById("tabSearchInput");
const tabSearchResults = document.getElementById("tabSearchResults");
function renderTabSearch() {
  const query = tabSearchInput.value.trim().toLocaleLowerCase();
  const matches = tabs.filter(tab => {
    const title = tab.tabEl.querySelector(".browser-tab-title").textContent;
    return `${title} ${tab.realUrl || ""}`.toLocaleLowerCase().includes(query);
  });
  const rows = matches.map(tab => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "option");
    button.setAttribute("aria-selected", String(tab.id === activeTabId));
    const title = document.createElement("span");
    title.textContent = tab.tabEl.querySelector(".browser-tab-title").textContent || "New tab";
    const url = document.createElement("small");
    url.textContent = tab.realUrl || "New tab";
    button.append(title, url);
    button.addEventListener("click", () => {
      document.querySelector('.tab[data-view="browser"]')?.click();
      setActiveTab(tab.id);
      tabSearchDialog.close();
    });
    item.append(button);
    return item;
  });
  if (!rows.length) {
    const empty = document.createElement("li");
    empty.className = "status-muted";
    empty.textContent = "No matching tabs.";
    rows.push(empty);
  }
  tabSearchResults.replaceChildren(...rows);
}
function openTabSearch() {
  if (typeof tabSearchDialog.showModal !== "function") return;
  renderTabSearch();
  tabSearchDialog.showModal();
  tabSearchInput.value = "";
  renderTabSearch();
  tabSearchInput.focus();
}
document.getElementById("tabSearchBtn").addEventListener("click", openTabSearch);
tabSearchInput.addEventListener("input", renderTabSearch);
tabSearchInput.addEventListener("keydown", event => {
  if (event.key === "Enter") {
    const first = tabSearchResults.querySelector("button");
    if (first) { event.preventDefault(); first.click(); }
  }
});
document.addEventListener("keydown", (event) => {
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "a") {
    event.preventDefault();
    openTabSearch();
    return;
  }
  if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === "t" && document.getElementById("view-browser").classList.contains("is-active")) {
    event.preventDefault();
    createTab();
    return;
  }
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "t" &&
      document.getElementById("view-browser").classList.contains("is-active") && closedTabs.length) {
    event.preventDefault();
    reopenClosedTab();
  }
});

const backBtn = document.getElementById("backBtn");
const forwardBtn = document.getElementById("forwardBtn");
const reloadBtn = document.getElementById("reloadBtn");

backBtn.addEventListener("click", () => {
  const tab = getTab(activeTabId);
  if (tab) goHistory(tab, -1);
});
forwardBtn.addEventListener("click", () => {
  const tab = getTab(activeTabId);
  if (tab) goHistory(tab, 1);
});
reloadBtn.addEventListener("click", () => {
  const tab = getTab(activeTabId);
  if (!tab) return;
  if (tab.loading) stopTab(tab);
  else reloadTab(tab);
});

browseForm.addEventListener("submit", (e) => {
  e.preventDefault();
  window.privasearchUi?.recordSearch(urlInput.value);
  // With PrivaSearch selected, a typed search phrase (never a URL) is answered by the Search view instead of the proxied DuckDuckGo page.
  if (window.privasearchUi?.handleAddressBar(urlInput.value)) return;
  if (!activeTabId) {
    createTab(urlInput.value);
    return;
  }
  navigateTab(activeTabId, urlInput.value);
});

// Hand-off for the Search view (public/js/privasearch.js): show a result, or an external engine search, in the proxied browser. Always through the proxy.
window.privaproxyBrowse = (target) => {
  document.querySelector('.tab[data-view="browser"]')?.click();
  if (!activeTabId) createTab(target);
  else navigateTab(activeTabId, target);
};

window.privaproxySearch = (query) => {
  const trimmed = String(query ?? "").trim().slice(0, 200);
  if (!trimmed) return;
  const target = new URL(`${window.PrivaPath("/search.html")}?q=${encodeURIComponent(trimmed)}`, location.href).href;
  document.querySelector('.tab[data-view="browser"]')?.click();
  if (!activeTabId) createTab(target);
  else navigateTab(activeTabId, target);
};

restoreTabs().finally(() => {
  lastTabSnapshot = JSON.stringify({ tabs: tabs.filter(t => t.realUrl).slice(-TABS_MAX).map(tabSnapshot) });
  restoringTabs = false;
  addMissingSyncedTabs();
});
