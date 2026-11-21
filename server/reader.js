"use strict";

const DROP = /<(script|style|noscript|svg|canvas|nav|header|footer|aside|form|button|iframe|video|audio|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(value) {
  return String(value).replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] === "#") {
      const hex = entity[1]?.toLowerCase() === "x";
      const number = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(number) && number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : " ";
    }
    return ENTITIES[entity.toLowerCase()] || " ";
  });
}

function textContent(html) {
  return decodeEntities(String(html).replace(/<!--([\s\S]*?)-->/g, " ").replace(/<[^>]*>/g, " "))
    .replace(/[\t\f\v ]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}

function extractArticle(html) {
  const source = String(html).slice(0, 2 * 1024 * 1024);
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(source);
  const articleMatch = /<(article|main)\b[^>]*>([\s\S]*?)<\/\1\s*>/i.exec(source);
  let body = articleMatch ? articleMatch[2] : /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(source)?.[1] || source;
  body = body.replace(DROP, " ");
  const blocks = [];
  const blockPattern = /<(h[1-6]|p|blockquote|li|pre)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
  let match;
  while ((match = blockPattern.exec(body)) && blocks.length < 500) {
    const text = textContent(match[2]);
    if (text.length >= 2) blocks.push({ type: match[1].toLowerCase(), text: text.slice(0, 12000) });
  }
  if (!blocks.length) {
    const text = textContent(body);
    if (text) blocks.push(...text.split(/\n{2,}/).filter(Boolean).slice(0, 500).map(value => ({ type: "p", text: value.slice(0, 12000) })));
  }
  return {
    title: (titleMatch && textContent(titleMatch[1]) || "Reader view").slice(0, 300),
    blocks: blocks.slice(0, 500),
  };
}

async function readBounded(stream, limit = 2 * 1024 * 1024) {
  const chunks = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.length;
    if (length > limit) {
      stream.destroy();
      throw Object.assign(new Error("This page is too large for Reader mode."), { status: 413 });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function createReaderRouter({ auth, accounts }) {
  const express = require("express");
  const router = express.Router();
  router.get("/", async (req, res, next) => {
    if (!auth.authorized(req)) return res.sendStatus(401);
    if (!accounts) return res.sendStatus(503);
    const target = typeof req.query.url === "string" ? req.query.url : "";
    let url;
    try {
      url = new URL(target);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port || url.href.length > 4096) throw new Error();
    } catch { return res.status(400).json({ error: "invalid_url", message: "Enter a public HTTP or HTTPS page URL." }); }
    try {
      const active = auth.session(req);
      const userId = active?.user?.id;
      if (!userId) return res.sendStatus(401);
      const result = await accounts.siteRelayFor(req.privaChannel === "next" ? "next" : "stable").request(userId, url.href, {
        method: "GET", headers: { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", "user-agent": "PrivaProxy Reader/1.0" },
        sameSiteContext: "lax", signal: AbortSignal.timeout(20_000),
      });
      result.body.on("error", () => {});
      if (result.status < 200 || result.status >= 300) {
        result.body.resume();
        return res.status(422).json({ error: "upstream_status", message: `The page returned HTTP ${result.status}.` });
      }
      const type = String(result.headers["content-type"] || "").toLowerCase();
      if (!type.includes("text/html") && !type.includes("application/xhtml+xml")) {
        result.body.resume();
        return res.status(415).json({ error: "not_html", message: "Reader mode works with HTML pages." });
      }
      const article = extractArticle(await readBounded(result.body));
      if (!article.blocks.length) return res.status(422).json({ error: "no_article", message: "Could not find readable text on this page." });
      res.set("Cache-Control", "no-store").json({ ...article, url: url.href });
    } catch (error) {
      if (!res.headersSent) next(error);
    }
  });
  return router;
}

module.exports = { extractArticle, readBounded, createReaderRouter };
