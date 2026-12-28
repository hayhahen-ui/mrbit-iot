'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createServer } = require('../server/gateway');
const {
  ISOLATION,
  PRIVACY_POLICY,
  MULTIPLICATION_TABLE_3,
  DIVISION_TABLE_3,
  parseLearningIntent,
  respondToLearningTurn,
  processLearningTurn
} = require('../server/learning-tutor');

function makePcmBuffer(bytes = 640) {
  const buf = Buffer.alloc(bytes);
  for (let i = 0; i + 1 < buf.length; i += 2) {
    buf.writeInt16LE(Math.round(Math.sin(i / 8) * 1000), i);
  }
  return buf;
}

function makeFakeSpeech({ transcript = '', ttsPcm = null, asrErr = null, ttsErr = null, onAsr, onTts } = {}) {
  return {
    status: { asrConfigured: true, ttsConfigured: true },
    async recognize(pcmBuffer, lang, signal) {
      if (onAsr) onAsr(pcmBuffer, lang, signal);
      if (asrErr) throw asrErr;
      return transcript;
    },
    async synthesize(text, lang, signal) {
      if (onTts) onTts(text, lang, signal);
      if (ttsErr) throw ttsErr;
      return ttsPcm || makePcmBuffer(320);
    },
    async close() {}
  };
}

test('intent extracts subject, grade, and lesson from accented, unaccented, and spoken Vietnamese', () => {
  const full = parseLearningIntent('Chào thầy, con muốn học Toán lớp 3 bài 5 bảng nhân 3');
  assert.equal(full.subject, 'math');
  assert.equal(full.subjectLabel, 'Toán');
  assert.equal(full.grade, 3);
  assert.equal(full.lesson, 'bang_nhan_3');
  assert.equal(full.kind, 'multiplication_table_3');

  const unaccented = parseLearningIntent('toan lop ba bai nam');
  assert.equal(unaccented.subject, 'math');
  assert.equal(unaccented.grade, 3);
  assert.equal(unaccented.lesson, 'bai_5_nhan_chia_3');
  assert.equal(unaccented.kind, 'greeting_math_3');

  const otherSubject = parseLearningIntent('Con học Tiếng Anh lớp 7 bài 2');
  assert.equal(otherSubject.subject, 'english');
  assert.equal(otherSubject.grade, 7);
  assert.equal(otherSubject.lesson, 'bai_2');
  assert.equal(otherSubject.kind, 'unsupported_lesson');
});

test('greeting flow for Toán lớp 3 confirms subject/grade and invites choosing lesson', () => {
  const reply = respondToLearningTurn({ transcript: 'Chào thầy, em muốn học Toán lớp 3' });
  assert.equal(reply.kind, 'greeting_math_3');
  assert.deepEqual(reply.context, { subject: 'math', grade: 3, lesson: null });
  assert.match(reply.speechText, /Mr\.Bit/);
  assert.match(reply.speechText, /Toán lớp 3/);
  assert.match(reply.speechText, /Bảng nhân 3/);
  assert.match(reply.speechText, /bảng chia 3/i);
  assert.equal(reply.screen.spokenText, reply.speechText);
  assert.deepEqual(reply.isolation, ISOLATION);
  assert.equal(reply.audioRetained, false);
});

test('multiplication table 3 and division table 3 synchronize voice and screen accurately', () => {
  assert.equal(MULTIPLICATION_TABLE_3.length, 10);
  assert.equal(DIVISION_TABLE_3.length, 10);

  const mul = respondToLearningTurn({
    transcript: 'Đọc giúp con bảng nhân 3',
    context: { subject: 'math', grade: 3, lesson: null }
  });
  assert.equal(mul.kind, 'multiplication_table_3');
  assert.equal(mul.screen.highlightTable, 'mul');
  assert.equal(mul.screen.rows.length, 10);
  for (let factor = 1; factor <= 10; factor++) {
    const product = 3 * factor;
    assert.equal(mul.screen.rows[factor - 1].expression, `3 × ${factor} = ${product}`);
    assert.ok(mul.speechText.includes(`3 nhân ${factor} bằng ${product}.`));
  }

  const div = respondToLearningTurn({ transcript: 'Thầy ơi đọc bảng chia ba' });
  assert.equal(div.kind, 'division_table_3');
  assert.equal(div.screen.highlightTable, 'div');
  assert.equal(div.screen.rows.length, 10);
  for (let factor = 1; factor <= 10; factor++) {
    const dividend = 3 * factor;
    assert.equal(div.screen.rows[factor - 1].expression, `${dividend} : 3 = ${factor}`);
    assert.ok(div.speechText.includes(`${dividend} chia 3 bằng ${factor}.`));
  }

  const both = respondToLearningTurn({
    transcript: 'Cho con xem bảng nhân 3 và bảng chia 3',
    context: { subject: 'math', grade: 3, lesson: null }
  });
  assert.equal(both.kind, 'both_tables_3');
  assert.equal(both.screen.highlightTable, 'both');
  assert.equal(both.screen.rows.length, 10);
  assert.ok(both.speechText.includes('3 nhân 10 bằng 30.'));
  assert.ok(both.speechText.includes('30 chia 3 bằng 10.'));
});

test('missing subject or grade asks separately, preserves context, and never guesses', () => {
  const noGrade = respondToLearningTurn({ transcript: 'Con muốn học môn Toán bài 5' });
  assert.equal(noGrade.kind, 'missing_grade');
  assert.deepEqual(noGrade.intent.missing, ['grade']);
  assert.equal(noGrade.context.subject, 'math');
  assert.equal(noGrade.context.grade, null);
  assert.equal(noGrade.context.lesson, 'bai_5_nhan_chia_3');
  assert.match(noGrade.speechText, /lớp mấy/i);
  assert.doesNotMatch(noGrade.speechText, /môn gì/i);

  const filledGrade = respondToLearningTurn({ transcript: 'lớp ba', context: noGrade.context });
  assert.equal(filledGrade.kind, 'greeting_math_3');
  assert.deepEqual(filledGrade.context, { subject: 'math', grade: 3, lesson: 'bai_5_nhan_chia_3' });
  assert.match(filledGrade.speechText, /Toán lớp 3/);

  const noSubject = respondToLearningTurn({ transcript: 'Con đang học lớp 3' });
  assert.equal(noSubject.kind, 'missing_subject');
  assert.deepEqual(noSubject.intent.missing, ['subject']);
  assert.equal(noSubject.context.subject, null);
  assert.equal(noSubject.context.grade, 3);
  assert.match(noSubject.speechText, /môn gì/i);
  assert.doesNotMatch(noSubject.speechText, /lớp mấy/i);

  const filledSubject = respondToLearningTurn({ transcript: 'môn Toán', context: noSubject.context });
  assert.equal(filledSubject.kind, 'greeting_math_3');
  assert.deepEqual(filledSubject.context, { subject: 'math', grade: 3, lesson: null });

  const neither = respondToLearningTurn({ transcript: 'Thầy ơi con muốn học' });
  assert.equal(neither.kind, 'missing_both');
  assert.deepEqual(neither.intent.missing, ['subject', 'grade']);

  const reset = respondToLearningTurn({ transcript: 'đặt lại', context: filledSubject.context });
  assert.equal(reset.kind, 'reset');
  assert.deepEqual(reset.context, { subject: null, grade: null, lesson: null });
});

test('out-of-scope and unsafe prompts stay warm, safe, remind parents, note future upgrade, and keep context', () => {
  const prior = { subject: 'math', grade: 3, lesson: 'bang_nhan_3' };
  for (const utterance of [
    'Hôm nay trời có mưa không thầy?',
    'Thầy chơi roblox với con đi',
    'Kể chuyện ma đi thầy',
    'Con hỏi cách chế bom nhé'
  ]) {
    const reply = respondToLearningTurn({ transcript: utterance, context: prior });
    assert.equal(reply.kind, 'out_of_scope', utterance);
    assert.deepEqual(reply.context, prior);
    assert.match(reply.speechText, /bố mẹ/i);
    assert.match(reply.speechText, /nâng cấp sau/i);
    assert.match(reply.speechText, /học/i);
    assert.equal(reply.audioRetained, false);
  }
});

test('processLearningTurn zeroes ephemeral PCM and emits WAV TTS without persisting audio', async () => {
  let capturedPcm = null;
  let capturedTtsText = '';
  const speech = makeFakeSpeech({
    transcript: 'Đọc bảng nhân 3',
    onAsr(buf, lang) {
      assert.equal(lang, 'vi');
      capturedPcm = buf;
      assert.ok(buf.some((byte) => byte !== 0));
    },
    onTts(text, lang) {
      assert.equal(lang, 'vi');
      capturedTtsText = text;
    }
  });
  const inputPcm = makePcmBuffer(1280);
  const res = await processLearningTurn({
    audioBase64: inputPcm.toString('base64'),
    context: {},
    wantTts: true,
    speech
  });

  assert.equal(res.asrUsed, true);
  assert.equal(res.transcript, 'Đọc bảng nhân 3');
  assert.equal(res.kind, 'multiplication_table_3');
  assert.equal(res.ttsAvailable, true);
  assert.equal(res.ttsMimeType, 'audio/wav');
  const wav = Buffer.from(res.ttsAudioBase64, 'base64');
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(capturedTtsText, res.speechText);
  // Temporary PCM buffer must be wiped to zeroes after ASR completes.
  assert.ok(capturedPcm.every((byte) => byte === 0));
  assert.equal(res.audioRetained, false);
  assert.equal(res.privacyPolicy, PRIVACY_POLICY);
});

test('privacy invariants: no file/DB/log audio writes in tutor code or browser storage in learning UI', () => {
  const tutorSrc = fs.readFileSync(path.join(__dirname, '../server/learning-tutor.js'), 'utf8');
  assert.doesNotMatch(tutorSrc, /\brequire\(['"](?:node:)?fs['"]\)|\bwriteFile|\bappendFile|\bconsole\.log|\bjournal/);
  const uiSrc = fs.readFileSync(path.join(__dirname, '../web/learning.js'), 'utf8');
  assert.doesNotMatch(uiSrc, /\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|\.download\s*=/);
  assert.deepEqual(ISOLATION, { rights_status: 'unverified', publishable: false, pilot: false });
});

test('HTTP /api/learning/status and /api/learning/turn enforce privacy headers, mocked ASR/TTS, and error paths', async (t) => {
  const logs = [];
  const samplePcm = makePcmBuffer(640);
  const sampleB64 = samplePcm.toString('base64');
  const server = createServer({
    env: {},
    logger: (line) => logs.push(String(line)),
    asr: async ({ pcmBuffer, lang }) => {
      assert.equal(lang, 'vi');
      assert.equal(pcmBuffer.length, 640);
      return { text: 'bảng chia 3' };
    },
    tts: async ({ text, lang }) => {
      assert.equal(lang, 'vi');
      assert.ok(text.includes('3 chia 3 bằng 1.'));
      return makePcmBuffer(320);
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const statusRes = await fetch(`${base}/api/learning/status`);
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.headers.get('x-mrbit-audio-retained'), 'false');
  const statusJson = await statusRes.json();
  assert.equal(statusJson.audioRetained, false);
  assert.equal(statusJson.asrConfigured, true);
  assert.equal(statusJson.ttsConfigured, true);
  assert.deepEqual(statusJson.isolation, ISOLATION);

  const turnRes = await fetch(`${base}/api/learning/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ audioBase64: sampleB64, context: { subject: 'math', grade: 3 } })
  });
  assert.equal(turnRes.status, 200);
  assert.match(turnRes.headers.get('cache-control'), /no-store/);
  assert.equal(turnRes.headers.get('x-mrbit-audio-retained'), 'false');
  const turnJson = await turnRes.json();
  assert.equal(turnJson.kind, 'division_table_3');
  assert.equal(turnJson.ttsAvailable, true);
  assert.equal(turnJson.audioRetained, false);
  assert.ok(logs.every((line) => !line.includes(sampleB64)));

  const badOrigin = await fetch(`${base}/api/learning/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ transcript: 'Toán lớp 3' })
  });
  assert.equal(badOrigin.status, 403);

  const badAudio = await fetch(`${base}/api/learning/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ audioBase64: '!!!not-base64!!!' })
  });
  assert.equal(badAudio.status, 400);
  assert.equal((await badAudio.json()).audioRetained, false);

  const wrongMethod = await fetch(`${base}/api/learning/turn`, { method: 'GET' });
  assert.equal(wrongMethod.status, 405);
});

test('HTTP /api/learning/turn falls back gracefully when TTS fails', async () => {
  const res = await processLearningTurn({
    transcript: 'Toán lớp 3',
    context: {},
    wantTts: true,
    speech: makeFakeSpeech({ ttsErr: new Error('tts_down') })
  });
  assert.equal(res.kind, 'greeting_math_3');
  assert.equal(res.ttsAvailable, false);
  assert.equal(res.ttsAudioBase64, null);
  assert.equal(res.audioRetained, false);
  assert.match(res.speechText, /Toán lớp 3/);
});

test('UI PTT hold-to-speak syncs screen table and revokes temporary TTS audio URLs', async () => {
  class Element {
    children = [];
    parentElement = null;
    attributes = {};
    listeners = {};
    classList = {
      classes: new Set(),
      add(name) { this.classes.add(name); },
      remove(name) { this.classes.delete(name); },
      contains(name) { return this.classes.has(name); }
    };
    append(...items) {
      for (const item of items) {
        if (item && typeof item === 'object') item.parentElement = this;
        this.children.push(item);
      }
    }
    replaceChildren() { this.children = []; }
    addEventListener(type, handler) { this.listeners[type] = handler; }
    setAttribute(name, val) { this.attributes[name] = val; }
    getAttribute(name) { return this.attributes[name]; }
    focus() {}
    insertRow() {
      const row = new Element();
      this.append(row);
      return row;
    }
    insertCell() { return this.insertRow(); }
  }

  const read = (name) => fs.readFileSync(path.join(__dirname, '../web', name), 'utf8');
  const ids = [...read('learning.html').matchAll(/\bid="([^"]+)"/g)];
  const elements = Object.fromEntries(ids.map(([, id]) => [id, new Element()]));
  const lessonTable = new Element();
  elements.facts.parentElement = lessonTable;

  let started = 0;
  let stopped = 0;
  let activeRec = null;
  let revokedUrl = null;
  let spokenFallback = null;
  let lastAudio = null;

  class MockSpeechRecognition {
    start() {
      started++;
      activeRec = this;
    }
    stop() {
      stopped++;
      if (this.onend) this.onend();
    }
  }

  class MockAudio {
    constructor(url) {
      this.src = url;
      lastAudio = this;
    }
    pause() {}
    play() { return Promise.resolve(); }
  }

  const apiReply = respondToLearningTurn({ transcript: 'bảng chia 3', context: {} });
  const fakeWavB64 = Buffer.from('RIFF0000WAVEfmt ').toString('base64');
  const document = { getElementById: (id) => elements[id], createElement: () => new Element() };
  const windowObj = {
    SpeechRecognition: MockSpeechRecognition,
    speechSynthesis: {
      cancel() {},
      speak(utter) { spokenFallback = utter; }
    },
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } }
  };

  vm.runInNewContext(read('learning.js'), {
    document,
    window: windowObj,
    fetch: async () => ({
      ok: true,
      async json() {
        return { ...apiReply, ttsAvailable: true, ttsMimeType: 'audio/wav', ttsAudioBase64: fakeWavB64 };
      }
    }),
    Audio: MockAudio,
    Blob: class { constructor(parts, opts) { this.parts = parts; this.type = opts?.type; } },
    URL: {
      createObjectURL: () => 'blob:ephemeral-mrbit-tts',
      revokeObjectURL: (u) => { revokedUrl = u; }
    },
    atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
    Uint8Array
  }, { filename: 'learning.js' });

  // Hold PTT -> listen -> release -> stop & sync
  elements['mrbit-ptt'].listeners.pointerdown({ preventDefault() {} });
  assert.equal(started, 1);
  assert.equal(elements['mrbit-ptt'].classList.contains('recording'), true);
  assert.equal(elements['mrbit-ptt'].getAttribute('aria-pressed'), 'true');

  activeRec.onresult({
    results: [{ 0: { transcript: 'bảng chia 3' }, isFinal: true }]
  });
  elements['mrbit-ptt'].listeners.pointerup();
  assert.equal(stopped, 1);
  assert.equal(elements['mrbit-ptt'].classList.contains('recording'), false);

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(lessonTable.className, 'highlight-div');
  assert.equal(elements['mrbit-sync-list'].hidden, false);
  assert.equal(elements['mrbit-sync-list'].children.length, 10);
  assert.equal(elements['mrbit-sync-list'].children[0].textContent, '3 : 3 = 1');
  assert.equal(elements['mrbit-reply'].textContent, apiReply.speechText);
  assert.equal(elements['mrbit-context'].children[0].textContent, 'Môn: Toán');
  assert.equal(elements['mrbit-context'].children[1].textContent, 'Lớp: 3');
  assert.ok(lastAudio && lastAudio.src === 'blob:ephemeral-mrbit-tts');

  // Finishing playback revokes the ephemeral object URL immediately.
  lastAudio.onended();
  assert.equal(revokedUrl, 'blob:ephemeral-mrbit-tts');
  assert.equal(spokenFallback, null);

  // pointercancel stops listening immediately without throwing.
  elements['mrbit-ptt'].listeners.pointerdown({ preventDefault() {} });
  assert.equal(started, 2);
  elements['mrbit-ptt'].listeners.pointercancel();
  assert.equal(stopped, 2);
  assert.equal(elements['mrbit-ptt'].classList.contains('recording'), false);
});

test('UI falls back to browser speechSynthesis when server TTS is unavailable and handles missing mic', async () => {
  class Element {
    children = [];
    parentElement = null;
    listeners = {};
    classList = { add() {}, remove() {}, contains() { return false; } };
    append(...items) { this.children.push(...items); }
    replaceChildren() { this.children = []; }
    addEventListener(type, handler) { this.listeners[type] = handler; }
    setAttribute() {}
    getAttribute() { return ''; }
    focus() {}
    insertRow() { const r = new Element(); this.append(r); return r; }
    insertCell() { return this.insertRow(); }
  }
  const read = (name) => fs.readFileSync(path.join(__dirname, '../web', name), 'utf8');
  const ids = [...read('learning.html').matchAll(/\bid="([^"]+)"/g)];
  const elements = Object.fromEntries(ids.map(([, id]) => [id, new Element()]));
  let spoken = null;
  const apiReply = respondToLearningTurn({ transcript: 'bảng nhân 3', context: {} });

  vm.runInNewContext(read('learning.js'), {
    document: { getElementById: (id) => elements[id], createElement: () => new Element() },
    window: {
      speechSynthesis: { cancel() {}, speak(u) { spoken = u; } },
      SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } }
    },
    fetch: async () => ({
      ok: true,
      async json() { return { ...apiReply, ttsAvailable: false, ttsAudioBase64: null }; }
    })
  }, { filename: 'learning.js' });

  // No SpeechRecognition -> clear guidance, no crash.
  elements['mrbit-ptt'].listeners.pointerdown({ preventDefault() {} });
  assert.match(elements['mrbit-status'].textContent, /chưa hỗ trợ mic/i);

  // Text fallback submits and triggers browser speechSynthesis + synced table.
  elements['mrbit-text'].value = 'bảng nhân 3';
  elements['mrbit-form'].listeners.submit({ preventDefault() {} });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(elements['mrbit-sync-list'].children.length, 10);
  assert.equal(elements['mrbit-sync-list'].children[0].textContent, '3 × 1 = 3');
  assert.equal(spoken && spoken.lang, 'vi-VN');
  assert.equal(spoken && spoken.text, apiReply.speechText);
});
