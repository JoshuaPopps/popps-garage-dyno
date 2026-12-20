/* Pocket Garage Dyno service worker — caches the app shell so the
 * dyno works offline in the garage. Plain JavaScript, no runtime
 * download, no network at all. Version the cache name on release. */
var CACHE = 'garage-dyno-v25';
var ASSETS = [
  './bike-profile.js',
  './bike-families.js',
  './bike-art.js',
  './bike-picker.js',
  './polish.css', './polish.js', './bike-hero.js',
  './', './index.html', './dyno.js', './handoff.js', './app.js', './sw-update.js', './styles.css',
  './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(ASSETS);
    })
  );
});

/* Update button: the waiting worker takes over only when the user taps
 * "Update available" — no install-time skipWaiting (see sw-update.js). */
self.addEventListener('message', function (e) {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) {
        /* Cache Storage is per-origin and sibling Pocket Garage apps
         * share this origin — delete ONLY this app's old caches. */
        return k !== CACHE && k.indexOf('garage-dyno-') === 0;
      })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then(function (cached) {
      return cached || fetch(event.request).then(function (resp) {
        // Cache successful same-origin responses for offline use.
        if (resp && resp.status === 200 && new URL(event.request.url).origin === self.location.origin) {
          var copy = resp.clone();
          caches.open(CACHE).then(function (cache) {
            cache.put(event.request, copy);
          });
        }
        return resp;
      }).catch(function () {
        return cached;
      });
    })
  );
});
