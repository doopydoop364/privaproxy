// Resolve runtime URLs from this script's URL in both the page and worker.
const uvDirectory = new URL("./", typeof document !== "undefined" ? document.currentScript.src : self.location.href).pathname;
self.__uv$config = {
  prefix: uvDirectory + "service/",
  bare: uvDirectory.replace(/uv\/$/, "bare/"),
  encodeUrl: Ultraviolet.codec.xor.encode,
  decodeUrl: Ultraviolet.codec.xor.decode,
  handler: uvDirectory + "uv.handler.js",
  client: uvDirectory + "uv.client.js",
  bundle: uvDirectory + "uv.bundle.js",
  config: uvDirectory + "uv.config.js",
  sw: uvDirectory + "uv.sw.js",
};
