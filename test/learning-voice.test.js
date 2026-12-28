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
  assert.equal(response.headers.get('pragma'), 'no-cache');
  assert.equal(response.headers.get('x-mrbit-audio-retained'), 'false');
  assert.deepEqual(await response.json(), { intent: { subject: 'math', grade: 3 } });
  transcript = 'private example unrelated to the lesson';
  assert.deepEqual(await (await post(pcm)).json(), { intent: null });
  assert.ok(!JSON.stringify(logs).includes(transcript));
  for (const reply of ['ready', 'outside', 'sad', 'roadmap']) {
    const voice = await post({ reply });
    assert.equal(voice.headers.get('content-type'), 'audio/wav');
    assert.equal(voice.headers.get('cache-control'), 'no-store');
    assert.equal(voice.headers.get('pragma'), 'no-cache');
    assert.equal(voice.headers.get('x-mrbit-audio-retained'), 'false');
    const wav = Buffer.from(await voice.arrayBuffer());
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.readUInt32LE(24), 16000);
    assert.deepEqual(wav.subarray(44), pcm);
  }
  for (const reply of [transcript, 'constructor', '__proto__', ['ready']]) {
    const bad = await post({ reply });
    assert.equal(bad.status, 400);
    assert.equal(bad.headers.get('x-mrbit-audio-retained'), 'false');
  }
  assert.deepEqual(speech, [replies.ready, replies.outside, replies.sad, replies.roadmap]);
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
  const unauth = await post(audio);
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get('cache-control'), 'no-store');
  assert.equal(unauth.headers.get('x-mrbit-audio-retained'), 'false');
  const login = await post({ token, scope: 'translate' }, {}, '/api/auth/login');
  assert.equal(login.status, 200);
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  const badOrigin = await post(audio, { Cookie, Origin: 'https://example.org' });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.headers.get('x-mrbit-audio-retained'), 'false');
  const ok = await post(audio, { Cookie });
  assert.equal(ok.headers.get('x-mrbit-audio-retained'), 'false');
  assert.deepEqual(await ok.json(), { intent: { grade: 3 } });
  const limited = await post(audio, { Cookie });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('cache-control'), 'no-store');
  assert.equal(limited.headers.get('x-mrbit-audio-retained'), 'false');
});

test('gateway bounds audio before ASR and suppresses provider errors and empty recognition', async t => {
  let calls = 0;
  const { post } = await start(t, {
    asr: () => {
      if (++calls === 1) return '';
      if (calls === 2) throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
      throw new Error('private example');
    }
  });
  const badRate = await post(Buffer.alloc(640), { 'X-Audio-Sample-Rate': '48000' });
  assert.equal(badRate.status, 400);
  assert.equal(badRate.headers.get('x-mrbit-audio-retained'), 'false');
  assert.deepEqual(await badRate.json(), { code: 'unsupported_audio_format' });
  const badEnc = await post(Buffer.alloc(640), { 'X-Audio-Encoding': 'mp3' });
  assert.equal(badEnc.status, 400);
  assert.equal(badEnc.headers.get('x-mrbit-audio-retained'), 'false');
  const invalid = await post(Buffer.alloc(1));
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get('x-mrbit-audio-retained'), 'false');
  const tooLarge = await post(Buffer.alloc(12 * 32000 + 2));
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.headers.get('x-mrbit-audio-retained'), 'false');
  assert.equal(calls, 0);
  const noSpeech = await post(Buffer.alloc(640));
  assert.equal(noSpeech.status, 422);
  assert.equal(noSpeech.headers.get('x-mrbit-audio-retained'), 'false');
  const timedOut = await post(Buffer.alloc(640));
  assert.equal(timedOut.status, 504);
  assert.equal(timedOut.headers.get('x-mrbit-audio-retained'), 'false');
  assert.deepEqual(await timedOut.json(), { code: 'speech_timeout' });
  const failed = await post(Buffer.alloc(640));
  assert.equal(failed.status, 502);
  assert.equal(failed.headers.get('x-mrbit-audio-retained'), 'false');
  assert.deepEqual(await failed.json(), { code: 'speech_failed' });
});
