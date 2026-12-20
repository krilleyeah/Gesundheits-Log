importScripts('./app-config.js');

const CACHE = 'gesundheitstagebuch-' + APP_CONFIG.VERSION.replace(/\./g, '-');
const APP_SHELL = [
  './',
  './index.html',
  './app-config.js',
  './styles.css',
  './manifest.webmanifest',
  './gesundheitslog-logo.png',
  './icon-192-v223.png',
  './icon-512-v223.png',
  './apple-touch-icon-v223.png',
  './datenschutz.html',
  './impressum.html'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.allSettled(
      APP_SHELL.map(async asset => {
        try {
          const response = await fetch(asset, { cache: 'no-store' });
          if (response && response.ok) await cache.put(asset, response);
        } catch (error) {
          console.warn('Shell asset could not be precached:', asset, error);
        }
      })
    );
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter(key => key !== CACHE).map(key => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

function isCacheableResponse(response) {
  return Boolean(response && response.ok && response.type === 'basic');
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Version check endpoint: network-first with safe offline fallback
  if (url.pathname.endsWith('/version.json')) {
    event.respondWith((async () => {
      try {
        return await fetch(request, { cache: 'no-store' });
      } catch (error) {
        return new Response(JSON.stringify({ version: APP_CONFIG.VERSION, offline: true }), {
          status: 503,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        });
      }
    })());
    return;
  }

  // Config and styles: always try fresh network, cache valid responses
  if (url.pathname.endsWith('/app-config.js') || url.pathname.endsWith('/styles.css')) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const cacheKey = url.pathname.endsWith('/app-config.js') ? './app-config.js' : request;
      try {
        const response = await fetch(request, { cache: 'no-store' });
        if (isCacheableResponse(response)) {
          await cache.put(cacheKey, response.clone());
        }
        return response;
      } catch (error) {
        return (await cache.match(cacheKey, { ignoreSearch: true })) || Response.error();
      }
    })());
    return;
  }

  // Navigation requests: network-first, fallback to cached app shell
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const response = await fetch(request, { cache: 'no-store' });
        if (isCacheableResponse(response) && !response.redirected) {
          await cache.put('./index.html', response.clone());
          await cache.put('./', response.clone());
        }
        return response;
      } catch (error) {
        return (
          (await cache.match(request, { ignoreSearch: true })) ||
          (await cache.match('./index.html')) ||
          (await cache.match('./')) ||
          Response.error()
        );
      }
    })());
    return;
  }

  // Static assets: cache-first with background refresh
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request, { ignoreSearch: true });
    const networkFetch = fetch(request, { cache: 'no-cache' })
      .then(async response => {
        if (isCacheableResponse(response)) {
          await cache.put(request, response.clone());
        }
        return response;
      })
      .catch(() => null);

    if (cached) {
      event.waitUntil(networkFetch);
      return cached;
    }

    const fresh = await networkFetch;
    return fresh || Response.error();
  })());
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
