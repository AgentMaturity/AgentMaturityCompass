/* AMC Service Worker — fresh release shells online, offline fallback for cached assets */
const CACHE_NAME = 'amc-v13';
const STATIC_ASSETS = [
  'style.css',
  'look/site.css',
  'look/theme.js',
  'look/site.js',
  'look/base.css',
  'look/tokens.css',
  'look/outside.css',
  'look/light.js',
  'i18n.js',
  'manifest.json',
  'favicon.ico',
  'favicon-32.png',
  'apple-touch-icon.png',
  'icon-192.png',
  'icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  const docsIntegrityAsset =
    url.pathname === '/brand-assets.json' ||
    url.pathname.startsWith('/fonts/') ||
    url.pathname === '/docs/content-manifest.json' ||
    url.pathname.startsWith('/docs/content/') ||
    url.pathname.startsWith('/docs/vendor/');
  const releaseShellAsset =
    url.origin === self.location.origin &&
    (event.request.destination === 'script' || event.request.destination === 'style');

  // Docs proof assets and release shell code must not be pinned behind an older cache online.
  if (docsIntegrityAsset || releaseShellAsset) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // Network-first for API calls
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/api')) {
    event.respondWith(
      fetch(event.request).catch(() =>
        new Response(JSON.stringify({ ok: false, error: 'Offline' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' }
        })
      )
    );
    return;
  }

  // Network-first for HTML pages (navigations) — never serve stale pages
  if (event.request.mode === 'navigate' || event.request.destination === 'document') {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // Cache-first for static assets (CSS, JS, images)
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (response.ok && event.request.method === 'GET') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      });
    })
  );
});
