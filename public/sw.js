// مدقق فواتير المشتريات & الكاشير السريع — Sub-Second Cache-First Service Worker
// __BUILD_VERSION__ and precache list are automatically injected by Vite on build.

const CACHE_VERSION = '__BUILD_VERSION__';
const CACHE_NAME = `pia-shell-${CACHE_VERSION}`;
const FONTS_CACHE = 'pia-fonts-v1';
const PRIMARY_FONT_URL =
  'https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap';
const PRECACHE_ASSETS = /*__PRECACHE_ASSETS__*/[];

const CORE_SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/favicon-32.png',
  '/icons/apple-touch-icon.png',
  ...PRECACHE_ASSETS,
];

function isFontRequest(url) {
  return (
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com'
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      caches
        .open(CACHE_NAME)
        .then((cache) =>
          Promise.allSettled(
            CORE_SHELL.map((url) =>
              cache.add(new Request(url, { cache: 'reload' })).catch(() => null)
            )
          )
        ),
      // Pre-warm ONLY the primary Arabic font (Cairo) for instant offline rendering
      caches
        .open(FONTS_CACHE)
        .then((cache) =>
          cache.add(new Request(PRIMARY_FONT_URL, { mode: 'cors' })).catch(() => null)
        ),
    ]).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) =>
                key.startsWith('pia-shell-') &&
                key !== CACHE_NAME &&
                key !== FONTS_CACHE
            )
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never intercept serverless functions or live update files
  if (
    url.pathname.startsWith('/.netlify/functions/') ||
    url.pathname.endsWith('/version.json') ||
    url.pathname.endsWith('/update-manifest.json') ||
    url.pathname.endsWith('/bundle.zip')
  ) {
    return;
  }

  // Google Fonts (CSS + woff2): Cache-First inside persistent FONTS_CACHE for instant offline Arabic text
  if (isFontRequest(url)) {
    event.respondWith(
      caches.open(FONTS_CACHE).then((cache) =>
        cache.match(request).then((cached) => {
          if (cached) return cached;
          return fetch(request)
            .then((res) => {
              if (res && (res.ok || res.type === 'opaque')) {
                cache.put(request, res.clone());
              }
              return res;
            })
            .catch(() => cached);
        })
      )
    );
    return;
  }

  // Never intercept other cross-origin requests (Gemini API, etc.)
  if (url.origin !== self.location.origin) {
    return;
  }

  // Navigation requests (index.html): Cache-First with background refresh so PWA opens in < 1s even offline
  if (request.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('.html')) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match('/index.html').then((cached) => {
          const networkPromise = fetch(request)
            .then((res) => {
              if (res && res.ok) {
                cache.put('/index.html', res.clone());
              }
              return res;
            })
            .catch(() => cached || caches.match('/'));
          return cached || networkPromise;
        })
      )
    );
    return;
  }

  // Static Vite assets, icons, and manifest: strict Cache-First
  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname.endsWith('.webmanifest') ||
    url.pathname.endsWith('.json') ||
    url.pathname.endsWith('.woff2') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('.js')
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((cached) => {
          if (cached) return cached;
          return fetch(request).then((res) => {
            if (res && res.ok) {
              cache.put(request, res.clone());
            }
            return res;
          });
        })
      )
    );
    return;
  }

  // Default fallback: Cache-First with network update
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return res;
        })
        .catch(() => cached);
    })
  );
});
