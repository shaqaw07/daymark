// Network first (revalidated, so GitHub Pages' 10-minute cache cannot serve a mixed old/new app),
// with the cached copy as the offline fallback. Bump CACHE and the ?v= numbers together on each release.
const CACHE = 'daymark-v1.4.1';
const FILES = [
  './', 'index.html', 'data.js?v=1.4.1', 'sync.js?v=1.4.1', 'app.js?v=1.4.1',
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'
];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('daymark-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  // Only this app's own files. GitHub API calls go straight to the network and are never cached.
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
