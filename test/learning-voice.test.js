'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server/gateway');
const { replies } = require('../web/voice-intent');

async function start(t, options) {
  const server = createServer({ env: {}, ...options });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const post = (body, headers = {}, route = '/api/learning/voice') => {
    const audio = Buffer.isBuffer(body);
    return fetch(origin + route, {
      method: 'POST',
      headers: { 'Content-Type': audio ? 'application/octet-stream' : 'application/json', Origin: origin, ...headers },
      body: audio ? body : JSON.stringify(body)
    });
  };
  return { post, origin };
}

test('gateway limits ASR to slots and TTS to known Vietnamese replies with no journal or transcript logging', async t => {
  const logs = [];
  const pcm = Buffer.alloc(640, 5);
  const speech = [];
  let transcript = 'em muốn học môn toán lớp 3';
  const { post, origin } = await start(t, {
    env: { JOURNAL_ACCESS_TOKEN: 'test-journal' },
    logger: line => logs.push(line),
    asr: ({ pcmBuffer, lang, sampleRate }) => {
      assert.equal(lang, 'vi');
      assert.equal(sampleRate, 16000);
      assert.deepEqual(pcmBuffer, pcm);
      return transcript;
    },
    tts: ({ text, lang }) => {
      assert.equal(lang, 'vi');
      speech.push(text);
      return pcm;
    }
  });
  const response = await post(pcm);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { intent: { subject: 'math', grade: 3 } });
  transcript = 'private example unrelated to the lesson';
  assert.deepEqual(await (await post(pcm)).json(), { intent: null });
  assert.ok(!JSON.stringify(logs).includes(transcript));
  for (const reply of ['ready', 'outside']) {
    const voice = await post({ reply });
    assert.equal(voice.headers.get('content-type'), 'audio/wav');
    assert.equal(voice.headers.get('cache-control'), 'no-store');
    const wav = Buffer.from(await voice.arrayBuffer());
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.readUInt32LE(24), 16000);
    assert.deepEqual(wav.subarray(44), pcm);
  }
  for (const reply of [transcript, 'constructor', '__proto__', ['ready']]) {
    assert.equal((await post({ reply })).status, 400);
  }
  assert.deepEqual(speech, [replies.ready, replies.outside]);
  const journal = await fetch(origin + '/journal', { headers: { Authorization: 'Bearer test-journal' } });
  const data = await journal.json();
  assert.equal(data.count, 0);
  assert.equal(data.asrMinutes, 0);
});

test('learning uses translate login, cookie CSRF checks and the existing rate limit', async t => {
  const token = 'test-translate';
  const { post } = await start(t, {
    env: { TRANSLATE_ACCESS_TOKEN: token, AUTH_SESSION_SECRET: 's'.repeat(40), TRANSLATE_RATE_LIMIT_MAX: 3 },
    asr: () => 'lớp ba'
  });
  const audio = Buffer.alloc(640);
  assert.equal((await post(audio)).status, 401);
  const login = await post({ token, scope: 'translate' }, {}, '/api/auth/login');
  assert.equal(login.status, 200);
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await post(audio, { Cookie, Origin: 'https://example.org' })).status, 403);
  assert.deepEqual(await (await post(audio, { Cookie })).json(), { intent: { grade: 3 } });
  assert.equal((await post(audio, { Cookie })).status, 429);
});

test('gateway bounds audio before ASR and suppresses provider errors and empty recognition', async t => {
  let calls = 0;
  const { post } = await start(t, {
    asr: () => {
      if (++calls === 1) return '';
      throw new Error('private example');
    }
  });
  assert.equal((await post(Buffer.alloc(1))).status, 400);
  assert.equal((await post(Buffer.alloc(12 * 32000 + 2))).status, 413);
  assert.equal(calls, 0);
  assert.equal((await post(Buffer.alloc(640))).status, 422);
  const failed = await post(Buffer.alloc(640));
  assert.equal(failed.status, 502);
  assert.deepEqual(await failed.json(), { code: 'speech_failed' });
});
