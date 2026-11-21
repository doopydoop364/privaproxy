"use strict";

async function recoverScramjetRequestBody(request, maxBytes = Infinity) {
  // Some Firefox service workers expose blob() but omit Request.body.
  if (request.method === "GET" || request.method === "HEAD" || request.body) return;
  const body = await request.blob();
  if (body.size > maxBytes) throw new Error("Uploads larger than 16 MB are unavailable in synced browsing.");
  if (body.size) Object.defineProperty(request, "body", { value: body });
}
