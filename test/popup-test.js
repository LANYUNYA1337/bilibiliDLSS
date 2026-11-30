/* 弹窗渲染测试：桩掉 chrome API，检查「未连接」和「帧生成中」两种状态下的文案与数值。 */
'use strict';

const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.join(__dirname, '..');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 8125;

const http = require('http');
const fs = require('fs');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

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
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--window-size=600,700']
  });

  const problems = [];
  const results = {};

  for (const mode of ['offline', 'live']) {
    const page = await browser.newPage();
    await page.setViewport({ width: 360, height: 520, deviceScaleFactor: 2 });
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));

    await page.evaluateOnNewDocument((mode) => {
      const store = { enabled: true, flowQuality: 'standard', maxHeight: 1080, maxInputFps: 50, showHud: true };
      window.chrome = {
        runtime: { lastError: mode === 'offline' ? { message: 'no receiver' } : undefined, getURL: (p) => '/extension/' + (p || '') },
        storage: {
          local: {
            get: (defaults, cb) => cb({ ...defaults, ...store }),
            set: (obj) => Object.assign(store, obj)
          }
        },
        tabs: {
          query: (q, cb) => cb([{ id: 1 }]),
          sendMessage: (id, msg, cb) => {
            if (mode === 'offline') {
              window.chrome.runtime.lastError = { message: 'Could not establish connection' };
              cb(undefined);
            } else {
              window.chrome.runtime.lastError = undefined;
              cb({
                ok: true,
                inputFps: 30,
                outputFps: 60,
                width: 1920,
                height: 1080,
                dropPct: 1,
                active: true,
                error: null,
                settings: store
              });
            }
          }
        }
      };
    }, mode);

    await page.goto(`http://127.0.0.1:${PORT}/extension/src/popup/popup.html`, { waitUntil: 'load' });
    await new Promise((r) => setTimeout(r, 700));

    const state = await page.evaluate(() => ({
      sub: document.getElementById('sub').textContent,
      cells: ['sIn', 'sOut', 'sRes', 'sDrop'].map((id) => document.getElementById(id).textContent),
      presetNote: document.getElementById('presetNote').textContent,
      selected: [...document.querySelectorAll('#presets button')].filter((b) => b.classList.contains('sel')).map((b) => b.textContent),
      enabled: document.getElementById('enable').getAttribute('aria-checked'),
      hud: document.getElementById('hud').checked,
      foot: document.getElementById('foot').textContent,
      led: document.getElementById('led').className
    }));
    results[mode] = { state, errs };

    if (errs.length) problems.push(`弹窗(${mode}) 有 JS 错误：${errs[0]}`);

    if (mode === 'live') {
      if (state.sub !== '30 → 60 fps') problems.push(`弹窗状态行不对：${state.sub}`);
      if (state.cells[2] !== '1920×1080') problems.push(`分辨率显示不对：${state.cells[2]}`);
      if (state.selected[0] !== '均衡') problems.push(`档位选中不对：${state.selected}`);
      if (state.led !== 'led on') problems.push(`指示灯不对：${state.led}`);
      await page.screenshot({ path: path.join(ROOT, 'test', 'out-popup.png') });
    } else {
      if (!/未检测/.test(state.sub)) problems.push(`未连接状态文案不对：${state.sub}`);
    }
    await page.close();
  }

  // 亮色 / 暗色 / 浅色面板三种情况下的文字对比度：白字白底这类问题必须被测试拦下
  const contrast = async (scheme, patch) => {
    const page = await browser.newPage();
    await page.setViewport({ width: 322, height: 560, deviceScaleFactor: 2 });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
    await page.evaluateOnNewDocument((patch) => {
      const store = { enabled: true, flowQuality: 'standard', maxHeight: 1080, maxInputFps: 50, showHud: true, ...patch };
      window.chrome = {
        runtime: { getURL: (p) => '/extension/' + (p || '') },
        storage: { local: { get: (d, cb) => cb({ ...d, ...store }), set: () => {} } },
        tabs: { query: (q, cb) => cb([{ id: 1 }]), sendMessage: (id, m, cb) => cb(undefined) }
      };
    }, patch || {});
    await page.goto(`http://127.0.0.1:${PORT}/extension/src/popup/popup.html`, { waitUntil: 'load' });
    await new Promise((r) => setTimeout(r, 600));
    const ratios = await page.evaluate(() => {
      const parse = (c) => {
        const inner = c.split('(')[1] ? c.split('(')[1].split(')')[0] : '';
        const parts = inner.split(',').map((v) => parseFloat(v));
        if (!parts.length || Number.isNaN(parts[0])) return null;
        return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
      };
      const lum = (c) => {
        const f = (v) => {
          const x = v / 255;
          return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
      };
      const bgOf = (el) => {
        const layers = [];
        for (let cur = el; cur; cur = cur.parentElement) {
          const c = parse(getComputedStyle(cur).backgroundColor);
          if (c && c.a > 0) layers.push(c);
        }
        let bg = { r: 255, g: 255, b: 255, a: 1 };
        for (let i = layers.length - 1; i >= 0; i--) {
          const c = layers[i];
          bg = {
            r: c.r * c.a + bg.r * (1 - c.a),
            g: c.g * c.a + bg.g * (1 - c.a),
            b: c.b * c.a + bg.b * (1 - c.a),
            a: 1
          };
        }
        return bg;
      };
      const check = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const fg = parse(getComputedStyle(el).color);
        if (!fg) return null;
        const bg = bgOf(el);
        const mixed = {
          r: fg.r * fg.a + bg.r * (1 - fg.a),
          g: fg.g * fg.a + bg.g * (1 - fg.a),
          b: fg.b * fg.a + bg.b * (1 - fg.a)
        };
        const l1 = lum(mixed);
        const l2 = lum(bg);
        return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
      };
      const out = {};
      for (const sel of ['h1', '#sub', '.cell b', '.cell i', '.label', '.presets button', '.note', '.row span', '.foot', '#neural', '#more']) {
        out[sel] = check(sel);
      }
      return out;
    });
    await page.close();
    return ratios;
  };

  results.contrast = {
    light: await contrast('light', {}),
    dark: await contrast('dark', {}),
    lightPanel: await contrast('light', { uiBg: '#f2f2f2', uiOpacity: 90 })
  };
  for (const [name, ratios] of Object.entries(results.contrast)) {
    for (const [sel, r] of Object.entries(ratios)) {
      if (r === null) problems.push(`对比度测不到：${name} ${sel}`);
      else if (r < 4.5) problems.push(`文字对比度太低：${name} ${sel} = ${r}`);
    }
  }

  console.log(JSON.stringify(results, null, 1));
  await browser.close();
  server.close();

  if (problems.length) {
    console.error('FAILED:');
    for (const p of problems) console.error(' -', p);
    process.exitCode = 1;
  } else {
    console.log('POPUP OK');
  }
})();
