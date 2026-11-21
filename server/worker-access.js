"use strict";

const crypto = require("node:crypto");

function createWorkerAccess() {
  const grants = new Map();
  const sessions = new Map();
  const keys = new Map();

  function issue(sessionId, engine, now = Date.now()) {
    for (const [key, value] of grants) if (value.expires <= now) grants.delete(key);
    for (const [key, value] of grants) if (value.sessionId === sessionId && value.engine === engine) grants.delete(key);
    const grant = crypto.randomBytes(32).toString("hex");
    grants.set(grant, { sessionId, engine, expires: now + 60_000 });
    return grant;
  }

  function redeem(grant, engine, now = Date.now()) {
    const entry = grants.get(grant);
    grants.delete(grant);
    if (!entry || entry.expires <= now || entry.engine !== engine) return null;
    const current = sessions.get(entry.sessionId) || new Map();
    let key = current.get(engine);
    if (!key) {
      key = crypto.randomBytes(32).toString("hex");
      current.set(engine, key);
      sessions.set(entry.sessionId, current);
      keys.set(key, { sessionId: entry.sessionId, engine });
    }
    return { key, sessionId: entry.sessionId };
  }

  const authorize = key => keys.get(key);

  function revoke(sessionId) {
    for (const key of sessions.get(sessionId)?.values() || []) keys.delete(key);
    sessions.delete(sessionId);
    for (const [key, entry] of grants) if (entry.sessionId === sessionId) grants.delete(key);
  }

  return { issue, redeem, authorize, revoke };
}

module.exports = { createWorkerAccess };
