/* ============================================================================
   SERVICE WORKER
   ----------------------------------------------------------------------------
   Keeps a copy of the app on your phone so it opens instantly and works with no
   signal. Your logged data is never touched by this file — that lives in the
   browser's own storage and is not part of the cache.

   IF YOU EDIT THE APP AND YOUR PHONE STILL SHOWS THE OLD VERSION:
   bump the number in CACHE below (v1 -> v2). That is the switch that tells
   every phone to throw away the old copy and pull the new one.
   ========================================================================== */

const CACHE = 'ascent-v51';

const FILES = [
  './',
  './index.html',
  './app.css',
  './manifest.webmanifest',
  './js/ui.js',
  './js/boot.js',
  './js/engine.js',
  './js/store.js',
  './js/badges.js',
  './js/config.js',
  './js/ids.js',
  './js/icons.js',
  './js/dom.js',
  './js/sheet.js',
  './js/metrics.js',
  './js/metrics-habits.js',
  './js/metrics-workouts.js',
  './js/metrics-weight.js',
  './js/metrics-nutrition.js',
  './js/nutrition.js',
  './js/cycle.js',
  './js/chart.js',
  './js/analyze.js',
  './js/workouts.js',
  './js/train.js',
  './js/weight.js',
  './js/importer.js',
  './js/brand.js',
  './js/fx.js',
  './js/sfx.js',
  './js/version.js',
  './js/freeze-cues.js',
  './assets/sfx/freeze.mp3',
  './assets/sfx/frost.mp3',
  './icons/icon-192.png',
  './icons/icon-512.png',
  /* the brand board's painted art */
  './assets/brand/badge-blood.webp',
  './assets/brand/badge-book.webp',
  './assets/brand/badge-bowl.webp',
  './assets/brand/badge-cross.webp',
  './assets/brand/badge-demon.webp',
  './assets/brand/badge-dumbbell.webp',
  './assets/brand/badge-flame.webp',
  './assets/brand/badge-helmet.webp',
  './assets/brand/badge-hourglass.webp',
  './assets/brand/badge-mountain.webp',
  './assets/brand/badge-padlock.webp',
  './assets/brand/badge-ring.webp',
  './assets/brand/badge-rune.webp',
  './assets/brand/badge-skullcrown.webp',
  './assets/brand/badge-snowflake.webp',
  './assets/brand/bg-citadel.jpg',
  './assets/brand/bg-summit.jpg',
  './assets/brand/art-horde.jpg',
  './assets/brand/art-vow.jpg',
  './assets/brand/art-vessel.jpg',
  './assets/brand/art-keep.jpg',
  './assets/brand/art-skull.jpg',
  './assets/brand/logo-emblem.webp',
  './assets/brand/logo-wordmark.webp',
  './assets/brand/mark-cross.webp',
  './assets/brand/mark-icon.webp',
  './assets/brand/mark-runes.webp',
  './assets/brand/mark-seal.webp',
  './assets/brand/rune-discipline.webp',
  './assets/brand/shield-30.webp',
  './assets/brand/shield-365.webp',
  './assets/brand/shield-7.webp',
  './assets/brand/shield-90.webp',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      /* addAll fails the whole install if any single file 404s, so add them
         individually and tolerate misses. */
      .then((c) => Promise.all(FILES.map((f) => c.add(f).catch(() => {}))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/* Network first, cache as the safety net: you always get the newest version
   when you have signal, and the app still opens when you don't.

   { cache: 'no-store' } is not optional here. A bare fetch(e.request) still
   honours whatever Cache-Control header the server sent — and GitHub Pages
   sends one — so it can be silently answered out of the browser's own disk
   cache without ever reaching the network. That defeated "network first" in
   practice: bumping the CACHE constant above only changes the offline
   FALLBACK (the .catch() below), it does nothing to force this fetch to
   actually leave the phone. no-store is what makes that guarantee real. */
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request, { cache: 'no-store' })
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(e.request).then((hit) => hit || caches.match('./index.html'))),
  );
});
