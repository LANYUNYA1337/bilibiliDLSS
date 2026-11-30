/* 真站点上验证神经导出：在真实 B 站视频页注入全部脚本，导出 1 秒片段，检查产物可解码。 */
'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, 'extension');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BV = process.argv[2] || 'BV1Ci1Az5EsP';
const PORT = 8130;
const BASE = `http://127.0.0.1:${PORT}/`;

const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8'
};

const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const files = manifest.content_scripts[0].js;

const STUB = `
window.chrome = {
  runtime: {
    onMessage: { addListener: function () {} },
    lastError: undefined,
    getURL: function (p) { return ${JSON.stringify(BASE)} + (p || ''); }
  },
  storage: {
    local: {
      get: function (d, cb) { cb(Object.assign({}, d)); },
      set: function (o, cb) { if (cb) cb(); }
    },
    onChanged: { addListener: function () {} }
  }
};
`;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-private-network': 'true',
  'cross-origin-resource-policy': 'cross-origin'
};

const server = http.createServer((req, res) => {
  // 页面是 https 公网源，取 127.0.0.1 的资源要走 Private Network Access 预检
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      ...CORS,
      'access-control-allow-methods': 'GET,HEAD,OPTIONS',
      'access-control-allow-headers': '*,access-control-request-private-network',
      'access-control-max-age': '600'
    });
    res.end();
    return;
  }
  const url = decodeURIComponent(req.url.split('?')[0]);
  const file = path.join(EXT, url);
  fs.stat(file, (e, st) => {
    if (e || !st.isFile()) return res.writeHead(404, CORS).end();
    res.writeHead(200, {
      ...CORS,
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'content-length': st.size
    });
    fs.createReadStream(file).pipe(res);
  });
});

(async () => {
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    protocolTimeout: 900000,
    defaultViewport: { width: 1280, height: 800 },
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--mute-audio',
      '--no-first-run',
      '--no-default-browser-check',
      '--enable-unsafe-webgpu',
      '--allow-running-insecure-content',
      '--unsafely-treat-insecure-origin-as-secure=http://127.0.0.1:8130',
      '--ignore-gpu-blocklist',
      '--enable-unsafe-swiftshader'
    ]
  });

  const page = await browser.newPage();
  const cdp = await page.target().createCDPSession();
  const errs = [];
  page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error' || /bfi|nn-page|ort/i.test(t)) errs.push(`console: ${t.slice(0, 200)}`);
  });
  page.on('requestfailed', (r) => errs.push(`requestfailed: ${r.url().slice(0, 120)} ${(r.failure() && r.failure().errorText) || ''}`));

  await page.goto(`https://www.bilibili.com/video/${BV}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await new Promise((r) => setTimeout(r, 2500));

  const run = (src, label) =>
    cdp.send('Runtime.evaluate', { expression: src, awaitPromise: false }).then((r) => {
      if (r.exceptionDetails) errs.push(`inject ${label}: ${r.exceptionDetails.exception && r.exceptionDetails.exception.description}`);
    });

  await run(STUB, 'stub');
  for (const f of files) await run(fs.readFileSync(path.join(EXT, f), 'utf8'), f);
  await new Promise((r) => setTimeout(r, 1200));

  await page.evaluate(() => {
    const v = document.querySelector('video');
    if (v) v.play().catch(() => {});
  });
  await new Promise((r) => setTimeout(r, 2500));

  const started = Date.now();
  const res = await page.evaluate(async () => {
    const out = {};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const v = document.querySelector('video');
    v.pause();
    const origCreate = URL.createObjectURL;
    URL.createObjectURL = (b) => {
      if (b && b.type === 'video/webm' && b.size > 4096) window.__outBlob = b;
      return origCreate.call(URL, b);
    };
    BFI.neuralExport.show(v);
    await sleep(200);
    const panel = document.querySelector('.bfi-nx');
    out.panel = !!panel;
    const sel = panel.querySelector('[data-k="seconds"]');
    sel.value = '1';
    sel.dispatchEvent(new Event('change'));
    panel.querySelector('[data-k="sr"]').checked = false;
    panel.querySelector('.go').click();

    const msg = panel.querySelector('.msg');
    out.trace = [];
    for (let i = 0; i < 240; i++) {
      const t = msg.textContent;
      if (i % 10 === 0) out.trace.push(t);
      if (/完成|失败|取消|超时/.test(t)) break;
      await sleep(500);
    }
    out.msg = msg.textContent;
    out.msgClass = msg.className;
    const blob = window.__outBlob;
    if (blob) {
      out.bytes = blob.size;
      const check = document.createElement('video');
      check.muted = true;
      check.src = origCreate.call(URL, blob);
      await new Promise((r) => {
        check.addEventListener('loadedmetadata', r, { once: true });
        setTimeout(r, 5000);
      });
      out.decoded = { w: check.videoWidth, h: check.videoHeight, duration: +(check.duration || 0).toFixed(2) };
    }
    URL.createObjectURL = origCreate;
    return out;
  });
  res.wallSec = Math.round((Date.now() - started) / 1000);
  res.errs = errs.slice(0, 5);
  console.log(JSON.stringify(res, null, 1));

  const problems = [];
  if (!/完成/.test(res.msg || '')) problems.push(`导出没有完成：${res.msg}`);
  if (!res.bytes) problems.push('没有产出 WebM');
  if (!res.decoded || !res.decoded.w) problems.push('产物无法解码');
  if (res.errs.length) problems.push(`页面错误：${res.errs[0]}`);

  await browser.close();
  server.close();

  if (problems.length) {
    console.error('FAILED:');
    for (const p of problems) console.error(' -', p);
    process.exitCode = 1;
  } else {
    console.log('LIVE NEURAL OK');
  }
})();
