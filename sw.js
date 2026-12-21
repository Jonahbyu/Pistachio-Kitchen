importScripts("version.js");

// Cache names are prefixed because every project on this github.io domain
// shares one CacheStorage: cleanup must only ever touch our own caches.
const PREFIX = "pistachio-kitchen-";
const SHELL_CACHE = `${PREFIX}v${self.APP_VERSION}`;
const VENDOR_CACHE = `${PREFIX}vendor-1`;
const NAV_TIMEOUT_MS = 3500;

const INDEX = "./index.html";
const APP_SHELL = [
  INDEX,
  "./styles.css",
  "./version.js",
  "./firebase-config.js",
  "./cloud.js",
  "./app.js",
  "./pwa.js",
  "./manifest.webmanifest",
  "./assets/icon.svg",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/icon-512-maskable.png",
  "./assets/apple-touch-icon.png",
];

// Versioned third-party files the app needs to start offline. Keep the
// Firebase version in step with the script tags in index.html.
const VENDOR = [
  "https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js",
  "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js",
  "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore-compat.js",
];

const isVendor = (url) =>
  (url.hostname === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/")) ||
  url.hostname === "fonts.googleapis.com" ||
  url.hostname === "fonts.gstatic.com";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    // cache: "reload" skips the browser's HTTP cache, which GitHub Pages lets
    // hold files for ten minutes and could otherwise pin old files here.
    await shell.addAll(APP_SHELL.map((url) => new Request(url, { cache: "reload" })));
    // Not allowed to fail the install: without these the app still runs, and
    // the fetch handler will pick them up on the next load.
    await Promise.allSettled(VENDOR.map((url) => vendorFirst(url)));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keep = [SHELL_CACHE, VENDOR_CACHE];
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith(PREFIX) && !keep.includes(key))
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data === "VERSION" && event.ports[0]) event.ports[0].postMessage(self.APP_VERSION);
});

// Pages whose HTML came from the cache. Their JS/CSS must come from the cache
// too: new markup running against old JS (or the reverse) is exactly how the
// account recovery panel once shipped as dead markup.
const servedFromCache = new Set();

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  if (url.origin === self.location.origin) {
    if (!url.href.startsWith(self.registration.scope)) return;
    if (request.mode === "navigate") event.respondWith(page(event, url));
    else if (/\.(?:js|css)$/.test(url.pathname)) event.respondWith(code(event));
    else event.respondWith(asset(event));
    return;
  }
  if (isVendor(url)) event.respondWith(vendorFirst(request.url));
  // Anything else (Firestore, Auth) goes straight to the network. Firestore
  // keeps its own offline copy, and caching its streams would be wrong.
});

// Network first so a deploy shows up on the next open, but a weak signal in
// the kitchen falls back to the saved copy instead of a blank screen.
async function page(event, url) {
  const isApp = url.href.split(/[?#]/)[0].replace(/index\.html$/, "") === self.registration.scope;
  if (!isApp) return fetch(event.request);

  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(INDEX);
  const network = fetch(event.request, { cache: "no-cache" });
  const useCached = () => {
    servedFromCache.add(event.resultingClientId);
    return cached;
  };
  try {
    const response = await (cached
      ? Promise.race([network, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), NAV_TIMEOUT_MS))])
      : network);
    if (response.ok) event.waitUntil(cache.put(INDEX, response.clone()));
    else if (cached && response.type !== "opaqueredirect") return useCached();
    return response;
  } catch (err) {
    network.catch(() => {});
    if (cached) return useCached();
    throw err;
  }
}

async function code(event) {
  const cache = await caches.open(SHELL_CACHE);
  if (servedFromCache.has(event.clientId)) {
    const cached = await cache.match(event.request);
    if (cached) return cached;
  }
  try {
    const response = await fetch(event.request, { cache: "no-cache" });
    if (response.ok) event.waitUntil(cache.put(event.request, response.clone()));
    return response;
  } catch (err) {
    const cached = await cache.match(event.request);
    if (cached) return cached;
    throw err;
  }
}

async function asset(event) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(event.request);
  if (cached) return cached;
  const response = await fetch(event.request);
  if (response.ok) event.waitUntil(cache.put(event.request, response.clone()));
  return response;
}

async function vendorFirst(url) {
  const cache = await caches.open(VENDOR_CACHE);
  const cached = await cache.match(url);
  if (cached) return cached;
  // Asked for with CORS so errors are visible; a plain <script> or <link>
  // request would give an opaque response we could not tell from a failure.
  const response = await fetch(url, { mode: "cors", credentials: "omit" });
  if (response.ok) await cache.put(url, response.clone());
  return response;
}
