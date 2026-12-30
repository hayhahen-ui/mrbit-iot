'use strict';

const CACHE_PREFIX = 'mrbit-translate-shell-';
// Bump this version when the offline shell or its static assets change.
const CACHE_NAME = CACHE_PREFIX + 'v8';
const SHELL_FILES = [
  '/',
  '/session-warning.js',
  '/session-warning.css',
  '/manifest.webmanifest',
  '/icons/apple-touch-icon.png',
  '/icons/translate-192.png',
  '/icons/translate-512.png'
];

self.addEventListener('install', (event) => {
  const requests = SHELL_FILES.map((url) => new Request(url, {
    cache: 'reload',
    credentials: 'omit',
    redirect: 'error'
  }));
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(requests)));
});

// Let existing tabs finish using the previous worker before replacing its cache.
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((names) => Promise.all(
    names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map((name) => caches.delete(name))
  )).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.search || !SHELL_FILES.includes(url.pathname)) return;

  const cached = () => caches.match(url.pathname, { cacheName: CACHE_NAME });
  if (url.pathname === '/') {
    if (request.mode === 'navigate') {
      // Prefer the latest page online and use the installed shell on network failure.
      event.respondWith(fetch(request).catch(() => cached().then((response) => response || Response.error())));
    }
    return;
  }
  event.respondWith(cached().then((response) => response || fetch(request)));
});
