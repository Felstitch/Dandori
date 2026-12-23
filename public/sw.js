/* Dandori service worker: keeps the phone usable when the connection to the PC drops.
   Network first for everything, so an online device always gets the current app and data; when the
   network fails, the last copy is served and marked with an x-dandori-cache header so the page can
   say it is showing stale information. Only GET requests to this origin are touched; nothing is
   ever served from cache while the network answers. */
const CACHE = 'dandori-v5';
const SHELL = ['/', '/tokens.css', '/style.css', '/ops.css', '/workspace.css', '/device.css', '/time.js', '/icons.js', '/brand.js', '/layout.js', '/ops.js', '/app.js', '/records.js', '/crew.js', '/records.css', '/workspace.js', '/lead.js', '/palette.js', '/device.js', '/manifest.webmanifest', '/icons/icon-192.png'];
// API responses worth keeping for offline reading: the dashboard state, projects, conversations, history
const KEEP_API = /^\/api\/(state|projects\/[^/]+|sessions\/[^/]+\/chat|history|usage\/accounts|accounts)$/;

self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });

self.addEventListener('fetch', e => {
  const req = e.request; const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  const isApi = url.pathname.startsWith('/api/');
  if (isApi && !KEEP_API.test(url.pathname)) return; // live-only endpoints go straight to the network
  // conversation pages are cached by path only for the first page (no ?after=)
  const key = isApi ? url.pathname + (url.pathname.endsWith('/chat') ? '' : url.search) : (url.pathname === '/index.html' ? '/' : url.pathname);
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && (!isApi || !url.search || !url.pathname.endsWith('/chat'))) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(key, copy)).catch(() => {}); }
      return res;
    } catch (err) {
      const hit = await caches.match(key);
      if (!hit) { if (isApi) return new Response(JSON.stringify({ error: 'Offline: no copy saved on this device yet.' }), { status: 503, headers: { 'Content-Type': 'application/json', 'x-dandori-cache': 'miss' } }); throw err; }
      const h = new Headers(hit.headers); h.set('x-dandori-cache', 'hit');
      return new Response(await hit.blob(), { status: hit.status, headers: h });
    }
  })());
});

// a notification opens (or focuses) Dandori on the agent it is about
self.addEventListener('notificationclick', e => {
  e.notification.close(); const hash = (e.notification.data && e.notification.data.hash) || '#/';
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { c.postMessage({ type: 'goto', hash }); return c.focus(); }
    return self.clients.openWindow('/' + hash);
  })());
});
