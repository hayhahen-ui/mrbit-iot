// Đối ứng 4 bản (ML AI/GPT/Gemini/Grok) 24/12/2026: giữ điểm mạnh nhất.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const html = fs.readFileSync(__dirname + '/../web/index.html', 'utf8');
test('Gemini: TTS keep-alive resume, không timer hủy', () => {
  assert.match(html, /startSpeechKeepAlive/);
  assert.match(html, /speechSynthesis\.resume\(\)/);
  assert.doesNotMatch(html, /Math\.max\(10000/);
});
test('ML AI/GPT/Grok: nghe liên tục + nút nghe lại to luôn hiện', () => {
  assert.match(html, /continuous = true/);
  assert.match(html, /btn-conv-replay-latest/);
  assert.match(html, /btn-replay-translation/);
});
