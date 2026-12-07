/* AnkiLearning service worker — app-shell cache for offline use.
 * Bump CACHE_VERSION whenever this file (or the caching strategy) changes.
 * Firestore / Google API traffic is never intercepted or cached.
 */
const CACHE_VERSION = 'ankilearning-v6';
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const MEDIA_CACHE = `${CACHE_VERSION}-media`;
const APP_SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon.svg'];
/* Upper bound for runtime-cached assets (hashed JS/CSS, fonts, images,
 * audio, OCR core files...). Oldest entries beyond this are evicted so the
 * cache cannot grow without limit between version bumps. */
const MAX_CACHE_ENTRIES = 120;
/* Hosts that serve card media (images/audio embedded in cards). They are
 * cross-origin, so the old "same-origin only" rule skipped them entirely:
 * every repeated card re-downloaded its media and offline study had no
 * media at all (F12). Allowlist only — nothing else cross-origin is cached. */
const MEDIA_HOSTS = [
  'firebasestorage.googleapis.com',
  'raw.githubusercontent.com',
];
const isMediaHost = (hostname) =>
  MEDIA_HOSTS.includes(hostname)
  || hostname.endsWith('.githubusercontent.com')
  || hostname.endsWith('.googleusercontent.com');
/* Media files are bigger than app assets, so the media cache is capped
 * lower and kept separate from the app-shell cache. */
const MAX_MEDIA_CACHE_ENTRIES = 60;

async function trimCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length <= maxEntries) return;
    // Never evict app-shell entries — they are the offline fallback.
    const removable = keys.filter((request) => {
      try {
        return !APP_SHELL.includes(new URL(request.url).pathname);
      } catch {
        return true;
      }
    });
    const excess = keys.length - maxEntries;
    await Promise.all(removable.slice(0, excess).map((request) => cache.delete(request)));
  } catch {
    // Trimming is best-effort housekeeping only.
  }
}

self.addEventListener('install', (event) => {
  // NOTE: no skipWaiting() here on purpose. A freshly installed worker stays
  // in the "waiting" state so the page can show the "Có phiên bản mới — Tải
  // lại ngay" prompt first; the page then posts {type: 'SKIP_WAITING'} (see
  // the message listener below) to activate it on the user's confirmation.
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(APP_SHELL))
      .catch(() => undefined),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== STATIC_CACHE && key !== MEDIA_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Card media on allowlisted hosts: stale-while-revalidate. <img>/<audio>
  // fetches are no-cors so responses are opaque (response.ok is false) —
  // cache them anyway and let the background revalidation refresh a bad
  // entry on the next visit. Firestore / API traffic never reaches here.
  if (url.origin !== self.location.origin) {
    if (!isMediaHost(url.hostname)) return;
    event.respondWith(
      caches.open(MEDIA_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        const network = fetch(request)
          .then((response) => {
            // Cache a fresh copy (opaque no-cors responses included); a
            // failed fetch leaves the cached copy in place.
            if (response.ok || response.type === 'opaque') {
              const copy = response.clone();
              cache
                .put(request, copy)
                .then(() => trimCache(MEDIA_CACHE, MAX_MEDIA_CACHE_ENTRIES))
                .catch(() => undefined);
            }
            return response;
          })
          .catch(() => undefined);
        // Serve the cached copy at once when present; otherwise wait for
        // the network (and fall back to an error only when both fail).
        return cached || network.then((response) => response || Response.error());
      }),
    );
    return;
  }

  // Navigations: network-first, fall back to the cached app shell offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches
            .open(STATIC_CACHE)
            .then((cache) => cache.put('/index.html', copy))
            .catch(() => undefined);
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(STATIC_CACHE);
          return (await cache.match('/index.html')) || Response.error();
        }),
    );
    return;
  }

  // Static assets (hashed JS/CSS, fonts, images, audio): cache-first.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches
            .open(STATIC_CACHE)
            .then((cache) => cache.put(request, copy))
            .then(() => trimCache(STATIC_CACHE, MAX_CACHE_ENTRIES))
            .catch(() => undefined);
        }
        return response;
      });
    }),
  );
});
