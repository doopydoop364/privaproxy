"use strict";

(() => {
  const settings = document.querySelector('meta[name="privaproxy-api"]');
  if (!settings) return;
  const apiOrigin = settings.content;
  const browseOrigin = document.querySelector('meta[name="privaproxy-browse"]')?.content;
  const path = window.PrivaPath;
  window.PrivaPath = value => {
    const resolved = path(value);
    return typeof resolved === "string" && resolved.startsWith(window.PrivaBasePath + "/api/")
      ? apiOrigin + window.PrivaBasePath + resolved.slice(window.PrivaBasePath.length + 4) : resolved;
  };
  const original = window.fetch.bind(window);
  window.fetch = (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    return url.origin === apiOrigin
      ? original(input, { ...options, credentials: "include" })
      : original(input, options);
  };
  window.PrivaSplit = { apiOrigin, browseOrigin };
  document.addEventListener("DOMContentLoaded", () => {
    const current = location.pathname.slice(window.PrivaBasePath.length);
    if (!window.PrivaAccountBootstrap?.user && ["", "/", "/index.html", "/account"].includes(current)) {
      location.replace(path("/login"));
    }
  });
  document.addEventListener("submit", async event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.method !== "post") return;
    const url = new URL(form.action);
    const action = url.pathname.slice(window.PrivaBasePath.length);
    if (!["/login", "/register", "/logout"].includes(action)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const button = form.querySelector("button");
    button.disabled = true;
    try {
      if (action === "/logout" && window.PrivaAccount && !await window.PrivaAccount.flush()) return;
      const response = await fetch(apiOrigin + url.pathname, {
        method: "POST", body: new URLSearchParams(new FormData(form)),
      });
      if (!response.ok) throw new Error(response.status === 401 ? "Sign-in failed." : "Request failed (" + response.status + ").");
      if (action === "/logout") sessionStorage.removeItem("privaproxy.worker-account." + (window.PrivaBasePath || "/"));
      location.replace(path(action === "/logout" ? "/login" : "/"));
    } catch (error) {
      let status = form.querySelector("[role=status]");
      if (!status) {
        status = document.createElement("p");
        status.setAttribute("role", "status");
        form.appendChild(status);
      }
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }, true);
})();
