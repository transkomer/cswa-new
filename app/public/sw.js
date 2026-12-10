const CACHE_NAME = 'cs-center-v1';

// Install Service Worker
self.addEventListener('install', event => {
    self.skipWaiting();
});

// Activate Service Worker
self.addEventListener('activate', event => {
    event.waitUntil(clients.claim());
});

// Fetch Intercept (Network First Strategy agar chat selalu real-time)
self.addEventListener('fetch', event => {
    event.respondWith(
        fetch(event.request).catch(() => caches.match(event.request))
    );
});
