'use strict';

// Bump when changing icons. Let existing tabs finish before activation.
const PREFIX = 'mrbit-iot-pwa-';
const CACHE = PREFIX + 'v1';
const ICONS = ['/icon-180.png', '/icon-192.png', '/icon-512.png'];

async function cacheIcons() {
  const cache = await caches.open(CACHE);
  await Promise.all(ICONS.map(async path => {
    const response = await fetch(path, { credentials: 'omit', redirect: 'error', cache: 'no-store' });
    if (response.status !== 200 || response.headers.get('Content-Type') !== 'image/png' ||
        /private|no-store/i.test(response.headers.get('Cache-Control') || '')) {
      throw new Error('Invalid public icon');
    }
    await cache.put(path, response);
  }));
}

self.addEventListener('install', event => event.waitUntil(cacheIcons()));

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith(PREFIX) && key !== CACHE)
    .map(key => caches.delete(key)))));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('Authorization') || request.headers.has('Range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.search) return;

  if (ICONS.includes(url.pathname)) {
    event.respondWith(caches.open(CACHE).then(cache => cache.match(url.pathname))
      .catch(() => null).then(hit => hit || fetch(request)));
  } else if (request.mode === 'navigate' && url.pathname === '/') {
    // Never replay a dashboard, even offline. Preserve HTTP errors as received.
    event.respondWith(fetch(request).catch(() => new Response(
      '<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>MRBIT IoT</title><h1>Không có kết nối</h1><p>Không thể xác nhận trạng thái thiết bị.</p><a href="/">Thử lại</a></html>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
    )));
  }
});
