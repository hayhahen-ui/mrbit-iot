'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { setImmediate: flush } = require('node:timers/promises');

// Execute the page's actual event handlers. Mock the browser and gateway,
// including delayed or cancelled events that can arrive after a new turn.
const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
const script = new vm.Script(html.match(/<script>([\s\S]+?)<\/script>/)[1], { filename: 'web/index.html' });
const locales = { vi: 'vi-VN', en: 'en-US', ko: 'ko-KR', zh: 'zh-CN', ru: 'ru-RU' };
const words = { vi: 'Xin chào', en: 'Good morning', ko: '안녕하세요', zh: '你好', ru: 'Добрый день' };

class Element {
  constructor() {
    this.value = '';
    this.children = [];
    this.style = {};
    this.classList = { add() {}, remove() {}, toggle() {} };
  }
  set textContent(s) { this.text = s; this.children = []; }
  get textContent() { return this.text || ''; }
  setAttribute(name, value) { this[name] = value; }
  appendChild(child) { this.children.push(child); }
  addEventListener(type, fn) { this['on' + type] = fn; }
  click() { this.onclick(); }
}

function success(source, partnerLang) {
  const target = source === 'vi' ? partnerLang : 'vi';
  return {
    status: 200, ok: true, json: async () => ({
      source, partnerLang, target, nextListenLang: target, matched: true,
      translatedText: words[target], speaker: source === 'vi' ? 'self' : 'partner',
      detectedSource: source, provider: 'mock', confidence: 0.94
    })
  };
}

function page(partner, handler) {
  const elements = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element()]));
  const el = id => elements.get(id);
  el('source-lang').value = 'vi';
  el('target-lang').value = 'ko';
  el('partner-lang').value = partner;
  const spoken = [], requests = [], mics = [];
  const timers = new Map();
  class Recognition {
    start() { mics.push(this); }
    abort() { this.aborted = true; this.onend(); }
    stop() { this.stopped = true; }
    result(text, final = true) {
      this.onresult({ results: [Object.assign([{ transcript: text }], { isFinal: final })] });
    }
  }
  const synth = {
    getVoices: () => Object.values(locales).map(lang => ({ lang })),
    addEventListener() {},
    cancel() { this.speaking = false; },
    speak(u) { this.speaking = true; spoken.push(u); }
  };
  const context = {
    AbortController,
    SpeechRecognition: Recognition,
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    speechSynthesis: synth,
    document: { getElementById: el, createElement: () => new Element(), addEventListener() {} },
    navigator: { language: 'vi', userAgent: 'test' },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    async fetch(url, options) {
      if (url === '/api/device/detect') return { ok: true, json: async () => ({}) };
      assert.equal(url, '/api/conversation/turn');
      const body = JSON.parse(options.body);
      requests.push({ ...body, signal: options.signal });
      return handler ? handler(body) : success(body.hintLang || (body.text === words.vi ? 'vi' : partner), body.partnerLang);
    }
  };
  context.window = context;
  script.runInNewContext(context);
  function advance(maxMs = 500) {
    for (const [fn, delay] of [...timers]) {
      if (delay <= maxMs && timers.delete(fn)) fn();
    }
  }
  return {
    el, spoken, requests, mics, synth, advance,
    bubbles: el('conv-log').children,
    async type(text) {
      el('conv-manual').value = text;
      el('btn-conv-send').click();
      await flush();
    },
    end() { synth.speaking = false; spoken.at(-1).onend(); advance(); },
    partner(code) { el('partner-lang').value = code; el('partner-lang').onchange(); },
    replay(bubble, label) {
      const row = bubble.children.find(child => child.className === 'bubble-replay');
      assert.equal(row.children.length, 2);
      row.children.find(button => button.textContent.includes(label)).click();
    }
  };
}

for (const partner of ['en', 'ko', 'zh', 'ru']) {
  test('replay cả hai phía vi ↔ ' + partner + ' giữ nguyên câu, giọng và locale khi đổi đối phương', async () => {
    const ui = page(partner);
    await ui.type(words.vi);
    ui.end();
    await ui.type(words[partner]);
    ui.end();
    ui.partner(partner === 'ko' ? 'en' : 'ko');
    assert.equal(ui.bubbles.length, 2);
    for (const [idx, from, to] of [[0, 'vi', partner], [1, partner, 'vi']]) {
      for (const [label, code] of [['bản dịch', to], ['bản gốc', from]]) {
        ui.replay(ui.bubbles[idx], label);
        const u = ui.spoken.at(-1);
        assert.equal(u.text, words[code]);
        assert.equal(u.lang, locales[code]);
        assert.equal(u.voice.lang, locales[code]);
        ui.end();
      }
    }
    assert.equal(ui.spoken.length, 6);
    assert.equal(ui.requests.length, 2);
    assert.equal(ui.mics.length, 0);
  });
}

test('Auto chỉ gửi ASR final, chờ loa kết thúc, replay không đổi lượt và bỏ onend cũ', async () => {
  const ui = page('en');
  ui.el('btn-conv-mic').click();
  const first = ui.mics[0];
  assert.equal(first.lang, 'vi-VN');
  first.result('draft', false);
  assert.equal(ui.requests.length, 0);
  first.result(words.vi);
  first.onend();
  await flush();
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.spoken[0].lang, 'en-US');
  ui.replay(ui.bubbles[0], 'bản gốc');
  ui.spoken[0].onend();
  ui.advance();
  assert.equal(ui.mics.length, 1);
  ui.end();
  assert.equal(ui.mics[1].lang, 'en-US');
  ui.replay(ui.bubbles[0], 'bản dịch');
  assert.ok(ui.mics[1].aborted);
  ui.mics[1].result('stale');
  ui.mics[1].onend();
  ui.end();
  assert.equal(ui.mics[2].lang, 'en-US');
  ui.mics[2].result(words.en);
  ui.mics[2].onend();
  await flush();
  assert.equal(ui.spoken.at(-1).lang, 'vi-VN');
  ui.end();
  assert.equal(ui.mics[3].lang, 'vi-VN');
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.bubbles.length, 2);
});

test('422 ngoài cặp chỉ đổi đối phương sau xác nhận rõ ràng', async () => {
  const ui = page('en', body => body.partnerLang === 'ko' ? success('ko', 'ko') : {
    status: 422, ok: false, json: async () => ({
      code: 'language_outside_pair', error: 'Ngoài cặp', needsConfirmation: true, partnerLangSuggested: 'ko'
    })
  });
  await ui.type(words.ko);
  assert.equal(ui.spoken.length + ui.bubbles.length, 0);
  assert.equal(ui.el('partner-lang').value, 'en');
  const choices = ui.el('conv-candidates').children;
  assert.equal(choices.length, 2);
  assert.match(choices[0].textContent, /Đổi sang Tiếng Hàn/);
  choices[0].click();
  await flush();
  assert.equal(ui.requests[1].partnerLang, 'ko');
  assert.equal(ui.spoken[0].lang, 'vi-VN');
});

test('422 mơ hồ dừng Auto, không tự dịch hoặc mở mic trước xác nhận', async () => {
  const ui = page('en', body => body.hintLang ? success(body.hintLang, 'en') : {
    status: 422, ok: false, json: async () => ({
      code: 'needs_confirmation', error: 'Chọn người nói', needsConfirmation: true
    })
  });
  ui.el('btn-conv-mic').click();
  ui.mics[0].result('OK');
  ui.mics[0].onend();
  await flush();
  ui.advance();
  assert.equal(ui.mics.length, 1);
  assert.equal(ui.spoken.length + ui.bubbles.length, 0);
  ui.el('conv-candidates').children[1].click();
  await flush();
  assert.equal(ui.requests[1].hintLang, 'en');
  assert.equal(ui.spoken[0].lang, 'vi-VN');
  ui.end();
  assert.equal(ui.mics[1].lang, 'vi-VN');
});

test('đổi đối phương hoặc xóa lịch sử vô hiệu hóa cả HTTP và phát lại cũ', async () => {
  let answer;
  const ui = page('en', () => new Promise(resolve => { answer = resolve; }));
  await ui.type(words.vi);
  ui.partner('ru');
  assert.equal(ui.requests[0].signal.aborted, true);
  answer(success('vi', 'en'));
  await flush();
  assert.equal(ui.spoken.length + ui.bubbles.length, 0);
  await ui.type(words.vi);
  answer(success('vi', 'ru'));
  await flush();
  ui.replay(ui.bubbles[0], 'bản dịch');
  ui.el('btn-conv-clear').click();
  ui.end();
  assert.equal(ui.el('conv-log').children.length, 0);
  assert.equal(ui.mics.length, 0);
});

test('không TTS hoặc tạo bong bóng sai khi không khớp hoặc phản hồi cùng chiều', async () => {
  for (const patch of [{ matched: false }, { target: 'vi', nextListenLang: 'vi' }]) {
    const ui = page('en', () => {
      const res = success('vi', 'en');
      return { ...res, json: async () => ({ ...await res.json(), ...patch }) };
    });
    await ui.type(words.vi);
    assert.equal(ui.bubbles.length + ui.spoken.length, 0);
  }
});
