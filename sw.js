const CACHE_NAME = 'rutalactea-pro-v15';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './mejoras.js',
  './mejoras.css',
  './fx-ruta.css',
  './fx-ruta.js',
  './fx-login.js',
  './fx-fondo.js',
  './fx-visual.js',
  './fx-extra.js',
  './firebase-config.js',
  './manifest.json'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.allSettled(APP_SHELL.map((url) => cache.add(url)));
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

// Network-First para siempre traer cambios nuevos y responder offline si cae la red
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  // No cachear peticiones internas de Firebase Realtime DB / Auth
  if (req.url.includes('firebaseio.com') || req.url.includes('googleapis.com/identitytoolkit')) {
    return;
  }

  event.respondWith(
    fetch(req)
      .then((networkRes) => {
        if (networkRes && networkRes.status === 200) {
          const copy = networkRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return networkRes;
      })
      .catch(() => caches.match(req).then((cached) => cached || (req.mode === 'navigate' ? caches.match('./index.html') : Response.error())))
  );
});