// Offline cache for the app shell. Bump VERSION on every release, or installed apps keep the previous one.
// A version is downloaded whole, then served whole: files of two versions never mix.
const VERSION = 'tr-v26';
const ASSETS = [
  './', './index.html', './styles.css', './manifest.webmanifest',
  './js/app.js', './js/core.js', './js/store.js', './js/charts.js', './js/replay.js', './js/flip.js', './js/tools.js', './js/indicators.js', './js/sync.js', './js/game.js', './js/intro.js', './js/recap.js', './js/insights.js', './fonts/inter.woff2', './js/firebase-config.js', './vendor/firebase.mjs',
  './vendor/lightweight-charts.mjs',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
];
const files = new Set(ASSETS.map((a) => new URL(a, self.location).pathname));
self.addEventListener('install', (e) => {
  // The version in the address goes past any copy that the browser or GitHub's servers still keep of the previous one.
  e.waitUntil(caches.open(VERSION).then((c) => Promise.all(ASSETS.map(async (a) => {
    const r = await fetch(`${a}?v=${VERSION}`, { cache: 'reload' });
    if (!r.ok) throw new Error(`${a}: ${r.status}`);
    await c.put(a, r);
  }))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // market data, Firebase etc. go straight to the network
  if (!files.has(url.pathname)) return;
  e.respondWith(caches.open(VERSION).then(async (c) => (await c.match(url.pathname)) || fetch(`${url.pathname}?v=${VERSION}`, { cache: 'reload' }).then((r) => {
    if (r.ok) c.put(url.pathname, r.clone());
    return r;
  })));
});
