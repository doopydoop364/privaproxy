// YouTube view: search, a custom player, and a simple queue.
// Talks only to our own server (/api/youtube/*), which runs yt-dlp locally.
// All user/remote text is inserted with textContent (never innerHTML).
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const view = $("view-youtube");
  const form = $("ytSearchForm");
  const input = $("ytSearchInput");
  const banner = $("ytBanner");
  const feedTabs = $("ytFeedTabs");
  const feedsEl = $("ytFeeds");
  const clearHistoryBtn = $("ytClearHistory");
  const saveVideoBtn = $("ytSaveVideo");
  const homeAlgoSel = $("ytHomeAlgo");
  const playerWrap = $("ytPlayerWrap");
  const player = $("ytPlayer");
  const video = $("ytVideo");
  if (window.PrivaSplit) video.crossOrigin = "use-credentials";
  const spinner = $("ytSpinner");
  const playerMsg = $("ytPlayerMsg");
  const seek = $("ytSeek");
  const playBtn = $("ytPlayBtn");
  const nextBtn = $("ytNextBtn");
  const muteBtn = $("ytMuteBtn");
  const volume = $("ytVolume");
  const timeEl = $("ytTime");
  const goLiveBtn = $("ytGoLive");
  const speedSel = $("ytSpeed");
  const qualitySel = $("ytQuality");
  const fsBtn = $("ytFullscreen");
  const captionSel = $("ytCaptions");
  const loopBtn = $("ytLoop");
  const pipBtn = $("ytPip");
  const theaterBtn = $("ytTheater");
  const sponsorBox = $("ytSponsor");
  const subBtn = $("ytSubBtn");
  const channelIcon = $("ytChannelIcon");
  const metaEl = $("ytMeta");
  const ccStyleBtn = $("ytCaptionStyleBtn");
  const ccPanel = $("ytCaptionPanel");
  const closeBtn = $("ytClose");
  const titleEl = $("ytTitle");
  const channelEl = $("ytChannel");
  const queueWrap = $("ytQueue");
  const queueList = $("ytQueueList");
  const queueClear = $("ytQueueClear");

  // ---------- small helpers ----------

  const { fmtTime, fmtViews, fmtSubscribers, timeAgo, safeImageUrl, channelImagePath } = window.YtPure;

  const ICONS = {
    loop: '<path d="M7 7h10v3l4-4-4-4v3H5v6h2zM17 17H7v-3l-4 4 4 4v-3h12v-6h-2z"/>',
    pip: '<path d="M19 7h-8v6h8zM21 3H3a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h18a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm0 16H3V5h18z"/>',
    theater: '<path d="M19 6H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2zm0 10H5V8h14z"/>',
    play: '<path d="M8 5v14l11-7z"/>',
    pause: '<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>',
    next: '<path d="M6 6l8.5 6L6 18zM16 6h2v12h-2z"/>',
    volume: '<path d="M3 9v6h4l5 4V5L7 9zM16.5 12a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4z"/>',
    muted: '<path d="M3 9v6h4l5 4V5L7 9zM16 9.4 17.4 8l2.1 2.1L21.6 8 23 9.4l-2.1 2.1L23 13.6 21.6 15l-2.1-2.1L17.4 15 16 13.6l2.1-2.1z"/>',
    fullscreen: '<path d="M4 4h6v2H6v4H4zM14 4h6v6h-2V6h-4zM4 14h2v4h4v2H4zM18 14h2v6h-6v-2h4z"/>',
    exitFullscreen: '<path d="M8 4h2v6H4V8h4zM14 4h2v4h4v2h-6zM4 14h6v6H8v-4H4zM14 14h6v2h-4v4h-2z"/>',
  };
  const setIcon = (btn, name) => {
    btn.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${ICONS[name]}</svg>`;
  };

  const store = {
    get(key, fallback) {
      try {
        const v = window.PrivaStorage.getItem(key);
        return v === null ? fallback : JSON.parse(v);
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      try {
        window.PrivaStorage.setItem(key, JSON.stringify(value));
      } catch {
        /* storage unavailable: preferences just won't persist */
      }
    },
  };

  const safeThumb = safeImageUrl; // local thumbnail and channel-image routes only

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  class ApiError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }

  async function api(path, options) {
    let res;
    try {
      res = await fetch(path, options);
    } catch {
      throw new ApiError("network", "Couldn't reach the privaproxy server.");
    }
    let body = null;
    try {
      body = await res.json();
    } catch {
      /* non-JSON error body */
    }
    if (!res.ok) throw new ApiError((body && body.error) || `http_${res.status}`, (body && body.message) || `Server returned ${res.status}.`);
    return body;
  }

  function showBanner(text) {
    banner.textContent = text;
    banner.dataset.kind = "error";
    banner.hidden = false;
  }
  const hideBanner = () => {
    banner.hidden = true;
  };

  // ---------- watch history (stays in this browser; the server keeps none) ----------

  const HISTORY_KEY = "ytHistory";
  const HISTORY_MAX = 100;
  const HOME_SEEDS = 4; // how many recent videos the Home feed is built from
  const HOME_EMPTY_TEXT = "Recommendations appear here once you've watched a few videos. Search for something to get started.";
  const REC_KEY = "ytRecommendations";
  const rec = window.YtRecommendations;
  const readRecommendations = () => rec.normalizeState(store.get(REC_KEY, {}));
  let watchSession = null;

  function readHistory() {
    const h = store.get(HISTORY_KEY, []);
    return window.YtPure.mergeHistory([], h, HISTORY_MAX);
  }
  function recordHistory(entry) {
    const item = {
      id: entry.id,
      title: entry.title,
      author: entry.author || "",
      thumbnail: entry.thumbnail || "",
      duration: entry.duration == null ? null : entry.duration,
      channelId: current.info?.channelId || entry.channelId || "",
      watchedAt: Date.now(),
    };
    store.set(HISTORY_KEY, [item, ...readHistory().filter((h) => h.id !== item.id)].slice(0, HISTORY_MAX));
  }
  // ---------- known channels (name + icon), remembered as you browse ----------

  const CHANNELS_KEY = "ytChannelInfo";
  const CHANNELS_MAX = 300;
  const knownChannels = () => {
    const m = store.get(CHANNELS_KEY, {});
    return m && typeof m === "object" && !Array.isArray(m) ? m : {};
  };
  const channelInfo = (id) => (id ? knownChannels()[id] || null : null);
  // The URL of a known channel's icon (or ""): always our own route, derived from the id, so
  // icons saved by older versions (direct Google URLs) keep working without contacting Google.
  const knownIcon = (id) => {
    const c = channelInfo(id);
    return c && c.icon ? channelImagePath(id, "avatar") : "";
  };
  // Decoration that may fail to load (blocked, channel has none): remove rather than show a broken image.
  const dropOnError = (img) => img.addEventListener("error", () => img.remove());

  function rememberChannel(meta) {
    if (!meta || !meta.id) return;
    const all = knownChannels();
    const prev = all[meta.id] || {};
    delete all[meta.id]; // re-insert so the most recently seen channels are kept when trimming
    all[meta.id] = { name: meta.name || prev.name || "", icon: safeImageUrl(meta.avatar) || prev.icon || "" };
    for (const k of Object.keys(all).slice(0, Math.max(0, Object.keys(all).length - CHANNELS_MAX))) delete all[k];
    store.set(CHANNELS_KEY, all);
  }

  const homeSeeds = () => readHistory().slice(0, HOME_SEEDS).map((h) => h.id);

  // ---------- infinite feeds: Home / Results / Related ----------
  // Each feed pages through `fetchPage(n)` -> { results, hasMore } as its sentinel
  // (an empty div under the grid) scrolls into view.

  const feeds = {};
  const feedBySentinel = new Map();
  let activeFeed = "home";
  const impressionCards = new WeakMap();
  const impressionObserver = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
    let changed = false;
    for (const entry of entries) {
      const meta = impressionCards.get(entry.target);
      if (!entry.isIntersecting || (entry.intersectionRatio !== undefined && entry.intersectionRatio < 0.5) ||
          !meta || meta.gen !== meta.feed.gen || meta.feed.section.hidden ||
          !view.classList.contains("is-active") || document.hidden) continue;
      impressionObserver.unobserve(entry.target);
      if (meta.feed.impressions.has(meta.id)) continue;
      meta.feed.impressions.add(meta.id);
      store.set(REC_KEY, rec.recordImpression(readRecommendations(), meta.id, Date.now(), meta.features, meta.channelId));
      changed = true;
    }
    if (changed) updateLearningControls();
  }, { root: view, threshold: 0.5 }) : null;

  const observer =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              const feed = feedBySentinel.get(entry.target);
              if (feed && !feed.section.hidden && view.classList.contains("is-active")) loadMore(feed);
            }
          },
          { root: view, rootMargin: "0px 0px 800px 0px" } // start loading before the end is reached
        )
      : null;

  function createFeed(name) {
    const section = el("section", "yt-feed");
    section.dataset.feed = name;
    section.hidden = name !== activeFeed;
    const head = el("div", "yt-feed-head"); // per-feed header (channel name, playlist actions...)
    const grid = el("div", "yt-grid");
    const status = el("div", "yt-feed-status");
    const sentinel = el("div", "yt-sentinel");
    section.append(head, grid, status, sentinel);
    feedsEl.appendChild(section);

    const feed = {
      name, section, head, grid, status, sentinel,
      fetchPage: null, exclude: null, emptyText: "", items: [],
      page: 0, loading: false, done: true, seen: new Set(),
      gen: 0, stale: true, sig: null, videoId: null,
      impressions: new Set(),
    };
    feedBySentinel.set(sentinel, feed);
    if (observer) observer.observe(sentinel);
    feeds[name] = feed;
    return feed;
  }

  function setStatus(feed, text, { error = false, button = "" } = {}) {
    feed.status.replaceChildren();
    feed.status.classList.toggle("is-error", error);
    if (text) feed.status.append(document.createTextNode(text));
    if (button) {
      const b = el("button", "", button);
      b.type = "button";
      b.addEventListener("click", () => loadMore(feed));
      feed.status.appendChild(b);
    }
  }

  // Start (or restart) a feed from page 1. `autoload: false` waits for the sentinel
  // to come into view, so a feed nobody is looking at costs nothing.
  function resetFeed(feed, { fetchPage, exclude = null, emptyText, autoload = true }) {
    feed.gen++; // any request still in flight for the old contents is now stale
    feed.fetchPage = fetchPage;
    feed.exclude = exclude;
    feed.emptyText = emptyText || "";
    feed.page = 0;
    feed.loading = false;
    feed.done = !fetchPage;
    feed.stale = false;
    feed.seen.clear();
    for (const card of feed.grid.children) impressionObserver?.unobserve(card);
    feed.impressions.clear();
    feed.items = [];
    feed.grid.replaceChildren();
    setStatus(feed, "");
    if (!fetchPage) { setStatus(feed, feed.emptyText); return; }
    if (autoload) loadMore(feed);
    else if (!observer) setStatus(feed, "", { button: "Load more" });
  }

  async function loadMore(feed) {
    if (feed.loading || feed.done || !feed.fetchPage) return;
    feed.loading = true;
    const gen = feed.gen;
    try {
      // A page can be all duplicates / already-watched; try a couple more before giving up.
      let added = 0;
      for (let attempt = 0; attempt < 3 && !feed.done && added === 0; attempt++) {
        setStatus(feed, feed.grid.childElementCount ? "Loading more…" : "Loading…");
        const page = feed.page + 1;
        const data = await feed.fetchPage(page);
        if (gen !== feed.gen) return; // the feed was reset while we waited
        const fresh = [];
        for (const item of Array.isArray(data.results) ? data.results : []) {
          if (!item || feed.seen.has(item.id) || (feed.exclude && feed.exclude(item))) continue;
          feed.seen.add(item.id);
          fresh.push(item);
          feed.items.push(item);
          feed.grid.appendChild(makeCard(item, feed));
        }
        if (!feed.section.hidden) wantDates(fresh);
        added = fresh.length;
        feed.page = page;
        feed.done = !data.hasMore;
      }
      if (added === 0 && !feed.done) {
        // Bound automatic retries without discarding later pages with unseen videos.
        observer?.unobserve(feed.sentinel);
        setStatus(feed, feed.grid.childElementCount ? "" : feed.emptyText, { button: "Load more" });
        return;
      }
      if (!feed.grid.childElementCount) setStatus(feed, feed.emptyText);
      else if (feed.done) setStatus(feed, "That's everything.");
      else setStatus(feed, "", observer ? {} : { button: "Load more" });
    } catch (err) {
      if (gen !== feed.gen) return;
      setStatus(feed, (err && err.message) || "Couldn't load videos.", { error: true, button: "Retry" });
      return;
    } finally {
      if (gen === feed.gen) feed.loading = false;
    }
    // If the sentinel is still on screen the observer won't fire again by itself
    // (it only reports changes), so re-check to keep filling a tall window.
    if (observer && !feed.done && !feed.section.hidden) {
      observer.unobserve(feed.sentinel);
      observer.observe(feed.sentinel);
    }
  }

  // ---------- Home feed ordering ----------
  // "For You" (balanced): the server's own round-robin across your recent watches'
  // related lists -- one endpoint, one request, matches every earlier version of Home.
  // "Diverse": the *same* per-seed candidates (?group=1 asks the server not to
  // interleave them itself), reordered client-side to spread out repeated channels
  // instead of clustering them -- see diversify() in ytpure.js. Same yt-dlp work
  // either way; only the ordering step differs. "Complex" adds local affinity,
  // feedback, subscription/topic sources and MMR via recommendations.js.
  const HOME_ALGO_KEY = "ytHomeAlgo";
  const homeAlgorithm = () => (window.YtPure.HOME_ALGORITHMS.includes(store.get(HOME_ALGO_KEY, "balanced")) ? store.get(HOME_ALGO_KEY, "balanced") : "balanced");
  homeAlgoSel.value = homeAlgorithm();
  homeAlgoSel.addEventListener("change", () => {
    store.set(HOME_ALGO_KEY, homeAlgoSel.value);
    feeds.home.sig = null; // force ensureHome() to rebuild with the new ordering
    ensureHome();
    kickFeed(feeds.home); // already on the Home tab: nothing else would trigger the reload
  });

  function ensureHome() {
    const feed = feeds.home;
    const algo = homeAlgorithm();
    const history = readHistory(), state = readRecommendations();
    const seeds = algo === "complex" ? rec.selectSeeds(history, state).map(h => h.id) : homeSeeds();
    const subscriptions = rec.selectSubscriptions(readSubs(), history, state);
    const query = algo === "complex" ? rec.topicQuery(history, state) : "";
    const sig = `${seeds.join(",")}:${algo}` + (algo === "complex" ? JSON.stringify([history, state.feedback, state.blockedChannels,
      Object.entries(state.stats).filter(([, s]) => s.seconds > 0).map(([id, s]) => [id, s.seconds]), readSubs(), subscriptions, readSavedLists(), state.searches, state.models]) : "");
    if (feed.sig === sig) return; // nothing watched, and no ordering change, since we last built it
    feed.sig = sig;
    const settingsOpen = !!feed.head.querySelector(".yt-recommendation-settings")?.open;
    feed.head.replaceChildren();
    feed.learningControls = null;
    if (algo === "complex") {
      renderRecommendationControls(feed, state, settingsOpen);
    }
    if (!seeds.length && !(algo === "complex" && (subscriptions.length || query))) {
      resetFeed(feed, { fetchPage: null, emptyText: HOME_EMPTY_TEXT });
      return;
    }
    const watched = new Set(readHistory().map((h) => h.id));
    const seedParam = seeds.map(encodeURIComponent).join(",");
    resetFeed(feed, {
      fetchPage:
        algo === "complex" ? complexFetcher(seeds, subscriptions, query) : algo === "balanced"
          ? (page) => api(window.PrivaPath(`/api/youtube/home?seeds=${seedParam}&page=${page}`))
          : async (page) => {
              const data = await api(window.PrivaPath(`/api/youtube/home?seeds=${seedParam}&page=${page}&group=1`));
              return { results: window.YtPure.applyHomeAlgorithm(algo, data.groups), hasMore: data.hasMore };
            },
      exclude: (item) => watched.has(item.id),
      emptyText: "Nothing to recommend right now.",
      autoload: false,
    });
  }

  function refreshRecommendations(force = false) {
    if (!feeds.home) return;
    if (force) feeds.home.sig = null;
    const generation = feeds.home.gen;
    ensureHome();
    clearHistoryBtn.hidden = !(activeFeed === "home" && readHistory().length);
    if (activeFeed === "home" && view.classList.contains("is-active") && (generation !== feeds.home.gen || feeds.home.page === 0)) {
      // Load the first page explicitly; sentinel callbacks are not guaranteed after
      // a reset, especially when Home is already visible.
      loadMore(feeds.home);
      kickFeed(feeds.home);
    }
  }

  function updateLearningControls() {
    const controls = feeds.home?.learningControls;
    if (!controls) return;
    const state = readRecommendations(), status = rec.localLearningStatus(state);
    controls.progress.textContent = `Learning data: ${status.progress.qualifiedVideos}/100 qualified watches, ${status.progress.impressions}/500 visible impressions, ${status.progress.feedback}/20 feedback entries; ${status.samples}/100 distinct labeled videos (${status.positive}/10 positive, ${status.negative}/10 negative).`;
    controls.note.textContent = !status.ready ? "Experimental learning stays off until there is enough useful data." :
      status.active ? (state.models.neural && !status.neuralValidated ? "Bandit active; neural ranking awaits a successful validation check." : "Selected learning models are active locally.") :
      state.models.neural ? "Neural ranking awaits a successful validation check; standard Complex ranking continues." : "Enough data to try local learning. Enable a model below if you want to experiment.";
    for (const [key, checkbox] of Object.entries(controls.checkboxes)) {
      checkbox.checked = state.models[key];
      checkbox.disabled = !status.ready && !state.models[key];
    }
  }

  function renderRecommendationControls(feed, state, settingsOpen) {
    feed.learningControls = null;
    const hint = el("p", "yt-hint", "Ranked locally from your watches, recent searches and feedback.");
    const reset = el("button", "yt-action-btn", "Reset recommendation data");
    reset.type = "button";
    reset.addEventListener("click", () => {
      watchSession = null;
      store.set(REC_KEY, {});
      rec.clearLearningCache();
      refreshRecommendations(true);
    });
    const refresh = el("button", "yt-action-btn", "Refresh recommendations");
    refresh.type = "button";
    refresh.addEventListener("click", () => refreshRecommendations(true));
    const details = el("details", "yt-recommendation-settings");
    details.open = settingsOpen;
    details.appendChild(el("summary", "", "Recommendation settings"));
    const progress = el("p", "yt-hint"), note = el("p", "yt-hint");
    const checkboxes = {};
    details.append(progress, note);
    for (const [key, title] of [["bandit", "Contextual bandit (experimental)"], ["neural", "Neural ranker (experimental)"]]) {
      const label = el("label", "yt-learning-option"), checkbox = el("input");
      checkbox.type = "checkbox";
      checkbox.setAttribute("aria-label", title);
      checkbox.addEventListener("change", () => {
        const next = readRecommendations();
        next.models[key] = checkbox.checked && rec.localLearningStatus(next).ready;
        store.set(REC_KEY, next);
        refreshRecommendations(true);
      });
      label.append(checkbox, document.createTextNode(title));
      details.appendChild(label);
      checkboxes[key] = checkbox;
    }
    const clearSearches = el("button", "yt-action-btn", "Clear search interests");
    clearSearches.type = "button";
    clearSearches.disabled = !state.searches.length;
    clearSearches.addEventListener("click", () => {
      const next = readRecommendations(); next.searches = [];
      store.set(REC_KEY, next); refreshRecommendations(true);
    });
    details.appendChild(clearSearches);
    for (const id of state.blockedChannels) {
      const button = el("button", "yt-action-btn", `Unblock ${channelInfo(id)?.name || id}`);
      button.type = "button";
      button.addEventListener("click", () => {
        const next = readRecommendations(); next.blockedChannels = next.blockedChannels.filter(c => c !== id);
        store.set(REC_KEY, next); refreshRecommendations(true);
      });
      details.appendChild(button);
    }
    const undo = el("button", "yt-action-btn", "Clear video feedback");
    undo.type = "button";
    undo.disabled = !Object.keys(state.feedback).length;
    undo.addEventListener("click", () => {
      const next = readRecommendations(); next.feedback = {};
      store.set(REC_KEY, next); refreshRecommendations(true);
    });
    details.appendChild(undo);
    feed.head.append(hint, reset, refresh, details);
    feed.learningControls = { progress, note, checkboxes };
    updateLearningControls();
  }

  // At most four Mixes, two subscribed channels, one discovered creator and one
  // topic search per page. Existing API
  // caches/concurrency limits still apply. Each source stops when exhausted.
  function complexFetcher(seeds, subscriptions, query) {
    const generation = feeds.home.gen + 1; // resetFeed installs this fetcher next.
    const sources = [];
    if (seeds.length) sources.push({ path: window.PrivaPath(`/api/youtube/home?seeds=${seeds.join(",")}&group=1`), source: "related" });
    if (subscriptions.length) sources.push({ path: window.PrivaPath(`/api/youtube/subscriptions?channels=${subscriptions.map(c => c.id).join(",")}`), source: "subscriptions" });
    if (query) sources.push({ path: window.PrivaPath(`/api/youtube/search?q=${encodeURIComponent(query)}&limit=12`), source: "topic" });
    let discoveryChecked = false;
    return async page => {
      const active = sources.filter(s => !s.done);
      const outcomes = await Promise.allSettled(active.map(s => api(`${s.path}&page=${page}`)));
      if (generation !== feeds.home.gen) return { results: [], hasMore: false };
      if (outcomes.length && outcomes.every(o => o.status === "rejected")) throw outcomes[0].reason;
      const groups = [];
      outcomes.forEach((o, i) => {
        const source = active[i];
        if (o.status === "rejected") { source.done = true; return; }
        source.done = !o.value.hasMore;
        if (source.source === "related") groups.push(...(o.value.groups || []).map(g => ({ ...g, source: source.source })));
        else groups.push({ source: source.source, items: o.value.results || [] });
      });
      if (!discoveryChecked) {
        discoveryChecked = true;
        const state = readRecommendations();
        const known = new Set([...readHistory().map(h => h.channelId), ...readSubs().map(c => c.id)]);
        const creator = rec.rankComplex(groups, { history: readHistory(), state, subscriptions: readSubs() })
          .find(i => /^UC[A-Za-z0-9_-]{22}$/.test(i.channelId || "") && !known.has(i.channelId));
        if (creator) {
          const source = { path: window.PrivaPath(`/api/youtube/channel/${creator.channelId}?limit=20`), source: "discovery" };
          try {
            const data = await api(`${source.path}&page=1`);
            source.done = !data.hasMore;
            sources.push(source);
            groups.push({ source: source.source, items: data.results || [] });
          } catch { /* Discovery is optional; keep the successful candidate pools. */ }
        }
      }
      if (generation !== feeds.home.gen) return { results: [], hasMore: false };
      return { results: rec.rankComplex(groups, { history: readHistory(), state: readRecommendations(), subscriptions: readSubs(),
        saved: readSavedLists().flatMap(l => l.items), offset: feeds.home.items.length,
        previous: feeds.home.items.slice(-8) }, feeds.home.seen),
        hasMore: sources.some(s => !s.done) };
    };
  }

  function startRelated() {
    const feed = feeds.related;
    const id = feed.videoId;
    if (!id) return;
    resetFeed(feed, {
      fetchPage: (page) => api(window.PrivaPath(`/api/youtube/related/${encodeURIComponent(id)}?page=${page}`)),
      exclude: (item) => item.id === id,
      emptyText: "No related videos found.",
    });
  }

  // Re-observing a sentinel that's already intersecting is what actually makes the
  // IntersectionObserver report it again -- a real one only fires on a *change*, so
  // just calling resetFeed() (e.g. after switching Home's ordering while already on
  // that tab) wouldn't otherwise load anything until the person scrolls away and back.
  function kickFeed(feed) {
    if (observer && feed.fetchPage && !feed.done) {
      observer.unobserve(feed.sentinel);
      observer.observe(feed.sentinel);
    }
  }

  function showFeed(name) {
    activeFeed = name;
    for (const tab of feedTabs.querySelectorAll(".yt-feed-tab")) {
      const on = tab.dataset.feed === name;
      tab.classList.toggle("is-active", on);
      tab.setAttribute("aria-selected", String(on));
    }
    for (const feed of Object.values(feeds)) feed.section.hidden = feed.name !== name;
    if (name === "home") ensureHome();
    if (name === "subs") ensureSubs();
    if (name === "history") ensureHistory();
    if (name === "saved") ensureSaved();
    if (name === "related" && feeds.related.stale) startRelated();
    clearHistoryBtn.hidden = !(name === "home" && readHistory().length);
    homeAlgoSel.hidden = name !== "home";
    const feed = feeds[name];
    wantDates(feed.items); // cards loaded while this list was hidden
    if (name === "home" && view.classList.contains("is-active") && feed.page === 0) loadMore(feed);
    kickFeed(feed);
  }

  feedTabs.addEventListener("click", (e) => {
    const tab = e.target.closest(".yt-feed-tab");
    if (tab && !tab.hidden) showFeed(tab.dataset.feed);
  });

  clearHistoryBtn.addEventListener("click", () => {
    watchSession = null;
    store.set(HISTORY_KEY, []);
    store.set(REC_KEY, {});
    rec.clearLearningCache();
    refreshRecommendations(true);
    if (activeFeed === "history") ensureHistory();
  });

  // ---------- subscriptions (kept in this browser, like watch history) ----------

  const SUBS_KEY = "ytSubs";
  const SUBS_MAX = 50;
  const SUBS_PER_FEED = 6; // the server caps how many channels one feed request may use

  function readSubs() {
    const l = store.get(SUBS_KEY, []);
    return (Array.isArray(l) ? l : []).filter((x) => x && typeof x.id === "string" && /^UC[A-Za-z0-9_-]{22}$/.test(x.id));
  }
  const isSubscribed = (id) => readSubs().some((c) => c.id === id);

  function toggleSubscription(id, name) {
    const subs = readSubs();
    const icon = (channelInfo(id) || {}).icon || "";
    const next = subs.some((c) => c.id === id)
      ? subs.filter((c) => c.id !== id)
      : [{ id, name: name || id, icon }, ...subs].slice(0, SUBS_MAX);
    store.set(SUBS_KEY, next);
    feeds.subs.sig = null;
    syncSubButtons();
    refreshRecommendations();
    if (activeFeed === "subs") {
      ensureSubs();
      kickFeed(feeds.subs);
    }
  }

  // Keeps every Subscribe button (player + channel page) in step with the saved list.
  function syncSubButtons() {
    for (const b of document.querySelectorAll(".yt-sub-btn[data-channel]")) { // only real Subscribe buttons
      const on = isSubscribed(b.dataset.channel);
      b.textContent = on ? "Subscribed ✓" : "Subscribe";
      b.classList.toggle("is-on", on);
    }
  }

  function makeSubButton(id, name) {
    const b = el("button", "yt-sub-btn");
    b.type = "button";
    b.dataset.channel = id;
    b.addEventListener("click", () => toggleSubscription(id, name));
    return b;
  }

  function ensureSubs() {
    const feed = feeds.subs;
    const subs = readSubs();
    const use = subs.slice(0, SUBS_PER_FEED);
    const sig = subs.map((c) => c.id).join(",");
    if (feed.sig === sig) return;
    feed.sig = sig;

    feed.head.replaceChildren();
    if (subs.length) {
      const chips = el("div", "yt-chips");
      for (const c of subs) {
        const chip = el("span", "yt-chip");
        const open = el("button", "yt-chip-open");
        const iconUrl = c.icon || knownIcon(c.id) ? channelImagePath(c.id, "avatar") : "";
        if (iconUrl) {
          const av = el("img", "yt-avatar-sm");
          av.alt = "";
          if (window.PrivaSplit) av.crossOrigin = "use-credentials";
          av.src = iconUrl;
          dropOnError(av);
          open.appendChild(av);
        }
        open.appendChild(document.createTextNode(c.name));
        open.type = "button";
        open.addEventListener("click", () => openChannel(c.id, c.name));
        const rm = el("button", "yt-chip-remove", "×");
        rm.type = "button";
        rm.title = `Unsubscribe from ${c.name}`;
        rm.setAttribute("aria-label", `Unsubscribe from ${c.name}`);
        rm.addEventListener("click", () => toggleSubscription(c.id, c.name));
        chip.append(open, rm);
        chips.appendChild(chip);
      }
      feed.head.appendChild(chips);
      if (subs.length > SUBS_PER_FEED)
        feed.head.appendChild(el("p", "yt-hint", `The feed mixes your ${SUBS_PER_FEED} most recently added channels; open the others from the list above.`));
    }
    if (!use.length) {
      resetFeed(feed, { fetchPage: null });
      setStatus(feed, "Subscribe to a channel from the player or a channel page and its latest videos will show up here.");
      return;
    }
    resetFeed(feed, {
      fetchPage: (page) => api(window.PrivaPath(`/api/youtube/subscriptions?channels=${use.map((c) => encodeURIComponent(c.id)).join(",")}&page=${page}`)),
      emptyText: "No videos from your subscriptions right now.",
      autoload: false,
    });
  }

  // ---------- channel + playlist pages ----------

  function revealTab(name, label) {
    const tab = feedTabs.querySelector(`[data-feed="${name}"]`);
    tab.hidden = false;
    if (label) tab.textContent = label;
  }

  // Banner + avatar + name / handle / subscriber count + Subscribe, like a channel page.
  function renderChannelHeader(feed, meta) {
    const box = el("div", "yt-channel-header");
    const banner = safeImageUrl(meta.banner);
    if (banner) {
      const img = el("img", "yt-channel-banner");
      img.alt = "";
      if (window.PrivaSplit) img.crossOrigin = "use-credentials";
      img.src = banner;
      dropOnError(img);
      box.appendChild(img);
    }
    const row = el("div", "yt-channel-header-row");
    const icon = safeImageUrl(meta.avatar);
    if (icon) {
      const av = el("img", "yt-avatar yt-avatar-lg");
      av.alt = "";
      if (window.PrivaSplit) av.crossOrigin = "use-credentials";
      av.src = icon;
      dropOnError(av);
      row.appendChild(av);
    }
    const text = el("div", "yt-channel-header-text");
    const title = el("h3", "yt-feed-title", meta.name || "Channel");
    if (meta.verified) title.appendChild(el("span", "yt-verified", "✓"));
    text.appendChild(title);
    const line = [meta.handle, fmtSubscribers(meta.followers)].filter(Boolean).join(" • ");
    if (line) text.appendChild(el("p", "yt-channel-sub", line));
    if (meta.description) text.appendChild(el("p", "yt-channel-desc", meta.description));
    row.appendChild(text);
    row.appendChild(makeSubButton(meta.id, meta.name));
    box.appendChild(row);
    feed.head.replaceChildren(box);
    syncSubButtons();
  }

  function openChannel(id, name) {
    const feed = feeds.channel;
    const gen = feed.gen + 1;
    revealTab("channel", name ? `Channel: ${name}` : "Channel");
    const known = channelInfo(id);
    feed.head.replaceChildren(el("h3", "yt-feed-title", name || (known && known.name) || "Loading channel…"));
    let headDone = false;
    resetFeed(feed, {
      fetchPage: async (page) => {
        const data = await api(window.PrivaPath(`/api/youtube/channel/${encodeURIComponent(id)}?page=${page}`));
        if (gen === feed.gen && !headDone && data.channel) {
          headDone = true;
          rememberChannel(data.channel);
          revealTab("channel", `Channel: ${data.channel.name || name || "Channel"}`);
          renderChannelHeader(feed, data.channel);
        }
        return data;
      },
      emptyText: "This channel has no videos.",
    });
    showFeed("channel");
  }

  function openPlaylist(id) {
    const feed = feeds.playlist;
    const gen = feed.gen + 1;
    revealTab("playlist", "Playlist");
    feed.head.replaceChildren(el("h3", "yt-feed-title", "Loading playlist…"));
    let headDone = false;
    resetFeed(feed, {
      fetchPage: async (page) => {
        const data = await api(window.PrivaPath(`/api/youtube/playlist/${encodeURIComponent(id)}?page=${page}`));
        if (gen === feed.gen && !headDone && data.playlist) {
          headDone = true;
          const t = data.playlist.title || "Playlist";
          revealTab("playlist", `Playlist: ${t.length > 24 ? t.slice(0, 23) + "…" : t}`);
          const playAll = el("button", "yt-action-btn", "Play all");
          playAll.type = "button";
          playAll.addEventListener("click", () => {
            const [first, ...rest] = feed.items;
            if (!first) return;
            queue.length = 0;
            for (const it of rest) addToQueue(it);
            renderQueue();
            play(first);
          });
          const queueAll = el("button", "yt-action-btn", "Add all to queue");
          queueAll.type = "button";
          queueAll.addEventListener("click", () => feed.items.forEach(addToQueue));
          feed.head.replaceChildren(
            el("h3", "yt-feed-title", t),
            el("p", "yt-hint", `${data.playlist.author ? `by ${data.playlist.author} · ` : ""}"Play all" uses the videos loaded so far.`),
            playAll, queueAll
          );
        }
        return data;
      },
      emptyText: "This playlist is empty or unavailable.",
    });
    showFeed("playlist");
  }

  // ---------- watch history page ----------

  function ensureHistory() {
    const feed = feeds.history;
    const hist = readHistory();
    feed.head.replaceChildren();
    const exportBtn = el("button", "yt-action-btn", "Export JSON");
    exportBtn.type = "button";
    exportBtn.addEventListener("click", () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(readHistory(), null, 2)], { type: "application/json" }));
      const a = el("a");
      a.href = url;
      a.download = "privaproxy-watch-history.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    const importBtn = el("button", "yt-action-btn", "Import JSON");
    importBtn.type = "button";
    const file = el("input");
    file.type = "file";
    file.accept = "application/json,.json";
    file.hidden = true;
    importBtn.addEventListener("click", () => file.click());
    file.addEventListener("change", async () => {
      const f = file.files && file.files[0];
      file.value = "";
      if (!f || f.size > 1024 * 1024) return;
      try {
        const merged = window.YtPure.mergeHistory(readHistory(), JSON.parse(await f.text()), HISTORY_MAX);
        store.set(HISTORY_KEY, merged);
        refreshRecommendations(true);
        ensureHistory();
      } catch {
        setStatus(feed, "That file isn't a valid watch-history export.", { error: true });
      }
    });
    feed.head.append(el("h3", "yt-feed-title", "Watch history"), exportBtn, importBtn, file);
    resetFeed(feed, {
      fetchPage: async () => ({ results: hist, hasMore: false }),
      emptyText: "Nothing watched yet.",
    });
  }

  // ---------- Watch Later and local playlists ----------

  const SAVED_KEY = "ytSavedLists";
  const { normalizeSavedLists } = window.YtPure;
  let selectedListId = "watch-later";
  const readSavedLists = () => normalizeSavedLists(store.get(SAVED_KEY, []));

  function saveLists(lists) {
    store.set(SAVED_KEY, normalizeSavedLists(lists));
    if (!readSavedLists().some(list => list.id === selectedListId)) selectedListId = "watch-later";
    updateSaveVideoButton();
    refreshRecommendations();
    if (activeFeed === "saved") ensureSaved();
  }

  function updateSaveVideoButton() {
    const list = readSavedLists().find(item => item.id === selectedListId) || readSavedLists()[0];
    saveVideoBtn.textContent = `Save to ${list.name}`;
    saveVideoBtn.hidden = !current.entry;
  }

  function addToSaved(item, listId = selectedListId) {
    if (!item || !/^[A-Za-z0-9_-]{11}$/.test(item.id || "")) return;
    const lists = readSavedLists();
    const list = lists.find(entry => entry.id === listId);
    if (!list) return;
    list.items = [item, ...list.items.filter(entry => entry.id !== item.id)].slice(0, 200);
    saveLists(lists);
  }

  function ensureSaved() {
    const feed = feeds.saved;
    const lists = readSavedLists();
    const list = lists.find(entry => entry.id === selectedListId) || lists[0];
    selectedListId = list.id;
    updateSaveVideoButton();
    const selector = el("select", "yt-select");
    selector.setAttribute("aria-label", "Saved playlist");
    for (const entry of lists) {
      const option = el("option", "", entry.name);
      option.value = entry.id;
      selector.appendChild(option);
    }
    selector.value = selectedListId;
    selector.addEventListener("change", () => { selectedListId = selector.value; ensureSaved(); });

    const name = el("input", "yt-list-name");
    name.type = "text";
    name.maxLength = 60;
    name.placeholder = "Playlist name";
    name.setAttribute("aria-label", "Playlist name");
    const create = el("button", "yt-action-btn", "Create");
    create.type = "button";
    create.addEventListener("click", () => {
      const title = name.value.trim().slice(0, 60);
      if (!title || lists.length >= 20) return;
      const id = `list-${Math.random().toString(36).slice(2, 14).padEnd(8, "0")}`;
      selectedListId = id;
      saveLists([...lists, { id, name: title, items: [] }]);
    });
    const rename = el("button", "yt-action-btn", "Rename");
    rename.type = "button";
    rename.hidden = list.id === "watch-later";
    rename.addEventListener("click", () => {
      const title = name.value.trim().slice(0, 60);
      if (!title) return;
      list.name = title;
      saveLists(lists);
    });
    const remove = el("button", "yt-action-btn", "Delete list");
    remove.type = "button";
    remove.hidden = list.id === "watch-later";
    remove.addEventListener("click", () => {
      selectedListId = "watch-later";
      saveLists(lists.filter(entry => entry.id !== list.id));
    });
    const playAll = el("button", "yt-action-btn", "Play all");
    playAll.type = "button";
    playAll.disabled = !list.items.length;
    playAll.addEventListener("click", () => {
      const [first, ...rest] = list.items;
      if (!first) return;
      queue.length = 0;
      for (const item of rest) addToQueue(item);
      renderQueue();
      play(first);
    });
    const exportBtn = el("button", "yt-action-btn", "Export JSON");
    exportBtn.type = "button";
    exportBtn.addEventListener("click", () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(readSavedLists(), null, 2)], { type: "application/json" }));
      const a = el("a");
      a.href = url;
      a.download = "privaproxy-saved-lists.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    const importBtn = el("button", "yt-action-btn", "Import JSON");
    importBtn.type = "button";
    const file = el("input");
    file.type = "file";
    file.accept = "application/json,.json";
    file.hidden = true;
    importBtn.addEventListener("click", () => file.click());
    file.addEventListener("change", async () => {
      const source = file.files && file.files[0];
      file.value = "";
      if (!source || source.size > 2 * 1024 * 1024) return;
      try {
        const raw = JSON.parse(await source.text());
        if (!Array.isArray(raw)) throw new Error("Invalid lists export.");
        const incoming = normalizeSavedLists(raw);
        const merged = readSavedLists();
        for (const entry of incoming) {
          const hit = merged.find(existing => existing.id === entry.id);
          if (hit) hit.items = window.YtPure.mergeHistory(entry.items, hit.items, 200);
          else if (merged.length < 20) merged.push(entry);
        }
        saveLists(merged);
      } catch {
        setStatus(feed, "That file isn't a valid saved-lists export.", { error: true });
      }
    });
    feed.head.replaceChildren(el("h3", "yt-feed-title", "Saved videos"), selector, name, create, rename, remove, playAll, exportBtn, importBtn, file);
    resetFeed(feed, { fetchPage: async () => ({ results: list.items, hasMore: false }), emptyText: "No videos in this list yet." });
  }

  saveVideoBtn.addEventListener("click", () => {
    addToSaved(current.entry);
    saveVideoBtn.textContent = "Saved ✓";
  });

  // ---------- search ----------

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    hideBanner();
    // A pasted playlist / channel / video link opens that directly instead of searching.
    const target = window.YtPure.parseYoutubeInput(q);
    if (target.type === "playlist") return openPlaylist(target.id);
    if (target.type === "channel") return openChannel(target.id, "");
    if (target.type === "video") return play({ id: target.id, title: "Loading…", author: "", thumbnail: "", duration: null });
    const tab = feedTabs.querySelector('[data-feed="results"]');
    tab.hidden = false;
    tab.title = `Results for “${q}”`;
    resetFeed(feeds.results, {
      fetchPage: (page) => api(window.PrivaPath(`/api/youtube/search?q=${encodeURIComponent(q)}&page=${page}`)),
      emptyText: "No results.",
    });
    showFeed("results");
    if (q.length <= 200) {
      store.set(REC_KEY, rec.recordSearch(readRecommendations(), q));
      refreshRecommendations();
    }
  });

  // Called once a video has actually started loading: remember it, and point
  // the Related tab at it. From Home/Related we jump to Related (like YouTube's
  // watch page); from Results we stay put so you can keep browsing the list.
  function afterPlay(entry) {
    recordHistory(entry);
    watchSession = { id: entry.id, features: entry.recommendationFeatures, channelId: current.info?.channelId || entry.channelId, pending: 0, pendingMedia: 0, sample: null };
    const related = feeds.related;
    related.videoId = entry.id;
    related.stale = true;
    feedTabs.querySelector('[data-feed="related"]').hidden = false;
    // Playing from Home/Related jumps to Related (like a watch page); from the other
    // lists we stay put so you can keep browsing them.
    if (activeFeed === "home" || activeFeed === "related") showFeed("related");
    else clearHistoryBtn.hidden = true;
    refreshRecommendations();
  }

  // ---------- upload times for cards ----------
  // Search / playlist / channel lists arrive with (day-precision) dates. YouTube Mixes (Related,
  // Home) and watch history don't, so those are looked up in small background batches; exact
  // times replace the approximate ones and are remembered for the session.

  const uploadDates = new Map(); // video id -> epoch seconds
  const datesAsked = new Set();
  let dateQueue = [];
  let dateTimer = null;
  let dateRequests = 0;

  function cardMeta(item) {
    const known = uploadDates.get(item.id);
    const when = known !== undefined ? timeAgo(known) : timeAgo(item.uploadedAt, Date.now(), item.uploadedApprox);
    return [fmtViews(item.views), when].filter(Boolean).join(" • ");
  }

  function refreshMeta(id) {
    for (const m of feedsEl.querySelectorAll(`.yt-card-meta[data-id="${id}"]`)) m.textContent = cardMeta(m.itemRef);
  }

  function wantDates(items) {
    for (const it of items) {
      if (it.uploadedAt != null || it.isLive || uploadDates.has(it.id) || datesAsked.has(it.id)) continue;
      datesAsked.add(it.id);
      dateQueue.push(it.id);
    }
    if (dateQueue.length && !dateTimer) dateTimer = setTimeout(flushDates, 200);
  }

  function flushDates() {
    dateTimer = null;
    while (dateQueue.length && dateRequests < 2) {
      const batch = dateQueue.splice(0, 10);
      dateRequests++;
      api(window.PrivaPath(`/api/youtube/dates?ids=${batch.map(encodeURIComponent).join(",")}`))
        .then((data) => {
          for (const [id, ts] of Object.entries((data && data.dates) || {})) {
            if (!Number.isFinite(ts)) continue;
            uploadDates.set(id, ts);
            refreshMeta(id);
          }
        })
        .catch(() => {
          /* dates are decoration: a failed lookup just leaves the card without one */
        })
        .finally(() => {
          dateRequests--;
          if (dateQueue.length) flushDates();
        });
    }
  }

  function makeCard(item, feed) {
    const card = el("div", "yt-card");

    const main = el("button", "yt-card-main");
    main.type = "button";

    const thumbWrap = el("span", "yt-thumb");
    const img = el("img");
    img.alt = "";
    img.loading = "lazy";
    if (window.PrivaSplit) img.crossOrigin = "use-credentials";
    img.src = safeThumb(item.thumbnail);
    thumbWrap.appendChild(img);
    if (item.isLive) thumbWrap.appendChild(el("span", "yt-badge is-live", "LIVE"));
    else if (item.duration) thumbWrap.appendChild(el("span", "yt-badge", fmtTime(item.duration)));

    const body = el("span", "yt-card-body");
    body.appendChild(el("span", "yt-card-title", item.title));
    const chan = el("span", "yt-card-channel");
    const iconUrl = channelImagePath(item.channelId, "avatar");
    if (iconUrl) {
      const av = el("img", "yt-avatar-sm");
      av.alt = "";
      av.loading = "lazy";
      if (window.PrivaSplit) av.crossOrigin = "use-credentials";
      av.src = iconUrl;
      dropOnError(av);
      chan.appendChild(av);
    }
    chan.appendChild(document.createTextNode(item.author || ""));
    body.appendChild(chan);
    // views + time since upload; the time may arrive later (see wantDates)
    const meta = el("span", "yt-card-meta", cardMeta(item));
    meta.dataset.id = item.id;
    meta.itemRef = item;
    body.appendChild(meta);

    main.append(thumbWrap, body);
    main.addEventListener("click", () => play(item));

    const add = el("button", "yt-card-queue", "+");
    add.type = "button";
    add.title = "Add to queue";
    add.setAttribute("aria-label", "Add to queue");
    add.addEventListener("click", () => {
      addToQueue(item);
      add.classList.add("is-added");
      add.textContent = "✓";
    });

    card.append(main, add);
    if (feed && feed.name !== "saved") {
      const save = el("button", "yt-card-save", "☆");
      save.type = "button";
      save.title = "Save to Watch Later";
      save.setAttribute("aria-label", "Save to Watch Later");
      save.addEventListener("click", () => {
        addToSaved(item, "watch-later");
        save.textContent = "★";
      });
      card.appendChild(save);
    }
    if (feed && feed.name === "saved") {
      const rm = el("button", "yt-card-save", "×");
      rm.type = "button";
      rm.title = "Remove from saved list";
      rm.setAttribute("aria-label", "Remove from saved list");
      rm.addEventListener("click", () => {
        const lists = readSavedLists();
        const list = lists.find(entry => entry.id === selectedListId);
        if (list) { list.items = list.items.filter(entry => entry.id !== item.id); saveLists(lists); }
      });
      card.appendChild(rm);
    }
    if (feed && feed.name === "history") {
      const rm = el("button", "yt-card-queue yt-card-remove", "×");
      rm.type = "button";
      rm.title = "Remove from watch history";
      rm.setAttribute("aria-label", "Remove from watch history");
      rm.addEventListener("click", () => {
        store.set(HISTORY_KEY, readHistory().filter((h) => h.id !== item.id));
        const state = readRecommendations();
        delete state.stats[item.id]; delete state.feedback[item.id];
        state.examples = state.examples.filter(e => e.id !== item.id);
        rec.clearLearningCache();
        store.set(REC_KEY, state);
        if (watchSession?.id === item.id) watchSession = null;
        refreshRecommendations(true); // Invalidate hidden Home and any old requests immediately.
        card.remove();
        if (!feed.grid.childElementCount) setStatus(feed, feed.emptyText);
      });
      card.appendChild(rm);
    }
    if (feed?.name === "home" && homeAlgorithm() === "complex") {
      if (item.recommendationReason) body.appendChild(el("span", "yt-card-reason", item.recommendationReason));
      const feedback = el("div", "yt-card-feedback");
      for (const [value, label] of [["more", "More like this"], ["less", "Not interested"], ["block", "Block channel"]]) {
        if (value === "block" && !/^UC[A-Za-z0-9_-]{22}$/.test(item.channelId || "")) continue;
        const button = el("button", "yt-link-btn", label);
        button.type = "button";
        button.setAttribute("aria-label", `${label}: ${value === "block" ? item.author || item.channelId : item.title}`);
        button.addEventListener("click", () => {
          store.set(REC_KEY, rec.setFeedback(readRecommendations(), item, value));
          refreshRecommendations(true);
        });
        feedback.appendChild(button);
      }
      card.appendChild(feedback);
      impressionCards.set(card, { id: item.id, features: item.recommendationFeatures, channelId: item.channelId, feed, gen: feed.gen });
      impressionObserver?.observe(card);
    }
    return card;
  }

  // ---------- playback ----------

  const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const current = { entry: null, info: null, formatId: null, qlist: [], option: null, segments: [], skipped: new Set() };
  function sampleWatch() {
    if (!watchSession) return;
    const next = { wall: typeof performance !== "undefined" ? performance.now() : Date.now(),
      time: video.currentTime, rate: video.playbackRate, playing: !!watchSession.playing && !video.seeking };
    const seconds = rec.watchedDelta(watchSession.sample, next);
    watchSession.pending += seconds;
    watchSession.pendingMedia += seconds * (next.rate || 1);
    watchSession.sample = next;
    if (watchSession.pending >= 5) flushWatch();
  }
  function flushWatch() {
    if (!watchSession?.pending) return;
    const duration = current.info?.isLive ? 0 : Number.isFinite(video.duration) ? video.duration : current.info?.duration || 0;
    store.set(REC_KEY, rec.recordWatch(readRecommendations(), watchSession.id, watchSession.pending, duration, Date.now(), watchSession.pendingMedia, watchSession.features, watchSession.channelId));
    updateLearningControls();
    watchSession.pending = 0;
    watchSession.pendingMedia = 0;
  }
  function stopWatchSample() {
    sampleWatch(); flushWatch();
    if (watchSession) { watchSession.sample = null; watchSession.playing = false; }
    refreshRecommendations();
  }
  function finishWatch() { stopWatchSample(); watchSession = null; }
  video.addEventListener("playing", () => {
    if (watchSession) { watchSession.playing = true; watchSession.sample = null; sampleWatch(); }
  });
  video.addEventListener("timeupdate", sampleWatch);
  for (const event of ["waiting", "pause", "ended", "emptied", "error"]) video.addEventListener(event, stopWatchSample);
  video.addEventListener("seeking", () => {
    flushWatch();
    if (watchSession) watchSession.sample = null;
  });
  video.addEventListener("ratechange", () => { if (watchSession) watchSession.sample = null; });
  window.addEventListener("pagehide", stopWatchSample);
  // A video-only file plays in <video>; its matching audio-only file plays in this
  // element, kept in step with it (see the sync listeners below). Only used for the
  // "adaptive" qualities; combined files and HLS carry their own audio.
  const audio = new Audio();
  if (window.PrivaSplit) audio.crossOrigin = "use-credentials";
  audio.preload = "auto";
  const { buildQualityList, choosePreferred, driftCorrection, segmentToSkip, resumePoint, updateResume } = window.YtPure;
  const canPlay = (mime, codec) => !!video.canPlayType(codec ? `${mime}; codecs="${codec}"` : mime);
  let adaptiveActive = false;
  let playToken = 0; // guards against out-of-order responses when clicking quickly
  let videoRequest = null;
  let pendingResume = 0;
  let hls = null; // active hls.js instance (adaptive playback), if any
  let hlsNetRetries = 0;
  let hlsMediaRecoveries = 0;
  const mediaSession = typeof navigator !== "undefined" && navigator.mediaSession;

  function updateMediaMetadata() {
    if (!mediaSession || typeof MediaMetadata === "undefined") return;
    const entry = current.entry;
    mediaSession.metadata = entry ? new MediaMetadata({
      title: entry.title || current.info?.title || "Video",
      artist: entry.author || current.info?.author || "",
      artwork: [{ src: safeThumb(entry.thumbnail) || window.YtPure.thumbnailPath(entry.id), sizes: "320x180", type: "image/jpeg" }],
    }) : null;
  }

  function updateMediaState() {
    if (!mediaSession) return;
    mediaSession.playbackState = !current.entry ? "none" : video.paused ? "paused" : "playing";
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : current.info?.duration;
    if (current.entry && Number.isFinite(duration) && duration > 0 && typeof mediaSession.setPositionState === "function") {
      try {
        mediaSession.setPositionState({ duration, position: Math.min(duration, Math.max(0, video.currentTime || 0)), playbackRate: video.playbackRate || 1 });
      } catch { /* browser may not support position tracking */ }
    } else if (typeof mediaSession.setPositionState === "function") {
      try { mediaSession.setPositionState(); } catch { /* unsupported */ }
    }
  }

  if (mediaSession) {
    for (const [action, handler] of Object.entries({
      play: () => { if (current.entry) video.play().catch(() => {}); },
      pause: () => { if (current.entry) video.pause(); },
      seekbackward: event => { if (current.entry) seekBy(-(event.seekOffset || 10)); },
      seekforward: event => { if (current.entry) seekBy(event.seekOffset || 10); },
      seekto: event => { if (current.entry && Number.isFinite(event.seekTime)) seekBy(event.seekTime - (video.currentTime || 0)); },
      nexttrack: () => { if (queue.length) playNext(); },
    })) {
      try { mediaSession.setActionHandler(action, handler); } catch { /* action unsupported here */ }
    }
  }

  function setMessage(text) {
    if (text) window.privaproxyDiagnostics?.record(text);
    playerMsg.textContent = text || "";
    playerMsg.hidden = !text;
  }
  const setBuffering = (on) => {
    spinner.hidden = !on;
  };
  const hasMedia = () => !!video.getAttribute("src") || !!hls;

  function destroyHls() {
    if (hls) {
      hls.destroy();
      hls = null;
    }
  }

  async function play(entry) {
    finishWatch();
    saveResume(true); // remember where the previous video was before switching away from it
    const token = ++playToken;
    videoRequest?.abort();
    const request = videoRequest = new AbortController();
    current.entry = entry;
    updateSaveVideoButton();
    updateMediaMetadata();
    updateMediaState();
    current.info = null;
    current.formatId = null;
    current.qlist = [];
    current.option = null;
    current.segments = [];
    current.skipped = new Set();

    playerWrap.hidden = false;
    titleEl.textContent = entry.title;
    channelEl.textContent = entry.author || "";
    setMessage("");
    setBuffering(true);
    pendingResume = 0;
    destroyHls();
    goLiveBtn.hidden = true;
    seek.disabled = false;
    stopAudio();
    video.pause();
    video.removeAttribute("src");
    video.load(); // stops any in-flight download from the previous video
    video.querySelectorAll("track").forEach((t) => t.remove());
    fillQuality([]);
    fillCaptions([]);
    renderChannel(null);
    syncPlayIcon();
    updateProgress();
    if (playerWrap.scrollIntoView) playerWrap.scrollIntoView({ behavior: "smooth", block: "start" });

    let info;
    try {
      info = await api(window.PrivaPath(`/api/youtube/video/${encodeURIComponent(entry.id)}`), { signal: request.signal });
    } catch (err) {
      if (token !== playToken) return;
      setBuffering(false);
      setMessage(err.message);
      return;
    }
    if (token !== playToken) return;

    current.info = info;
    loopBtn.disabled = !!info.isLive;
    // Playing from a pasted link starts with a placeholder entry; fill it in.
    entry.title = info.title || entry.title;
    entry.author = info.author || entry.author || "";
    entry.thumbnail = entry.thumbnail || info.thumbnail || "";
    if (entry.duration == null) entry.duration = info.duration;
    titleEl.textContent = entry.title;
    updateMediaMetadata();
    updateMediaState();
    renderChannel(info, token);
    fillCaptions(info.captions || []);
    loadSponsorSegments(entry.id, token);

    const resumeAt = info.isLive ? 0 : resumePoint(store.get(RESUME_KEY, {}), entry.id, info.duration);
    // Combined files (audio+video in one) and separate video/audio files, best first.
    const qlist = buildQualityList(info, canPlay);
    if (info.isLive && info.hls) {
      current.qlist = [];
      pendingResume = 0;
      goLiveBtn.hidden = false;
      setLoop(false);
      startHls(entry.id);
      afterPlay(entry);
    } else if (qlist.length) {
      current.qlist = qlist;
      fillQuality(qlist);
      loadOption(choosePreferred(qlist, store.get(QUALITY_KEY, 1080)), { autoplay: true, resumeAt });
      afterPlay(entry);
    } else if (info.hls) {
      pendingResume = resumeAt;
      startHls(entry.id);
      afterPlay(entry);
    } else {
      setBuffering(false);
      setMessage(noStreamMessage(info));
    }
  }

  function noStreamMessage(info) {
    const a = info.available || {};
    let msg = "YouTube offered no stream this player can use for this video.";
    msg += ` (Offered: ${a.progressive || 0} combined, ${a.hls || 0} HLS, ${a.videoOnly || 0} video-only, ${a.audioOnly || 0} audio-only.)`;
    if (info.warnings && info.warnings.length) msg += ` yt-dlp said: ${info.warnings[0]}`;
    return msg;
  }

  function fillQuality(list) {
    qualitySel.replaceChildren();
    for (const o of list) {
      const opt = el("option", "", o.label);
      opt.value = o.value;
      qualitySel.appendChild(opt);
    }
    qualitySel.disabled = list.length < 2;
    if (current.formatId) qualitySel.value = current.formatId;
  }

  // Not the old "ytHeight" key: that only ever held combined-stream heights (about 360),
  // which would have kept upgraders on 360p and hidden the higher separate-audio qualities.
  const QUALITY_KEY = "ytQuality";
  const streamUrl = (id, f) => window.PrivaPath(`/api/youtube/stream/${encodeURIComponent(id)}?f=${encodeURIComponent(f)}`);

  function stopAudio() {
    adaptiveActive = false;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  }

  // Loads one entry of the quality list: a single combined file, or a video-only
  // file plus its audio-only partner.
  function loadOption(opt, { autoplay = true, resumeAt = 0 } = {}) {
    current.option = opt;
    current.formatId = opt.value;
    qualitySel.value = opt.value;
    pendingResume = resumeAt;
    setMessage("");
    setBuffering(true);
    stopAudio();
    const id = current.entry.id;
    video.src = streamUrl(id, opt.videoId);
    if (opt.kind === "adaptive") {
      adaptiveActive = true;
      audio.src = streamUrl(id, opt.audioId);
      audio.volume = video.volume;
      audio.muted = video.muted;
      audio.playbackRate = video.playbackRate;
    }
    if (autoplay) {
      const p = video.play();
      if (p && p.catch) p.catch(() => {}); // autoplay policy may refuse; the controls still work
    }
  }

  // If a separate-video/audio quality fails, drop to the best single-file quality.
  function fallBackFromAdaptive(reason, autoplay = !video.paused) {
    const combined = current.qlist.find((o) => o.kind === "combined");
    if (!combined) return false;
    loadOption(combined, { autoplay, resumeAt: video.currentTime });
    const msg = `${reason} Switched to ${combined.label}.`;
    setMessage(msg);
    setTimeout(() => playerMsg.textContent === msg && setMessage(""), 5000);
    return true;
  }

  qualitySel.addEventListener("change", () => {
    if (hls) {
      if (qualitySel.value === "auto") {
        hls.currentLevel = -1;
        store.set("ytHlsChoice", "auto");
      } else {
        const idx = Number(qualitySel.value);
        hls.currentLevel = idx;
        store.set("ytHlsChoice", hls.levels[idx].height);
      }
      qualitySel.blur();
      return;
    }
    const opt = current.qlist.find((o) => o.value === qualitySel.value);
    if (!opt) return;
    store.set(QUALITY_KEY, opt.height);
    loadOption(opt, { autoplay: !video.paused, resumeAt: video.currentTime });
    qualitySel.blur();
  });

  // ---------- separate audio kept in step with the video ----------

  // The audio follows the video, never the other way round: it starts/stops with the video's
  // play/pause/waiting, and any drift is corrected on timeupdate. (The video is never held for
  // the audio: doing that fought with the video's own "waiting" handling and could deadlock.)
  const audioPlay = () => {
    const p = audio.play();
    if (p && p.catch) p.catch(() => {});
  };
  video.addEventListener("play", () => {
    if (!adaptiveActive) return;
    audio.currentTime = video.currentTime;
    audioPlay();
  });
  video.addEventListener("pause", () => adaptiveActive && audio.pause());
  video.addEventListener("waiting", () => adaptiveActive && audio.pause());
  video.addEventListener("playing", () => {
    if (!adaptiveActive) return;
    audio.currentTime = video.currentTime;
    audioPlay();
  });
  video.addEventListener("seeking", () => {
    if (adaptiveActive) audio.currentTime = video.currentTime;
  });
  video.addEventListener("ratechange", () => {
    audio.playbackRate = video.playbackRate;
  });
  video.addEventListener("volumechange", () => {
    audio.volume = video.volume;
    audio.muted = video.muted;
  });
  video.addEventListener("ended", () => adaptiveActive && audio.pause());
  video.addEventListener("timeupdate", () => {
    if (!adaptiveActive || video.paused) return;
    const fix = driftCorrection(video.currentTime, audio.currentTime);
    if (fix !== null) audio.currentTime = fix;
  });
  audio.addEventListener("error", () => {
    if (!adaptiveActive) return;
    if (!fallBackFromAdaptive("The audio for that quality couldn't be played.")) {
      setBuffering(false);
      setMessage("The audio for this quality couldn't be played. Try another quality.");
    }
  });

  // ---------- adaptive playback (HLS via hls.js) ----------

  // One menu entry per height: the highest-bitrate level at that height.
  function hlsQualityOptions(levels) {
    const byHeight = new Map();
    levels.forEach((lvl, index) => {
      const h = lvl.height || 0;
      if (!h) return; // skip audio-only variants
      const cur = byHeight.get(h);
      if (!cur || (lvl.bitrate || 0) > (levels[cur.index].bitrate || 0)) byHeight.set(h, { height: h, index });
    });
    return [...byHeight.values()].sort((a, b) => b.height - a.height);
  }

  function startHls(id) {
    const Hls = window.Hls;
    if (!Hls || !Hls.isSupported()) {
      goLiveBtn.hidden = true;
      setBuffering(false);
      setMessage("This browser can't play adaptive (HLS) streams.");
      return;
    }
    hlsNetRetries = 0;
    hlsMediaRecoveries = 0;
    current.formatId = "hls";
    const h = new Hls({
      maxBufferLength: 30, lowLatencyMode: !!current.info?.isLive,
      ...(window.PrivaSplit ? { xhrSetup(xhr) { xhr.withCredentials = true; } } : {}),
    });
    hls = h;

    h.on(Hls.Events.MANIFEST_PARSED, () => {
      if (hls !== h) return;
      const options = hlsQualityOptions(h.levels);
      qualitySel.replaceChildren();
      const auto = el("option", "", "Auto");
      auto.value = "auto";
      qualitySel.appendChild(auto);
      for (const o of options) {
        const opt = el("option", "", `${o.height}p`);
        opt.value = String(o.index);
        qualitySel.appendChild(opt);
      }
      qualitySel.disabled = options.length === 0;

      const choice = store.get("ytHlsChoice", "auto");
      const pick = typeof choice === "number" && options.length ? options.find((o) => o.height <= choice) || options[options.length - 1] : null;
      if (pick) {
        h.currentLevel = pick.index;
        qualitySel.value = String(pick.index);
      } else {
        qualitySel.value = "auto";
      }
      const p = video.play();
      if (p && p.catch) p.catch(() => {});
    });
    h.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => {
      if (hls !== h || !h.autoLevelEnabled || qualitySel.value !== "auto") return;
      const lvl = h.levels[data.level];
      if (lvl && lvl.height) qualitySel.options[0].textContent = `Auto (${lvl.height}p)`;
    });
    h.on(Hls.Events.FRAG_LOADED, () => {
      hlsNetRetries = 0; // things are flowing again
    });
    h.on(Hls.Events.ERROR, (_e, data) => handleHlsError(h, data));

    h.loadSource(window.PrivaPath(`/api/youtube/hls/${encodeURIComponent(id)}/master.m3u8`));
    h.attachMedia(video);
  }

  function handleHlsError(h, data) {
    if (hls !== h || !data || !data.fatal) return; // stale instance, or hls.js already recovering
    const Hls = window.Hls;
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR && hlsNetRetries < 2) {
      hlsNetRetries++;
      h.startLoad();
      return;
    }
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR && hlsMediaRecoveries < 2) {
      hlsMediaRecoveries++;
      h.recoverMediaError();
      return;
    }
    setBuffering(false);
    setMessage(hlsErrorMessage(data));
  }

  function hlsErrorMessage(data) {
    const Hls = window.Hls;
    const code = data.response && data.response.code;
    // Our server answers failures with {message}; show it instead of a generic error.
    let serverMsg = "";
    try {
      serverMsg = JSON.parse(data.response.text).message || "";
    } catch {
      /* not JSON */
    }
    if (serverMsg) return serverMsg;
    if (data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR || data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR)
      return `Couldn't load the video's stream list${code ? ` (server returned ${code})` : ""}.`;
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR)
      return `The connection dropped while loading video data${code ? ` (server returned ${code})` : ""}.`;
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR) return "The browser couldn't decode this stream.";
    return `Playback failed (${data.details || "unknown error"}).`;
  }

  video.addEventListener("loadedmetadata", () => {
    if (pendingResume > 0) {
      try {
        video.currentTime = pendingResume;
      } catch {
        /* ignore: not seekable yet */
      }
    }
    pendingResume = 0;
    updateProgress();
  });
  video.addEventListener("playing", () => {
    setBuffering(false);
    syncPlayIcon();
    wake();
    updateMediaState();
  });
  video.addEventListener("waiting", () => setBuffering(true));
  video.addEventListener("canplay", () => setBuffering(false));
  video.addEventListener("seeked", () => setBuffering(false));
  video.addEventListener("play", syncPlayIcon);
  video.addEventListener("play", updateMediaState);
  video.addEventListener("pause", () => {
    syncPlayIcon();
    wake();
    updateMediaState();
  });
  video.addEventListener("timeupdate", updateProgress);
  video.addEventListener("timeupdate", updateMediaState);
  video.addEventListener("progress", updateProgress);
  video.addEventListener("durationchange", updateProgress);
  video.addEventListener("ended", () => {
    syncPlayIcon();
    // Clear the finished video's resume entry before playNext changes current.entry.
    if (current.entry) store.set(RESUME_KEY, updateResume(store.get(RESUME_KEY, {}), current.entry.id, 0, 0));
    if (queue.length) playNext();
  });
  video.addEventListener("error", () => {
    if (!hasMedia() || hls) return; // fired by us clearing the source, or hls.js owns error handling
    if (adaptiveActive && fallBackFromAdaptive("That quality couldn't be played.")) return;
    setBuffering(false);
    const code = video.error && video.error.code;
    setMessage(
      code === 2
        ? "The connection dropped while loading the video."
        : code === 3
        ? "The browser couldn't decode this stream. Try another quality."
        : "This stream couldn't be played (unsupported format or YouTube refused it). Try another quality."
    );
  });

  // ---------- channel link + subscribe (under the title) ----------

  function renderChannel(info, token) {
    channelEl.replaceChildren();
    subBtn.hidden = true;
    channelIcon.hidden = true;
    channelIcon.removeAttribute("src");
    metaEl.textContent = "";
    if (!info) return;
    metaEl.textContent = [fmtViews(info.views), timeAgo(info.uploadedAt, Date.now(), info.uploadedApprox)].filter(Boolean).join(" • ");
    const name = info.author || "";
    if (info.channelId && name) {
      const link = el("button", "yt-link-btn", name);
      link.type = "button";
      link.title = "Open this channel";
      link.addEventListener("click", () => openChannel(info.channelId, name));
      channelEl.appendChild(link);
      subBtn.hidden = false;
      subBtn.dataset.channel = info.channelId;
      subBtn.onclick = () => toggleSubscription(info.channelId, name);
      syncSubButtons();
      showChannelIcon(info.channelId, token);
    } else {
      channelEl.textContent = name;
    }
  }

  channelIcon.addEventListener("error", () => {
    channelIcon.hidden = true;
  });

  // The channel's icon: from what we've already seen, else looked up once in the background
  // (the same cached request the channel page uses, so opening the channel afterwards is instant).
  async function showChannelIcon(channelId, token) {
    const apply = () => {
      const url = knownIcon(channelId);
      if (!url || token !== playToken) return !!url;
      if (window.PrivaSplit) channelIcon.crossOrigin = "use-credentials";
      channelIcon.src = url;
      channelIcon.hidden = false;
      return true;
    };
    if (apply()) return;
    try {
      const data = await api(window.PrivaPath(`/api/youtube/channel/${encodeURIComponent(channelId)}?page=1`));
      if (data.channel) {
        rememberChannel(data.channel);
        // keep an existing subscription's stored icon in step
        const subs = readSubs();
        const sub = subs.find((c) => c.id === channelId);
        if (sub && !sub.icon) {
          sub.icon = safeImageUrl(data.channel.avatar);
          store.set(SUBS_KEY, subs);
          feeds.subs.sig = null;
        }
        apply();
      }
    } catch {
      /* the icon is decoration; never block playback on it */
    }
  }

  // ---------- close the player, back to Home ----------

  function closePlayer() {
    finishWatch();
    saveResume(true);
    playToken++; // any lookup still in flight for the video is now stale
    videoRequest?.abort();
    goLiveBtn.hidden = true;
    seek.disabled = false;
    videoRequest = null;
    destroyHls();
    stopAudio();
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.querySelectorAll("track").forEach((t) => t.remove());
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
    if (document.pictureInPictureElement && document.exitPictureInPicture) document.exitPictureInPicture().catch(() => {});
    current.entry = null;
    updateSaveVideoButton();
    updateMediaMetadata();
    updateMediaState();
    current.info = null;
    current.formatId = null;
    current.qlist = [];
    current.option = null;
    current.segments = [];
    current.skipped = new Set(); // kept in step with current.segments; play() also resets both
    setMessage("");
    setBuffering(false);
    fillQuality([]);
    fillCaptions([]);
    renderChannel(null);
    syncPlayIcon();
    updateProgress();
    playerWrap.hidden = true;
    ccPanel.hidden = true;
    feeds.related.videoId = null; // the Related list belonged to that video
    feeds.related.stale = true;
    feedTabs.querySelector('[data-feed="related"]').hidden = true;
    showFeed("home");
    view.scrollTop = 0;
  }
  closeBtn.addEventListener("click", closePlayer);

  // ---------- captions ----------

  const CAPTION_KEY = "ytCaptionLang";

  function fillCaptions(list) {
    captionSel.replaceChildren();
    captionSel.hidden = list.length === 0;
    ccStyleBtn.hidden = list.length === 0;
    if (!list.length) ccPanel.hidden = true;
    if (!list.length) return;
    const off = el("option", "", "CC off");
    off.value = "off";
    captionSel.appendChild(off);
    for (const c of list) {
      const o = el("option", "", c.auto ? `${c.name} (auto)` : c.name);
      o.value = c.lang;
      captionSel.appendChild(o);
    }
    const want = store.get(CAPTION_KEY, "off");
    captionSel.value = list.some((c) => c.lang === want) ? want : "off";
    applyCaption();
  }

  function applyCaption() {
    video.querySelectorAll("track").forEach((t) => {
      // Disable before removing: some browsers keep rendering the last active
      // cue on screen until something else repaints the text-track layer (we
      // saw it linger until the next quality change, which reloads the video),
      // if the <track> is just removed without first telling it to stop.
      if (t.track) t.track.mode = "disabled";
      t.remove();
    });
    const lang = captionSel.value;
    if (!current.entry || !lang || lang === "off") return;
    const track = el("track");
    track.kind = "subtitles";
    track.label = captionSel.selectedOptions[0].textContent;
    track.srclang = lang.slice(0, 20);
    track.src = window.PrivaPath(`/api/youtube/captions/${encodeURIComponent(current.entry.id)}/${encodeURIComponent(lang)}.vtt`);
    track.default = true;
    video.appendChild(track);
    track.addEventListener("load", () => {
      track.track.mode = "showing";
      applyCueLines();
    });
    track.track.mode = "showing";
  }
  // ---------- caption appearance (size, colour, background, font, outline, position) ----------

  const CC_STYLE_KEY = "ytCaptionStyle";
  const { normalizeCaptionStyle, captionCss, captionDeclarations, cueLine, CAPTION_CHOICES } = window.YtPure;
  let ccStyle = normalizeCaptionStyle(store.get(CC_STYLE_KEY, null));
  const cueStyleEl = document.createElement("style"); // holds the video::cue rule
  document.head.appendChild(cueStyleEl);
  let ccPreview = null;

  // Cue position can't be set from CSS: it's a property of each cue.
  function applyCueLines() {
    const line = cueLine(ccStyle.position);
    for (const track of video.textTracks || []) {
      for (const cue of track.cues ? Array.from(track.cues) : []) {
        cue.snapToLines = true;
        cue.line = line;
        // Pin these explicitly rather than leaving them at their nominal "auto"
        // defaults: some engines drift a cue's horizontal position (seen as
        // captions stuck along one edge) once .line is touched at all, unless
        // align/position/size are set alongside it.
        cue.align = "center";
        cue.position = "auto";
        cue.size = 100;
      }
    }
  }

  function applyCaptionStyle() {
    cueStyleEl.textContent = captionCss(ccStyle, "#ytVideo::cue");
    if (ccPreview) Object.assign(ccPreview.style, captionDeclarations(ccStyle));
    applyCueLines();
  }

  function buildCaptionPanel() {
    ccPanel.replaceChildren(el("div", "yt-cc-title", "Caption style"));
    const cap = (k) => k.charAt(0).toUpperCase() + k.slice(1);
    const rows = [
      ["Size", "size", CAPTION_CHOICES.size.map((v) => [String(v), `${v}%`])],
      ["Colour", "color", Object.keys(CAPTION_CHOICES.color).map((k) => [k, cap(k)])],
      ["Background", "bg", CAPTION_CHOICES.bg.map((v) => [String(v), v === 0 ? "None" : `${v}%`])],
      ["Font", "font", Object.keys(CAPTION_CHOICES.font).map((k) => [k, cap(k)])],
      ["Outline", "edge", Object.keys(CAPTION_CHOICES.edge).map((k) => [k, cap(k)])],
      ["Position", "position", CAPTION_CHOICES.position.map((k) => [k, cap(k)])],
    ];
    const selects = {};
    for (const [label, key, options] of rows) {
      const row = el("label", "yt-cc-row");
      row.appendChild(el("span", "", label));
      const sel = el("select", "yt-select");
      for (const [value, text] of options) {
        const o = el("option", "", text);
        o.value = value;
        sel.appendChild(o);
      }
      sel.value = String(ccStyle[key]);
      sel.addEventListener("change", () => {
        const raw = key === "size" || key === "bg" ? Number(sel.value) : sel.value;
        ccStyle = normalizeCaptionStyle({ ...ccStyle, [key]: raw });
        store.set(CC_STYLE_KEY, ccStyle);
        applyCaptionStyle();
      });
      selects[key] = sel;
      row.appendChild(sel);
      ccPanel.appendChild(row);
    }
    ccPreview = el("div", "yt-cc-preview", "The quick brown fox jumps over the lazy dog");
    const reset = el("button", "yt-link-btn", "Reset to default");
    reset.type = "button";
    reset.addEventListener("click", () => {
      ccStyle = normalizeCaptionStyle(null);
      store.set(CC_STYLE_KEY, ccStyle);
      for (const [key, sel] of Object.entries(selects)) sel.value = String(ccStyle[key]);
      applyCaptionStyle();
    });
    ccPanel.append(ccPreview, reset);
  }
  buildCaptionPanel();
  applyCaptionStyle();

  ccStyleBtn.addEventListener("click", () => {
    ccPanel.hidden = !ccPanel.hidden;
  });
  document.addEventListener("click", (e) => {
    if (!ccPanel.hidden && !e.target.closest(".yt-cc-panel, .yt-cc-style")) ccPanel.hidden = true;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !ccPanel.hidden) ccPanel.hidden = true;
  });

  captionSel.addEventListener("change", () => {
    store.set(CAPTION_KEY, captionSel.value);
    applyCaption();
    captionSel.blur();
  });

  // ---------- SponsorBlock (opt-in: the server looks segments up on our behalf) ----------

  const SPONSOR_KEY = "ytSponsor";
  sponsorBox.checked = !!store.get(SPONSOR_KEY, false);

  async function loadSponsorSegments(id, token) {
    current.segments = [];
    if (!sponsorBox.checked) return;
    try {
      const data = await api(window.PrivaPath(`/api/youtube/sponsorblock/${encodeURIComponent(id)}`));
      if (token === playToken && Array.isArray(data.segments)) current.segments = data.segments;
    } catch {
      /* SponsorBlock is optional; playback never depends on it */
    }
  }
  sponsorBox.addEventListener("change", () => {
    store.set(SPONSOR_KEY, sponsorBox.checked);
    if (current.entry) loadSponsorSegments(current.entry.id, playToken);
    else current.segments = [];
  });
  video.addEventListener("timeupdate", () => {
    if (!sponsorBox.checked || !current.segments.length) return;
    const seg = segmentToSkip(current.segments, video.currentTime, current.skipped);
    if (!seg) return;
    current.skipped.add(`${seg.start}-${seg.end}`); // once per segment, so seeking back is respected
    video.currentTime = seg.end;
    const msg = `Skipped ${seg.category}`;
    setMessage(msg);
    setTimeout(() => playerMsg.textContent === msg && setMessage(""), 2000);
  });

  // ---------- resume where you left off ----------

  const RESUME_KEY = "ytResume";
  let lastResumeSave = 0;
  function saveResume(force) {
    if (!current.entry || !hasMedia() || current.info?.isLive) return;
    const now = Date.now();
    if (!force && now - lastResumeSave < 5000) return;
    lastResumeSave = now;
    const d = Number.isFinite(video.duration) ? video.duration : (current.info && current.info.duration) || 0;
    store.set(RESUME_KEY, updateResume(store.get(RESUME_KEY, {}), current.entry.id, video.currentTime, d));
  }
  video.addEventListener("timeupdate", () => saveResume(false));
  video.addEventListener("pause", () => saveResume(true));
  window.addEventListener("pagehide", () => saveResume(true));

  // ---------- loop, picture-in-picture, theater mode ----------

  function setLoop(on) {
    on = !!on && !current.info?.isLive;
    video.loop = on;
    loopBtn.classList.toggle("is-on", on);
    loopBtn.setAttribute("aria-pressed", String(on));
  }
  loopBtn.addEventListener("click", () => setLoop(!video.loop));

  const pipSupported = !!document.pictureInPictureEnabled && typeof video.requestPictureInPicture === "function";
  pipBtn.hidden = !pipSupported;
  function togglePip() {
    if (!pipSupported || !hasMedia()) return;
    if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
    else video.requestPictureInPicture().catch(() => {});
  }
  pipBtn.addEventListener("click", togglePip);

  const THEATER_KEY = "ytTheater";
  function setTheater(on) {
    playerWrap.classList.toggle("is-theater", on);
    theaterBtn.classList.toggle("is-on", on);
    theaterBtn.setAttribute("aria-pressed", String(on));
    store.set(THEATER_KEY, on);
  }
  theaterBtn.addEventListener("click", () => setTheater(!playerWrap.classList.contains("is-theater")));

  // ---------- controls ----------

  function syncPlayIcon() {
    const paused = video.paused;
    setIcon(playBtn, paused ? "play" : "pause");
    playBtn.setAttribute("aria-label", paused ? "Play" : "Pause");
  }

  function togglePlay() {
    if (!hasMedia()) return;
    if (video.paused) {
      const p = video.play();
      if (p && p.catch) p.catch(() => {});
    } else {
      video.pause();
    }
  }

  let scrubbing = false;

  function updateProgress() {
    const t = video.currentTime || 0;
    if (current.info?.isLive && hls) {
      const bounds = video.seekable;
      const start = bounds?.length ? bounds.start(0) : 0;
      const end = bounds?.length ? bounds.end(bounds.length - 1) : 0;
      const span = Math.max(0, end - start);
      const pct = span ? Math.max(0, Math.min(100, 100 * (t - start) / span)) : 0;
      if (!scrubbing) seek.value = Math.round(pct * 10);
      seek.disabled = !span;
      seek.style.setProperty("--played", `${pct}%`);
      const behind = Number.isFinite(hls.liveSyncPosition) ? Math.max(0, hls.liveSyncPosition - t) : Math.max(0, end - t);
      timeEl.textContent = behind > 5 ? `LIVE · ${fmtTime(behind)} behind` : "LIVE";
      goLiveBtn.hidden = false;
      goLiveBtn.disabled = behind <= 5;
      return;
    }
    const d = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : (current.info && current.info.duration) || 0;
    const pct = d ? Math.min(100, (t / d) * 100) : 0;
    if (!scrubbing) seek.value = Math.round(pct * 10);
    seek.style.setProperty("--played", `${pct}%`);
    timeEl.textContent = `${fmtTime(t)} / ${fmtTime(d)}`;

    let end = 0;
    const b = video.buffered;
    if (b && b.length) {
      for (let i = 0; i < b.length; i++) {
        if (b.start(i) <= t + 0.5 && b.end(i) > end) end = b.end(i);
      }
    }
    seek.style.setProperty("--buffered", `${d ? Math.min(100, (end / d) * 100) : 0}%`);
  }

  const seekDuration = () => (Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0);

  seek.addEventListener("pointerdown", () => {
    scrubbing = true;
  });
  seek.addEventListener("input", () => {
    scrubbing = true;
    const d = seekDuration();
    const pct = Number(seek.value) / 10;
    seek.style.setProperty("--played", `${pct}%`);
    if (current.info?.isLive && hls) {
      const bounds = video.seekable;
      if (bounds?.length) timeEl.textContent = `LIVE · ${fmtTime((1 - pct / 100) * (bounds.end(bounds.length - 1) - bounds.start(0)))} behind`;
      return;
    }
    timeEl.textContent = `${fmtTime((pct / 100) * d)} / ${fmtTime(d)}`;
  });
  seek.addEventListener("change", () => {
    if (current.info?.isLive && hls) {
      const bounds = video.seekable;
      if (bounds?.length) video.currentTime = bounds.start(0) + Number(seek.value) / 1000 * (bounds.end(bounds.length - 1) - bounds.start(0));
      scrubbing = false;
      seek.blur();
      return;
    }
    const d = seekDuration();
    if (d) video.currentTime = (Number(seek.value) / 1000) * d;
    scrubbing = false;
    seek.blur(); // hand keyboard shortcuts back to the page
  });
  for (const event of ["pointerup", "pointercancel", "blur"]) {
    seek.addEventListener(event, () => { scrubbing = false; });
  }

  function seekBy(delta) {
    const d = seekDuration();
    let t = video.currentTime + delta;
    if (current.info?.isLive && hls && video.seekable?.length) {
      t = Math.max(video.seekable.start(0), Math.min(video.seekable.end(video.seekable.length - 1), t));
    } else t = Math.max(0, d ? Math.min(d, t) : t);
    video.currentTime = t;
    updateProgress();
  }

  goLiveBtn.addEventListener("click", () => {
    if (!current.info?.isLive || !hls) return;
    const bounds = video.seekable;
    const target = Number.isFinite(hls.liveSyncPosition) ? hls.liveSyncPosition :
      bounds?.length ? bounds.end(bounds.length - 1) - 2 : NaN;
    if (Number.isFinite(target)) video.currentTime = Math.max(0, target);
    updateProgress();
  });

  function syncVolumeUI() {
    const level = video.muted ? 0 : Math.round(video.volume * 100);
    volume.value = String(level);
    setIcon(muteBtn, level === 0 ? "muted" : "volume");
    muteBtn.setAttribute("aria-label", level === 0 ? "Unmute" : "Mute");
  }

  volume.addEventListener("input", () => {
    const v = Number(volume.value) / 100;
    video.volume = v;
    video.muted = v === 0;
  });
  volume.addEventListener("change", () => volume.blur());
  video.addEventListener("volumechange", () => {
    syncVolumeUI();
    store.set("ytVolume", video.volume);
    store.set("ytMuted", video.muted);
  });

  function toggleMute() {
    if (video.muted || video.volume === 0) {
      video.muted = false;
      if (video.volume === 0) video.volume = 0.5;
    } else {
      video.muted = true;
    }
  }

  function changeVolume(delta) {
    video.muted = false;
    video.volume = Math.min(1, Math.max(0, Math.round((video.volume + delta) * 100) / 100));
  }

  for (const s of SPEEDS) {
    const opt = el("option", "", `${s}x`);
    opt.value = String(s);
    speedSel.appendChild(opt);
  }
  speedSel.value = "1";

  function setSpeed(rate) {
    video.defaultPlaybackRate = rate;
    video.playbackRate = rate;
    speedSel.value = String(rate);
    store.set("ytSpeed", rate);
  }
  speedSel.addEventListener("change", () => {
    setSpeed(Number(speedSel.value));
    speedSel.blur();
  });
  function stepSpeed(dir) {
    const i = SPEEDS.indexOf(Number(speedSel.value));
    const next = SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, (i < 0 ? 2 : i) + dir))];
    setSpeed(next);
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) {
      if (document.exitFullscreen) document.exitFullscreen();
    } else if (player.requestFullscreen) {
      player.requestFullscreen().catch(() => {});
    }
  }
  document.addEventListener("fullscreenchange", () => {
    const on = !!document.fullscreenElement;
    setIcon(fsBtn, on ? "exitFullscreen" : "fullscreen");
    fsBtn.setAttribute("aria-label", on ? "Exit fullscreen" : "Fullscreen");
  });

  playBtn.addEventListener("click", togglePlay);
  nextBtn.addEventListener("click", () => playNext());
  muteBtn.addEventListener("click", toggleMute);
  fsBtn.addEventListener("click", toggleFullscreen);
  video.addEventListener("click", togglePlay);
  video.addEventListener("dblclick", toggleFullscreen);

  // hide the controls after a moment of mouse inactivity while playing
  let idleTimer = null;
  function wake() {
    player.classList.remove("is-idle");
    clearTimeout(idleTimer);
    if (!video.paused) idleTimer = setTimeout(() => player.classList.add("is-idle"), 2500);
  }
  player.addEventListener("mousemove", wake);
  player.addEventListener("mouseleave", () => {
    clearTimeout(idleTimer);
    if (!video.paused) idleTimer = setTimeout(() => player.classList.add("is-idle"), 800);
  });

  // ---------- queue ----------

  const queue = [];

  function addToQueue(item) {
    if (queue.some((q) => q.id === item.id)) return;
    queue.push(item);
    renderQueue();
  }

  function removeFromQueue(id) {
    const i = queue.findIndex((q) => q.id === id);
    if (i >= 0) queue.splice(i, 1);
    renderQueue();
  }

  function playNext() {
    const next = queue.shift();
    renderQueue();
    if (next) play(next);
  }

  function renderQueue() {
    queueWrap.hidden = queue.length === 0;
    nextBtn.disabled = queue.length === 0;
    queueList.replaceChildren();
    for (const item of queue) {
      const li = el("li");
      const img = el("img");
      img.alt = "";
      img.loading = "lazy";
      if (window.PrivaSplit) img.crossOrigin = "use-credentials";
      img.src = safeThumb(item.thumbnail);

      const text = el("div", "yt-queue-text");
      text.append(el("p", "yt-queue-title", item.title), el("p", "yt-queue-author", item.author || ""));

      const playNow = el("button", "yt-mini-btn");
      playNow.type = "button";
      playNow.title = "Play now";
      playNow.setAttribute("aria-label", "Play now");
      setIcon(playNow, "play");
      playNow.addEventListener("click", () => {
        removeFromQueue(item.id);
        play(item);
      });

      const remove = el("button", "yt-mini-btn", "×");
      remove.type = "button";
      remove.title = "Remove from queue";
      remove.setAttribute("aria-label", "Remove from queue");
      remove.addEventListener("click", () => removeFromQueue(item.id));

      li.append(img, text, playNow, remove);
      queueList.appendChild(li);
    }
  }

  queueClear.addEventListener("click", () => {
    queue.length = 0;
    renderQueue();
  });

  // ---------- keyboard shortcuts ----------

  document.addEventListener("keydown", (e) => {
    if (!view.classList.contains("is-active")) return; // only while the YouTube view is showing
    if (e.ctrlKey || e.metaKey || e.altKey) return; // leave browser shortcuts alone
    const t = e.target;
    const tag = t && t.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (t && t.isContentEditable)) return;
    if (tag === "BUTTON" && (e.key === " " || e.key === "Enter")) return; // let the button act

    if (e.key === "/") {
      e.preventDefault();
      input.focus();
      input.select();
      return;
    }
    if (e.key === "n" || e.key === "N") {
      if (queue.length) {
        e.preventDefault();
        playNext();
      }
      return;
    }
    if (!hasMedia()) return;

    let handled = true;
    switch (e.key) {
      case " ":
      case "k":
      case "K":
        togglePlay();
        break;
      case "ArrowLeft":
        seekBy(-5);
        break;
      case "ArrowRight":
        seekBy(5);
        break;
      case "j":
      case "J":
        seekBy(-10);
        break;
      case "l":
      case "L":
        seekBy(10);
        break;
      case "ArrowUp":
        changeVolume(0.05);
        break;
      case "ArrowDown":
        changeVolume(-0.05);
        break;
      case "m":
      case "M":
        toggleMute();
        break;
      case "f":
      case "F":
        toggleFullscreen();
        break;
      case "t":
      case "T":
        theaterBtn.click();
        break;
      case "i":
      case "I":
        togglePip();
        break;
      case "r":
      case "R":
        setLoop(!video.loop);
        break;
      case "<":
        stepSpeed(-1);
        break;
      case ">":
        stepSpeed(1);
        break;
      default:
        if (/^[0-9]$/.test(e.key)) {
          const d = seekDuration();
          if (d) video.currentTime = (Number(e.key) / 10) * d;
          updateProgress();
        } else {
          handled = false;
        }
    }
    if (handled) e.preventDefault();
  });

  // ---------- startup ----------

  // Read both saved values BEFORE applying either: setting one fires
  // `volumechange`, whose handler would otherwise overwrite the other.
  const volumeSetting = Number(store.get("ytVolume", 1));
  const savedVolume = Number.isFinite(volumeSetting) ? Math.min(1, Math.max(0, volumeSetting)) : 1;
  const savedMuted = !!store.get("ytMuted", false);
  video.volume = savedVolume;
  video.muted = savedMuted;
  setIcon(playBtn, "play");
  setIcon(nextBtn, "next");
  setIcon(fsBtn, "fullscreen");
  setIcon(loopBtn, "loop");
  setIcon(pipBtn, "pip");
  setIcon(theaterBtn, "theater");
  setTheater(!!store.get(THEATER_KEY, false));
  const savedSpeed = Number(store.get("ytSpeed", 1));
  if (SPEEDS.includes(savedSpeed)) setSpeed(savedSpeed);
  syncVolumeUI();
  for (const name of ["home", "results", "related", "subs", "channel", "playlist", "history", "saved"]) createFeed(name);
  syncSubButtons();
  showFeed("home");

  window.addEventListener("storage", event => {
    if (event.storageArea && event.storageArea !== window.PrivaStorage) return;
    if (event.key !== null && ![HISTORY_KEY, REC_KEY, SUBS_KEY, SAVED_KEY, HOME_ALGO_KEY].includes(event.key)) return;
    const reset = event.key === null || (event.key === REC_KEY && (event.newValue === null || event.newValue === "{}"));
    if (reset || (event.key === HISTORY_KEY && watchSession && !readHistory().some(h => h.id === watchSession.id))) watchSession = null;
    if (reset || event.key === HISTORY_KEY) rec.clearLearningCache();
    homeAlgoSel.value = homeAlgorithm();
    feeds.subs.sig = null;
    syncSubButtons();
    // Impression-only writes from other tabs must not rebuild Home: rebuilding
    // creates new impressions and would make the tabs endlessly refresh each other.
    refreshRecommendations(reset || event.key !== REC_KEY);
    updateLearningControls();
    if (activeFeed === "history") ensureHistory();
    if (activeFeed === "subs") { ensureSubs(); kickFeed(feeds.subs); }
    if (activeFeed === "saved") ensureSaved();
  });
  if (typeof MutationObserver === "function") {
    new MutationObserver(() => {
      if (view.classList.contains("is-active")) {
        refreshRecommendations();
        kickFeed(feeds[activeFeed]);
      }
    }).observe(view, { attributes: true, attributeFilter: ["class"] });
  }

  // Tell the user up front if yt-dlp is missing, instead of on their first search.
  (async () => {
    try {
      await api(window.PrivaPath("/api/youtube/status"));
    } catch (err) {
      if (err.code === "not_installed") showBanner(`${err.message} Then reload this page.`);
    }
  })();
})();
