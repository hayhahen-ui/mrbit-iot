'use strict';

// node tools/build-learning-offline.js > hoc-tap-3.html
// A standalone snapshot of teaching assets only. No account, API or SW cache.
const fs = require('node:fs');
const path = require('node:path');
function build() {
  const read = name => fs.readFileSync(path.join(__dirname, '..', 'web', name), 'utf8');
  const page = read('learning.html');
  const block = page.match(/<!-- start year -->([\s\S]*?)<!-- end year -->/);
  if (!block) throw new Error('year markup missing');
  const scripts = ['learning-data-math3', 'learning-solver-math3', 'learning-year',
    'learning-year-math3', 'learning-texts-vi3', 'learning-year-vi3', 'learning-year-ui']
    .map(name => read(name + '.js')).join('\n');
  const css = read('device.css') + '\n' + read('learning.css');
  if (/<\/script/i.test(scripts) || /<\/style/i.test(css)) throw new Error('inline delimiter');
  return `<!doctype html><html lang="vi"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'">
<title>Học tập lớp 3 ngoại tuyến</title><style>${css}</style>
<main><h1>Học tập ngoại tuyến</h1>
<p class="warning">Bản xem trước cách ly · Chưa mở pilot cho trẻ em.</p>
${block[1]}</main><script>${scripts}</script></html>\n`;
}
if (require.main === module) process.stdout.write(build());
module.exports = build;
