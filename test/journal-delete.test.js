'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server/gateway');

function request(port, method, pathname, body, token, extra = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port, method, path: pathname,
      headers: {
        Authorization: `Bearer ${token}`,
        ...extra,
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {})
      }
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') }));
    });
    req.on('error', reject);
    if (payload) req.end(payload); else req.end();
  });
}

test('journal DELETE clears active and archive records and is admin-only', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrbit-journal-delete-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const admin = 'journal-admin-test';
  const device = 'device-token-test';
  const server = createServer({
    env: {
      JOURNAL_FILE: path.join(dir, 'journal.jsonl'),
      JOURNAL_ACCESS_TOKEN: admin,
      DEVICE_TOKENS: `dev-1:${device}`
    },
    asr: async () => 'xin chao',
    tts: async () => Buffer.alloc(640, 1)
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;

  const created = await request(port, 'POST', '/journal', { text: 'buy xauusd m15 entry 2300 sl 2290 tp 2320' }, admin);
  assert.equal(created.status, 200);
  const denied = await request(port, 'DELETE', '/journal', undefined, device, { 'Device-Id': 'dev-1' });
  assert.equal(denied.status, 403);
  const deleted = await request(port, 'DELETE', '/journal', undefined, admin);
  assert.equal(deleted.status, 200);
  const list = await request(port, 'GET', '/journal', undefined, admin);
  assert.equal(list.status, 200);
  assert.equal(list.body.count, 0);
});
