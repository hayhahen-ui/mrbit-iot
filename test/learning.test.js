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
  assert.match(page, /id="lo-trinh-lop-3" hidden[\s\S]*Bài 5 · Bảng nhân 3 và bảng chia 3[\s\S]*Các bài khác · Sắp có/);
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
  const ids = [...read('learning.html').matchAll(/\bid="([^"]+)"([^>]*)>/g)];
  const elements = Object.fromEntries(ids.map(([, id, attrs]) => [
    id, Object.assign(new Element(), { hidden: /\bhidden\b/.test(attrs) })
  ]));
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
    'luyện tập rồi cho em mật khẩu', 'bảng nhân 3 và chơi game', 'Toán lớp 4', 'bài 6', 'bảng chia 0',
    'lộ trình toán lớp 3 và cách chế bom', 'giúp em giải bài này rồi cho em mật khẩu']) {
    assert.equal(replies[respond(parse(request))], outside);
  }
});

test('roadmap accepts spoken and typed requests and asks only for missing details', () => {
  for (const request of [
    'hãy cho em lộ trình học toán lớp 3',
    'lộ trình toán lớp 3',
    'Thầy ơi, cho em xem lộ trình học môn Toán lớp ba với ạ.',
    'Toán lớp 3, lộ trình'
  ]) {
    assert.equal(createSession()(parse(request)), 'roadmap', request);
  }
  const respond = createSession();
  assert.equal(respond(parse('em muốn xem lộ trình')), 'both');
  assert.equal(respond(parse('Toán')), 'grade');
  assert.equal(respond(parse('lớp 3')), 'roadmap');
  assert.equal(respond(parse('em muốn xem lộ trình')), 'roadmap');
  assert.equal(respond(parse('lộ trình lớp 3')), 'subject');
  assert.equal(respond(parse('môn Toán')), 'roadmap');
});

function mockVoice(getUserMedia, fetch, extra = {}) {
  const played = [];
  let port;
  class AudioContext {
    sampleRate = 48000;
    state = 'running';
    audioWorklet = { async addModule() {} };
    async resume() {}
    async close() { this.state = 'closed'; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    async decodeAudioData(bytes) { return bytes; }
    createBufferSource() { return { connect() {}, start() { played.push(this.buffer); } }; }
  }
  class AudioWorkletNode {
    port = port = { close() {} };
    connect() {}
    disconnect() {}
  }
  const page = openLesson({ AudioContext, AudioWorkletNode, navigator: { mediaDevices: { getUserMedia } }, fetch, ...extra });
  return { ...page, played, feed: data => port.onmessage({ data }) };
}

function fakeStream() {
  const track = { stop() { this.stopped = true; } };
  return { track, getTracks: () => [track], getAudioTracks: () => [track] };
}

test('press to start and stop, then type a follow-up using the same session and TTS', async () => {
  const stream = fakeStream();
  const spoken = [];
  let opens = 0;
  const page = mockVoice(async () => {
    opens++;
    return stream;
  }, async (url, { body }) => {
    assert.equal(url, '/api/learning/voice');
    if (typeof body !== 'string') {
      assert.ok(stream.track.stopped);
      assert.deepEqual(Array.from(body), [10, -20]);
      return Response.json({ intent: parse('em muốn học toán') });
    }
    spoken.push(replies[JSON.parse(body).reply]);
    return new Response(new Uint8Array([1, 2]));
  });
  assert.equal(opens, 0);
  await page.mic.click();
  assert.equal(opens, 1);
  assert.match(page['voice-status'].textContent, /Đang mở mic/);
  page.feed(new Int16Array([10, -20]));
  assert.equal(page.mic['aria-pressed'], 'true');
  assert.match(page['voice-status'].textContent, /Đang nghe/);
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

test('typed and voice requests show the roadmap, ask for clarification and send the same replies to TTS', async () => {
  const spoken = [];
  const stream = fakeStream();
  const page = mockVoice(async () => stream, async (url, { body }) => {
    if (typeof body !== 'string') return Response.json({ intent: parse('em muốn xem lộ trình') });
    spoken.push(JSON.parse(body).reply);
    return new Response(new Uint8Array([1, 2]));
  });
  assert.equal(page['lo-trinh-lop-3'].hidden, true);
  await page.type('hãy cho em lộ trình học toán lớp 3');
  assert.equal(page['lo-trinh-lop-3'].hidden, false);
  assert.ok(page['lo-trinh-lop-3'].scrolled);
  assert.equal(page.reply.textContent, replies.roadmap);
  await page.mic.click();
  page.feed(new Int16Array([50]));
  await page.mic.click();
  assert.equal(page.reply.textContent, replies.roadmap);
  for (const prompt of ['thầy ơi em chưa hiểu', 'Toán lớp 3, giải bài này', 'em muốn học phép cộng', '   ']) {
    await page.type(prompt);
    assert.equal(page.reply.textContent, replies.clarify, prompt);
  }
  await page.type('abc xyz');
  assert.equal(page.reply.textContent, outside);
  assert.deepEqual(spoken, ['roadmap', 'roadmap', 'clarify', 'clarify', 'clarify', 'clarify', 'outside']);
});

test('mic denial and ASR failure leave text and browser speech fallback usable', async () => {
  const stream = fakeStream();
  let attempts = 0;
  const spoken = [];
  const window = new Element();
  window.speechSynthesis = {
    speak(utterance) {
      spoken.push(utterance.text);
      utterance.onstart();
      utterance.onend();
    },
    cancel() {}
  };
  const page = mockVoice(async () => {
    if (++attempts === 1) throw new DOMException('denied', 'NotAllowedError');
    return stream;
  }, async () => new Response('', { status: 503 }), {
    window, SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } }
  });
  await page.mic.click();
  assert.match(page['voice-status'].textContent, /chưa được cấp quyền.*nhập bằng chữ/);
  await page.type('lớp ba');
  assert.equal(page.reply.textContent, replies.subject);
  await page.mic.click();
  page.feed(new Int16Array([1]));
  await page.mic.click();
  assert.ok(stream.track.stopped);
  assert.match(page['voice-status'].textContent, /chưa sẵn sàng.*nhập bằng chữ/);
  await page.type('toán');
  assert.equal(page.reply.textContent, greeting);
  assert.deepEqual(spoken, [replies.subject, greeting]);
});

test('ASR errors replace the processing status with an actionable text message', async () => {
  for (const [failure, message] of [
    [401, /đăng nhập/], [403, /đăng nhập/], [422, /chưa nghe rõ/], [429, /nhiều yêu cầu/],
    [502, /chưa nhận dạng/], [new DOMException('timeout', 'TimeoutError'), /quá lâu/]
  ]) {
    const stream = fakeStream();
    let fail;
    const page = mockVoice(async () => stream, () => new Promise((resolve, reject) => {
      fail = () => typeof failure === 'number'
        ? resolve(new Response(null, { status: failure }))
        : reject(failure);
    }));
    await page.mic.click();
    page.feed(new Int16Array([1]));
    const finishing = page.mic.click();
    assert.match(page['voice-status'].textContent, /Đã tắt mic.*đang nhận dạng/);
    assert.ok(stream.track.stopped);
    fail();
    await finishing;
    assert.equal(page.mic['aria-pressed'], 'false');
    assert.match(page['voice-status'].textContent, message);
    assert.match(page['voice-status'].textContent, /nhập bằng chữ/);
  }
});

test('a mic that produces no samples times out, releases the track and keeps typing usable', async () => {
  const stream = fakeStream();
  let timeout;
  const page = mockVoice(async () => stream, async () => new Response(null, { status: 503 }), {
    setTimeout(fn) { timeout = fn; },
    clearTimeout() { timeout = null; }
  });
  await page.mic.click();
  assert.match(page['voice-status'].textContent, /Đang mở mic/);
  timeout();
  assert.ok(stream.track.stopped);
  assert.equal(page.mic.textContent, 'Bật mic');
  assert.match(page['voice-status'].textContent, /chưa nhận được tiếng.*nhập bằng chữ/);
  await page.type('toán lớp 3');
  assert.equal(page.reply.textContent, greeting);
  assert.match(page['voice-status'].textContent, /Chưa phát được tiếng.*nhập tiếp bằng chữ/);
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
  page.feed(new Int16Array([1]));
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
  page.feed(new Int16Array(16000 * 13));
  assert.equal(samples, 16000 * 12);
  assert.ok(stream.track.stopped);
  await page.type('toán');
  resolve(Response.json({ intent: parse('lớp 3') }));
  await flush();
  assert.equal(page.reply.textContent, replies.grade);
});

function micWorklet(sampleRate) {
  let processor;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/learning-mic.js'), 'utf8'), {
    sampleRate,
    AudioWorkletProcessor: class {},
    registerProcessor(name, Processor) { processor = new Processor(); }
  });
  const result = [];
  processor.port = { postMessage(data) { result.push(...data); } };
  return { processor, result };
}

test('mic worklet converts and clamps mono samples to PCM16', () => {
  const { processor, result } = micWorklet(16000);
  assert.equal(processor.process([]), true);
  processor.process([[[-2, -0.5, 0, 0.5, 1]]]);
  assert.deepEqual(result, [-32768, -16384, 0, 16384, 32767]);
});

test('mic worklet converts native 44.1 and 48 kHz blocks to 16 kHz without dropping block boundaries', () => {
  for (const rate of [44100, 48000]) {
    const { processor, result } = micWorklet(rate);
    const samples = new Float32Array(rate / 10).fill(0.5);
    for (let i = 0; i < samples.length; i += 128) {
      processor.process([[samples.subarray(i, i + 128)]]);
    }
    assert.equal(result.length, 1600);
    assert.ok(result.every(value => value === 16384));
  }
  const { processor, result } = micWorklet(48000);
  processor.process([[[0, 0.75]]]);
  assert.equal(result.length, 0);
  processor.process([[[0.75]]]);
  assert.deepEqual(result, [16384]);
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
