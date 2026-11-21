"use strict";

// The split-origin Scramjet service worker only needs BareMux for this
// public data file. Site requests themselves go through the authenticated
// account relay worker, so this transport deliberately rejects other URLs.
export default class PublicSuffixListTransport {
  ready = false;

  async init() { this.ready = true; }
  meta() { return {}; }
  connect() { throw new Error("WebSockets are unavailable in the public suffix transport."); }

  async request(remote, method, _body, _headers, signal) {
    if (remote.origin !== "https://publicsuffix.org" ||
        remote.pathname !== "/list/public_suffix_list.dat" ||
        !["GET", "HEAD"].includes(method)) {
      throw new Error("The split-origin Scramjet transport only serves public suffix data.");
    }
    const response = await fetch(new URL("./public_suffix_list.dat", import.meta.url), { method, signal });
    return {
      body: response.body,
      headers: Object.fromEntries(response.headers),
      status: response.status,
      statusText: response.statusText,
    };
  }
}
