"use strict";

function relayEndpoint(apiOrigin, prefix) {
  const base = prefix === "/" ? "" : prefix;
  return apiOrigin + base + "/api/browse/relay";
}

module.exports = { relayEndpoint };
