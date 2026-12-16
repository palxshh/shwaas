/* Shwaas service worker
   - Pages (navigations / index.html) and manifest.json: network-first, cache
     fallback, so a new GitHub Pages deploy reaches the phone on the next launch
     instead of hiding behind a stale cached copy. The manifest must be fresh
     because "Install app" reads its icon list: a stale one installs old icons.
   - Google Fonts files (fonts.gstatic.com, versioned and immutable): cache-first,
     so the Barlow / Plex / Inter faces still load offline.
   - Everything else (icons, manifest, Firebase SDK, the Google Fonts stylesheet):
     stale-while-revalidate. The stylesheet <link> carries crossorigin, so it is a
     CORS response the cache can keep (an opaque one would be skipped).
   Bump CACHE on every release; activate deletes every other cache. */
const CACHE = 'shwaas-v9'; // v2.5 icon under new file names (v1 shwaas-v2, v1.1 shwaas-v3, v2 shwaas-v4, v2.5 shwaas-v5/v6)
// v8: manifest.json network-first (a stale manifest made a fresh install pick up the old icon);
//     lookups read only this version's cache; leftover old caches are purged on page loads
// Icon files carry a version in the name: browsers and Android cache icons by URL, so a new icon needs a new file name.
const CORE = ['./', './index.html', './manifest.json', './icons/icon-192-v25.png', './icons/icon-512-v25.png', './icons/icon-maskable-512-v25.png'];
const NETWORK_TIMEOUT_MS = 4000; // slow network: fall back to the cached page after this

self.addEventListener('install', e => {
  // cache:'reload' skips the browser HTTP cache so the new version's files are stored, not old ones
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(CORE.map(u => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

// Old caches go on activate, and again on each page load: an old worker that is
// still finishing a background refresh can re-create its cache after activate ran.
const purgeOldCaches = () =>
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))));

self.addEventListener('activate', e => {
  e.waitUntil(purgeOldCaches().then(() => self.clients.claim()));
});

// Cacheable: same-origin, the Firebase SDK CDN and Google Fonts. Firebase API calls
// (firestore.googleapis.com etc.) are other hosts and never touched.
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
function cacheable(url) {
  const u = new URL(url);
  return u.origin === self.location.origin || u.hostname === 'www.gstatic.com' || FONT_HOSTS.includes(u.hostname);
}

function isPage(req) {
  if (req.mode === 'navigate' || req.destination === 'document') return true;
  const u = new URL(req.url);
  return u.origin === self.location.origin && u.pathname.endsWith('/index.html');
}

function isManifest(req) {
  const u = new URL(req.url);
  return u.origin === self.location.origin && u.pathname.endsWith('/manifest.json');
}

function okToCache(res) {
  return res && res.status === 200 && (res.type === 'basic' || res.type === 'cors');
}

// A navigation can't be answered with a redirected response (browsers reject it), so copy it clean
function unredirect(res) {
  if (!res.redirected) return res;
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

async function networkFirst(e, isDoc = true) {
  const req = e.request;
  const cache = await caches.open(CACHE);
  const fallback = async () =>
    (await cache.match(req.url)) ||
    (await cache.match(req.url, { ignoreSearch: true })) || // e.g. /?demo=1 while offline
    (isDoc ? (await cache.match('./index.html')) || (await cache.match('./')) : undefined);

  // no-cache = always revalidate with the server (cheap 304 when unchanged), never a stale HTTP copy
  const network = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
    .then(async res => {
      if (okToCache(res)) { await cache.put(req.url, res.clone()); return unredirect(res); }
      return (await fallback()) || res; // server error mid-deploy: prefer the last good copy
    });
  e.waitUntil(network.catch(() => {})); // let a slow fetch finish refreshing the cache in the background

  let timer;
  const slow = new Promise(resolve => {
    timer = setTimeout(async () => resolve(await fallback()), NETWORK_TIMEOUT_MS);
  });
  try {
    // whichever comes first: the fresh page, or (after the timeout) a cached copy if one exists
    return await Promise.race([network, slow.then(c => c || network)]);
  } catch (err) {
    const cached = await fallback(); // offline
    if (cached) return cached;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function staleWhileRevalidate(e) {
  return caches.open(CACHE).then(c => c.match(e.request)).then(cached => {
    const fresh = fetch(e.request)
      .then(res => {
        if (okToCache(res)) {
          const clone = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, clone));
        }
        return res;
      })
      .catch(() => cached);
    if (cached) e.waitUntil(fresh.catch(() => {}));
    return cached || fresh;
  });
}

function cacheFirst(e) {
  return caches.open(CACHE).then(c => c.match(e.request)).then(cached => cached || fetch(e.request).then(res => {
    if (okToCache(res)) {
      const clone = res.clone();
      e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, clone)));
    }
    return res;
  }));
}

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !cacheable(e.request.url)) return;
  if (isPage(e.request)) { e.respondWith(networkFirst(e)); e.waitUntil(purgeOldCaches()); }
  else if (isManifest(e.request)) e.respondWith(networkFirst(e, false));
  else if (new URL(e.request.url).hostname === 'fonts.gstatic.com') e.respondWith(cacheFirst(e));
  else e.respondWith(staleWhileRevalidate(e));
});
