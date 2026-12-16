const CACHE_VERSION = (self.__ARIA_BUILD_ID__ || 'strides-shell-fallback');
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icon.svg',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) =>
      Promise.allSettled(
        PRECACHE_URLS.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => undefined)
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_VERSION)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function fetchWithSwTimeout(request, timeoutMs = 10000) {
  if (typeof AbortController === 'undefined') {
    return fetch(request);
  }
  const controller = new AbortController();
  const timerId = setTimeout(() => {
    try {
      controller.abort();
    } catch {}
  }, timeoutMs);

  return fetch(request, { signal: controller.signal }).finally(() => {
    clearTimeout(timerId);
  });
}

function shouldCacheStaticAsset(pathname) {
  if (pathname === '/manifest.webmanifest') {
    return true;
  }
  if (pathname.startsWith('/assets/')) {
    return true;
  }
  return /\.(?:svg|png|jpe?g|webp|ico|woff2?|ttf|otf|eot)$/i.test(pathname);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET') {
    return;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Never intercept cross-origin requests (Firebase, Gemini, Cloudinary, Google Picker, etc.)
  if (url.origin !== self.location.origin) {
    return;
  }

  // Never cache or intercept API routes, Vite HMR/source dev modules, or service worker itself
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/@vite/') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/node_modules/') ||
    url.pathname === '/sw.js'
  ) {
    return;
  }

  const isNavigation =
    request.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname === '/index.html';

  // Network-first (2.5s timeout) for navigation / HTML shell; fallback to cache only when offline or timed out
  if (isNavigation) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_VERSION);
        try {
          const networkResponse = await fetchWithSwTimeout(request, 2500);
          if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
            await cache.put(request, networkResponse.clone());
            if (url.pathname === '/' || url.pathname === '/index.html') {
              await cache.put('/index.html', networkResponse.clone());
            }
          }
          return networkResponse;
        } catch (err) {
          const fallbackShell =
            (await cache.match(request)) ||
            (await cache.match('/index.html')) ||
            (await cache.match('/'));
          if (fallbackShell) {
            return fallbackShell;
          }
          throw err;
        }
      })()
    );
    return;
  }

  if (!shouldCacheStaticAsset(url.pathname)) {
    return;
  }

  // Cache-First ONLY for hashed immutable assets (/assets/*), fonts, images, and /manifest.webmanifest
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_VERSION);
      const cachedResponse = await cache.match(request);

      if (cachedResponse) {
        if (url.pathname === '/manifest.webmanifest') {
          event.waitUntil(
            fetchWithSwTimeout(request, 10000)
              .then((networkRes) => {
                if (networkRes && networkRes.ok && networkRes.type === 'basic') {
                  return cache.put(request, networkRes.clone());
                }
              })
              .catch(() => undefined)
          );
        }
        return cachedResponse;
      }

      const networkResponse = await fetchWithSwTimeout(request, 10000);
      if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
        await cache.put(request, networkResponse.clone());
      }
      return networkResponse;
    })()
  );
});
