/* Shwaas service worker — offline-first, stale-while-revalidate */
const CACHE = 'shwaas-v3'; // Sangam
const CORE = ['./', './index.html', './manifest.json', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Cacheable: same-origin + the Firebase SDK CDN (added at sync step)
function cacheable(url) {
  const u = new URL(url);
  return u.origin === self.location.origin || u.hostname === 'www.gstatic.com';
}

self.addEventListener('fetch', e => {
  // cacheable() = same-origin + gstatic SDK files only; Firebase API calls
  // (firestore.googleapis.com etc.) are different hosts and never cached.
  if (e.request.method !== 'GET' || !cacheable(e.request.url)) return;
  e.respondWith(
    caches.match(e.request).then(cached => {
      const fresh = fetch(e.request)
        .then(res => {
          if (res && res.status === 200 && (res.type === 'basic' || res.type === 'cors')) {
            const clone = res.clone();
            caches.open(CACHE).then(c => c.put(e.request, clone));
          }
          return res;
        })
        .catch(() => cached);
      return cached || fresh;
    })
  );
});
