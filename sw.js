// Offline cache for the app shell. Bump VERSION on every release.
const VERSION = 'tr-v17v';
const ASSETS = [
  './', './index.html', './styles.css', './manifest.webmanifest',
  './js/app.js', './js/core.js', './js/store.js', './js/charts.js', './js/replay.js', './js/flip.js', './js/tools.js', './js/indicators.js', './js/sync.js', './js/game.js', './js/intro.js', './js/recap.js', './js/insights.js', './fonts/inter.woff2', './fonts/space-grotesk.woff2', './js/firebase-config.js', './vendor/firebase.mjs',
  './vendor/lightweight-charts.mjs',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // market data, Firebase etc. go straight to the network
  // Network first (so updates show up at once), cache as the offline fallback.
  e.respondWith(caches.open(VERSION).then(async (c) => {
    try {
      const r = await fetch(e.request, { cache: 'no-cache' });
      if (r.ok) c.put(e.request, r.clone());
      return r;
    } catch {
      const hit = await c.match(e.request, { ignoreSearch: true });
      return hit || (e.request.mode === 'navigate' ? c.match('./index.html') : Response.error());
    }
  }));
});
