const CACHE_VERSION = 'strides-shell-v1';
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
          cache.add(url).catch(() => undefined)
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
  if (pathname === '/' || pathname === '/index.html' || pathname === '/manifest.webmanifest') {
    return true;
  }
  if (pathname.startsWith('/assets/')) {
    return true;
  }
  return /\.(?:js|mjs|css|svg|png|jpe?g|webp|ico|woff2?)$/i.test(pathname);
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

  // Never intercept cross-origin requests (Firebase, Cloudinary, Google Picker, etc.)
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

  const isNavigation = request.mode === 'navigate';
  if (!isNavigation && !shouldCacheStaticAsset(url.pathname)) {
    return;
  }

  // Cache-First strategy for app shell & static assets
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_VERSION);
      const cachedResponse =
        (await cache.match(request)) ||
        (isNavigation ? await cache.match('/index.html') : undefined) ||
        (isNavigation ? await cache.match('/') : undefined);

      if (cachedResponse) {
        // Revalidate in background without blocking the cached shell
        event.waitUntil(
          fetchWithSwTimeout(request, 10000)
            .then((networkRes) => {
              if (networkRes && networkRes.ok && networkRes.type === 'basic') {
                return cache.put(request, networkRes.clone());
              }
            })
            .catch(() => undefined)
        );
        return cachedResponse;
      }

      try {
        const networkResponse = await fetchWithSwTimeout(request, 10000);
        if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
          await cache.put(request, networkResponse.clone());
        }
        return networkResponse;
      } catch (err) {
        if (isNavigation) {
          const fallbackShell = (await cache.match('/index.html')) || (await cache.match('/'));
          if (fallbackShell) {
            return fallbackShell;
          }
        }
        throw err;
      }
    })()
  );
});
