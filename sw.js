// The installed app starts from its local copy, without waiting for the network.
// SHELL_VERSION is the hash of all SHELL_FILES (npm run release): a new value makes
// devices download the whole set in the background, for the next launch.
const SHELL_VERSION = "15697fb5641fb6a8b9413f08d3c74578cb4d37221826808a400831e5fb99e299";
const SHELL_CACHE = "cinescope-shell-" + SHELL_VERSION;
const CACHE = "cinescope-v1"; // Catalog, datasets and locations.
const CATALOG = "data/datasets.json";
const CATALOG_TIMEOUT = 3000;
const SHELL_FILES = [
  "./",
  "manifest.webmanifest",
  "favicon.svg",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "css/styles.css",
  "js/analysis/pivot.js",
  "js/analysis/statistics.js",
  "js/analysis/tracking.js",
  "js/app.js",
  "js/data/allocine-parser.js",
  "js/data/catalog.js",
  "js/data/csv-parser.js",
  "js/data/loader.js",
  "js/data/merge.js",
  "js/data/normalizer.js",
  "js/engine.js",
  "js/export/export.js",
  "js/filters/filters.js",
  "js/scoring/scoring.js",
  "js/state.js",
  "js/storage/cloud-lists.js",
  "js/storage/datasets.js",
  "js/storage/favorites.js",
  "js/storage/first-page.js",
  "js/storage/github.js",
  "js/storage/lists.js",
  "js/storage/music-favorites.js",
  "js/storage/music-plays.js",
  "js/storage/presets.js",
  "js/storage/ratings.js",
  "js/storage/soundtrack.js",
  "js/storage/ui.js",
  "js/storage/watch-dates.js",
  "js/storage/watched.js",
  "js/storage/youtube.js",
  "js/ui/api-settings.js",
  "js/ui/cloud-lists.js",
  "js/ui/controls.js",
  "js/ui/dataset-ui.js",
  "js/ui/dom.js",
  "js/ui/github-sync.js",
  "js/ui/import.js",
  "js/ui/map.js",
  "js/ui/presets-ui.js",
  "js/ui/results.js",
  "js/utils/values.js",
  "js/worker.js",
];

const absolute = (path) => new URL(path, self.registration.scope).href;

// Assets are cached by path, without the `?v=` query. Null: not an application file.
function shellKey(request) {
  const url = new URL(request.url);
  const path = url.origin + url.pathname;
  if (path === absolute("./") || path === absolute("index.html")) return absolute("./");
  return SHELL_FILES.some((file) => absolute(file) === path) ? path : null;
}

function isData(url) {
  const path = url.origin + url.pathname;
  return path.startsWith(absolute("data/")) && path !== absolute(CATALOG);
}

async function storeData(cache, key, response) {
  await cache.delete(key, { ignoreSearch: true });
  await cache.put(key, response);
}

async function installShell() {
  const files = await Promise.all(
    SHELL_FILES.map(async (file) => {
      const response = await fetch(absolute(file), { cache: "reload" });
      if (!response.ok) throw Error(file);
      return { file, response, bytes: new Uint8Array(await response.clone().arrayBuffer()) };
    }),
  );
  // During a deployment the server may mix two releases: such a set is refused,
  // and the browser tries again at a later launch.
  const all = new Uint8Array(files.reduce((size, { bytes }) => size + bytes.length, 0));
  let offset = 0;
  for (const { bytes } of files) {
    all.set(bytes, offset);
    offset += bytes.length;
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", all));
  const version = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (version !== SHELL_VERSION) throw Error("Incomplete release");
  const cache = await caches.open(SHELL_CACHE);
  await Promise.all(files.map(({ file, response }) => cache.put(absolute(file), response)));
}

async function shellFirst(request, key) {
  const cached = await (await caches.open(SHELL_CACHE)).match(key);
  // During development (README: http://localhost:8000), edited files apply at once.
  if (self.location.hostname !== "localhost") return cached ?? fetch(request);
  try {
    return await fetch(request);
  } catch (error) {
    if (cached) return cached;
    throw error;
  }
}

// The network comes first so that a published dataset shows at the next launch, but
// a slow connection must not hold back an app that already has everything.
async function freshCatalog(event) {
  const cache = await caches.open(CACHE);
  const key = absolute(CATALOG);
  const cached = await cache.match(key);
  const download = fetch(event.request).then(async (response) => {
    if (response.ok) await cache.put(key, response.clone());
    return response;
  });
  if (!cached) return download;
  event.waitUntil(download.catch(() => {}));
  const timeout = new Promise((resolve) => setTimeout(resolve, CATALOG_TIMEOUT, cached));
  return Promise.race([download.catch(() => cached), timeout]);
}

// HEAD keeps the check cheap: the CSV files are only downloaded again if they changed.
async function refreshData(cache, key, cached) {
  try {
    const head = await fetch(key, { method: "HEAD", cache: "no-cache" });
    const etag = head.headers.get("etag");
    if (!head.ok || (etag && etag === cached.headers.get("etag"))) return;
    const response = await fetch(key, { cache: "no-cache" });
    if (response.ok) await storeData(cache, key, response);
  } catch {
    // Offline: the cached copy stays in use.
  }
}

async function cacheFirstData(event) {
  const cache = await caches.open(CACHE);
  const key = event.request.url;
  const cached = await cache.match(key);
  if (cached) {
    if (!new URL(key).search) event.waitUntil(refreshData(cache, key, cached));
    return cached;
  }
  const response = await fetch(event.request);
  if (response.ok) await storeData(cache, key, response.clone());
  return response;
}

// The first visit loads the data before this worker controls the page, so the page
// asks for it afterwards; those requests are served by the HTTP cache.
async function storeMissingData(urls) {
  const cache = await caches.open(CACHE);
  for (const url of urls) {
    if (!isData(new URL(url)) || (await cache.match(url))) continue;
    const response = await fetch(url);
    if (response.ok) await storeData(cache, url, response);
  }
}

async function installCatalog() {
  const cache = await caches.open(CACHE);
  if (!(await cache.match(absolute(CATALOG)))) await cache.add(absolute(CATALOG));
}

// Releases before the shell cache kept the application files next to the data.
async function removeOldFiles() {
  for (const name of await caches.keys())
    if (name !== CACHE && name !== SHELL_CACHE) await caches.delete(name);
  const cache = await caches.open(CACHE);
  for (const request of await cache.keys())
    if (!request.url.startsWith(absolute("data/"))) await cache.delete(request);
}

self.addEventListener("install", (event) => {
  event.waitUntil(Promise.all([installShell(), installCatalog()]));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(removeOldFiles().then(() => self.clients.claim()));
});

self.addEventListener("message", (event) => {
  // Sent once the page has loaded all its files, so that a launch never mixes releases.
  if (event.data?.type === "activate") self.skipWaiting();
  if (event.data?.type === "cache-data") event.waitUntil(storeMissingData(event.data.urls).catch(() => {}));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (isData(url)) return event.respondWith(cacheFirstData(event));
  if (url.origin + url.pathname === absolute(CATALOG)) return event.respondWith(freshCatalog(event));
  const key = shellKey(request);
  if (key) event.respondWith(shellFirst(request, key));
});
