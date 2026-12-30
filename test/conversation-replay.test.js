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
const script = new vm.Script(fs.readFileSync(path.join(__dirname, '../web/session-warning.js'), 'utf8') + '\n' + html.match(/<script>([\s\S]+?)<\/script>/)[1], { filename: 'web/index.html' });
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

function page(partner, handler, provision) {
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
    document: {
      getElementById: el, createElement: () => new Element(),
      addEventListener(event, callback) { this['on' + event] = callback; }
    },
    navigator: { language: 'vi', userAgent: 'test' },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    async fetch(url, options) {
      if (url === '/api/auth/session') {
        return { ok: true, status: 200, json: async () => ({ authenticated: false, scope: null, expiresAt: null, sessionConfigured: true }) };
      }
      if (provision && url.startsWith('/api/') && url !== '/api/conversation/turn') return provision(url, options);
      if (url === '/api/device/detect') return { ok: true, json: async () => ({}) };
      assert.ok(['/api/conversation/turn', '/translate'].includes(url));
      const body = JSON.parse(options.body);
      requests.push({ ...body, signal: options.signal, headers: options.headers });
      return handler ? handler(body, options) : success(body.hintLang || (body.text === words.vi ? 'vi' : partner), body.partnerLang);
    }
  };
  const winListeners = {};
  context.addEventListener = (event, callback) => { winListeners[event] = callback; };
  context.window = context;
  script.runInNewContext(context);
  function advance(maxMs = 500) {
    for (const [fn, delay] of [...timers]) {
      if (delay <= maxMs && timers.delete(fn)) fn();
    }
  }
  return {
    el, spoken, requests, mics, synth, advance, timers, document: context.document, winListeners,
    bubbles: el('conv-log').children,
    async type(text) {
      el('conv-manual').value = text;
      el('btn-conv-send').click();
      await flush();
    },
    end() { synth.speaking = false; spoken.at(-1).onend(); advance(); },
    partner(code) { el('partner-lang').value = code; el('partner-lang').onchange(); },
    replayLatest() { el('btn-conv-replay-latest').click(); }
  };
}

for (const partner of ['en', 'ko', 'zh', 'ru']) {
  test('latest-only replay in both directions vi ↔ ' + partner + '; partner change invalidates playback', async () => {
    const ui = page(partner);
    for (const [from, to] of [['vi', partner], [partner, 'vi']]) {
      await ui.type(words[from]);
      ui.end();
      ui.replayLatest();
      const u = ui.spoken.at(-1);
      assert.equal(u.text, words[to]);
      assert.equal(u.lang, locales[to]);
      assert.equal(u.voice.lang, locales[to]);
      ui.end();
    }
    ui.partner(partner === 'ko' ? 'en' : 'ko');
    ui.replayLatest();
    assert.equal(ui.bubbles.length, 2);
    assert.ok(ui.bubbles.every(b => b.children.every(c => c.className !== 'bubble-replay')));
    assert.equal(ui.el('btn-conv-replay-latest').disabled, true);
    assert.equal(ui.spoken.length, 4);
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
  ui.advance(3000);
  await flush();
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.spoken[0].lang, 'en-US');
  ui.replayLatest();
  ui.spoken[0].onend();
  ui.advance();
  assert.equal(ui.mics.length, 1);
  ui.end();
  assert.equal(ui.mics[1].lang, 'en-US');
  ui.replayLatest();
  assert.ok(ui.mics[1].aborted);
  ui.mics[1].result('stale');
  ui.mics[1].onend();
  ui.end();
  assert.equal(ui.mics[2].lang, 'en-US');
  ui.mics[2].result(words.en);
  ui.mics[2].onend();
  ui.advance(3000);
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
  ui.advance(3000);
  await flush();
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
  ui.replayLatest();
  ui.el('btn-conv-clear').click();
  ui.end();
  assert.equal(ui.el('conv-log').children.length, 0);
  const spoken = ui.spoken.length;
  ui.replayLatest();
  assert.equal(ui.spoken.length, spoken);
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

test('ASR continuous: cộng dồn mọi đoạn final, không stop ở final đầu, chỉ chốt sau im lặng 2.5-3s', async () => {
  const ui = page('en');
  ui.el('btn-conv-mic').click();
  const rec = ui.mics[0];
  assert.equal(rec.continuous, true, 'recognition.continuous phải bật');
  rec.result('Xin chào', true);
  assert.notEqual(rec.stopped, true, 'không được gọi rec.stop() khi có final đầu');
  assert.equal(ui.requests.length, 0, 'chưa được gửi khi chưa im lặng đủ lâu');
  assert.match(ui.el('conv-interim').textContent, /Xin chào/);
  rec.onresult({ results: [
    Object.assign([{ transcript: 'Xin chào' }], { isFinal: true }),
    Object.assign([{ transcript: 'bạn khỏe không' }], { isFinal: true })
  ] });
  assert.match(ui.el('conv-interim').textContent, /Xin chào bạn khỏe không/);
  ui.advance(2500);
  await flush();
  assert.equal(ui.requests.length, 0, '2.5s chưa tới ngưỡng im lặng tối thiểu');
  ui.advance(3000);
  await flush();
  assert.equal(ui.requests.length, 1, 'chốt lượt sau im lặng 2.6s');
  assert.equal(ui.requests[0].text, 'Xin chào bạn khỏe không');
  assert.equal(rec.stopped, undefined, 'không gọi rec.stop() mà dùng abort khi chốt lượt');
  assert.equal(rec.aborted, true);
});

test('ASR chốt lượt khi bấm nút Xong ngay lập tức, không cần chờ im lặng', async () => {
  const ui = page('en');
  assert.ok(ui.el('btn-conv-done'), 'phải có nút Xong');
  ui.el('btn-conv-mic').click();
  ui.mics[0].result('Câu thử xong tay');
  assert.equal(ui.requests.length, 0);
  ui.el('btn-conv-done').click();
  await flush();
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.requests[0].text, 'Câu thử xong tay');
});

test('ASR onend/no-speech tự khởi động lại vô hạn, không giới hạn thời gian nghe', async () => {
  const ui = page('en');
  ui.el('btn-conv-mic').click();
  assert.equal(ui.mics.length, 1);
  for (let i = 0; i < 30; i++) {
    const current = ui.mics.at(-1);
    assert.equal(current.continuous, true);
    if (i % 3 === 0) current.onerror({ error: 'no-speech' });
    current.onend();
    ui.advance(500);
    assert.equal(ui.mics.length, i + 2, 'phải tự mở lại mic sau onend lần ' + (i + 1));
  }
  assert.equal(ui.requests.length, 0, 'không có nội dung thì không gửi lượt');
  ui.advance(60000);
  assert.ok(ui.mics.length >= 31, 'vẫn còn nghe sau thời gian dài');
});

test('TTS chia câu và đọc hết, không có timer hủy 10 giây; replay cũng đọc hết', async () => {
  const longText = Array.from({ length: 12 }, (_, i) =>
    'Cau so ' + (i + 1) + ' co noi dung du dai de buoc phai chia thanh nhieu doan khi doc bang giong noi.'
  ).join(' ');
  const ui = page('en', () => ({
    status: 200,
    ok: true,
    json: async () => ({
      source: 'vi', partnerLang: 'en', target: 'en', nextListenLang: 'en',
      matched: true, translatedText: longText, speaker: 'self',
      detectedSource: 'vi', provider: 'mock', confidence: 0.95
    })
  }));
  await ui.type(words.vi);
  assert.ok(ui.spoken.length >= 1);
  assert.equal(ui.timers.size, 0, 'TTS không được đặt timer tự hủy (10 giây hoặc tương tự)');
  let guard = 0;
  while (guard < 60 && ui.spoken.length < 60) {
    const before = ui.spoken.length;
    ui.spoken.at(-1).onend();
    if (ui.spoken.length === before) break;
    guard += 1;
  }
  assert.ok(ui.spoken.length > 1, 'văn bản dài phải được chia thành nhiều câu');
  assert.equal(
    ui.spoken.map(u => u.text).join(' ').replace(/\s+/g, ' ').trim(),
    longText.replace(/\s+/g, ' ').trim(),
    'phải đọc hết toàn bộ các đoạn'
  );
  assert.equal(ui.timers.size, 0);
  const spokenBeforeReplay = ui.spoken.length;
  ui.el('btn-conv-replay-latest').click();
  assert.equal(ui.requests.length, 1, 'nghe lại không gọi thêm API dịch');
  assert.equal(ui.timers.size, 0, 'replay không có timer hủy tự động');
  let guardReplay = 0;
  while (guardReplay < 60) {
    const before = ui.spoken.length;
    ui.spoken.at(-1).onend();
    if (ui.spoken.length === before) break;
    guardReplay += 1;
  }
  assert.ok(ui.spoken.length - spokenBeforeReplay > 1);
  assert.equal(
    ui.spoken.slice(spokenBeforeReplay).map(u => u.text).join(' ').replace(/\s+/g, ' ').trim(),
    longText.replace(/\s+/g, ' ').trim()
  );
  assert.equal(ui.timers.size, 0);
});

test('chỉ bản dịch mới nhất có thể nghe lại, không gọi API', async () => {
  const transIndex = html.indexOf('id="translation"');
  const quickReplayIndex = html.indexOf('id="btn-replay-translation"');
  const logIndex = html.indexOf('id="conv-log"');
  const latestIndex = html.indexOf('id="conv-latest"');
  const convLatestReplayIndex = html.indexOf('id="btn-conv-replay-latest"');
  assert.ok(transIndex > 0 && quickReplayIndex > transIndex, 'nút nghe lại phải nằm dưới bản dịch nhanh');
  assert.ok(latestIndex > logIndex && convLatestReplayIndex > latestIndex, 'phải có khối bản dịch mới nhất và nút nghe lại');
  assert.match(html, /\.replay-btn\s*\{[^}]*min-height:\s*4[4-9]px/s, 'nút nghe lại phải đủ lớn để chạm');
  const ui = page('en');
  await ui.type(words.vi);
  const bubble = ui.bubbles[0];
  const row = bubble.children.find(child => child.className === 'bubble-replay');
  assert.equal(row, undefined, 'lịch sử chỉ hiển thị, không phát lại');
  assert.equal(ui.el('conv-latest-trans').textContent, words.en);
  assert.equal(ui.el('btn-conv-replay-latest').disabled, false);
  assert.match(html, /id="btn-replay-translation"[^>]*disabled/, 'nút nghe lại nhanh bắt đầu ở trạng thái chờ bản dịch');
  ui.spoken[0].onend();
  const before = ui.spoken.length;
  ui.el('btn-conv-replay-latest').click();
  assert.equal(ui.requests.length, 1, 'nghe lại bản dịch mới nhất không gọi lại API');
  assert.equal(ui.spoken.length, before + 1);
  assert.equal(ui.spoken.at(-1).text, words.en);
  assert.equal(ui.spoken.at(-1).lang, 'en-US');
  assert.equal(ui.el('btn-conv-replay-latest').textContent, '⏹ Dừng');
  ui.el('btn-conv-replay-latest').click();
  assert.equal(ui.el('btn-conv-replay-latest').textContent, '🔊 Nghe bản dịch mới nhất');
});

test('quick requestId ignores stale success and error after a newer response or language swap', async () => {
  const pending = [];
  const ui = page('ko', () => new Promise((resolve, reject) => pending.push({ resolve, reject })));
  function submit(value) {
    ui.el('manual-text').value = value;
    ui.el('btn-manual').click();
  }
  submit('first');
  submit('second');
  submit('third');
  assert.deepEqual(ui.requests.map(r => r.signal.aborted), [true, true, false]);
  pending[2].resolve(success('vi', 'ko'));
  await flush();
  pending[1].reject(new Error('late failure'));
  pending[0].resolve(success('vi', 'en'));
  await flush();
  assert.equal(ui.el('translation').textContent, words.ko);
  assert.equal(ui.el('status').textContent, 'Hoàn tất.');
  assert.equal(ui.spoken.length, 1);
  submit('fourth');
  ui.el('btn-swap').click();
  pending[3].resolve(success('vi', 'ko'));
  await flush();
  assert.equal(ui.el('translation').textContent, '');
  assert.equal(ui.spoken.length, 1);
});

test('quick translation rejects unmatched, echo and wrong-language results before replay or speech', async () => {
  for (const patch of [{ matched: false }, { translatedText: words.vi }, { target: 'en' },
    { translatedText: '  ' }, { provider: 'none' }, { provider: null }]) {
    const result = await success('vi', 'ko').json();
    const ui = page('ko', () => ({ ok: true, json: async () => ({ ...result, ...patch }) }));
    ui.el('manual-text').value = words.vi;
    ui.el('btn-manual').click();
    await flush();
    assert.equal(ui.el('translation').textContent, '');
    assert.equal(ui.el('btn-replay-translation').disabled, true);
    assert.equal(ui.spoken.length, 0);
  }
});

test('hiding the PWA invalidates quick translation while decoding a delayed JSON response', async () => {
  let finish;
  const ui = page('ko', () => ({ ok: true, json: () => new Promise(resolve => { finish = resolve; }) }));
  ui.el('manual-text').value = words.vi;
  ui.el('btn-manual').click();
  await flush();
  ui.document.hidden = true;
  ui.document.onvisibilitychange();
  assert.equal(ui.requests[0].signal.aborted, true);
  finish(await success('vi', 'ko').json());
  await flush();
  assert.equal(ui.el('translation').textContent, '');
  assert.equal(ui.el('status').textContent, '');
  assert.equal(ui.spoken.length, 0);
});

test('provision requestId suppresses stale detection, claim chaining and profile display after token edits', async () => {
  const pending = [];
  const ui = page('ko', null, url => new Promise((resolve, reject) => {
    pending.push({ url, reply: data => resolve({ ok: true, json: async () => data }), reject });
  }));
  ui.el('btn-claim').click();
  ui.el('btn-claim').click();
  pending[0].reject(new Error('late detect'));
  pending[1].reply({ claimCode: 'stale' });
  await flush();
  assert.equal(pending.length, 3);
  assert.match(ui.el('provision-status').textContent, /Đang xin/);
  pending[2].reply({ claimCode: 'current' });
  await flush();
  assert.equal(pending[3].url, '/api/provision/profile');
  ui.el('provision-token').oninput();
  pending[3].reply({ platform: 'old' });
  await flush();
  assert.equal(ui.el('provision-output').children.length, 0);
  assert.equal(ui.el('provision-status').textContent, '');
});

test('starting a new turn clears the prior replay immediately, including while HTTP is pending', async () => {
  let answer;
  let count = 0;
  const ui = page('en', () => ++count === 1 ? success('vi', 'en') : new Promise(resolve => { answer = resolve; }));
  await ui.type(words.vi);
  ui.end();
  await ui.type(words.en);
  const spoken = ui.spoken.length;
  assert.equal(ui.el('btn-conv-replay-latest').disabled, true);
  ui.replayLatest();
  assert.equal(ui.spoken.length, spoken);
  answer(success('en', 'en'));
  await flush();
  ui.end();
  ui.replayLatest();
  assert.equal(ui.spoken.at(-1).text, words.vi);
  assert.equal(ui.requests.length, 2);
  ui.end();
});

test('manual speaker selection clears replay before the microphone captures the next turn', async () => {
  const ui = page('en');
  await ui.type(words.vi);
  ui.end();
  ui.replayLatest();
  const oldReplay = ui.spoken.at(-1);
  ui.el('btn-conv-partner').click();
  assert.equal(ui.el('btn-conv-replay-latest').disabled, true);
  assert.equal(ui.synth.speaking, false);
  assert.equal(ui.mics[0].lang, 'en-US');
  oldReplay.onend();
  ui.replayLatest();
  assert.equal(ui.spoken.length, 2);
  assert.equal(ui.mics.length, 1);
  assert.equal(ui.mics[0].aborted, undefined);
  assert.equal(ui.bubbles.length, 1);
});

test('the first nonempty automatic recognition result makes the previous translation non-replayable', async () => {
  const ui = page('en');
  ui.el('btn-conv-mic').click();
  ui.mics[0].result(words.vi);
  ui.advance(3000);
  await flush();
  ui.end();
  const next = ui.mics[1];
  next.result('   ', false);
  assert.equal(ui.el('btn-conv-replay-latest').disabled, false);
  next.result(words.en, false);
  assert.equal(ui.el('btn-conv-replay-latest').disabled, true);
  ui.replayLatest();
  assert.equal(ui.spoken.length, 1);
  assert.equal(next.aborted, undefined);
  next.result(words.en);
  ui.advance(3000);
  await flush();
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.el('conv-latest-trans').textContent, words.vi);
});

test('clear removes latest translation and stops an active replay including late speech callbacks', async () => {
  const ui = page('en');
  await ui.type(words.vi);
  ui.end();
  const button = ui.el('btn-conv-replay-latest');
  button.click();
  const stale = ui.spoken.at(-1);
  assert.equal(ui.spoken.length, 2);
  ui.el('btn-conv-clear').click();
  stale.onend();
  ui.advance();
  assert.equal(ui.el('conv-log').children.length, 0);
  assert.equal(ui.el('conv-latest-trans').textContent, '—');
  assert.equal(ui.el('conv-latest').dataset.text, undefined);
  assert.equal(ui.el('conv-latest').dataset.lang, undefined);
  assert.equal(button.disabled, true);
  button.click();
  assert.equal(ui.spoken.length, 2);
  assert.equal(ui.requests.length, 1);
  await ui.type(words.vi);
  assert.equal(button.disabled, false);
  assert.equal(ui.el('conv-latest-trans').textContent, words.en);
});

test('switching to conversation retires pending quick JSON and switching back disables old conversation replay', async () => {
  let finish;
  const ui = page('en', body => body.partnerLang ? success('vi', 'en') :
    { ok: true, json: () => new Promise(resolve => { finish = resolve; }) });
  const submit = () => { ui.el('manual-text').value = words.vi; ui.el('btn-manual').click(); };
  submit();
  await flush();
  await ui.type(words.vi);
  assert.equal(ui.requests[0].signal.aborted, true);
  finish(await success('vi', 'ko').json());
  await flush();
  ui.el('btn-replay-translation').click();
  assert.equal(ui.spoken.length, 1);
  submit();
  ui.replayLatest();
  assert.equal(ui.el('btn-conv-replay-latest').disabled, true);
  assert.equal(ui.spoken.length, 1);
});

test('clear, visibility and token changes retire quick playback and both pending modes', async () => {
  for (const action of ['hide', 'token', 'clear']) {
    const ui = page('ko', () => success('vi', 'ko'));
    ui.el('manual-text').value = words.vi;
    ui.el('btn-manual').click();
    await flush();
    assert.equal(ui.el('btn-replay-translation').disabled, false);
    if (action === 'hide') { ui.document.hidden = true; ui.document.onvisibilitychange(); }
    if (action === 'token') ui.el('provision-token').oninput();
    if (action === 'clear') ui.el('btn-conv-clear').click();
    ui.el('btn-replay-translation').click();
    assert.equal(ui.el('btn-replay-translation').disabled, true);
    assert.equal(ui.spoken.length, 1);
  }
});

test('PTT submits only final speech once, even with late interim and repeated end', async () => {
  const ui = page('ko', () => success('vi', 'ko'));
  const ptt = ui.el('btn-ptt');
  ptt.onpointerdown({ preventDefault() {} });
  const first = ui.mics[0];
  first.result('draft', false);
  ptt.onpointerup();
  first.onend();
  assert.equal(ui.requests.length, 0);
  ptt.onpointerdown({ preventDefault() {} });
  const next = ui.mics[1];
  first.result('old');
  next.onresult({ results: [
    Object.assign([{ transcript: 'ok' }], { isFinal: true }),
    Object.assign([{ transcript: 'draft' }], { isFinal: false })
  ] });
  ptt.onpointerup();
  next.onend();
  next.onend();
  await flush();
  assert.deepEqual(ui.requests.map(r => r.text), ['ok']);
  assert.equal(ui.spoken.length, 1);
});

test('stale confirmation cannot restore history after clear or send the same phrase twice', async () => {
  const ui = page('en', body => body.hintLang ? success('vi', 'en') :
    { status: 422, ok: false, json: async () => ({ needsConfirmation: true }) });
  await ui.type('OK');
  const old = ui.el('conv-candidates').children[0];
  ui.el('btn-conv-clear').click();
  old.click();
  await flush();
  assert.equal(ui.requests.length, 1);
  await ui.type('OK');
  const current = ui.el('conv-candidates').children[0];
  current.click();
  current.click();
  await flush();
  assert.equal(ui.requests.length, 3);
  assert.equal(ui.spoken.length, 1);
});

test('onend ends that recognition generation, even before auto restart', async () => {
  const ui = page('ko');
  ui.el('btn-conv-mic').click();
  const old = ui.mics[0];
  old.result('first');
  old.onend();
  old.result('stale');
  ui.advance(500);
  ui.advance(3000);
  await flush();
  assert.deepEqual(ui.requests.map(r => r.text), ['first']);
});

test('token UX: strips Bearer prefix, rejects invalid chars, handles non-JSON 401, clarifies profile 401, and wipes on pagehide', async () => {
  // 1. Bearer prefix normalization & invalid token rejection
  const ui = page('ko', () => ({
    status: 401,
    ok: false,
    json: async () => { throw new SyntaxError('not json'); }
  }));
  ui.el('provision-token').value = 'Bearer valid-tok-123';
  ui.el('manual-text').value = words.vi;
  ui.el('btn-manual').click();
  await flush();
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.requests[0].headers.Authorization, 'Bearer valid-tok-123');
  assert.match(ui.el('status').textContent, /TRANSLATE_ACCESS_TOKEN/);
  assert.equal(ui.el('status').className, 'status-bar warn');

  // Invalid token (whitespace/newline) stops before fetch in quick translate & conversation
  ui.el('provision-token').value = 'bad token\nline';
  ui.el('manual-text').value = words.vi;
  ui.el('btn-manual').click();
  await flush();
  assert.equal(ui.requests.length, 1);
  assert.match(ui.el('status').textContent, /Token xác thực không hợp lệ/);
  assert.equal(ui.el('status').className, 'status-bar warn');

  await ui.type(words.vi);
  assert.equal(ui.requests.length, 1);
  assert.match(ui.el('conv-status').textContent, /Token xác thực không hợp lệ/);
  assert.equal(ui.el('conv-status').className, 'status-bar warn');

  // 2. Conversation 401 shows consistent warning
  ui.el('provision-token').value = 'wrong-tok';
  await ui.type(words.vi);
  assert.equal(ui.requests.length, 2);
  assert.match(ui.el('conv-status').textContent, /TRANSLATE_ACCESS_TOKEN/);
  assert.equal(ui.el('conv-status').className, 'status-bar warn');

  // 3. Provision profile 401 is reported as token error (not expired claim), and auth_not_configured is distinct
  let callIndex = 0;
  const provUi = page('ko', null, (url, options) => {
    callIndex += 1;
    if (url === '/api/device/detect') return { ok: true, status: 200, json: async () => ({}) };
    if (url === '/api/provision/claim' && callIndex <= 3) {
      assert.equal(options.headers.Authorization, 'Bearer prov-tok');
      return { ok: true, status: 201, json: async () => ({ claimCode: 'claim-1' }) };
    }
    if (url === '/api/provision/profile') {
      return { ok: false, status: 401, json: async () => ({ error: 'Yêu cầu xác thực', code: 'auth_required' }) };
    }
    return { ok: false, status: 401, json: async () => ({ error: 'missing env', code: 'auth_not_configured' }) };
  });
  provUi.el('provision-token').value = 'Bearer prov-tok';
  provUi.el('btn-claim').click();
  await flush();
  assert.match(provUi.el('provision-status').textContent, /Cần token xác thực/);
  assert.equal(provUi.el('provision-status').textContent.includes('hết hạn'), false);
  assert.equal(provUi.el('provision-status').className, 'status-bar warn');

  provUi.el('btn-claim').click();
  await flush();
  assert.match(provUi.el('provision-status').textContent, /Gateway chưa cấu hình token xác thực/);
  assert.equal(provUi.el('provision-status').className, 'status-bar warn');

  // 4. pagehide wipes token and clears provision output (tab hide via visibilitychange keeps token)
  provUi.el('provision-output').textContent = 'cached-bundle';
  provUi.document.hidden = true;
  provUi.document.onvisibilitychange();
  assert.equal(provUi.el('provision-token').value, 'Bearer prov-tok');
  provUi.winListeners.pagehide();
  assert.equal(provUi.el('provision-token').value, '');
  assert.equal(provUi.el('provision-output').textContent, '');
});
