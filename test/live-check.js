/* 真站点验证：把 manifest 里声明的脚本按同样顺序注入B站视频页，检查覆盖层几何是否对齐。 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, 'extension');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BV = process.argv[2] || 'BV1Ci1Az5EsP';
const HEADLESS = process.env.HEADFUL !== '1';

const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const files = manifest.content_scripts[0].js;

const OVERRIDE = process.env.BFI_SETTINGS ? JSON.parse(process.env.BFI_SETTINGS) : null;

const STUB = `
window.__override = ${JSON.stringify(OVERRIDE)};
window.chrome = {
  runtime: {
    onMessage: { addListener: function () {} },
    lastError: undefined,
    getURL: function (p) { return '/extension/' + (p || ''); }
  },
  storage: {
    local: {
      get: function (d, cb) { cb(Object.assign({}, d, window.__override || {})); },
      set: function (o, cb) { if (cb) cb(); }
    },
    onChanged: { addListener: function () {} }
  }
};
`;

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bfi-live-'));
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: HEADLESS ? 'new' : false,
    userDataDir: profile,
    defaultViewport: { width: 1360, height: 900 },
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--mute-audio',
      '--no-first-run',
      '--no-default-browser-check',
      '--enable-unsafe-swiftshader'
    ]
  });

  const page = await browser.newPage();
  const cdp = await page.target().createCDPSession();
  const errs = [];
  page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    const t = m.text();
    if (/B站帧生成|bfi|Error|error/i.test(t)) errs.push(`${m.type()}: ${t.slice(0, 200)}`);
  });

  await page.goto(`https://www.bilibili.com/video/${BV}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await new Promise((r) => setTimeout(r, 2500));

  // 用 CDP 求值注入：等价于扩展在 document_idle 时执行内容脚本，且不受页面 CSP 限制
  const run = (src, label) =>
    cdp.send('Runtime.evaluate', { expression: src, awaitPromise: false }).then((r) => {
      if (r.exceptionDetails) {
        errs.push(`inject ${label}: ${r.exceptionDetails.exception && r.exceptionDetails.exception.description}`);
      }
    });
  await run(STUB, 'stub');
  for (const f of files) {
    await run(fs.readFileSync(path.join(EXT, f), 'utf8'), f);
  }
  // 真站上没法 fetch chrome-extension:// 里的字典，直接把 JSON 灌进去
  const dicts = {};
  for (const code of ['en', 'zh-CN']) {
    dicts[code] = JSON.parse(fs.readFileSync(path.join(EXT, 'i18n', code + '.json'), 'utf8'));
  }
  await page.evaluate((d) => {
    Object.assign(globalThis.BFI.I18N, d);
    globalThis.BFI.i18n.setLang('zh-CN');
  }, dicts);
  await new Promise((r) => setTimeout(r, 1500));
  await page.evaluate(() => {
    const v = document.querySelector('video');
    if (v) v.play().catch(() => {});
  });

  const samples = [];
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const s = await page.evaluate(() => {
      const layer = document.querySelector('.bfi-layer');
      const hud = document.querySelector('.bfi-hud');
      const v = document.querySelector('video');
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
      };
      return {
        layer: box(layer),
        layerDisplay: layer ? layer.style.display : null,
        video: box(v),
        videoPixels: v ? [v.videoWidth, v.videoHeight] : null,
        hud: hud ? hud.textContent : null,
        zIndexAboveVideo: layer ? layer.style.zIndex : null
      };
    });
    samples.push(s);
    if (/→/.test(s.hud || '')) break;
  }

  const probe = await page.evaluate(() => ({
    hasBFI: typeof globalThis.BFI,
    hasEngine: typeof (globalThis.BFI && globalThis.BFI.Engine),
    contentFlag: !!globalThis.__BFI_CONTENT__,
    lastError: globalThis.BFI ? globalThis.BFI.lastError : null,
    videos: document.querySelectorAll('video').length,
    layers: document.querySelectorAll('.bfi-layer').length
  }));
  const last = samples[samples.length - 1];
  let alignError = null;
  if (last.layer && last.video && last.videoPixels) {
    const [lx, ly, lw, lh] = last.layer;
    const [vx, vy, vw, vh] = last.video;
    const [pw, ph] = last.videoPixels;
    const scale = Math.min(vw / pw, vh / ph);
    const cw = pw * scale;
    const ch = ph * scale;
    const ex = vx + (vw - cw) / 2;
    const ey = vy + (vh - ch) / 2;
    alignError = {
      dx: Math.round(Math.abs(lx - ex)),
      dy: Math.round(Math.abs(ly - ey)),
      dw: Math.round(Math.abs(lw - cw)),
      dh: Math.round(Math.abs(lh - ch)),
      expected: [Math.round(ex), Math.round(ey), Math.round(cw), Math.round(ch)]
    };
  }

  // 用截图统计播放区域的亮度分布：画布真在放画面时应当有明显方差，且两帧之间有变化
  const clip = last.video
    ? { x: last.video[0], y: last.video[1], width: last.video[2], height: last.video[3] }
    : undefined;
  const sample = async () => {
    const b64 = await page.screenshot({ encoding: 'base64', clip });
    return page.evaluate(async (src) => {
      const img = new Image();
      img.src = `data:image/png;base64,${src}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let sum = 0;
      let sum2 = 0;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) {
        const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
        sum += l;
        sum2 += l * l;
        n++;
      }
      const mean = sum / n;
      return { mean: Number(mean.toFixed(2)), sd: Number(Math.sqrt(sum2 / n - mean * mean).toFixed(2)), px: n };
    }, b64);
  };
  const frameA = await sample();
  // 两帧之间逐像素比亮度差：只看整帧均值会被"均值几乎不变的画面"骗过去（实测均值差 0.05、
  // 画面明明在动），所以改成平均绝对差（MAD），阈值按真实播放时的实测值给。
  const shotA = await page.screenshot({ encoding: 'base64', clip });
  await new Promise((r) => setTimeout(r, 500));
  const shotB = await page.screenshot({ encoding: 'base64', clip });
  const mad = await page.evaluate(
    async (a, b) => {
      const load = async (src) => {
        const img = new Image();
        img.src = `data:image/png;base64,${src}`;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0);
        return g.getImageData(0, 0, c.width, c.height).data;
      };
      const da = await load(a);
      const db = await load(b);
      let sum = 0;
      let n = 0;
      for (let i = 0; i < da.length; i += 4) {
        const la = 0.2126 * da[i] + 0.7152 * da[i + 1] + 0.0722 * da[i + 2];
        const lb = 0.2126 * db[i] + 0.7152 * db[i + 1] + 0.0722 * db[i + 2];
        sum += Math.abs(la - lb);
        n++;
      }
      return Number((sum / n).toFixed(2));
    },
    shotA,
    shotB
  );

  const shot = path.join(os.tmpdir(), 'bfi-live.png');
  await page.screenshot({ path: shot, clip });

  const pixels = { frameA, mad };
  console.log(JSON.stringify({ bv: BV, probe, last, alignError, pixels, errs: errs.slice(0, 8), shot }, null, 2));

  await browser.close();
  fs.rmSync(profile, { recursive: true, force: true });

  const problems = [];
  if (!last.layer) problems.push('页面上没有出现覆盖层');
  if (!last.hud || !/→/.test(last.hud)) problems.push(`HUD 没有显示帧率：${last.hud}`);
  if (alignError) {
    if (alignError.dx > 2 || alignError.dy > 2) problems.push(`覆盖层位置偏移 ${JSON.stringify(alignError)}`);
    if (alignError.dw > 2 || alignError.dh > 2) problems.push(`覆盖层尺寸不对 ${JSON.stringify(alignError)}`);
  }
  if (!(pixels.frameA.sd > 3)) problems.push(`播放区域几乎没有亮度变化，画布可能是空的 (sd=${pixels.frameA.sd})`);
  if (!(pixels.mad > 0.6)) problems.push(`两帧截图几乎没有差别，画面没有在更新 (MAD=${pixels.mad})`);
  if (problems.length) {
    console.error('FAILED:');
    for (const p of problems) console.error(' -', p);
    process.exitCode = 1;
  } else {
    console.log('LIVE OK');
  }
})();
