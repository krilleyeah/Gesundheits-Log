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
  './icon-192-v223.png',
  './icon-512-v223.png',
  './apple-touch-icon-v223.png',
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
      try {
        const response = await fetch(request, { cache: 'no-store' });
        if (response && response.ok) {
          await cache.put('./app-config.js', response.clone());
        }
        return response;
      } catch (error) {
        return (await cache.match('./app-config.js')) || Response.error();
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
