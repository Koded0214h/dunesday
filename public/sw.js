// Dunesday service worker: makes the game installable and quick to reopen.
// - Built assets (hashed file names), icons and sounds: cache-first (they never change under the same name).
// - The page itself: network-first, falling back to the cached copy when offline.
// - Never touches the API, the multiplayer relay, or dev-server modules.
const CACHE = 'dunesday-v2'; // v2: drops entries poisoned by the dev server's HTML fallback
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api') || url.pathname.startsWith('/relay')) return;
  // your own worm-ride track (optional, swappable under the same name): always from the network
  if (url.pathname.startsWith('/sfx/worm-ride')) return;

  if (/^\/(assets|icons|sfx)\//.test(url.pathname)) {
    e.respondWith(caches.open(CACHE).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      // a missing file comes back as the page (200 text/html) from the dev server: never cache that
      if (res.ok && !(res.headers.get('content-type') ?? '').includes('text/html')) c.put(req, res.clone());
      return res;
    }));
    return;
  }
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok && url.pathname === '/') (await caches.open(CACHE)).put('/', res.clone());
        return res;
      } catch {
        return (await caches.match('/')) || Response.error();
      }
    })());
  }
});
