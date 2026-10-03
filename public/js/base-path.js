"use strict";
(() => {
  const base = document.querySelector('meta[name="privaproxy-base"]')?.content || "";
  window.PrivaBasePath = base;
  window.PrivaPath = path => {
    if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) return path;
    if (base && (path === base || path.startsWith(base + "/"))) return path;
    return path === "/" ? base || "/" : base + path;
  };
})();
