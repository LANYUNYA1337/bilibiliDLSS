/* 神经增强导出测试：造一段可 seek 的 30fps 视频，跑完整导出流水线，检查产物能被解码。 */
'use strict';

const path = require('path');
const http = require('http');
const fs = require('fs');
const puppeteer = require('puppeteer-core');

const ROOT = path.join(__dirname, '..');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 8129;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.png': 'image/png'
};

const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return res.writeHead(404).end('nf');
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'content-length': st.size });
    fs.createReadStream(file).pipe(res);
  });
});

(async () => {
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    protocolTimeout: 900000,
    args: [
      '--no-sandbox',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      '--enable-unsafe-webgpu',
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required'
    ]
  });

  const problems = [];
  const page = await browser.newPage();
  await page.setViewport({ width: 760, height: 520 });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => {
    const t = m.text();
    if (/error|fail|unable/i.test(t)) console.log('[page]', t.slice(0, 220));
  });

  await page.goto(`http://127.0.0.1:${PORT}/test/harness/neural.html`, { waitUntil: 'load' });
  await page.evaluate(() => (window.__i18nReady || Promise.resolve()));
  const started = Date.now();
  // 用 24fps 的源：导出时间戳必须跟着实际节奏走（24fps ×2 = 48fps），
  // 写死 60fps 会让 1 秒素材播成 0.78 秒
  const r = await page.evaluate(() => window.runNeuralTest({ seconds: 1, fps: 24 }));
  const wall = Math.round((Date.now() - started) / 1000);

  console.log(JSON.stringify({ ...r, wall }, null, 1));

  if (r.error) problems.push(`导出流程抛异常：${r.error.split('\n')[0]}`);
  if (!r.panel) problems.push('面板没有出现');
  if (r.msg && !/完成/.test(r.msg)) problems.push(`导出没有完成：${r.msg}`);
  if (r.msgClass && /err/.test(r.msgClass)) problems.push('面板报错');
  if (!r.outBytes || r.outBytes < 2048) problems.push(`产物太小（${r.outBytes}）`);
  if (r.outType !== 'video/webm') problems.push(`产物类型不对（${r.outType}）`);
  if (!r.decoded || !r.decoded.w) problems.push('产物无法被解码');
  else {
    if (Math.abs(r.decoded.w - 320) > 2 || Math.abs(r.decoded.h - 180) > 2) {
      problems.push(`产物尺寸不对（${r.decoded.w}×${r.decoded.h}）`);
    }
    // 1 秒 24fps 的源补成 48fps：47 帧 ≈ 0.98 秒，时长必须与素材一致
    if (r.decoded.duration < 0.9 || r.decoded.duration > 1.15) problems.push(`产物时长不对（${r.decoded.duration}s）`);
    const frames = Number((/·\s*(\d+)\s*帧/.exec(r.msg) || [])[1] || 0);
    if (frames < 43) problems.push(`补帧数量不足（${frames} 帧）`);
    const outFps = Number((/·\s*(\d+)\s*fps/.exec(r.msg) || [])[1] || 0);
    if (outFps !== 48) problems.push(`产物帧率没有跟着源走（${outFps}fps，应为 48）`);
  }
  if (!r.frame || r.frame.max < 40) problems.push(`产物画面是黑的（max=${r.frame && r.frame.max}）`);
  if (!r.clicked) problems.push('没有触发下载');
  if (errs.length) problems.push(`页面有 JS 错误：${errs[0]}`);

  await browser.close();
  server.close();

  if (problems.length) {
    console.error('FAILED:');
    for (const p of problems) console.error(' -', p);
    process.exitCode = 1;
  } else {
    console.log('NEURAL EXPORT OK');
  }
})();
