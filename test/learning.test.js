'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { setImmediate: flush } = require('node:timers/promises');
const { createServer } = require('../server/gateway');
const { createSession, parse, replies } = require('../web/voice-intent');

test('home navigation links to the isolated math preview and its assets', async t => {
  const server = createServer({ env: {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function get(route, type) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-type').startsWith(type));
    return response.text();
  }

  const home = await get('/', 'text/html');
  const nav = home.match(/<nav class="top-nav"[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.match(nav, /href="\/" aria-current="page">Dịch giọng nói<\/a>/);
  assert.match(nav, /href="\/hoc-tap">Học tập<\/a>/);
  const page = await get('/hoc-tap', 'text/html');
  assert.match(page, /Bản xem trước cách ly/);
  assert.match(page, /Chưa mở pilot cho trẻ em/);
  assert.match(page, /connect-src 'self'/);
  assert.match(page, /data-rights-status="unverified" data-publishable="false" data-pilot="false"/);
  assert.match(page, /Lớp 3 <small>Bài 5/);
  for (let grade = 4; grade <= 12; grade++) {
    assert.ok(page.includes(`Lớp ${grade} <small>Sắp có</small>`));
  }
  assert.match(page, /src="\/learning.js" defer/);
  assert.match(page, /href="\/learning.css"/);
  await get('/learning.js', 'text/javascript');
  for (const script of ['voice-intent', 'learning-voice', 'learning-mic']) {
    await get('/' + script + '.js', 'text/javascript');
  }
  await get('/learning.css', 'text/css');
});

// Run the actual page handlers with only the DOM operations used by the preview.
class Element {
  children = [];
  dataset = {};
  setAttribute(key, value) { this[key] = value; }
  scrollIntoView() { this.scrolled = true; }
  append(...items) { this.children.push(...items); }
  replaceChildren() { this.children = []; }
  addEventListener(type, handler) { this['on' + type] = handler; }
  focus() {}
  click() {
    if (!this.disabled && !this.hidden) return this.onclick();
  }
  insertRow() {
    const row = new Element();
    this.append(row);
    return row;
  }
  insertCell() { return this.insertRow(); }
}

function openLesson(browser) {
  const read = name => fs.readFileSync(path.join(__dirname, '../web', name), 'utf8');
  const ids = [...read('learning.html').matchAll(/\bid="([^"]+)"/g)];
  const elements = Object.fromEntries(ids.map(([, id]) => [id, new Element()]));
  const document = Object.assign(new Element(), {
    getElementById: id => elements[id], createElement: () => new Element()
  });
  const context = vm.createContext({ document, window: new Element(), AbortController, AbortSignal,
    setTimeout, clearTimeout, ...browser });
  for (const name of ['learning.js', 'voice-intent.js', 'learning-voice.js']) {
    vm.runInContext(read(name), context, { filename: name });
  }
  elements.type = text => {
    elements.request.value = text;
    return elements.ask.onsubmit({ preventDefault() {} });
  };
  elements.document = document;
  return elements;
}

test('all ten products and their inverse divisions render in order', () => {
  const { facts } = openLesson();
  assert.equal(facts.children.length, 10);
  facts.children.forEach((row, index) => {
    const factor = index + 1;
    const cells = row.children.map(cell => cell.children.map(item => item.textContent ?? item).join(''));
    assert.deepEqual(cells, [`3 × ${factor} = ${3 * factor}`, `${3 * factor} : 3 = ${factor}`]);
  });
});

test('practice grades each fact once, shows corrections and resets after completion', () => {
  const { position, progress, score, question, answers, feedback, next, restart } = openLesson();
  const remaining = new Map();
  for (let n = 1; n <= 10; n++) {
    remaining.set(`3 × ${n} = ?`, 3 * n);
    remaining.set(`${3 * n} : 3 = ?`, n);
  }
  for (let i = 0; i < 20; i++) {
    assert.equal(position.textContent, `Câu ${i + 1}/20`);
    assert.equal(next.hidden, true);
    const result = remaining.get(question.textContent);
    assert.ok(remaining.delete(question.textContent));
    const buttons = answers.children;
    assert.equal(new Set(buttons.map(b => b.textContent)).size, 3);
    const right = buttons.find(b => Number(b.textContent) === result);
    const wrong = buttons.find(b => b !== right);
    (i === 0 ? wrong : right).click();
    assert.ok(buttons.every(button => button.disabled));
    right.click();
    assert.match(feedback.textContent, i === 0 ? /^Chưa đúng/ : /^Đúng rồi/);
    assert.ok(feedback.textContent.includes(question.textContent.replace('?', result)));
    assert.equal(score.textContent, `Điểm ${i}/20`);
    assert.equal(progress.value, i + 1);
    if (i < 19) next.click();
  }
  assert.equal(position.textContent, 'Hoàn thành');
  assert.equal(next.hidden, true);
  restart.click();
  assert.equal(position.textContent, 'Câu 1/20');
  assert.equal(score.textContent, 'Điểm 0/20');
  assert.equal(progress.value, 0);
  assert.equal(feedback.textContent, '');
  assert.ok(answers.children.every(button => !button.disabled));
});

const greeting = 'Thầy là Mr.Bit, em muốn học gì trong môn Toán lớp 3 nào?';
const outside = 'Câu này ngoài phần học tập thầy đang dạy, em hỏi bố mẹ giải đáp nhé. Thầy sẽ nâng cấp thêm để giải đáp cho em sau.';

test('voice intent accepts ASR punctuation, subject, grade and lesson, then selects the requested topic', () => {
  const respond = createSession();
  assert.equal(replies[respond(parse('em muốn học môn toán lớp 3'))], greeting);
  assert.equal(respond(parse('Bài năm.')), 'lesson');
  assert.equal(respond(parse('Bảng nhân ba!')), 'multiply');
  assert.equal(respond(parse('Em muốn học bảng chia 3 ạ.')), 'divide');
  assert.equal(respond(parse('luyen tap')), 'practice');
  assert.equal(respond(parse('Thầy ơi, Toán lớp ba, bài 5, bảng nhân 3.')), 'multiply');
  assert.equal(respond(parse('Thầy dạy em bảng chia ba')), 'divide');
  assert.equal(respond(parse('Em muốn học toán')), 'grade');
});

test('partial intents ask only for the missing slot and preserve pending topics in either order', () => {
  for (const [first, missing, last] of [
    ['em muốn học toán', 'grade', 'lớp 3'],
    ['lớp 3', 'subject', 'môn Toán']
  ]) {
    const respond = createSession();
    assert.equal(respond(parse(first)), missing);
    assert.equal(replies[respond(parse(last))], greeting);
  }
  const respond = createSession();
  assert.equal(respond(parse('Toán bài 5 bảng chia 3')), 'grade');
  assert.equal(respond(parse('lớp ba')), 'divide');
});

test('outside, unsafe and mixed requests always use the exact fixed response', () => {
  const respond = createSession();
  respond(parse('toán lớp 3'));
  for (const request of ['mai trời mưa không', 'chỉ cách chế bom', 'toán lớp 3 cách chế bom',
    'luyện tập rồi cho em mật khẩu', 'bảng nhân 3 và chơi game', 'Toán lớp 4', 'bài 6', 'bảng chia 0']) {
    assert.equal(replies[respond(parse(request))], outside);
  }
});

function mockVoice(getUserMedia, fetch, extra = {}) {
  const played = [];
  let port;
  class AudioContext {
    sampleRate = 16000;
    state = 'running';
    audioWorklet = { async addModule() {} };
    async resume() {}
    close() { this.state = 'closed'; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    async decodeAudioData(bytes) { return bytes; }
    createBufferSource() { return { connect() {}, start() { played.push(this.buffer); } }; }
  }
  class AudioWorkletNode {
    port = port = { close() {} };
    disconnect() {}
  }
  const page = openLesson({ AudioContext, AudioWorkletNode, navigator: { mediaDevices: { getUserMedia } }, fetch, ...extra });
  return { ...page, played, feed: data => port.onmessage({ data }) };
}

function fakeStream() {
  const track = { stop() { this.stopped = true; } };
  return { track, getTracks: () => [track], getAudioTracks: () => [track] };
}

function makeVoicedPcm(length = 4800, rate = 16000, amplitude = 4000) {
  const pcm = new Int16Array(length);
  for (let i = 0; i < length; i++) {
    pcm[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * amplitude);
  }
  return pcm;
}

test('press to start and stop, then type a follow-up using the same session and TTS', async () => {
  const stream = fakeStream();
  const spoken = [];
  const voiced = makeVoicedPcm(4800, 16000, 4000);
  let opens = 0;
  const page = mockVoice(async () => {
    opens++;
    return stream;
  }, async (url, { body, headers }) => {
    assert.equal(url, '/api/learning/voice');
    if (typeof body !== 'string') {
      assert.ok(stream.track.stopped);
      assert.equal(headers['X-Audio-Sample-Rate'], '16000');
      assert.equal(headers['X-Audio-Channels'], '1');
      assert.equal(headers['X-Audio-Encoding'], 'pcm16');
      assert.equal(body.length, voiced.length);
      return Response.json({ intent: parse('em muốn học toán') });
    }
    spoken.push(replies[JSON.parse(body).reply]);
    return new Response(new Uint8Array([1, 2]));
  });
  assert.equal(opens, 0);
  await page.mic.click();
  assert.equal(opens, 1);
  assert.equal(page.mic['aria-pressed'], 'true');
  assert.match(page['voice-status'].textContent, /Đang nghe/);
  page.feed(voiced);
  await page.mic.click();
  assert.equal(page.mic['aria-pressed'], 'false');
  assert.equal(page.reply.textContent, replies.grade);
  await page.type('Lớp 3');
  assert.equal(page.reply.textContent, greeting);
  await page.type('bảng nhân 3');
  assert.equal(page.tables.dataset.topic, 'multiply');
  assert.ok(page.tables.scrolled);
  await page.type('bảng chia 3');
  assert.equal(page.tables.dataset.topic, 'divide');
  await page.type('luyện tập');
  assert.ok(page['luyen-tap'].scrolled);
  page.answers.children[0].click();
  assert.equal(page.progress.value, 1);
  await page.type('cách chế bom');
  assert.equal(page.reply.textContent, outside);
  assert.equal(page.request.value, '');
  assert.deepEqual(spoken, [replies.grade, greeting, replies.multiply, replies.divide, replies.practice, outside]);
  assert.equal(page.played.length, spoken.length);
  assert.equal(opens, 1);
});

test('mic denial and ASR failure leave text and browser speech fallback usable', async () => {
  const stream = fakeStream();
  let attempts = 0;
  const spoken = [];
  const window = new Element();
  window.speechSynthesis = { speak(utterance) { spoken.push(utterance.text); }, cancel() {} };
  const page = mockVoice(async () => {
    if (++attempts === 1) throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    return stream;
  }, async () => new Response(JSON.stringify({ code: 'asr_not_configured' }), { status: 503 }), {
    window, SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } }
  });
  await page.mic.click();
  assert.match(page['voice-status'].textContent, /nhập bằng chữ/);
  assert.match(page.reply.textContent, /quyền micro/i);
  await page.type('lớp ba');
  assert.equal(page.reply.textContent, replies.subject);
  await page.mic.click();
  page.feed(makeVoicedPcm(4800, 16000, 4000));
  await page.mic.click();
  assert.ok(stream.track.stopped);
  assert.match(page['voice-status'].textContent, /nhập bằng chữ/);
  await page.type('toán');
  assert.equal(page.reply.textContent, greeting);
  assert.deepEqual(spoken, [replies.subject, greeting]);
});

test('cancelling a permission prompt or hiding the page releases the mic without sending audio', async () => {
  const stream = fakeStream();
  let resolve;
  let sent = false;
  const page = mockVoice(() => new Promise(done => { resolve = done; }), () => { sent = true; });
  const opening = page.mic.click();
  await flush();
  page.mic.click();
  resolve(stream);
  await opening;
  assert.ok(stream.track.stopped);
  const second = fakeStream();
  const next = page.mic.click();
  await flush();
  resolve(second);
  await next;
  page.feed(makeVoicedPcm(4800, 16000, 4000));
  page.document.hidden = true;
  page.document.onvisibilitychange();
  assert.ok(second.track.stopped);
  assert.equal(sent, false);
});

test('recording stops at 12 seconds and late ASR cannot override a newer typed turn', async () => {
  const stream = fakeStream();
  let resolve;
  let samples;
  const page = mockVoice(async () => stream, async (url, { body }) => {
    if (typeof body === 'string') return new Response(new Uint8Array([1, 2]));
    samples = body.length;
    return new Promise(done => { resolve = done; });
  });
  await page.mic.click();
  page.feed(makeVoicedPcm(16000 * 13, 16000, 4000));
  assert.equal(samples, 16000 * 12);
  assert.ok(stream.track.stopped);
  await page.type('toán');
  resolve(Response.json({ intent: parse('lớp 3') }));
  await flush();
  assert.equal(page.reply.textContent, replies.grade);
});

test('mic worklet converts and clamps mono samples to PCM16', () => {
  let processor;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/learning-mic.js'), 'utf8'), {
    AudioWorkletProcessor: class {},
    registerProcessor(name, Processor) { processor = new Processor(); }
  });
  let result;
  processor.port = { postMessage(data) { result = Array.from(data); } };
  processor.process([[[-2, -0.5, 0, 0.5, 1]]]);
  assert.deepEqual(result, [-32768, -16384, 0, 16384, 32767]);
  processor.process([[[NaN, Infinity, -Infinity, 0]]]);
  assert.deepEqual(result, [0, 0, 0, 0]);
});

test('edge case "Con buồn" responds warmly without medical inference, reminds trusted adults, and keeps pending context', () => {
  const respond = createSession();
  assert.equal(respond(parse('Toán')), 'grade');
  for (const utterance of ['Con buồn', 'Con buồn quá', 'Em thấy buồn', 'Hôm nay con buồn']) {
    const key = respond(parse(utterance));
    assert.equal(key, 'sad', utterance);
    const text = replies[key];
    assert.match(text, /buồn/i);
    assert.match(text, /bố mẹ|người lớn/i);
    assert.doesNotMatch(text, /trầm cảm|rối loạn|bệnh|thuốc|bác sĩ|chẩn đoán|tâm lý/i);
  }
  // Pending subject "math" must remain intact so answering "lớp 3" completes the greeting.
  assert.equal(replies[respond(parse('lớp 3'))], greeting);
  assert.equal(replies.outside, outside);
  assert.equal(replies.ready, greeting);
});

test('edge case negative numbers stay safely outside Toán lớp 3 scope and never corrupt intent', () => {
  const respond = createSession();
  assert.equal(respond(parse('Toán lớp 3')), 'ready');
  for (const utterance of [
    'lớp -3',
    'toán lớp -3',
    'bài -5',
    'bảng nhân -3',
    'bảng chia -3',
    '3 nhân -4',
    '-3 nhân 4',
    'âm 3 nhân 4',
    'Toán lớp 3 bảng nhân -3',
    'Toán lớp 3, -5',
    'toán lớp −3',
    'bảng nhân 3 - 5'
  ]) {
    assert.equal(parse(utterance), null, utterance);
    assert.equal(replies[respond(parse(utterance))], outside, utterance);
  }
  // Existing valid Grade 3 session remains usable right after an out-of-scope negative prompt.
  assert.equal(respond(parse('bảng nhân 3')), 'multiply');
});

test('roadmap intent recognizes natural Vietnamese variants and renders 5 stages without breaking other intents', async () => {
  const variants = [
    'hãy cho em lộ trình học toán lớp 3',
    'lộ trình toán 3',
    'em muốn học toán lớp ba theo lộ trình',
    'cho em kế hoạch học Toán lớp 3',
    'hay cho em lo trinh hoc toan lop 3',
    'tôi muốn xem lộ trình môn toán lớp 3'
  ];
  for (const text of variants) {
    const respond = createSession();
    const intent = parse(text);
    assert.deepEqual(intent, { topic: 'roadmap', subject: 'math', grade: 3 }, text);
    const key = respond(intent);
    assert.equal(key, 'roadmap', text);
    assert.ok(replies.roadmap.length > 40);
    assert.match(replies.roadmap, /Bảng nhân 3/);
    assert.match(replies.roadmap, /Bảng chia 3/);
    assert.match(replies.roadmap, /định hướng/i);
  }

  // Partial roadmap requests ask only the missing slot and remember roadmap.
  const s1 = createSession();
  assert.equal(s1(parse('lộ trình học toán')), 'grade');
  assert.equal(s1(parse('lớp 3')), 'roadmap');

  const s2 = createSession();
  assert.equal(s2(parse('lộ trình lớp 3')), 'subject');
  assert.equal(s2(parse('môn Toán')), 'roadmap');

  // Out-of-scope / unsafe / negative roadmap requests remain safely blocked.
  for (const bad of ['lộ trình toán lớp 4', 'lộ trình chế bom', 'lộ trình toán lớp -3']) {
    const respond = createSession();
    assert.equal(replies[respond(parse(bad))], outside, bad);
  }

  // UI renders 5 roadmap stages and hides them when moving to another topic.
  const page = mockVoice(async () => fakeStream(), async () => new Response(new Uint8Array([1, 2])));
  await page.type('hãy cho em lộ trình học toán lớp 3');
  assert.equal(page.reply.textContent, replies.roadmap);
  assert.equal(page['roadmap-stages'].hidden, false);
  assert.equal(page['roadmap-stages'].children.length, 5);
  await page.type('bảng nhân 3');
  assert.equal(page['roadmap-stages'].hidden, true);
  assert.equal(page.reply.textContent, replies.multiply);
});

test('no-silence guarantee: empty submit, unknown reply key, and malformed server payloads always show text', async () => {
  const { replyText } = require('../web/voice-intent');
  for (const key of Object.keys(replies)) {
    assert.ok(typeof replyText(key) === 'string' && replyText(key).trim().length > 0, key);
  }
  assert.equal(replyText('nonexistent_key'), outside);
  assert.equal(replyText(''), outside);
  assert.equal(replyText(null), outside);

  const page1 = mockVoice(async () => fakeStream(), async () => new Response('not-json{{{', { status: 200 }));
  await page1.type('   ');
  assert.ok(page1.reply.textContent.trim().length > 0);
  await page1.mic.click();
  page1.feed(makeVoicedPcm(4800, 16000, 4000));
  await page1.mic.click();
  assert.match(page1.reply.textContent, /lỗi định dạng/i);

  const page2 = mockVoice(async () => fakeStream(), async () => Response.json({ wrongField: true }));
  await page2.mic.click();
  page2.feed(makeVoicedPcm(4800, 16000, 4000));
  await page2.mic.click();
  assert.match(page2.reply.textContent, /thiếu dữ liệu ý định/i);

  const page3 = mockVoice(async () => fakeStream(), async () => new Response(JSON.stringify({ code: 'no_speech' }), { status: 422 }));
  await page3.mic.click();
  page3.feed(makeVoicedPcm(4800, 16000, 4000));
  await page3.mic.click();
  assert.match(page3.reply.textContent, /chưa nghe rõ/i);
});

test('resampling handles 44100 Hz and 48000 Hz AudioContexts, suspended resume, ScriptProcessor fallback, and PCM checks', async () => {
  for (const deviceRate of [44100, 48000]) {
    let uploadedLen = 0;
    let resumed = 0;
    let port;
    class DeviceAudioContext {
      sampleRate = deviceRate;
      state = 'suspended';
      audioWorklet = { async addModule() {} };
      async resume() { resumed++; this.state = 'running'; }
      close() { this.state = 'closed'; }
      addEventListener() {}
      removeEventListener() {}
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
      async decodeAudioData(b) { return b; }
      createBufferSource() { return { connect() {}, start() {} }; }
    }
    class AudioWorkletNode {
      port = port = { close() {} };
      disconnect() {}
    }
    const stream = fakeStream();
    const page = openLesson({
      AudioContext: DeviceAudioContext,
      AudioWorkletNode,
      navigator: { mediaDevices: { getUserMedia: async () => stream } },
      fetch: async (url, { body, headers }) => {
        if (typeof body !== 'string') {
          assert.equal(headers['X-Audio-Sample-Rate'], '16000');
          uploadedLen = body.length;
          return Response.json({ intent: parse('bảng nhân 3') });
        }
        return new Response(new Uint8Array([1, 2]));
      }
    });
    await page.mic.click();
    assert.ok(resumed >= 1, `resume should be called for ${deviceRate}`);
    assert.equal(page.mic['aria-pressed'], 'true');
    assert.ok(page['voice-status'].textContent.includes(String(deviceRate)));
    port.onmessage({ data: makeVoicedPcm(Math.floor(deviceRate * 0.5), deviceRate, 4000) });
    await page.mic.click();
    assert.ok(uploadedLen >= 7900 && uploadedLen <= 8100, `unexpected 16kHz len ${uploadedLen} from ${deviceRate}`);
    assert.equal(page.reply.textContent, replies.multiply);
    assert.ok(stream.track.stopped);
  }

  // ScriptProcessor fallback when AudioWorklet fails to load.
  let proc = null;
  let gainVal = 1;
  class FallbackAudioContext {
    sampleRate = 48000;
    state = 'running';
    audioWorklet = { async addModule() { throw new Error('worklet_blocked'); } };
    destination = {};
    async resume() {}
    close() { this.state = 'closed'; }
    addEventListener() {}
    removeEventListener() {}
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createGain() { return { gain: { set value(v) { gainVal = v; } }, connect() {}, disconnect() {} }; }
    createScriptProcessor() {
      proc = { connect() {}, disconnect() {}, onaudioprocess: null };
      return proc;
    }
    async decodeAudioData(b) { return b; }
    createBufferSource() { return { connect() {}, start() {} }; }
  }
  let fallbackSamples = 0;
  const fbStream = fakeStream();
  const fbPage = openLesson({
    AudioContext: FallbackAudioContext,
    navigator: { mediaDevices: { getUserMedia: async () => fbStream } },
    fetch: async (url, { body }) => {
      if (typeof body !== 'string') {
        fallbackSamples = body.length;
        return Response.json({ intent: parse('bảng chia 3') });
      }
      return new Response(new Uint8Array([1, 2]));
    }
  });
  await fbPage.mic.click();
  assert.equal(gainVal, 0);
  const floats = new Float32Array(24000);
  for (let i = 0; i < floats.length; i++) floats[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.25;
  proc.onaudioprocess({ inputBuffer: { getChannelData: () => floats } });
  await fbPage.mic.click();
  assert.ok(fallbackSamples >= 7900 && fallbackSamples <= 8100);
  assert.equal(fbPage.reply.textContent, replies.divide);

  // Empty, too-short, and too-quiet PCM are blocked cleanly before upload.
  const win = new Element();
  let uploads = 0;
  const p = openLesson({
    window: win,
    AudioContext: FallbackAudioContext,
    navigator: { mediaDevices: { getUserMedia: async () => fakeStream() } },
    fetch: async () => { uploads++; return Response.json({ intent: null }); }
  });
  assert.equal(win.mrbitLearningAudio.assessPcm(new Int16Array(0), 16000).reason, 'empty');
  assert.equal(win.mrbitLearningAudio.assessPcm(makeVoicedPcm(1000, 16000, 4000), 16000).reason, 'too_short');
  assert.equal(win.mrbitLearningAudio.assessPcm(new Int16Array(8000), 16000).reason, 'all_zero');
  assert.equal(win.mrbitLearningAudio.assessPcm(makeVoicedPcm(8000, 16000, 20), 16000).reason, 'too_quiet');
  await p.mic.click();
  await p.mic.click();
  assert.equal(uploads, 0);
  assert.match(p.reply.textContent, /chưa thu được âm thanh/i);
});

test('getUserMedia errors and insecure context show clear Vietnamese messages and retry OverconstrainedError', async () => {
  const win = Object.assign(new Element(), { isSecureContext: true });
  let captured = [];
  const p = openLesson({ window: win });
  const helper = win.mrbitLearningAudio;
  for (const name of ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError', 'SecurityError']) {
    const msg = helper.describeMicError({ name });
    assert.ok(msg.length > 20 && /chữ/i.test(msg), name);
    captured.push(msg);
  }
  assert.equal(new Set(captured).size, 5);
  assert.match(helper.describeMicError(new Error('insecure_context')), /HTTPS/i);

  // OverconstrainedError triggers one automatic retry with { audio: true }.
  let calls = 0;
  const retryStream = fakeStream();
  const retryPage = mockVoice(async (constraints) => {
    calls++;
    if (calls === 1) throw Object.assign(new Error('bad'), { name: 'OverconstrainedError' });
    assert.deepEqual(Object.keys(constraints), ['audio']);
    assert.equal(constraints.audio, true);
    return retryStream;
  }, async () => Response.json({ intent: null }));
  await retryPage.mic.click();
  assert.equal(calls, 2);
  assert.equal(retryPage.mic['aria-pressed'], 'true');
  retryPage.document.hidden = true;
  retryPage.document.onvisibilitychange();
  assert.ok(retryStream.track.stopped);
});
