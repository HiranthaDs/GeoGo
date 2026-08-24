// Vite injects the precache list and fingerprints its current build inputs.
const CACHE_NAME = 'geogo-526fd8d053fa';
const SCOPE_URL = self.registration.scope;
const SCOPE_PATH = new URL(SCOPE_URL).pathname;

function toScopedUrl(path = '') {
  const normalized = String(path).replace(/^\.?\//, '');
  return new URL(normalized, SCOPE_URL).href;
}

const APP_SHELL = ['', 'index.html', 'manifest.json', 'assets/Logo.png', 'assets/app-icon.png'];
const BUILD_ASSETS = ["/assets/app-icon-192.png","/assets/app-icon-512.png","/assets/app-icon-maskable-192.png","/assets/app-icon-maskable-512.png","/assets/app-icon.png","/assets/apple-touch-icon.png","/assets/auto-DWnHL5VY.js","/assets/firebase-C0SKnVoi.js","/assets/hero images/cannotfind.png","/assets/hero images/gotocart.png","/assets/hero images/highpriority.png","/assets/hero images/midpriority.png","/assets/index-Di638eG0.js","/assets/leaflet-CcXJxNtP.css","/assets/leaflet-CtnpBzmp.js","/assets/Logo.png","/assets/main-B3CkEgzp.js","/assets/main-qY7OOH5-.css","/assets/manrope-cyrillic-wght-normal-Dvxsihut.woff2","/assets/manrope-greek-wght-normal-DL7QRZyv.woff2","/assets/manrope-latin-ext-wght-normal-Ch3YOpNY.woff2","/assets/manrope-latin-wght-normal-DHIcAJRg.woff2","/assets/manrope-vietnamese-wght-normal-usUDDRr7.woff2","/assets/peerjs-CxIH7lJy.js","/assets/preload-helper-HclGiUj8.js","/assets/rolldown-runtime-QTnfLwEv.js","/index.html","/manifest.json"];
const PRECACHE_URLS = [...new Set([...APP_SHELL, ...BUILD_ASSETS].map(toScopedUrl))];
const PRECACHE_URL_SET = new Set(PRECACHE_URLS);
const NAVIGATION_FALLBACK_URL = toScopedUrl('index.html');

function withoutSearch(url) {
  const normalized = new URL(url);
  normalized.search = '';
  normalized.hash = '';
  return normalized.href;
}

function hasExpectedContentType(request, response) {
  // Static-host fallbacks can return index.html with status 200 for a missing
  // chunk. Rejecting the wrong MIME type prevents that HTML from poisoning cache.
  if (!response?.ok || response.type === 'opaque') return false;

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  switch (request.destination) {
    case 'document':
      return contentType.includes('text/html');
    case 'script':
    case 'worker':
      return contentType.includes('javascript') || contentType.includes('ecmascript');
    case 'style':
      return contentType.includes('text/css');
    case 'image':
      return contentType.startsWith('image/');
    case 'font':
      return contentType.startsWith('font/') || contentType.includes('application/octet-stream');
    default:
      return true;
  }
}

async function cacheFirst(request, cacheKey) {
  // Current-build assets use cache-first to avoid repeat requests and work offline.
  const cached = await caches.match(cacheKey);
  if (cached) return cached;

  const response = await fetch(request);
  if (hasExpectedContentType(request, response)) {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(cacheKey, response.clone());
  }
  return response;
}

async function networkFirst(request) {
  // Mutable same-origin resources should update online but remain usable offline.
  try {
    const response = await fetch(request);
    if (hasExpectedContentType(request, response)) {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    return (await caches.match(request)) || Promise.reject(error);
  }
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith('geogo-') && key !== CACHE_NAME)
        .map(key => caches.delete(key))))
      .then(async () => {
        if (self.registration.navigationPreload) {
          await self.registration.navigationPreload.enable();
        }
      })
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const targetUrl = toScopedUrl(event.notification.data?.url || '#map');

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then(async clients => {
        const existingClient = clients.find(client => {
          try {
            const clientUrl = new URL(client.url);
            return clientUrl.origin === self.location.origin
              && clientUrl.pathname.startsWith(SCOPE_PATH);
          } catch {
            return false;
          }
        });

        if (existingClient) {
          if ('navigate' in existingClient) await existingClient.navigate(targetUrl);
          return existingClient.focus();
        }
        return self.clients.openWindow(targetUrl);
      })
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE_PATH)) return;

  if (request.mode === 'navigate') {
    // Navigation stays network-first so a redeploy is visible immediately; only
    // a real HTML response may replace the cached offline application shell.
    event.respondWith((async () => {
      try {
        const response = (await event.preloadResponse) || await fetch(request);
        if (hasExpectedContentType(request, response)) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(NAVIGATION_FALLBACK_URL, response.clone());
        }
        return response;
      } catch {
        return (await caches.match(NAVIGATION_FALLBACK_URL)) || new Response('Geo Go is offline.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    })());
    return;
  }

  const cacheKey = withoutSearch(url.href);
  if (PRECACHE_URL_SET.has(cacheKey)) {
    event.respondWith(cacheFirst(request, cacheKey));
    return;
  }

  event.respondWith(networkFirst(request));
});
