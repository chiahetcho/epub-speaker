const prefix = "epub-speaker:" + self.registration.scope;
const cacheName = prefix + ":v11";
const root = new URL("./", self.registration.scope);
const assets = [
  "./", "./index.html", "./app.js", "./style.css", "./epub.js", "./storage.js",
  "./search.js", "./audio-worker.js", "./silence.wav", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./apple-touch-icon.png",
].map(path => new URL(path, root).href);
const assetUrls = new Set(assets);

self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets.map(url => new Request(url, { cache: "reload" })))));
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(prefix + ":") && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  url.search = "";
  if (!assetUrls.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(url.href) || fetch(event.request);
  })());
});
