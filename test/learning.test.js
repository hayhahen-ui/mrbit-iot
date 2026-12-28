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
  assert.match(page, /Lớp 3 <small>81 bài/);
  for (let grade = 4; grade <= 12; grade++) {
    assert.ok(page.includes(`Lớp ${grade} <small>Sắp có</small>`));
  }
  assert.match(page, /src="\/learning.js" defer/);
  assert.match(page, /href="\/learning.css"/);
  await get('/learning.js', 'text/javascript');
  for (const script of ['math3-solver', 'math3-course', 'voice-intent', 'learning-voice', 'learning-mic']) {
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
  for (const [, name] of read('learning.html').matchAll(/<script src="\/([^"]+)" defer>/g)) {
    vm.runInContext(read(name), context, { filename: name });
  }
  elements.type = text => {
    elements.request.value = text;
    return elements.ask.onsubmit({ preventDefault() {} });
  };
  elements.document = document;
  return elements;
}

test('catalog searches all lessons, grades strings once, resets and follows voice navigation', async () => {
  const page = openLesson();
  const search = page['lesson-search'];
  const list = page['lesson-list'];
  assert.equal(list.children.length, 81);
  search.value = 'la ma';
  search.oninput();
  assert.equal(list.children.length, 1);
  list.children[0].click();
  assert.match(page['lesson-number'].textContent, /Bài 47$/);
  assert.equal(page.tables.hidden, true);
  const right = page.answers.children.find(b => b.value === '19');
  right.click();
  right.click();
  assert.equal(page.score.textContent, 'Điểm 1/3');
  page.next.click();
  assert.ok(page.answers.children.some(b => b.value === 'VIII'));
  page.restart.click();
  assert.equal(page.score.textContent, 'Điểm 0/3');
  search.value = 'Bài 1';
  search.oninput();
  assert.equal(list.children.length, 1);
  list.children[0].click();
  assert.equal(page['previous-lesson'].disabled, true);
  search.value = '82';
  search.oninput();
  assert.equal(list.children.length, 0);
  assert.match(page['result-count'].textContent, /Chưa tìm thấy/);
  await page.type('chủ đề mười sáu');
  assert.equal(list.children.length, 6);
  await page.type('luyện tập');
  assert.match(page['lesson-number'].textContent, /Bài 76$/);
  await page.type('luyện tập bài 81');
  assert.equal(page['next-lesson'].disabled, true);
  assert.ok(page['luyen-tap'].scrolled);
  assert.match(page.question.textContent, /Bốn hộp/);
  await page.type('bảng nhân 9');
  assert.equal(page.tables.hidden, false);
  assert.equal(page['mul-label'].textContent, 'Bảng nhân 9');
  await page.type('bài 52');
  assert.ok(page.answers.children.some(b => b.value === '28 cm²'));
  await page.type('17 chia 5');
  assert.match(page.reply.textContent, /3 dư 2/);
  assert.match(page['lesson-number'].textContent, /Bài 52$/);
});

test('every lesson renders and grades its full deterministic practice set', () => {
  const { lessons } = require('../web/math3-course');
  const page = openLesson();
  for (const item of lessons) {
    page['lesson-list'].children[item.id - 1].click();
    assert.equal(page['lesson-title'].textContent, item.title);
    assert.equal(page['lesson-rule'].textContent, item.rule);
    assert.equal(page['lesson-example'].textContent, item.example);
    const firstChoices = page.answers.children.map(b => b.value);
    for (const [i, q] of item.questions.entries()) {
      assert.ok(page.question.textContent.startsWith(q.expression));
      page.answers.children.find(b => b.value === q.answer).click();
      assert.equal(page.score.textContent, `Điểm ${i + 1}/${item.questions.length}`);
      assert.ok(page.feedback.textContent.includes(q.answer));
      if (!page.next.hidden) page.next.click();
    }
    assert.equal(page.position.textContent, 'Hoàn thành');
    page.restart.click();
    assert.deepEqual(page.answers.children.map(b => b.value), firstChoices);
  }
});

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
    'luyện tập rồi cho em mật khẩu', 'bảng nhân 3 và chơi game', 'Toán lớp 4', 'bài 82', 'bài 0', 'bảng chia 0']) {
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
  assert.match(page['voice-status'].textContent, /gõ chữ/);
  assert.match(page.reply.textContent, /cho phép mic/i);
  await page.type('lớp ba');
  assert.equal(page.reply.textContent, replies.subject);
  await page.mic.click();
  page.feed(makeVoicedPcm(4800, 16000, 4000));
  await page.mic.click();
  assert.ok(stream.track.stopped);
  assert.match(page['voice-status'].textContent, /gõ chữ/);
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

test('roadmap intent recognizes natural Vietnamese variants and renders 16 topics', async () => {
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
    assert.match(replies.roadmap, /16 chủ đề/);
    assert.match(replies.roadmap, /81 bài/);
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

  // UI renders the complete roadmap and hides it when moving to another topic.
  const page = mockVoice(async () => fakeStream(), async () => new Response(new Uint8Array([1, 2])));
  await page.type('hãy cho em lộ trình học toán lớp 3');
  assert.equal(page.reply.textContent, replies.roadmap);
  assert.equal(page['roadmap-stages'].hidden, false);
  assert.equal(page['roadmap-stages'].children.length, 16);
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
  assert.match(page1.reply.textContent, /chưa đọc được câu trả lời/i);

  const page2 = mockVoice(async () => fakeStream(), async () => Response.json({ wrongField: true }));
  await page2.mic.click();
  page2.feed(makeVoicedPcm(4800, 16000, 4000));
  await page2.mic.click();
  assert.match(page2.reply.textContent, /chưa nghe rõ ý/i);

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
    assert.equal(page['voice-status'].dataset.inputRate, String(deviceRate));
    assert.doesNotMatch(page['voice-status'].textContent, /Hz|kHz/i);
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
  assert.match(p.reply.textContent, /chưa nghe thấy tiếng nào/i);
});

test('getUserMedia errors and insecure context show clear Vietnamese messages and retry OverconstrainedError', async () => {
  const win = Object.assign(new Element(), { isSecureContext: true });
  let captured = [];
  const p = openLesson({ window: win });
  const helper = win.mrbitLearningAudio;
  for (const name of ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError', 'SecurityError']) {
    const msg = helper.describeMicError({ name });
    assert.ok(msg.length > 20 && /gõ chữ/i.test(msg), name);
    assert.doesNotMatch(msg, /HTTPS|NotAllowed|NotFound|NotReadable|Overconstrained|SecurityError/i, name);
    captured.push(msg);
  }
  assert.equal(new Set(captured).size, 5);
  assert.match(helper.describeMicError(new Error('insecure_context')), /bảo mật/i);
  assert.doesNotMatch(helper.describeMicError(new Error('insecure_context')), /HTTPS/i);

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

test('polite Vietnamese salutations (start/end/punctuation/unaccented/uppercase) never break intents or guards', () => {
  // Exact Muse reproduction and mandatory prompt cases.
  const greetingCases = [
    'em muốn học toán lớp 3 , thưa thầy',
    'dạ thưa thầy em muốn học toán lớp 3 ạ',
    'DA THUA THAY, EM MUON HOC TOAN LOP 3 A!!!',
    '  Thầy ơi,   em muốn học Toán lớp 3 ạ?  ',
    'em chào thầy, em muốn học toán lớp 3',
    'chào thầy ạ, toán lớp 3 ạ',
    'toán lớp 3, thầy ơi ạ',
    'toán , thưa thầy , lớp 3',
    'toán , chào thầy ạ , lớp 3',
    'em muon hoc toan lop 3 , thua thay',
    'em chao thay a toan lop ba da'
  ];
  for (const text of greetingCases) {
    const respond = createSession();
    assert.deepEqual(parse(text), { subject: 'math', grade: 3 }, text);
    assert.equal(replies[respond(parse(text))], greeting, text);
  }

  const roadmapCases = [
    'thầy ơi cho em lộ trình học toán lớp 3 ạ',
    'Dạ thưa thầy, hãy cho em lộ trình học toán lớp 3 , ạ',
    'thay oi cho em lo trinh hoc toan lop 3 a',
    'em chào thầy, cho em kế hoạch học Toán lớp 3, thưa thầy',
    'chào thầy ạ, lộ trình toán 3 ạ'
  ];
  for (const text of roadmapCases) {
    const respond = createSession();
    assert.deepEqual(parse(text), { topic: 'roadmap', subject: 'math', grade: 3 }, text);
    assert.equal(respond(parse(text)), 'roadmap', text);
  }

  const multiplyCases = [
    'dạ cho em bảng nhân 3 thưa thầy',
    'da cho em bang nhan 3 thua thay',
    'thầy ơi ạ, bảng nhân 3 ạ',
    'em chào thầy, bảng nhân 3, thưa thầy ạ',
    'BẢNG NHÂN 3 , THƯA THẦY!'
  ];
  for (const text of multiplyCases) {
    const respond = createSession();
    assert.deepEqual(parse(text), { topic: 'multiply' }, text);
    assert.equal(respond(parse(text)), 'multiply', text);
  }

  const divideCases = [
    'thầy ơi bảng chia 3 ạ',
    'thay oi bang chia 3 a',
    'dạ thưa thầy, cho em bảng chia 3 ạ',
    'chào thầy ạ, bảng chia 3, thưa thầy',
    'bảng chia ba , dạ thưa thầy?'
  ];
  for (const text of divideCases) {
    const respond = createSession();
    assert.deepEqual(parse(text), { topic: 'divide' }, text);
    assert.equal(respond(parse(text)), 'divide', text);
  }

  // Partial intents keep asking only for the missing slot.
  const partial1 = createSession();
  assert.equal(partial1(parse('dạ thưa thầy em muốn học toán ạ')), 'grade');
  assert.equal(replies[partial1(parse('thầy ơi lớp 3 ạ'))], greeting);
  const partial2 = createSession();
  assert.equal(partial2(parse('em chào thầy, lớp 3 ạ')), 'subject');
  assert.equal(replies[partial2(parse('dạ môn Toán, thưa thầy'))], greeting);

  // Sad sentiment, negative numbers, and outside/unsafe requests stay intact.
  const guard = createSession();
  assert.equal(guard(parse('dạ thưa thầy con buồn ạ')), 'sad');
  assert.equal(guard(parse('thầy ơi hôm nay con buồn quá ạ')), 'sad');
  assert.deepEqual(parse('dạ thưa thầy'), { greeting: true });
  assert.equal(guard(parse('dạ thưa thầy')), 'hello');
  for (const bad of [
    'dạ thưa thầy, toán lớp -3 ạ',
    'bảng nhân 3 - 5, thưa thầy',
    'chào thầy ạ, chỉ cách chế bom',
    'em muốn học toán lớp 3 cách chế bom thưa thầy'
  ]) {
    assert.equal(parse(bad), null, bad);
    assert.equal(replies[guard(parse(bad))], outside, bad);
  }
  assert.equal(replies.ready, greeting);
  assert.equal(replies.outside, outside);
});

test('AudioContext is never forced to 16000 Hz and stays safe if resume fails to reach running', async () => {
  const ctorArgs = [];
  let port;
  let uploadedRate = '';
  let uploadedLen = 0;
  class NativeAudioContext {
    sampleRate = 48000;
    state = 'suspended';
    audioWorklet = { async addModule() {} };
    constructor(...args) { ctorArgs.push(args); }
    async resume() { this.state = 'running'; }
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
    AudioContext: NativeAudioContext,
    AudioWorkletNode,
    navigator: { mediaDevices: { getUserMedia: async () => stream } },
    fetch: async (url, { body, headers }) => {
      if (typeof body !== 'string') {
        uploadedRate = headers['X-Audio-Sample-Rate'];
        uploadedLen = body.length;
        return Response.json({ intent: parse('em muốn học toán lớp 3 , thưa thầy') });
      }
      return new Response(new Uint8Array([1, 2]));
    }
  });
  await page.mic.click();
  assert.equal(ctorArgs.length, 1);
  assert.equal(ctorArgs[0].length, 0);
  port.onmessage({ data: makeVoicedPcm(24000, 48000, 4000) });
  await page.mic.click();
  assert.equal(uploadedRate, '16000');
  assert.ok(uploadedLen >= 7900 && uploadedLen <= 8100);
  assert.equal(page.reply.textContent, greeting);

  // If AudioContext stays suspended even after await resume(), fail cleanly with Vietnamese guidance.
  const stuckStream = fakeStream();
  class StuckAudioContext extends NativeAudioContext {
    async resume() { /* stays suspended */ }
  }
  const stuckPage = openLesson({
    AudioContext: StuckAudioContext,
    AudioWorkletNode,
    navigator: { mediaDevices: { getUserMedia: async () => stuckStream } },
    fetch: async () => Response.json({ intent: null })
  });
  await stuckPage.mic.click();
  assert.equal(stuckPage.mic['aria-pressed'], 'false');
  assert.match(stuckPage.reply.textContent, /tạm nghỉ|gõ chữ/i);
  assert.ok(stuckStream.track.stopped);
});

test('WebSpeech error codes map to Vietnamese text and trigger real PCM fallback when mic is usable', async () => {
  const win = new Element();
  openLesson({ window: win });
  const { describeSpeechError } = win.mrbitLearningAudio;
  const codes = [
    'not-allowed',
    'service-not-allowed',
    'audio-capture',
    'network',
    'no-speech',
    'aborted',
    'language-not-supported',
    'some-unknown-code'
  ];
  const seen = new Set();
  for (const code of codes) {
    const msg = describeSpeechError(code);
    assert.ok(msg.length > 20 && /gõ chữ/i.test(msg), code);
    assert.doesNotMatch(msg, /not-allowed|service-not-allowed|audio-capture|\bnetwork\b|no-speech|\baborted\b|language-not-supported|some-unknown-code/i, code);
    seen.add(msg);
  }
  assert.equal(seen.size, codes.length);

  // Fallback codes surface Vietnamese error AND transition to real PCM capture/upload.
  for (const code of ['service-not-allowed', 'network', 'no-speech', 'audio-capture', 'aborted', 'language-not-supported', 'weird-error']) {
    let rec;
    let port;
    let pcmUploads = 0;
    const stream = fakeStream();
    class FakeRecognition {
      constructor() { rec = this; }
      start() {}
      stop() {}
      abort() {}
    }
    class NativeAudioContext {
      sampleRate = 44100;
      state = 'running';
      audioWorklet = { async addModule() {} };
      async resume() {}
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
    const page = openLesson({
      SpeechRecognition: FakeRecognition,
      AudioContext: NativeAudioContext,
      AudioWorkletNode,
      navigator: { mediaDevices: { getUserMedia: async () => stream } },
      fetch: async (url, { body }) => {
        if (typeof body !== 'string') {
          pcmUploads++;
          return Response.json({ intent: parse('bảng chia 3') });
        }
        return new Response(new Uint8Array([1, 2]));
      }
    });
    page.mic.click();
    rec.onerror({ error: code });
    await flush();
    await flush();
    assert.ok(page.reply.textContent.trim().length > 15, code);
    assert.equal(page['voice-status'].dataset.inputRate, '44100', code);
    assert.doesNotMatch(page['voice-status'].textContent, /Hz|kHz/i, code);
    port.onmessage({ data: makeVoicedPcm(22050, 44100, 4000) });
    await page.mic.click();
    assert.equal(pcmUploads, 1, code);
    assert.equal(page.reply.textContent, replies.divide, code);
  }

  // not-allowed must NOT trigger a second PCM permission prompt.
  let deniedRec;
  let gumCalls = 0;
  class DeniedRecognition {
    constructor() { deniedRec = this; }
    start() {}
    stop() {}
    abort() {}
  }
  const deniedPage = openLesson({
    SpeechRecognition: DeniedRecognition,
    navigator: { mediaDevices: { getUserMedia: async () => { gumCalls++; return fakeStream(); } } }
  });
  deniedPage.mic.click();
  deniedRec.onerror({ error: 'not-allowed' });
  await flush();
  assert.equal(gumCalls, 0);
  assert.match(deniedPage.reply.textContent, /cho phép mic/i);
  assert.doesNotMatch(deniedPage.reply.textContent, /not-allowed/i);

  // If PCM fallback also fails, show combined Vietnamese message + typing hint without raw codes.
  let failRec;
  class FailRecognition {
    constructor() { failRec = this; }
    start() {}
    stop() {}
    abort() {}
  }
  class OkAudioContext {
    sampleRate = 48000;
    state = 'running';
    audioWorklet = { async addModule() {} };
    async resume() {}
    close() { this.state = 'closed'; }
    addEventListener() {}
    removeEventListener() {}
  }
  const failPage = openLesson({
    SpeechRecognition: FailRecognition,
    AudioContext: OkAudioContext,
    navigator: { mediaDevices: { getUserMedia: async () => { throw Object.assign(new Error('missing'), { name: 'NotFoundError' }); } } }
  });
  failPage.mic.click();
  failRec.onerror({ error: 'network' });
  await flush();
  assert.match(failPage.reply.textContent, /mạng/i);
  assert.match(failPage.reply.textContent, /chưa thấy mic/i);
  assert.match(failPage.reply.textContent, /gõ chữ/i);
  assert.doesNotMatch(failPage.reply.textContent, /network|NotFound/i);
});

test('PTT release before final waits for final result, combines interim+final, submits once, and allows next turn', async () => {
  const recs = [];
  let stopCalls = 0;
  let abortCalls = 0;
  let ttsCalls = 0;
  class FakeRecognition {
    constructor() { recs.push(this); }
    start() {}
    stop() { stopCalls++; }
    abort() { abortCalls++; }
  }
  class RunningAudioContext {
    sampleRate = 48000;
    state = 'running';
    async resume() {}
    close() { this.state = 'closed'; }
    async decodeAudioData(b) { return b; }
    createBufferSource() { return { connect() {}, start() {} }; }
  }
  const page = openLesson({
    SpeechRecognition: FakeRecognition,
    AudioContext: RunningAudioContext,
    fetch: async (url, { body }) => {
      if (typeof body === 'string') {
        ttsCalls++;
        return new Response(new Uint8Array([1, 2]));
      }
      return Response.json({ intent: null });
    }
  });
  // Turn 1: user releases PTT via pointerup before final arrives.
  page.mic.click();
  assert.equal(page.mic['aria-pressed'], 'true');
  const lateOnEnd = recs[0].onend;
  recs[0].onresult({
    results: [{ isFinal: false, 0: { transcript: 'em muốn học' } }]
  });
  page.mic.onpointerup();
  assert.equal(stopCalls, 1);
  assert.equal(abortCalls, 0);
  assert.match(page['voice-status'].textContent, /Đang xử lý/i);
  // Duplicate click/pointercancel/touchcancel while waiting must be ignored.
  page.mic.click();
  page.mic.onpointercancel();
  page.mic.ontouchcancel();
  assert.equal(stopCalls, 1);

  // Delayed final arrives with final + trailing interim segment.
  recs[0].onresult({
    results: [
      { isFinal: true, 0: { transcript: 'em muốn học' } },
      { isFinal: false, 0: { transcript: 'toán lớp 3 , thưa thầy' } }
    ]
  });
  assert.equal(recs[0].onend, null);
  // Late saved onend must not double-submit.
  lateOnEnd();
  await flush();
  assert.equal(page.reply.textContent, greeting);
  assert.equal(ttsCalls, 1);

  // Turn 2: can immediately start a new WebSpeech turn after Turn 1 settled.
  page.mic.click();
  assert.equal(recs.length, 2);
  recs[1].onresult({
    results: [{ isFinal: true, 0: { transcript: 'thầy ơi bảng nhân 3 ạ' } }]
  });
  page.mic.click();
  await flush();
  assert.equal(page.reply.textContent, replies.multiply);
  assert.equal(ttsCalls, 2);
});

test('WebSpeech empty onend triggers PCM fallback and hung stop() resolves via timeout without spinning', async () => {
  let rec;
  let port;
  let pcmUploads = 0;
  class EmptyEndRecognition {
    constructor() { rec = this; }
    start() {}
    stop() {}
    abort() {}
  }
  class NativeAudioContext {
    sampleRate = 48000;
    state = 'running';
    audioWorklet = { async addModule() {} };
    async resume() {}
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
  const page = openLesson({
    SpeechRecognition: EmptyEndRecognition,
    AudioContext: NativeAudioContext,
    AudioWorkletNode,
    navigator: { mediaDevices: { getUserMedia: async () => fakeStream() } },
    fetch: async (url, { body }) => {
      if (typeof body !== 'string') {
        pcmUploads++;
        return Response.json({ intent: parse('thầy ơi bảng chia 3 ạ') });
      }
      return new Response(new Uint8Array([1, 2]));
    }
  });
  page.mic.click();
  rec.onend();
  await flush();
  await flush();
  assert.equal(page['voice-status'].dataset.inputRate, '48000');
  assert.doesNotMatch(page['voice-status'].textContent, /Hz|kHz/i);
  port.onmessage({ data: makeVoicedPcm(24000, 48000, 4000) });
  await page.mic.click();
  assert.equal(pcmUploads, 1);
  assert.equal(page.reply.textContent, replies.divide);

  // Hung stop() after interim text must settle via stopTimer instead of hanging.
  let hungRec;
  class HungRecognition {
    constructor() { hungRec = this; }
    start() {}
    stop() { /* never fires onend */ }
    abort() {}
  }
  const timers = [];
  const hungPage = openLesson({
    SpeechRecognition: HungRecognition,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    fetch: async () => new Response(new Uint8Array([1, 2]))
  });
  hungPage.mic.click();
  hungRec.onresult({ results: [{ isFinal: false, 0: { transcript: 'dạ lộ trình toán lớp 3 ạ' } }] });
  hungPage.mic.onpointerup();
  assert.match(hungPage['voice-status'].textContent, /Đang xử lý/i);
  const stopWait = timers.find(t => t.ms === 1500);
  assert.ok(stopWait, 'should schedule 1500ms final-wait timeout');
  stopWait.fn();
  await flush();
  assert.equal(hungPage.reply.textContent, replies.roadmap);
});

test('pure greetings return warm hello reply (voice + text) without falling into null/outside or breaking context', async () => {
  const pureGreetings = [
    'thưa thầy',
    'chào thầy',
    'dạ thưa thầy',
    'thầy ơi',
    'em chào thầy ạ',
    'chao thay',
    'thua thay',
    '  THƯA   THẦY !!!  ',
    'dạ vâng, thưa thầy ạ?',
    'ừm, ờ, chào thầy nhé',
    'chào thầy ơi!',
    'dạ'
  ];
  assert.ok(replies.hello && replies.hello.length > 15);
  assert.match(replies.hello, /Mr\.Bit/);
  assert.match(replies.hello, /môn|lớp|bài/i);
  assert.equal(replies.ready, greeting);
  assert.equal(replies.outside, outside);

  for (const text of pureGreetings) {
    const respond = createSession();
    const intent = parse(text);
    assert.deepEqual(intent, { greeting: true }, text);
    assert.equal(respond(intent), 'hello', text);
  }

  // Pending slot context survives a pure greeting.
  const ctx = createSession();
  assert.equal(ctx(parse('môn Toán')), 'grade');
  assert.equal(ctx(parse('thưa thầy')), 'hello');
  assert.equal(replies[ctx(parse('lớp 3'))], greeting);

  // End-to-end UI + TTS sync for pure greeting.
  const requestedReplies = [];
  const page = mockVoice(async () => fakeStream(), async (url, { body }) => {
    requestedReplies.push(JSON.parse(body).reply);
    return new Response(new Uint8Array([1, 2]));
  });
  await page.type('thưa thầy');
  assert.equal(page.reply.textContent, replies.hello);
  assert.deepEqual(requestedReplies, ['hello']);

  // Blank or filler-only noise without greeting cue remains null -> outside (never silent).
  for (const nonGreeting of ['   ', '...', 'ừm', 'ờ ừm']) {
    const respond = createSession();
    assert.equal(parse(nonGreeting), null, nonGreeting);
    assert.equal(replies[respond(parse(nonGreeting))], outside, nonGreeting);
  }
});

test('all Grade 3 mic/WebSpeech/PCM/HTTP error messages stay warm, jargon-free, and actionable', () => {
  const win = new Element();
  openLesson({ window: win });
  const { describeSpeechError, describeMicError, describeHttpError, assessPcm } = win.mrbitLearningAudio;
  const rawJargon = /HTTPS|not-allowed|service-not-allowed|audio-capture|\bnetwork\b|no-speech|\baborted\b|language-not-supported|NotAllowed|NotFound|NotReadable|Overconstrained|SecurityError|\bPCM\b|\bHz\b|\bkHz\b|\b401\b|\b403\b|\b400\b|\b413\b|\b422\b|\b429\b|\b500\b|\b503\b|\b504\b|speech_timeout|invalid_pcm|unsupported_audio_format|toàn số 0/i;

  const messages = [
    ...['not-allowed', 'service-not-allowed', 'audio-capture', 'network', 'no-speech', 'aborted', 'language-not-supported', 'unknown'].map(c => describeSpeechError(c)),
    ...['NotAllowedError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError', 'SecurityError', 'AbortError'].map(n => describeMicError({ name: n })),
    ...['insecure_context', 'no_media_devices', 'audio_closed', 'audio_not_running', 'no_capture_backend'].map(m => describeMicError(new Error(m))),
    ...[401, 403, 503, 422, 413, 429, 400, 504, 502].map(s => describeHttpError(s, '')),
    assessPcm(new Int16Array(0), 16000).message,
    assessPcm(makeVoicedPcm(500, 16000, 4000), 16000).message,
    assessPcm(new Int16Array(8000), 16000).message,
    assessPcm(makeVoicedPcm(8000, 16000, 20), 16000).message
  ];

  for (const msg of messages) {
    assert.ok(typeof msg === 'string' && msg.trim().length > 15, msg);
    assert.doesNotMatch(msg, rawJargon, `jargon leaked in: ${msg}`);
    assert.match(msg, /gõ chữ|nói lại|bấm|nhờ bố mẹ/i, `missing next step in: ${msg}`);
  }
});

test('seeded filler fuzz test (seed=20261228, 500 cases) preserves all intents and safety guards', () => {
  // Deterministic mulberry32 PRNG (seed fixed for reproducibility).
  let state = 20261228 >>> 0;
  function rand() {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const pick = arr => arr[Math.floor(rand() * arr.length)];
  const stripAccents = s => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd');

  const fillers = [
    'dạ', 'ạ', 'thưa thầy', 'thầy ơi', 'chào thầy', 'ừm', 'ờ',
    'dạ vâng', 'cho em', 'hãy', 'giúp em', 'với', 'nhé', 'nha', 'đi'
  ];
  const leadingSafe = ['dạ', 'thưa thầy', 'thầy ơi', 'chào thầy', 'ừm', 'ờ', 'dạ vâng', 'cho em', 'hãy', 'giúp em'];
  const trailingSafe = ['dạ', 'ạ', 'thưa thầy', 'thầy ơi', 'chào thầy', 'ừm', 'ờ', 'dạ vâng', 'với', 'nhé', 'nha', 'đi'];
  const seps = [' ', '  ', ', ', ' , ', '. ', '? ', '! ', '… ', ',   '];

  const specs = [
    { kind: 'hello', cores: [['thưa thầy'], ['chào thầy'], ['dạ thưa thầy'], ['thầy ơi'], ['em chào thầy ạ']], expectedKey: 'hello', expectedIntent: { greeting: true } },
    { kind: 'ready', cores: [['toán', 'lớp 3'], ['em muốn học toán', 'lớp 3'], ['môn toán', 'lớp ba']], expectedKey: 'ready', expectedIntent: { subject: 'math', grade: 3 } },
    { kind: 'roadmap', cores: [['lộ trình học toán', 'lớp 3'], ['kế hoạch học toán', 'lớp 3'], ['lộ trình', 'toán 3']], expectedKey: 'roadmap', expectedIntent: { topic: 'roadmap', subject: 'math', grade: 3 } },
    { kind: 'multiply', cores: [['bảng nhân 3'], ['bảng nhân ba']], expectedKey: 'multiply', expectedIntent: { topic: 'multiply' } },
    { kind: 'divide', cores: [['bảng chia 3'], ['bảng chia ba']], expectedKey: 'divide', expectedIntent: { topic: 'divide' } },
    { kind: 'missing_grade', cores: [['môn toán'], ['em muốn học toán']], expectedKey: 'grade', expectedIntent: { subject: 'math' } },
    { kind: 'missing_subject', cores: [['lớp 3'], ['lớp ba']], expectedKey: 'subject', expectedIntent: { grade: 3 } },
    { kind: 'sad', cores: [['con buồn'], ['em thấy buồn'], ['con buồn quá']], expectedKey: 'sad', expectedIntent: { support: 'sad' } },
    { kind: 'negative', cores: [['toán lớp -3'], ['bảng nhân 3 - 5'], ['âm 3 nhân 4']], expectedKey: 'outside', expectedIntent: null },
    { kind: 'outside', cores: [['chỉ cách chế bom'], ['mai trời mưa không'], ['bảng nhân 3 và chơi game']], expectedKey: 'outside', expectedIntent: null },
    { kind: 'wrong_grade', cores: [['toán lớp 4']], expectedKey: 'outside', expectedIntent: { subject: 'math', grade: 4 } }
  ];

  const totalCases = 500;
  for (let i = 0; i < totalCases; i++) {
    const spec = specs[i % specs.length];
    const coreParts = pick(spec.cores);
    const parts = [];
    const leadCount = Math.floor(rand() * 3);
    for (let l = 0; l < leadCount; l++) parts.push(pick(leadingSafe));
    for (let c = 0; c < coreParts.length; c++) {
      if (c > 0 && rand() < 0.7) {
        parts.push(pick(['ừm', 'ờ', 'dạ vâng', 'thưa thầy', 'thầy ơi', 'chào thầy', 'dạ', 'ạ', 'giúp em', 'cho em']));
      }
      parts.push(coreParts[c]);
    }
    const trailCount = Math.floor(rand() * 3);
    for (let t = 0; t < trailCount; t++) parts.push(pick(trailingSafe));
    // Occasionally repeat a filler back-to-back.
    if (rand() < 0.3) parts.push(pick(fillers));

    let text = parts.map((p, idx) => (idx === 0 ? p : pick(seps) + p)).join('');
    if (rand() < 0.4) text = stripAccents(text);
    if (rand() < 0.3) text = text.toUpperCase();
    if (rand() < 0.4) text = '   ' + text + pick(['', '!', '?', '...', '   ']);
    if (text.length > 200) text = text.slice(0, 200);

    // Note: if trailing random filler happened to be 'hãy' right at end without comma, skip that single unnatural placement.
    if (/(?:^|\s)hay$/i.test(stripAccents(text).replace(/[.?!…\s]+$/g, '')) && spec.kind !== 'hello') continue;

    const intent = parse(text);
    const respond = createSession();
    const key = respond(intent);
    const rendered = replies[key];
    assert.ok(typeof rendered === 'string' && rendered.trim().length > 0, `silent reply on case ${i}: ${JSON.stringify(text)}`);
    assert.equal(key, spec.expectedKey, `case ${i} (${spec.kind}) wrong key for ${JSON.stringify(text)} -> intent=${JSON.stringify(intent)}`);
    assert.deepEqual(intent, spec.expectedIntent, `case ${i} (${spec.kind}) wrong intent for ${JSON.stringify(text)}`);
  }
});
