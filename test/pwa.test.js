'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createServer } = require('../server/gateway');

const icons = ['/icon-180.png', '/icon-192.png', '/icon-512.png'];

test('gateway serves standalone metadata, Apple icon and root worker', async t => {
  const server = createServer({ env: {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const get = async (route, mime) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${route}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type').split(';')[0], mime);
    return res;
  };
  const html = await (await get('/', 'text/html')).text();
  assert.match(html, /rel="manifest" href="\/manifest.webmanifest"/);
  assert.match(html, /apple-mobile-web-app-capable" content="yes"/);
  assert.match(html, /apple-mobile-web-app-status-bar-style" content="black"/);
  assert.match(html, /apple-touch-icon" sizes="180x180" href="\/icon-180.png"/);
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /register\('\/sw.js', \{ scope: '\/' \}\)/);
  const manifest = await (await get('/manifest.webmanifest', 'application/manifest+json')).json();
  assert.ok(manifest.name && manifest.short_name);
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.background_color, manifest.theme_color);
  assert.ok(html.includes(`name="theme-color" content="${manifest.theme_color}"`));
  assert.deepEqual(manifest.icons.map(i => i.src), icons.slice(1));
  assert.match(manifest.icons[1].purpose, /maskable/);
  for (const route of icons) {
    const png = Buffer.from(await (await get(route, 'image/png')).arrayBuffer());
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    const size = Number(route.match(/\d+/)[0]);
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
  assert.equal((await get('/sw.js', 'text/javascript')).headers.get('cache-control'), 'no-cache');
});

function worker(fetch, caches) {
  const events = {};
  const self = { location: { origin: 'https://example.test' }, addEventListener(name, fn) { events[name] = fn; } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/sw.js'), 'utf8'),
    { self, URL, Response, fetch, caches });
  return (name, route = '/', options = {}) => {
    let result;
    const capture = promise => { result = promise; };
    const request = { url: new URL(route, self.location.origin).href, method: 'GET',
      mode: 'navigate', headers: new Headers(), ...options };
    events[name]({ request, waitUntil: capture, respondWith: capture });
    return result;
  };
}

test('install stores only anonymous icons; activation preserves unrelated caches', async () => {
  const stored = new Map();
  const removed = [];
  let current;
  const dispatch = worker(async (url, options) => {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    return new Response(url, { headers: { 'Content-Type': 'image/png' } });
  }, {
    open: async key => { current = key; return { put: stored.set.bind(stored), match: stored.get.bind(stored) }; },
    keys: async () => [current, 'mrbit-iot-pwa-v0', 'other'],
    delete: key => removed.push(key)
  });
  await dispatch('install');
  assert.deepEqual([...stored.keys()].sort(), icons);
  await dispatch('activate');
  assert.deepEqual(removed, ['mrbit-iot-pwa-v0']);
  assert.equal(await dispatch('fetch', icons[0]), stored.get(icons[0]));
});

test('pass through dynamic requests; only failed root navigation gets offline notice', async () => {
  const dispatch = worker(async () => { throw new Error('offline'); });
  for (const route of ['/api/status', '/journal', '/healthz', '/ws/audio', '/auth', '/firmware',
    '/es3c28p/manifest.json', '/?code=x', '/icon-180.png?v=1', 'https://other.test/']) {
    assert.equal(dispatch('fetch', route), undefined);
  }
  assert.equal(dispatch('fetch', '/', { method: 'POST' }), undefined);
  assert.equal(dispatch('fetch', '/', { mode: 'cors' }), undefined);
  assert.equal(dispatch('fetch', icons[0], { headers: new Headers({ Authorization: 'test' }) }), undefined);
  const offline = await dispatch('fetch');
  assert.equal(offline.status, 503);
  assert.equal(offline.headers.get('cache-control'), 'no-store');
  assert.match(await offline.text(), /Không thể xác nhận/);
  const denied = new Response(null, { status: 401 });
  assert.equal(await worker(async () => denied)('fetch'), denied);
});
