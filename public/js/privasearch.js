"use strict";
// Search engine choice and address-bar handoff to the browser's PrivaSearch page.
//
// Account settings pick the engine for typed searches. PrivaSearch results are
// loaded by a local page inside a normal browser tab.
(() => {
  const ENGINE_KEY = "privaproxy.searchEngine";
  const SEARCH_URLS = Object.freeze({
    duckduckgo: "https://duckduckgo.com/html/?q=",
    google: "https://www.google.com/search?q=",
    bing: "https://www.bing.com/search?q=",
    brave: "https://search.brave.com/search?q=",
    ecosia: "https://www.ecosia.org/search?q=",
  });
  const ENGINES = [...Object.keys(SEARCH_URLS), "privasearch"];

  /** True for what the address bar treats as a search phrase rather than an address (the same rule as normalizeUrl in app.js). */
  function isSearchPhrase(raw) {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed) return false;
    const looksLikeUrl = !/\s/.test(trimmed) && (/^https?:\/\//i.test(trimmed) || /^[\w-]+(\.[\w-]+)+/.test(trimmed));
    if (looksLikeUrl) { try { new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`); return false; } catch { /* malformed: a search */ } }
    return true;
  }
  const $ = (id) => document.getElementById(id);
  const suggestionList = $("searchSuggestions");

  let engine = "duckduckgo", enabled = false;
  const saved = () => { try { const v = window.PrivaStorage.getItem(ENGINE_KEY); return ENGINES.includes(v) ? v : null; } catch { return null; } };
  const remember = (value) => { try { window.PrivaStorage.setItem(ENGINE_KEY, value); } catch { /* the choice just is not remembered */ } };
  const HISTORY_KEY = "privaproxy.searchHistory";
  function searchHistory() {
    try {
      const values = JSON.parse(window.PrivaStorage.getItem(HISTORY_KEY) || "[]");
      return Array.isArray(values) ? values.filter(value => typeof value === "string" && value.trim() && value.length <= 200).slice(0, 12) : [];
    } catch { return []; }
  }
  function renderSuggestions() {
    if (!suggestionList) return;
    suggestionList.replaceChildren(...searchHistory().map(query => {
      const option = document.createElement("option");
      option.value = query;
      return option;
    }));
  }
  function recordSearch(value) {
    const query = String(value ?? "").trim().slice(0, 200);
    if (!query || !isSearchPhrase(query)) return;
    try { window.PrivaStorage.setItem(HISTORY_KEY, JSON.stringify([query, ...searchHistory().filter(item => item.toLocaleLowerCase() !== query.toLocaleLowerCase())].slice(0, 12))); }
    catch { /* search continues if the account history is unavailable */ }
    renderSuggestions();
  }

  function setEngine(value, persist = true) {
    engine = ENGINES.includes(value) && (value !== "privasearch" || enabled) ? value : "duckduckgo";
    if (persist) remember(engine);
  }
  function searchUrl(query) {
    if (engine === "privasearch") {
      return new URL(`${window.PrivaPath("/search.html")}?q=${encodeURIComponent(String(query).trim())}`, location.href).href;
    }
    return `${SEARCH_URLS[engine] || SEARCH_URLS.duckduckgo}${encodeURIComponent(String(query).trim())}`;
  }

  function run(query) {
    const q = String(query ?? "").trim().slice(0, 200);
    if (!q) return;
    recordSearch(q);
    if (engine === "privasearch") window.privaproxySearch?.(q);
    else window.privaproxyBrowse?.(searchUrl(q)); // external engines open through the browser proxy
  }

  /** The browser address bar calls this; true means it handled the input (a search phrase with PrivaSearch selected). */
  function handleAddressBar(value) {
    if (engine !== "privasearch" || !isSearchPhrase(value)) return false;
    run(value);
    return true;
  }

  window.addEventListener("storage", event => {
    if (event.key === ENGINE_KEY) setEngine(saved() || "duckduckgo", false);
    if (event.key === HISTORY_KEY) renderSuggestions();
  });
  $("urlInput")?.addEventListener("focus", renderSuggestions);
  renderSuggestions();

  // Apply the saved account choice only when PrivaSearch is configured.
  async function init() {
    setEngine(saved() || "duckduckgo", false);
    try {
      const response = await fetch(window.PrivaPath("/api/privasearch/config"));
      enabled = response.ok && (await response.json()).enabled === true;
    } catch { enabled = false; }
    setEngine(saved() || "duckduckgo", false);
  }

  globalThis.privasearchUi = { handleAddressBar, isSearchPhrase, recordSearch, setEngine, searchUrl, run, get engine() { return engine; }, ready: init() };
})();
