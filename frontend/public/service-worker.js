const VERSION = "chord-xray-pwa-v1";
const APP_CACHE = `${VERSION}-app`;
const API_CACHE = `${VERSION}-analysis`;
const STEM_CACHE = `${VERSION}-stems`;
const APP_SHELL = ["/", "/manifest.webmanifest", "/icon.svg", "/pitch-shift.js"];
const MAX_CACHED_TRACKS = 10;
const pendingStemDownloads = new Map();

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(APP_CACHE).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith("chord-xray-pwa-") && ![APP_CACHE, API_CACHE, STEM_CACHE].includes(key))
      .map((key) => caches.delete(key)),
  )).then(() => self.clients.claim()));
});

function trackPath(path, kind) {
  if (kind === "list") return path === "/api/tracks";
  if (kind === "analysis") return /^\/api\/tracks\/[^/]+\/analysis$/.test(path);
  if (kind === "stem") return /^\/api\/tracks\/[^/]+\/stems\/[^/]+$/.test(path);
  return false;
}

async function cacheSuccessful(cache, key, response) {
  if (response && response.status === 200 && response.type !== "opaque") {
    try { await cache.put(key, response.clone()); } catch { /* Browser storage quota can be full. */ }
  }
  return response;
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    await cacheSuccessful(cache, request, response);
    return response;
  } catch {
    return await cache.match(request) ?? Response.error();
  }
}

async function cacheFirstAsset(request) {
  const cache = await caches.open(APP_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    await cacheSuccessful(cache, request, response);
    return response;
  } catch { return Response.error(); }
}

async function cacheStem(request) {
  const cache = await caches.open(STEM_CACHE);
  try {
    const response = await fetch(request);
    if (response.status === 200 && response.type !== "opaque") {
      await cacheSuccessful(cache, request, response);
      await trimStemCache(cache);
    }
    return response;
  } catch { return await cache.match(request.url) ?? Response.error(); }
}

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!match || (!match[1] && !match[2])) return null;
  let start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  let end = match[2] && match[1] ? Number(match[2]) : size - 1;
  if (!match[1]) end = size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) return null;
  return { start, end: Math.min(end, size - 1) };
}

async function rangeFromCached(response, header) {
  const data = await response.arrayBuffer();
  const range = parseRange(header, data.byteLength);
  if (!range) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${data.byteLength}` } });
  const headers = new Headers(response.headers);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Range", `bytes ${range.start}-${range.end}/${data.byteLength}`);
  headers.set("Content-Length", String(range.end - range.start + 1));
  return new Response(data.slice(range.start, range.end + 1), { status: 206, headers });
}

async function prefetchFullStem(url) {
  if (pendingStemDownloads.has(url)) return pendingStemDownloads.get(url);
  const pending = (async () => {
    const cache = await caches.open(STEM_CACHE);
    if (await cache.match(url)) return;
    try {
      const response = await fetch(url);
      if (response.status === 200 && response.type !== "opaque") {
        await cacheSuccessful(cache, url, response);
        await trimStemCache(cache);
      }
    } catch { /* Keep the network range response usable when whole-file download fails. */ }
  })().finally(() => pendingStemDownloads.delete(url));
  pendingStemDownloads.set(url, pending);
  return pending;
}

async function rangeStem(request, event) {
  const cache = await caches.open(STEM_CACHE);
  const cached = await cache.match(request.url);
  if (cached) return rangeFromCached(cached, request.headers.get("Range"));
  try {
    const response = await fetch(request);
    if (response.status === 206) event.waitUntil(prefetchFullStem(request.url));
    else if (response.status === 200) {
      await cacheSuccessful(cache, request.url, response.clone());
      await trimStemCache(cache);
    }
    return response;
  } catch { return Response.error(); }
}

async function trimStemCache(cache) {
  const entries = await cache.keys();
  const trackIds = [];
  for (const request of entries) {
    const match = new URL(request.url).pathname.match(/^\/api\/tracks\/([^/]+)\/stems\//);
    if (match && !trackIds.includes(match[1])) trackIds.push(match[1]);
  }
  const keep = new Set(trackIds.slice(-MAX_CACHED_TRACKS));
  await Promise.all(entries.map((request) => {
    const match = new URL(request.url).pathname.match(/^\/api\/tracks\/([^/]+)\/stems\//);
    return match && !keep.has(match[1]) ? cache.delete(request) : false;
  }));
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, APP_CACHE).then(async (response) => {
      if (response.status !== 0 && response.ok) return response;
      const cache = await caches.open(APP_CACHE);
      return await cache.match(request) ?? await cache.match("/") ?? response;
    }));
    return;
  }
  if (trackPath(url.pathname, "list") || trackPath(url.pathname, "analysis")) {
    event.respondWith(networkFirst(request, API_CACHE));
    return;
  }
  if (trackPath(url.pathname, "stem")) {
    const range = request.headers.get("Range");
    event.respondWith(range ? rangeStem(request, event) : cacheStem(request));
    return;
  }
  if (url.origin === self.location.origin && (url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/demos/") || url.pathname === "/pitch-shift.js" ||
    request.destination === "script" || request.destination === "style" || request.destination === "font" || request.destination === "image")) {
    event.respondWith(cacheFirstAsset(request));
  }
});
