"use strict";

(async () => {
  const settings = document.documentElement.dataset;
  const params = new URLSearchParams(location.hash.slice(1));
  const grant = params.get("grant");
  const uvGrant = params.get("uvGrant");
  const account = params.get("account");
  const bridgeOnly = params.get("bridge") === "1";
  history.replaceState(null, "", location.pathname);
  const status = document.querySelector("p");
  try {
    if (!/^[a-f0-9-]{36}$/.test(account || "")) throw new Error("Missing browsing account.");
    const accountKey = "privaproxy.browse-account";
    const previous = localStorage.getItem(accountKey);
    if (previous && previous !== account) {
      throw new Error("This browser profile has site data for another PrivaProxy account. Open PrivaProxy in a separate browser profile to keep both accounts’ data private.");
    }
    localStorage.setItem(accountKey, account);
    const { ScramjetController } = $scramjetLoadController();
    const root = new URL("./", location.href).pathname;
    const scope = root + "service/";
    localStorage.setItem("bare-mux-path", new URL("../baremux/worker.js", location.href).pathname);
    const controller = new ScramjetController({
      prefix: scope,
      files: {
        all: root + "scramjet.all.js",
        sync: root + "scramjet.sync.js",
        wasm: root + "scramjet.wasm.wasm",
      },
    });
    await controller.init();
    // Scramjet's service worker requests a BareMux port from live windows
    // when it needs its public suffix data. Keep the listener in this
    // browser-origin window and serve only the bundled PSL through it.
    const { BareMuxConnection } = await import("../baremux/index.mjs");
    const bareMux = new BareMuxConnection(new URL("../baremux/worker.js", location.href).pathname);
    await bareMux.setTransport(new URL("./psl-transport.js", location.href).href, []);
    if (bridgeOnly) {
      if (window.parent === window) location.replace(settings.returnUrl);
      else window.parent.postMessage({ privaproxy: "browser-setup", ready: true }, new URL(settings.returnUrl).origin);
      return;
    }
    if (![grant, uvGrant].every(value => /^[a-f0-9]{64}$/.test(value || ""))) throw new Error("Missing browsing grant.");
    async function register(directory, token) {
      const workerUrl = directory + "relay-worker.js?grant=" + token;
      const registration = await navigator.serviceWorker.register(workerUrl, { scope: directory + "service/", updateViaCache: "none" });
      const worker = [registration.installing, registration.waiting, registration.active]
        .find(candidate => candidate && new URL(candidate.scriptURL).searchParams.get("grant") === token);
      if (!worker) throw new Error("Browsing worker registration did not start.");
      if (worker.state !== "activated") await new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error("Browser setup timed out.")), 15000);
        function finish(error) {
          clearTimeout(timer);
          worker.removeEventListener("statechange", changed);
          if (error) reject(error);
          else resolve();
        }
        function changed() {
          if (worker.state === "activated") finish();
          if (worker.state === "redundant") finish(new Error("Browsing worker failed to start."));
        }
        worker.addEventListener("statechange", changed);
        changed();
      });
    }
    const uv = new URL("../uv/", location.href).pathname;
    await Promise.all([register(root, grant), register(uv, uvGrant)]);
    if (window.parent === window) location.replace(settings.returnUrl);
    else window.parent.postMessage({ privaproxy: "browser-setup", ready: true }, new URL(settings.returnUrl).origin);
  } catch (error) {
    status.textContent = error.message;
    if (window.parent !== window) {
      window.parent.postMessage({ privaproxy: "browser-setup", ready: false, error: error.message }, new URL(settings.returnUrl).origin);
    }
  }
})();
