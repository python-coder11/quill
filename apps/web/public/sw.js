const shell = 'quill-offline-v1';
const assets = ['/offline.html', '/quill-icon-192.png', '/quill-icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(shell)
      .then((cache) => cache.addAll(assets))
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('quill-offline-') && key !== shell)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin)
    return;
  if (assets.includes(url.pathname)) {
    event.respondWith(
      caches
        .match(url.pathname)
        .then((response) => response ?? fetch(event.request)),
    );
    return;
  }
  // Mail, credentials, authenticated assets, and navigations are never cached.
  if (event.request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith(
      fetch(event.request).catch(() => caches.match('/offline.html')),
    );
  }
});
