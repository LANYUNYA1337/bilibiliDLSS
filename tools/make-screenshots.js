// 生成 README 用的截图：设置页与弹窗
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.join(__dirname, '..');
const PORT = 8170;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json'
};

const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  fs.readFile(file, (err, buf) => {
    if (err) return res.writeHead(404).end('nf');
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});

(async () => {
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const outDir = path.join(ROOT, 'docs', 'screenshots');
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
    args: ['--no-sandbox', '--force-device-scale-factor=1']
  });

  async function shot(page, url, store, selector, file, width, height) {
    const p = await browser.newPage();
    await p.setViewport({ width, height, deviceScaleFactor: 1 });
    await p.evaluateOnNewDocument((s) => {
      window.__store = s;
      window.chrome = {
        runtime: {
          getURL: (q) => '/extension/' + (q || ''),
          lastError: undefined,
          onMessage: { addListener: () => {} }
        },
        storage: {
          local: { get: (d, cb) => cb({ ...d, ...window.__store }), set: () => {} },
          onChanged: { addListener: () => {} }
        },
        tabs: { query: (q, cb) => cb([{ id: 1 }]), sendMessage: () => {} }
      };
    }, store);
    await p.goto(`http://127.0.0.1:${PORT}${url}`, { waitUntil: 'load' });
    await new Promise((r) => setTimeout(r, 900));
    const target = await p.$(selector);
    await (target || p).screenshot({ path: path.join(outDir, file) });
    await p.close();
    console.log('shot', file);
  }

  await shot(
    null,
    '/extension/src/options/options.html',
    { lang: 'zh-CN', sr: true, srAlgo: 'anime4kM', uiLiquid: true, uiRadius: 14, uiOpacity: 84 },
    '#form',
    'options.png',
    1180,
    1400
  );
  await shot(
    null,
    '/extension/src/popup/popup.html',
    { lang: 'zh-CN', uiLiquid: false, uiRadius: 12 },
    'body',
    'popup.png',
    380,
    620
  );

  await browser.close();
  server.close();
})();
