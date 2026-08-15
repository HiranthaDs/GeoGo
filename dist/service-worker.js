const CACHE_NAME = 'geogo-v20';
const SCOPE_URL = self.registration.scope;
const SCOPE_PATH = new URL(SCOPE_URL).pathname;

function toScopedUrl(path = '') {
  const normalized = String(path).replace(/^\.?\//, '');
  return new URL(normalized, SCOPE_URL).href;
}

const APP_SHELL = ['', 'index.html', 'manifest.json', 'assets/Logo.png', 'assets/app-icon.png'];
const BUILD_ASSETS = ["/assets/app-icon-192.png","/assets/app-icon-512.png","/assets/app-icon-maskable-192.png","/assets/app-icon-maskable-512.png","/assets/app-icon.png","/assets/apple-touch-icon.png","/assets/auto-DWnHL5VY.js","/assets/firebase-C0SKnVoi.js","/assets/index-CzRb6p5n.js","/assets/leaflet-CcXJxNtP.css","/assets/leaflet-CtnpBzmp.js","/assets/Logo.png","/assets/main-BW0PR1fj.css","/assets/main-DssJTFKO.js","/assets/manrope-cyrillic-wght-normal-Dvxsihut.woff2","/assets/manrope-greek-wght-normal-DL7QRZyv.woff2","/assets/manrope-latin-ext-wght-normal-Ch3YOpNY.woff2","/assets/manrope-latin-wght-normal-DHIcAJRg.woff2","/assets/manrope-vietnamese-wght-normal-usUDDRr7.woff2","/assets/peerjs-CxIH7lJy.js","/assets/preload-helper-HclGiUj8.js","/assets/rolldown-runtime-QTnfLwEv.js","/index.html","/manifest.json"];
const PRECACHE_URLS = [...new Set([...APP_SHELL, ...BUILD_ASSETS].map(toScopedUrl))];
const NAVIGATION_FALLBACK_URL = toScopedUrl('index.html');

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
    event.respondWith(
      Promise.resolve(event.preloadResponse)
        .then(preloaded => preloaded || fetch(request))
        .then(response => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(NAVIGATION_FALLBACK_URL, copy));
          }
          return response;
        })
        .catch(() => caches.match(NAVIGATION_FALLBACK_URL))
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});
