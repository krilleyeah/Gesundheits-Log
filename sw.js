importScripts('./app-config.js');

const CACHE_PREFIX = 'gesundheitslog-';
const CACHE_NAME = CACHE_PREFIX + globalThis.APP_CONFIG.VERSION.replace(/\./g, '-');

const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app-config.js',
  './manifest.webmanifest',
  './gesundheitslog-logo.png',
  './icon-192-v224.png',
  './icon-512-v224.png',
  './apple-touch-icon-v224.png',
  './datenschutz.html',
  './impressum.html',
  './welcome-init.js',
  './app.js'
];

self.addEventListener('install', event => {
  // Installation is atomic: if any required asset is missing, this worker
  // must not activate and the previous working cache must remain available.
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(CORE_ASSETS);
  })());
});

self.addEventListener('activate', event => {
  // Old caches are removed only after this worker installed successfully.
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
        .map(key => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Fetch current config online; use the version-matched cached copy offline.
  if (url.pathname.endsWith('/app-config.js')) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      // The version loaded by the app must match this worker's cached assets.
      // Only the explicit update check may fetch the latest published version.
      if (url.searchParams.has('check')) {
        try {
          return await fetch(request, { cache: 'no-store' });
        } catch (error) {
          return (await cache.match('./app-config.js')) || Response.error();
        }
      }
      const cached = await cache.match('./app-config.js');
      if (cached) return cached;
      try {
        const response = await fetch(request, { cache: 'no-store' });
        if (response && response.ok) await cache.put('./app-config.js', response.clone());
        return response;
      } catch (error) {
        return Response.error();
      }
    })());
    return;
  }

  // Network-first keeps HTML and assets current while preserving an offline
  // fallback from the complete, version-specific cache.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const isNavigation = request.mode === 'navigate';
    const cacheKey = isNavigation ? './index.html' : request;

    try {
      const response = await fetch(request, { cache: 'no-store' });
      if (response && response.ok) {
        await cache.put(cacheKey, response.clone());
        if (isNavigation) await cache.put('./', response.clone());
      }
      return response;
    } catch (error) {
      return (await cache.match(request))
        || (isNavigation ? (await cache.match('./index.html')) || (await cache.match('./')) : null)
        || Response.error();
    }
  })());
});
