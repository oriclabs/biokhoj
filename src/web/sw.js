// BioKhoj Service Worker
const CACHE_NAME = 'biokhoj-v2';
const STATIC_ASSETS = [
  './',
  './index.html',
  './app.js',
  './manifest.webmanifest',
  './js/biokhoj-core.js',
  './js/biokhoj-storage.js'
];

const API_CACHE_NAME = 'biokhoj-api-v2';
const API_CACHE_MAX_AGE = 30 * 60 * 1000; // 30 minutes
// Header added to cached API responses so their age can be checked
const CACHED_AT_HEADER = 'x-biokhoj-cached-at';

// Data APIs the app calls. These always try the network first so results stay
// current; the cache is only an offline fallback. Before, only NCBI was listed
// and bioRxiv/OpenAlex answers were served from cache forever.
const API_HOSTS = [
  'ncbi.nlm.nih.gov',
  'api.biorxiv.org',
  'api.openalex.org',
  'clinicaltrials.gov',
  'rest.uniprot.org'
];
const CDN_HOSTS = ['cdn.tailwindcss.com', 'cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'unpkg.com',
  'fonts.googleapis.com', 'fonts.gstatic.com'];

function hostMatches(hostname, hosts) {
  return hosts.some((h) => hostname === h || hostname.endsWith('.' + h));
}

// Decide how a request is served: 'api' (network first), 'cdn' and 'static'
// (cache first), or null (left to the browser).
function routeRequest(request, scopeOrigin) {
  const url = new URL(request.url);
  // Only handle http/https — skip chrome-extension:// and other schemes
  if (!url.protocol.startsWith('http')) return null;
  if (request.method !== 'GET') return null;
  if (hostMatches(url.hostname, API_HOSTS)) return 'api';
  if (hostMatches(url.hostname, CDN_HOSTS)) return 'cdn';
  if (url.origin === scopeOrigin) return url.pathname.startsWith('/api/') ? 'api' : 'static';
  return null;
}

// Install: cache static assets
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch((err) => {
        console.warn('[SW] Some static assets failed to cache:', err);
        // Cache what we can individually
        return Promise.allSettled(
          STATIC_ASSETS.map((url) => cache.add(url).catch(() => {}))
        );
      });
    })
  );
  self.skipWaiting();
});

// Activate: clean old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== API_CACHE_NAME)
          .map((key) => caches.delete(key))
      );
    })
  );
  self.clients.claim();
});

// Fetch: network-first for API, cache-first for static
self.addEventListener('fetch', (event) => {
  const route = routeRequest(event.request, self.location.origin);
  if (route === 'api') {
    event.respondWith(networkFirstWithCache(event.request));
  } else if (route === 'cdn' || route === 'static') {
    event.respondWith(cacheFirstWithNetwork(event.request));
  }
});

async function networkFirstWithCache(request, now = Date.now()) {
  const cache = await caches.open(API_CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response.ok) {
      // Store a copy stamped with the time, so the fallback can honour the max age
      const headers = new Headers(response.headers);
      headers.set(CACHED_AT_HEADER, String(now));
      const body = await response.clone().blob();
      await cache.put(request, new Response(body, {
        status: response.status, statusText: response.statusText, headers
      }));
    }
    return response;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) {
      const cachedAt = Number(cached.headers.get(CACHED_AT_HEADER)) || 0;
      if (now - cachedAt <= API_CACHE_MAX_AGE) return cached;
      await cache.delete(request); // too old to trust
    }
    return new Response(
      JSON.stringify({ error: 'offline', message: 'No cached data available' }),
      { status: 503, headers: { 'Content-Type': 'application/json' } }
    );
  }
}

async function cacheFirstWithNetwork(request) {
  const cached = await caches.match(request);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response.ok && request.method === 'GET') {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    // Offline fallback for navigation requests
    if (request.mode === 'navigate') {
      const fallback = await caches.match('./index.html');
      if (fallback) return fallback;
    }
    return new Response('Offline', { status: 503 });
  }
}

// Background sync for paper checks
self.addEventListener('sync', (event) => {
  if (event.tag === 'check-papers') {
    event.waitUntil(backgroundPaperCheck());
  }
});

async function backgroundPaperCheck() {
  // Notify the client to run a paper check
  const clients = await self.clients.matchAll({ type: 'window' });
  for (const client of clients) {
    client.postMessage({ type: 'background-check-papers' });
  }
}

// Periodic background sync (where supported)
self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'check-papers-periodic') {
    event.waitUntil(backgroundPaperCheck());
  }
});

// Push notification handler
self.addEventListener('push', (event) => {
  let data = { title: 'BioKhoj', body: 'New papers found for your watchlist' };
  try {
    if (event.data) data = event.data.json();
  } catch (e) {
    // Use defaults
  }

  const options = {
    body: data.body || 'New papers match your watchlist entities',
    icon: './icons/icon-192.png',
    badge: './icons/icon-72.png',
    tag: 'biokhoj-papers',
    renotify: true,
    data: { url: './' },
    actions: [
      { action: 'view', title: 'View Feed' },
      { action: 'dismiss', title: 'Dismiss' }
    ]
  };

  event.waitUntil(self.registration.showNotification(data.title || 'BioKhoj', options));
});

// Notification click
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'dismiss') return;

  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      return self.clients.openWindow('./');
    })
  );
});
