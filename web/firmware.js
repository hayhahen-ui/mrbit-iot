import { ESPLoader, Transport } from '/esptool.js';

const select = selector => document.querySelector(selector);
const flash = select('#flash');
const connect = select('#connect');
const confirmBoard = select('#confirm');
const fields = select('fieldset');
const progress = select('progress');
const status = select('#status');
const log = select('#log');
const encoder = new TextEncoder();
const supported = window.isSecureContext && !!navigator.serial;
const filters = [{ usbVendorId: 0x303a, usbProductId: 0x1001 }];
let session;
let busy = false;

function display(message) {
  status.textContent = message;
  log.textContent = [...log.textContent.split('\n').slice(-79), message].join('\n');
  log.scrollTop = log.scrollHeight;
}

function update() {
  confirmBoard.disabled = busy || !!session || !supported;
  flash.disabled = confirmBoard.disabled || !confirmBoard.checked;
  connect.disabled = busy || !supported;
  connect.textContent = session ? 'Ngắt kết nối COM' : 'Chọn COM để kết nối';
  fields.disabled = busy || !session;
}

function clearCredentials() {
  for (const input of fields.querySelectorAll('input')) input.value = '';
}

async function run(action) {
  if (busy) return;
  busy = true;
  update();
  try {
    await action();
  } catch (error) {
    display(error.name === 'NotFoundError' ? 'Đã hủy chọn COM.' :
      'Thao tác chưa hoàn tất. Kiểm tra cáp, đóng Serial Monitor và thử lại.');
  } finally {
    busy = false;
    update();
  }
}

async function download() {
  const response = await fetch('/firmware/es3c28p/manifest.json');
  if (!response.ok) throw new Error();
  const manifest = await response.json();
  const build = Array.isArray(manifest.builds) ? manifest.builds[0] : null;
  const flashSize = manifest.flashSize || (manifest.board && manifest.board.flashSize);
  const boardModel = manifest.board && manifest.board.model ? manifest.board.model : manifest.name;
  const layout = [
    ['bootloader.bin', 0, 0x8000],
    ['partitions.bin', 0x8000, 0x1000],
    ['boot_app0.bin', 0xe000, 0x2000],
    ['firmware.bin', 0x10000, 0x640000]
  ];
  if (boardModel !== 'ES3C28P' || flashSize !== '16MB' || !build ||
      build.chipFamily !== 'ESP32-S3' || !Array.isArray(build.parts) ||
      build.parts.length !== layout.length) throw new Error();

  return Promise.all(layout.map(async ([path, address, limit], i) => {
    const part = build.parts[i];
    if (!part || part.offset !== address || part.path !== path ||
        !/^[a-f0-9]{64}$/i.test(part.sha256) || !/^[a-f0-9]{32}$/i.test(part.md5)) throw new Error();
    const file = await fetch('/firmware/es3c28p/' + path);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!file.ok || !bytes.length || bytes.length > limit || bytes.length % 4) throw new Error();
    if (Number.isInteger(part.size) && bytes.length !== part.size) throw new Error();
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') !== part.sha256.toLowerCase()) throw new Error();
    return { address, bytes, md5: part.md5.toLowerCase(), path };
  }));
}

async function install() {
  if (!confirmBoard.checked) return;
  confirmBoard.checked = false;
  progress.value = 0;
  const port = await navigator.serial.requestPort({ filters });
  display('Đang kiểm tra gói firmware…');
  const parts = await download().catch(() => null);
  if (!parts) return display('Không xác minh được gói firmware. Hãy tải lại trang.');
  const transport = new Transport(port);
  const loader = new ESPLoader({ transport, baudrate: 115200, romBaudrate: 115200 });
  try {
    display('Đang nhận diện chip và flash…');
    await loader.main();
    // esptool-js reports flash capacity in KiB.
    if (loader.chip.CHIP_NAME !== 'ESP32-S3' || await loader.getFlashSize() !== 16384) {
      return display('Dừng nạp. Cần ESP32-S3 với flash 16 MB.');
    }
    display('ESP32-S3 · 16 MB. Đang ghi và kiểm tra từng phần…');
    const size = parts.reduce((sum, p) => sum + p.bytes.length, 0);
    let checksumIndex = 0;
    await loader.writeFlash({
      fileArray: parts.map(p => ({ address: p.address, data: loader.ui8ToBstr(p.bytes) })),
      flashSize: 'keep', flashFreq: 'keep', flashMode: 'keep', eraseAll: false, compress: true,
      calculateMD5Hash: () => parts[checksumIndex++].md5,
      reportProgress(i, written, total) {
        const previous = parts.slice(0, i).reduce((sum, p) => sum + p.bytes.length, 0);
        progress.value = Math.min(99, Math.floor(100 * (previous + parts[i].bytes.length * written / total) / size));
        status.textContent = 'Đang ghi ' + parts[i].path + ' · ' + progress.value + '%';
      }
    });
    progress.value = 100;
    await loader.after('hard_reset').catch(() => {});
    display('Đã xác minh 100%. Chọn lại COM ở bước 2. Nhấn RESET nếu bo chưa chạy.');
  } finally {
    await transport.disconnect().catch(() => {});
  }
}

// Only render fixed event names. Never display raw serial data, echoes or exceptions.
const events = ['[boot] board=ES3C28P', '[boot] audio init FAILED', '[wifi] retry',
  '[wss] connected', '[wss] TLS connect fail', '[wss] hello ack', '[wss] closed',
  '[wss] handshake: bi tu choi', '[turn] start', '[turn] stop', '[turn] done',
  '[tts] skipped', '[fault] wifi_down', '[prov] reboot'];
const ready = 'MRBIT ES3C28P READY';
const legacyReady = 'MRBIT ES3C28P WEB READY';
const isReadyLine = line => line === ready || line === legacyReady;

async function monitor(link) {
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await link.reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop().slice(-1024);
      for (const line of lines) {
        const event = events.find(prefix => line.startsWith(prefix));
        if (event) display(event);
        link.reply?.(line.trim());
      }
    }
  } catch {
    // USB may re-enumerate during reset.
  } finally {
    link.reader.releaseLock();
    link.closed = true;
    link.reply?.('DISCONNECTED');
    if (session === link) {
      session = null;
      clearCredentials();
      display('COM đã ngắt. Chọn lại cổng sau khi bo khởi động.');
      update();
    }
    await link.port.close().catch(() => {});
  }
}

async function write(link, data) {
  const writer = link.port.writable.getWriter();
  try {
    await writer.write(encoder.encode(data + '\n'));
  } finally {
    writer.releaseLock();
  }
}

async function exchange(link, data, expected, timeout) {
  let timer;
  const match = typeof expected === 'function' ? expected : line => line === expected;
  const response = new Promise(resolve => {
    link.reply = line => {
      if (match(line) || line === 'MRBIT INVALID' || line === 'DISCONNECTED') resolve(line);
    };
    timer = setTimeout(() => resolve('TIMEOUT'), timeout);
  });
  try {
    await write(link, data);
    return await response;
  } finally {
    clearTimeout(timer);
    link.reply = null;
  }
}

async function toggleSerial() {
  if (session) {
    await session.reader.cancel();
    return;
  }
  const port = await navigator.serial.requestPort({ filters });
  await port.open({ baudRate: 115200 });
  const link = { port, reader: port.readable.getReader() };
  const finished = monitor(link);
  display('Đang chờ phản hồi ES3C28P…');
  try {
    for (let attempt = 0; attempt < 12 && !link.closed; attempt++) {
      if (isReadyLine(await exchange(link, 'MRBIT?', isReadyLine, 500)) && !link.closed) {
        session = link;
        display('ES3C28P sẵn sàng. Nhập thông tin ở bước 2.');
        return;
      }
    }
    display('Bo chưa phản hồi đúng. Kiểm tra firmware và nhấn RESET.');
  } finally {
    if (!session) {
      if (!link.closed) await link.reader.cancel();
      await finished;
    }
  }
}

async function save() {
  const link = session;
  const deviceId = select('#deviceId').value;
  const ssid = select('#ssid').value;
  const password = select('#password').value;
  const token = select('#token').value;
  const passSize = encoder.encode(password).length;
  if (!/^[A-Za-z0-9_.-]{1,96}$/.test(deviceId) || deviceId === 'CHANGE_ME')
    return display('Mã thiết bị cần 1–96 chữ Latin, số, dấu chấm, gạch ngang hoặc gạch dưới.');
  if (!ssid || encoder.encode(ssid).length > 32 || ssid === 'CHANGE_ME' || /[\x00-\x1f]/.test(ssid + password))
    return display('Kiểm tra SSID (1–32 byte) và ký tự điều khiển trong WiFi.');
  if ((password && (passSize < 8 || passSize > 63)) || password === 'CHANGE_ME')
    return display('Mật khẩu WiFi cần 8–63 byte hoặc để trống cho mạng mở.');
  if (!/^[!-~]{8,256}$/.test(token) || token === 'CHANGE_ME')
    return display('DEVICE_TOKEN cần 8–256 ký tự ASCII in được, không có khoảng trắng.');

  clearCredentials();
  if (!isReadyLine(await exchange(link, 'MRBIT?', isReadyLine, 3000)))
    return display('Chưa xác nhận được bo. Hãy kết nối lại COM.');
  const payload = JSON.stringify({ op: 'provision', deviceId, ssid, password, token });
  if (await exchange(link, payload, 'MRBIT SAVED', 6000) !== 'MRBIT SAVED')
    return display('Chưa nhận xác nhận lưu NVS. Kiểm tra bo trước khi thử lại.');
  display('Đã lưu vào NVS. Đang khởi động lại…');
  await write(link, 'prov_reboot');
}

confirmBoard.onchange = update;
flash.onclick = () => run(install);
connect.onclick = () => run(toggleSerial);
select('#save').onclick = () => run(save);
window.addEventListener('pagehide', clearCredentials);
status.textContent = supported ? 'Sẵn sàng chọn COM.' : 'Cần Web Serial trên Chrome hoặc Edge qua HTTPS.';
update();
