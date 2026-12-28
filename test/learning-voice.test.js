'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createServer } = require('../server/gateway');
const { replies } = require('../web/voice-intent');

function voicedPcm(bytes = 640) {
  const buf = Buffer.alloc(bytes);
  for (let i = 0; i + 3 < buf.length; i += 4) {
    buf.writeInt16LE(-1000, i);
    buf.writeInt16LE(1000, i + 2);
  }
  return buf;
}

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
  for (const reply of ['hello', 'ready', 'outside', 'sad', 'roadmap']) {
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
  assert.deepEqual(speech, [replies.hello, replies.ready, replies.outside, replies.sad, replies.roadmap]);
  const journal = await fetch(origin + '/journal', { headers: { Authorization: 'Bearer test-journal' } });
  const data = await journal.json();
  assert.equal(data.count, 0);
  assert.equal(data.asrMinutes, 0);
});

test('gateway resolves lesson and calculation IDs and rejects client prose or invalid operands', async t => {
  const spoken = [];
  const { post } = await start(t, {
    asr: () => 'thầy ơi mười bảy chia năm bằng mấy',
    tts: ({ text }) => {
      spoken.push(text);
      return voicedPcm();
    }
  });
  const { intent } = await (await post(voicedPcm())).json();
  assert.deepEqual(intent, { topic: 'calc:div:17:5' });
  for (const reply of [intent.topic, 'lesson:81', 'unit:16']) {
    assert.equal((await post({ reply })).status, 200);
  }
  for (const reply of ['lesson:0', 'lesson:82', 'unit:17', 'calc:div:1:2:3', 'calc:div:100001:1',
    'calc:readRoman:IIII', 'calc:foo:3', 'calc:add:1:2 nói lại', 'calc:add:1:2:3', 'calc:time:8:64:0']) {
    assert.equal((await post({ reply })).status, 400, reply);
  }
  assert.equal(spoken.length, 3);
  assert.match(spoken[0], /3 dư 2/);
  assert.match(spoken[1], /Bài 81/);
  assert.match(spoken[2], /Chủ đề 16/);
});

test('Deepgram accepts a complete learning recording with silence after the last word', async t => {
  const audio = Buffer.alloc(2 * 32000);
  audio.fill(3, 0, 32000);
  const transcript = 'hãy cho em lộ trình học toán lớp 3';
  let streamed = 0;
  let uploaded = 0;
  class StreamingSocket extends EventEmitter {
    readyState = 0;
    constructor() {
      super();
      streamed++;
      queueMicrotask(() => {
        this.readyState = 1;
        this.emit('open');
      });
    }
    send(value) {
      if (typeof value !== 'string' || JSON.parse(value).type !== 'CloseStream') return;
      this.emit('message', JSON.stringify({
        type: 'Results', is_final: true, start: 0, duration: 1,
        channel: { alternatives: [{ transcript }] }
      }));
      this.emit('message', JSON.stringify({ type: 'Metadata', duration: 2 }));
    }
    terminate() { this.readyState = 3; }
  }
  const { post } = await start(t, {
    env: { ASR_PROVIDER: 'deepgram', DEEPGRAM_API_KEY: 'test-deepgram' },
    deepgramSocket: StreamingSocket,
    fetchImpl: async (url, { headers, body }) => {
      uploaded++;
      const endpoint = new URL(url);
      assert.equal(endpoint.origin + endpoint.pathname, 'https://api.deepgram.com/v1/listen');
      assert.equal(endpoint.searchParams.get('language'), 'vi');
      assert.equal(headers['Content-Type'], 'audio/wav');
      assert.equal(body.toString('ascii', 0, 4), 'RIFF');
      assert.equal(body.readUInt32LE(24), 16000);
      assert.deepEqual(body.subarray(44), audio);
      return Response.json({ results: { channels: [{ alternatives: [{ transcript }] }] } });
    }
  });
  const response = await post(audio);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-mrbit-audio-retained'), 'false');
  assert.deepEqual(await response.json(), { intent: { topic: 'roadmap', subject: 'math', grade: 3 } });
  assert.equal(streamed, 0);
  assert.equal(uploaded, 1);
});

test('prerecorded Deepgram failure falls back to the existing Groq recognizer without leaking keys', async t => {
  const providers = [];
  const { post } = await start(t, {
    env: { ASR_PROVIDER: 'deepgram', DEEPGRAM_API_KEY: 'test-deepgram', GROQ_API_KEY: 'test-groq' },
    fetchImpl: async (url) => {
      const provider = new URL(url).hostname;
      providers.push(provider);
      if (provider === 'api.deepgram.com') return new Response(null, { status: 503 });
      return Response.json({ text: 'bảng chia 3' });
    }
  });
  const response = await post(voicedPcm(6400));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-mrbit-audio-retained'), 'false');
  assert.deepEqual(await response.json(), { intent: { topic: 'divide' } });
  assert.deepEqual(providers, ['api.deepgram.com', 'api.groq.com']);
});

test('learning uses translate login, cookie CSRF checks and the existing rate limit', async t => {
  const token = 'test-translate';
  const { post } = await start(t, {
    env: { TRANSLATE_ACCESS_TOKEN: token, AUTH_SESSION_SECRET: 's'.repeat(40), TRANSLATE_RATE_LIMIT_MAX: 3 },
    asr: () => 'lớp ba'
  });
  const audio = voicedPcm(640);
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

test('gateway bounds audio and rejects all-zero PCM before ASR while suppressing provider errors', async t => {
  let calls = 0;
  const { post } = await start(t, {
    asr: () => {
      if (++calls === 1) return '';
      if (calls === 2) throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
      throw new Error('private example');
    }
  });
  const badRate = await post(voicedPcm(640), { 'X-Audio-Sample-Rate': '48000' });
  assert.equal(badRate.status, 400);
  assert.equal(badRate.headers.get('x-mrbit-audio-retained'), 'false');
  assert.deepEqual(await badRate.json(), { code: 'unsupported_audio_format' });
  const badEnc = await post(voicedPcm(640), { 'X-Audio-Encoding': 'mp3' });
  assert.equal(badEnc.status, 400);
  assert.equal(badEnc.headers.get('x-mrbit-audio-retained'), 'false');
  const invalid = await post(Buffer.alloc(1));
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get('x-mrbit-audio-retained'), 'false');
  const tooLarge = await post(Buffer.alloc(12 * 32000 + 2));
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.headers.get('x-mrbit-audio-retained'), 'false');
  const allZero = await post(Buffer.alloc(640));
  assert.equal(allZero.status, 422);
  assert.equal(allZero.headers.get('x-mrbit-audio-retained'), 'false');
  assert.deepEqual(await allZero.json(), { code: 'no_speech' });
  assert.equal(calls, 0);
  const noSpeech = await post(voicedPcm(640));
  assert.equal(noSpeech.status, 422);
  assert.equal(noSpeech.headers.get('x-mrbit-audio-retained'), 'false');
  const timedOut = await post(voicedPcm(640));
  assert.equal(timedOut.status, 504);
  assert.equal(timedOut.headers.get('x-mrbit-audio-retained'), 'false');
  assert.deepEqual(await timedOut.json(), { code: 'speech_timeout' });
  const failed = await post(voicedPcm(640));
  assert.equal(failed.status, 502);
  assert.equal(failed.headers.get('x-mrbit-audio-retained'), 'false');
  assert.deepEqual(await failed.json(), { code: 'speech_failed' });
});
