"use strict";

(() => {
  if (window.PrivaSplit && !window.PrivaAccountBootstrap?.user) {
    location.replace(window.PrivaPath("/login"));
    return;
  }
  const form = document.getElementById("psForm");
  const input = document.getElementById("psInput");
  const status = document.getElementById("psStatus");
  const list = document.getElementById("psResults");
  const more = document.getElementById("psMore");
  const PAGE = 10, POLL_MS = 4000, MAX_POLLS = 8;
  let sequence = 0, polls = 0, pollTimer = null, current = null, query = "";

  const age = fetchedAt => {
    if (!fetchedAt) return "";
    const days = Math.floor((Date.now() - fetchedAt) / 86400000);
    return days < 1 ? "fetched today" : days === 1 ? "fetched yesterday" : days < 60 ? `fetched ${days} days ago` : `fetched ${Math.round(days / 30)} months ago`;
  };
  const setStatus = (message, kind) => {
    status.hidden = !message;
    status.textContent = message || "";
    if (kind) status.dataset.kind = kind;
    else delete status.dataset.kind;
  };
  function statusFor(data) {
    const { crawl, index, total } = data;
    if (total === 0) {
      if (crawl.state === "scheduled") return ["No indexed results yet. PrivaSearch started crawling for this query; results will appear here as pages are indexed.", "info"];
      if (crawl.state === "cooldown") return ["No indexed results yet. PrivaSearch is already crawling for this query or tried recently; results will appear here as pages are indexed.", "info"];
      if (crawl.state === "disabled") return ["No indexed results for this query, and crawling is turned off on this PrivaSearch server.", "info"];
      return ["No indexed results yet for this query.", "info"];
    }
    if (crawl.state === "scheduled") return ["Expanding the PrivaSearch index for this query.", "info"];
    if (index.state === "partial" && crawl.state === "cooldown") return ["Only a few results are indexed so far; PrivaSearch is still expanding its index.", "info"];
    return ["", ""];
  }
  function errorMessage(code) {
    return ({
      NOT_CONFIGURED: "PrivaSearch is not configured on this server.",
      RATE_LIMITED: "Too many searches in a short time. Wait a minute and try again.",
      UPSTREAM_REFUSED: "This server could not authenticate to PrivaSearch. Check its PrivaSearch settings.",
      TIMEOUT: "PrivaSearch took too long to answer. Try again in a moment.",
    })[code] || "PrivaSearch is temporarily unavailable. Try again in a moment.";
  }
  function renderHit(hit) {
    const item = document.createElement("li"); item.className = "ps-hit";
    const title = document.createElement("a"); title.className = "ps-title";
    title.textContent = String(hit.title || hit.url).slice(0, 300); title.href = "#"; title.rel = "noopener noreferrer";
    title.addEventListener("click", event => {
      event.preventDefault();
      try {
        const url = new URL(hit.url);
        if (["http:", "https:"].includes(url.protocol)) window.parent.privaproxyBrowse?.(url.href);
      } catch { /* ignore invalid result URLs */ }
    });
    let where = String(hit.url || "");
    try { const u = new URL(hit.url); where = `${u.hostname}${u.pathname === "/" ? "" : u.pathname}`; } catch { /* show the bounded value */ }
    const url = document.createElement("div"); url.className = "ps-url"; url.textContent = where.slice(0, 200);
    const snippet = document.createElement("p"); snippet.className = "ps-snippet"; snippet.textContent = String(hit.snippet || "").slice(0, 500);
    const metaText = [hit.totalTerms > 1 && hit.matchedTerms < hit.totalTerms ? `matches ${hit.matchedTerms} of ${hit.totalTerms} words` : "", age(hit.fetchedAt)].filter(Boolean).join(" · ");
    item.append(title, url, snippet);
    if (metaText) { const meta = document.createElement("div"); meta.className = "ps-meta"; meta.textContent = metaText; item.append(meta); }
    return item;
  }
  function render(data, append = false) {
    if (!append) list.replaceChildren();
    for (const hit of data.hits) list.appendChild(renderHit(hit));
    more.hidden = !(data.offset + data.hits.length < data.total);
  }
  async function search(offset = 0, poll = false) {
    const mine = ++sequence;
    clearTimeout(pollTimer);
    if (!poll && offset === 0) {
      current = null; polls = 0; list.replaceChildren(); more.hidden = true;
      setStatus("Searching PrivaSearch…", "info");
    }
    let response, body;
    try {
      response = await fetch(window.PrivaPath(`/api/privasearch/search?q=${encodeURIComponent(query)}&offset=${offset}&limit=${PAGE}`));
      body = await response.json();
    } catch { if (mine === sequence) setStatus(errorMessage("UNAVAILABLE"), "error"); return; }
    if (mine !== sequence) return;
    if (!response.ok || !body || !Array.isArray(body.hits)) { setStatus(errorMessage(body?.error), "error"); return; }
    if (offset === 0) {
      const changed = !current || current.total !== body.total;
      current = body;
      if (!poll || changed) render(body);
      else more.hidden = !(body.offset + body.hits.length < body.total);
    } else {
      current = { ...body, hits: (current?.hits || []).concat(body.hits) };
      render(body, true);
    }
    const [message, kind] = statusFor(body); setStatus(message, kind);
    if (offset === 0 && body.index.state !== "ready" && ["scheduled", "cooldown"].includes(body.crawl.state) && polls < MAX_POLLS) {
      polls++;
      pollTimer = setTimeout(() => { if (input.value.trim() === query) search(0, true); }, POLL_MS);
    }
  }
  function start(rawQuery) {
    query = String(rawQuery || "").trim().slice(0, 200);
    if (!query) return;
    input.value = query;
    window.parent.privasearchUi?.recordSearch(query);
    search();
  }
  form.addEventListener("submit", event => {
    event.preventDefault();
    const next = input.value.trim().slice(0, 200);
    if (next) window.parent.privaproxySearch?.(next);
  });
  more.addEventListener("click", () => { if (current) search(current.hits.length); });
  start(new URLSearchParams(location.search).get("q"));
})();
