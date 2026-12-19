// App-shell cache: network first (so updates arrive), cache when offline.
// API requests are cross-origin and never touched.
const CACHE = 'travellens-v31';
const SHELL = [
  './', 'index.html', 'css/app.css', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/app.js', 'js/llm/adapters.js',
  'js/core/languages.js', 'js/core/interpreter.js', 'js/core/photo.js', 'js/core/menu.js', 'js/menu.js', 'js/core/audio.js',
  'js/platform/speech.js', 'js/platform/mic.js', 'js/platform/mic-worklet.js', 'js/platform/camera.js',
  'js/platform/tts.js', 'js/platform/store.js', 'js/platform/account.js', 'js/platform/cloud.js', 'js/core/phrases.js', 'js/phrases.js', 'js/version.js', 'js/core/memos.js', 'js/core/voices.js', 'js/core/migrations.js', 'js/platform/sound.js', 'js/llm/failover.js', 'js/core/live.js', 'js/platform/live-engine.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(request, { cache: 'no-cache' }) // revalidate: never serve a copy from the 10-minute HTTP cache
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE).then((c) => c.put(request, copy)));
        }
        return response;
      })
      .catch(async () => (await caches.match(request)) ?? Response.error()),
  );
});
