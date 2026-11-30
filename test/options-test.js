/* 设置页测试：桩掉 chrome API，检查分区、选项联动、改值落盘与恢复默认。 */
'use strict';

const path = require('path');
const http = require('http');
const fs = require('fs');
const puppeteer = require('puppeteer-core');

const ROOT = path.join(__dirname, '..');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 8126;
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
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--window-size=760,900'] });

  const problems = [];
  const page = await browser.newPage();
  await page.setViewport({ width: 720, height: 860, deviceScaleFactor: 1.5 });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));

  await page.evaluateOnNewDocument(() => {
    const store = { lang: 'zh-CN' };
    window.__store = store;
    window.chrome = {
      runtime: { getURL: (p) => '/extension/' + (p || '') },
      storage: {
        local: {
          get: (defaults, cb) => cb({ ...defaults, ...store }),
          set: (obj) => Object.assign(store, obj)
        }
      }
    };
  });

  await page.goto(`http://127.0.0.1:${PORT}/extension/src/options/options.html`, { waitUntil: 'load' });
  await new Promise((r) => setTimeout(r, 400));

  const base = await page.evaluate(() => ({
    sections: [...document.querySelectorAll('#form section h2')].map((h) => h.textContent),
    rows: [...document.querySelectorAll('#form .row')].map((row) => ({
      name: row.querySelector('.name').textContent,
      off: row.classList.contains('off'),
      kind: row.querySelector('.ctl input[type=checkbox]') ? 'bool' : row.querySelector('.ctl select') ? 'select' : 'range'
    })),
    hint: document.getElementById('hint').textContent,
    summary: document.getElementById('summary').textContent,
    visible: [...document.querySelectorAll('#form .row')].filter((r) => !r.hidden).length,
    pmVisible: [...document.querySelectorAll('#form .row')]
      .filter((r) => ['PatchMatch 随机搜索振幅', 'PatchMatch 迭代轮数'].includes(r.querySelector('.name').textContent))
      .map((r) => !r.hidden)
  }));

  if (errs.length) problems.push(`设置页有 JS 错误：${errs[0]}`);
  if (base.sections.join('|') !== '帧生成|运动模糊|上采样超分|画面叠加|界面外观') problems.push(`分区不对：${base.sections.join(' / ')}`);
  if (base.rows.length < 39) problems.push(`选项太少（${base.rows.length} 项）`);
  const byName = Object.fromEntries(base.rows.map((r) => [r.name, r]));
  for (const need of [
    '帧生成算法', '位移场金字塔', '位移场正则化', '前后向一致性判定', '光度一致性权重', '帧生成源帧率上限',
    '处理分辨率上限', '超分算法', '上采样倍率', '输出分辨率上限', 'RCAS 锐化', 'RCAS 锐度（stops）',
    'RCAS 噪声抑制', '画面叠加信息（OSD）'
  ]) {
    if (!byName[need]) problems.push(`缺少选项：${need}`);
  }
  // 数值项必须全部是滑块，不能再用下拉框
  const numericAsSelect = base.rows.filter((r) =>
    ['帧生成源帧率上限', '处理分辨率上限', '光度一致性权重', '上采样倍率', '输出分辨率上限', 'RCAS 锐度（stops）'].includes(r.name) && r.kind !== 'range'
  );
  if (numericAsSelect.length) problems.push(`数值项仍然是下拉框：${numericAsSelect.map((r) => r.name).join('、')}`);
  const rangeCount = base.rows.filter((r) => r.kind === 'range').length;
  if (rangeCount < 6) problems.push(`滑块只有 ${rangeCount} 个`);
  if (!byName['帧生成算法'] || byName['帧生成算法'].off) problems.push('帧生成默认应开启，算法选项却被置灰');
  if (!/帧生成 .+ · 超分 .+ · 处理上限 \d+p/.test(base.summary || '')) problems.push(`顶部摘要不对：${base.summary}`);
  // 算法专属选项：默认（多假设）不该出现 PatchMatch 的两项
  if (base.pmVisible.some((v) => v)) problems.push('默认算法下仍然显示 PatchMatch 专属选项');
  if (!byName['超分算法'] || !byName['超分算法'].off) problems.push('超分关闭时，超分子项没有被置灰');
  const algoCounts = await page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('#form .row')]
        .filter((r) => ['帧生成算法', '超分算法'].includes(r.querySelector('.name').textContent))
        .map((r) => [r.querySelector('.name').textContent, r.querySelectorAll('select option').length])
    )
  );
  if (algoCounts['帧生成算法'] < 4) problems.push(`帧生成算法只有 ${algoCounts['帧生成算法']} 个`);
  if (algoCounts['超分算法'] < 6) problems.push(`超分算法只有 ${algoCounts['超分算法']} 个`);

  await page.evaluate(() => {
    const row = [...document.querySelectorAll('#form .row')].find((r) => r.querySelector('.name').textContent === '帧生成算法');
    const sel = row.querySelector('select');
    sel.value = 'pm';
    sel.dispatchEvent(new Event('change'));
  });

  await page.evaluate(() => {
    const row = [...document.querySelectorAll('#form .row')].find((r) => r.querySelector('.name').textContent === '启用上采样超分');
    const box = row.querySelector('input[type=checkbox]');
    box.checked = true;
    box.dispatchEvent(new Event('change'));
  });
  await new Promise((r) => setTimeout(r, 150));

  const after = await page.evaluate(() => ({
    store: { ...window.__store },
    summary: document.getElementById('summary').textContent,
    srOff: [...document.querySelectorAll('#form .row')]
      .filter((r) => ['超分算法', '输出分辨率上限', 'RCAS 锐度（stops）'].includes(r.querySelector('.name').textContent))
      .map((r) => r.classList.contains('off')),
    scaleOff: [...document.querySelectorAll('#form .row')]
      .filter((r) => r.querySelector('.name').textContent === '上采样倍率')
      .map((r) => r.classList.contains('off'))
  }));

  if (after.store.interpAlgo !== 'pm') problems.push(`改帧生成算法没有落盘（${after.store.interpAlgo}）`);
  if (!/PatchMatch/.test(after.summary || '')) problems.push(`顶部摘要没有跟着算法变：${after.summary}`);
  const pmShown = await page.evaluate(() =>
    [...document.querySelectorAll('#form .row')]
      .filter((r) => ['PatchMatch 随机搜索振幅', 'PatchMatch 迭代轮数'].includes(r.querySelector('.name').textContent))
      .map((r) => !r.hidden)
  );
  if (!pmShown.every((v) => v)) problems.push('切到 PatchMatch 后专属选项没有出现');
  // ACNet 专属的降噪模型选项：切到 ACNet 才出现
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('#form .row')].find((r) => r.querySelector('.name').textContent === '超分算法');
    const sel = row.querySelector('select');
    sel.value = 'acnetM';
    sel.dispatchEvent(new Event('change'));
  });
  await new Promise((r) => setTimeout(r, 150));
  const acnetShown = await page.evaluate(() => {
    const row = [...document.querySelectorAll('#form .row')].find((r) => r.querySelector('.name').textContent === 'ACNet 降噪模型');
    return row ? !row.hidden : null;
  });
  if (acnetShown !== true) problems.push('切到 ACNet 后降噪模型选项没有出现');
  if (after.store.sr !== true) problems.push('开关超分没有落盘');
  if (after.srOff.some((off) => off)) problems.push('开启超分后，超分子项仍然是灰的');
  // 默认跟随显示像素，手动倍率滑块应当置灰；关掉跟随之后可用
  if (!after.scaleOff[0]) problems.push('跟随显示像素时，手动倍率滑块仍然可用');
  const manual = await page.evaluate(() => {
    const row = [...document.querySelectorAll('#form .row')].find((r) => r.querySelector('.name').textContent === '倍率跟随显示像素');
    const box = row.querySelector('input[type=checkbox]');
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    return null;
  });
  void manual;
  await new Promise((r) => setTimeout(r, 120));
  const scaleOn = await page.evaluate(() =>
    [...document.querySelectorAll('#form .row')]
      .filter((r) => r.querySelector('.name').textContent === '上采样倍率')
      .map((r) => r.classList.contains('off'))[0]
  );
  if (scaleOn) problems.push('关掉跟随显示像素后，手动倍率滑块仍然是灰的');

  const layout = await page.evaluate(() => {
    const bad = [...document.querySelectorAll('#form .row .ctl')].filter((c) => c.getBoundingClientRect().right > window.innerWidth);
    return { overflow: document.body.scrollWidth > window.innerWidth + 1, offscreen: bad.length };
  });
  if (layout.overflow) problems.push('设置页出现横向溢出');
  if (layout.offscreen) problems.push(`有 ${layout.offscreen} 个控件超出窗口`);

  await page.screenshot({ path: path.join(ROOT, 'test', 'out-options.png') });

  await page.click('#reset');
  await new Promise((r) => setTimeout(r, 150));
  const reset = await page.evaluate(() => ({ store: { ...window.__store }, hint: document.getElementById('hint').textContent }));
  if (reset.store.interpAlgo !== 'mh' || reset.store.sr !== false) problems.push(`恢复默认没有生效（${JSON.stringify(reset.store)}）`);
  if (!/恢复.*默认/.test(reset.hint)) problems.push(`恢复默认没有提示（${reset.hint}）`);

  console.log(JSON.stringify({ sections: base.sections, rows: base.rows.length, after: after.store, hint: reset.hint }, null, 1));

  await browser.close();
  server.close();

  if (problems.length) {
    console.error('FAILED:');
    for (const p of problems) console.error(' -', p);
    process.exitCode = 1;
  } else {
    console.log('OPTIONS OK');
  }
})();
