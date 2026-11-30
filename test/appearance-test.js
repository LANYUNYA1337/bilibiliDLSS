/* 外观与多语言测试：起设置页，改颜色/圆角/玻璃/太玻璃/背景图/字号，
   检查 CSS 变量、计算样式与落盘；再切到英文检查整页文案与摘要。 */
'use strict';

const path = require('path');
const http = require('http');
const fs = require('fs');
const puppeteer = require('puppeteer-core');

const ROOT = path.join(__dirname, '..');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 8131;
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
    args: ['--no-sandbox', '--window-size=780,980']
  });

  const problems = [];
  const errs = [];
  const page = await browser.newPage();
  page.on('pageerror', (e) => errs.push(e.message));
  await page.setViewport({ width: 720, height: 940, deviceScaleFactor: 1.5 });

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

  const setCtl = (name, kind, value) =>
    page.evaluate(
      (name, kind, value) => {
        const row = [...document.querySelectorAll('#form .row')].find(
          (r) => r.querySelector('.name').textContent === name
        );
        if (!row) return false;
        const sel =
          kind === 'select' ? 'select'
            : kind === 'bool' ? 'input[type=checkbox]'
            : kind === 'color' ? 'input[type=color]'
            : 'input[type=range]';
        const el = row.querySelector(sel);
        if (!el) return false;
        if (kind === 'bool') el.checked = value;
        else el.value = String(value);
        if (kind === 'range') {
          el.dispatchEvent(new Event('input'));
          el.dispatchEvent(new Event('change'));
        } else {
          el.dispatchEvent(new Event('change'));
        }
        return true;
      },
      name,
      kind,
      value
    );

  // 1) 控件种类：颜色项必须是取色器，背景图必须是文件选择，数值项必须是滑块
  const kinds = await page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('#form .row')]
        .filter((r) =>
          ['强调色', '面板底色', '背景图片', '圆角', '磨砂玻璃', '面板不透明度', '字号', '阴影', '背景图片模糊'].includes(
            r.querySelector('.name').textContent
          )
        )
        .map((r) => [
          r.querySelector('.name').textContent,
          r.querySelector('input[type=color]') ? 'color'
            : r.querySelector('input[type=file]') ? 'image'
            : r.querySelector('input[type=range]') ? 'range'
            : 'other'
        ])
    )
  );
  if (kinds['强调色'] !== 'color' || kinds['面板底色'] !== 'color') problems.push(`颜色项不是取色器：${JSON.stringify(kinds)}`);
  if (kinds['背景图片'] !== 'image') problems.push('背景图片没有文件选择框');
  for (const k of ['圆角', '磨砂玻璃', '面板不透明度', '字号', '阴影', '背景图片模糊']) {
    if (kinds[k] !== 'range') problems.push(`${k} 不是滑块`);
  }

  // 2) 逐项改值，检查 CSS 变量 + 计算样式 + storage
  for (const [name, kind, value] of [
    ['强调色', 'color', '#22cc88'],
    ['圆角', 'range', 18],
    ['磨砂玻璃', 'range', 20],
    ['太玻璃（液态玻璃）', 'bool', true],
    ['背景图片模糊', 'range', 8],
    ['字号', 'range', 16],
    ['阴影', 'range', 0],
    ['过渡动画', 'bool', false],
    ['面板不透明度', 'range', 40]
  ]) {
    if (!(await setCtl(name, kind, value))) problems.push(`找不到控件：${name}`);
  }
  await new Promise((r) => setTimeout(r, 250));

  const look = await page.evaluate(() => {
    const root = document.documentElement;
    const cs = getComputedStyle(root);
    const row = document.querySelector('#form .row');
    const rowCs = getComputedStyle(row);
    const box = row.querySelector('input[type=checkbox]');
    return {
      store: { ...window.__store },
      accent: cs.getPropertyValue('--bf-accent').trim(),
      radius: cs.getPropertyValue('--bf-radius').trim(),
      glass: cs.getPropertyValue('--bf-glass').trim(),
      font: cs.getPropertyValue('--bf-font').trim(),
      bgBlur: cs.getPropertyValue('--bf-bg-blur').trim(),
      rowRadius: rowCs.borderRadius,
      blur: rowCs.backdropFilter || rowCs.webkitBackdropFilter,
      shadow: rowCs.boxShadow,
      liquid: root.dataset.liquid,
      anim: root.dataset.anim,
      gradient: rowCs.backgroundImage,
      pageFont: getComputedStyle(document.body).fontSize,
      panel: rowCs.backgroundColor,
      switchBg: box ? getComputedStyle(box).backgroundColor : ''
    };
  });
  if (look.store.uiAccent !== '#22cc88') problems.push(`强调色没有落盘：${look.store.uiAccent}`);
  if (look.accent !== '#22cc88') problems.push(`强调色没有写进 CSS 变量：${look.accent}`);
  if (look.switchBg !== 'rgb(34, 204, 136)') problems.push(`开关没跟着强调色变：${look.switchBg}`);
  if (look.store.uiRadius !== 18 || look.rowRadius !== '18px') problems.push(`圆角没生效：${look.store.uiRadius} / ${look.rowRadius}`);
  // 太玻璃会把模糊半径乘 1.6（20 → 32），变量本身必须还是 20px
  if (look.store.uiGlass !== 20 || look.glass !== '20px' || !(look.blur || '').includes('blur(32px)')) {
    problems.push(`磨砂玻璃没生效：${look.glass} / ${look.blur}`);
  }
  if (look.liquid !== 'on') problems.push('太玻璃没有切到 on');
  if (!(look.gradient || '').includes('linear-gradient')) problems.push('太玻璃没有加上高光渐变');
  if (look.store.uiBgBlur !== 8 || look.bgBlur !== '8px') problems.push(`背景图模糊没生效：${look.bgBlur}`);
  if (look.store.uiFont !== 16 || look.font !== '16px' || look.pageFont !== '16px') problems.push(`字号没生效：${look.font} / ${look.pageFont}`);
  if (look.store.uiShadow !== 0 || look.shadow !== 'none') problems.push(`阴影没关掉：${look.shadow}`);
  if (look.anim !== 'off') problems.push('过渡动画没有关闭');
  if (look.store.uiOpacity !== 40) problems.push(`不透明度没有落盘：${look.store.uiOpacity}`);
  if (!look.panel.startsWith('rgba(21, 22, 28,')) problems.push(`面板底色没跟上设置：${look.panel}`);

  // 3) 对比度：面板底色变浅，面板上的字必须跟着变深（深色面板配浅色字）
  await setCtl('面板底色', 'color', '#f2f2f2');
  await new Promise((r) => setTimeout(r, 200));
  const lightPanel = await page.evaluate(() => {
    const cs = getComputedStyle(document.querySelector('#form .row'));
    return {
      color: cs.color,
      bg: cs.backgroundColor,
      hint: getComputedStyle(document.querySelector('#form .row .hint')).color
    };
  });
  if (lightPanel.color !== 'rgb(20, 22, 28)') problems.push(`浅色面板上的字没有变深：${lightPanel.color}`);
  if (!lightPanel.bg.startsWith('rgba(242, 242, 242,')) problems.push(`浅色面板底色不对：${lightPanel.bg}`);
  await setCtl('面板底色', 'color', '#15161c');
  await new Promise((r) => setTimeout(r, 200));
  const darkPanel = await page.evaluate(() => getComputedStyle(document.querySelector('#form .row')).color);
  if (darkPanel !== 'rgb(242, 244, 248)') problems.push(`深色面板上的字没有变浅：${darkPanel}`);

  // 3) 背景图片：上传 → 压成 JPEG data URL → 写进变量与缩略图；清除后回到 none
  const fileInput = await page.$('input[type=file]');
  if (!fileInput) problems.push('背景图片没有文件输入');
  else {
    await fileInput.uploadFile(path.join(ROOT, 'extension', 'icons', 'icon128.png'));
    await new Promise((r) => setTimeout(r, 700));
    const img = await page.evaluate(() => {
      const row = [...document.querySelectorAll('#form .row')].find(
        (r) => r.querySelector('.name').textContent === '背景图片'
      );
      return {
        store: window.__store.uiBgImage || '',
        css: getComputedStyle(document.documentElement).getPropertyValue('--bf-bg-image').trim(),
        thumb: row ? getComputedStyle(row.querySelector('.thumb')).backgroundImage : ''
      };
    });
    if (!img.store.startsWith('data:image/jpeg;base64,')) problems.push(`背景图没有压成 JPEG：${img.store.slice(0, 32)}`);
    if (img.store.length > 1000000) problems.push(`背景图太大（${img.store.length} 字节）`);
    if (!img.css.startsWith('url("data:image/jpeg')) problems.push(`背景图没有写进 CSS 变量：${img.css.slice(0, 32)}`);
    if (!img.thumb.includes('data:image/jpeg')) problems.push('背景图没有显示缩略图');

    await page.evaluate(() => {
      const row = [...document.querySelectorAll('#form .row')].find(
        (r) => r.querySelector('.name').textContent === '背景图片'
      );
      row.querySelector('button.ghost.mini').click();
    });
    await new Promise((r) => setTimeout(r, 250));
    const cleared = await page.evaluate(() => ({
      store: window.__store.uiBgImage,
      css: getComputedStyle(document.documentElement).getPropertyValue('--bf-bg-image').trim()
    }));
    if (cleared.store !== '' || cleared.css !== 'none') problems.push(`清除背景图没有生效：${JSON.stringify(cleared)}`);
  }

  // 4) 语言：切到英文，标题 / 分区 / 选项名 / 摘要都要换；再切回中文
  if (!(await setCtl('界面语言', 'select', 'en'))) problems.push('找不到语言选项');
  await new Promise((r) => setTimeout(r, 300));
  const english = await page.evaluate(() => ({
    lang: document.documentElement.lang,
    store: window.__store.lang,
    title: document.title,
    sections: [...document.querySelectorAll('#form section h2')].map((h) => h.textContent),
    rows: [...document.querySelectorAll('#form .row .name')].map((n) => n.textContent),
    summary: document.getElementById('summary').textContent,
    h1: document.querySelector('h1').textContent,
    reset: document.getElementById('reset').textContent,
    subtitle: document.querySelector('.sub').textContent
  }));
  if (english.store !== 'en' || english.lang !== 'en') problems.push(`语言没有切到英文：${english.store} / ${english.lang}`);
  if (!english.title.includes('Settings')) problems.push(`英文标题不对：${english.title}`);
  if (english.sections.join('|') !== 'Frame generation|Motion blur|Upscaling|On-screen display|Appearance') {
    problems.push(`英文分区不对：${english.sections.join(' / ')}`);
  }
  for (const need of [
    'Accent colour', 'Corner radius', 'Frosted glass', 'Liquid glass', 'Background image',
    'Frame generation algorithm', 'Enable motion blur', 'Interface language'
  ]) {
    if (!english.rows.includes(need)) problems.push(`英文界面缺少：${need}`);
  }
  if (!/Frame gen .+ · SR .+ · cap \d+p/.test(english.summary)) problems.push(`英文摘要不对：${english.summary}`);
  if (/[\u4e00-\u9fff]/.test(english.rows.join('') + english.reset + english.subtitle)) problems.push('英文界面里还有中文');
  if (english.h1 !== 'BiliFrameBoost') problems.push(`英文标题栏不对：${english.h1}`);

  if (!(await setCtl('Interface language', 'select', 'zh-CN'))) problems.push('英文界面下找不到语言选项');
  await new Promise((r) => setTimeout(r, 300));
  const back = await page.evaluate(() => ({
    lang: document.documentElement.lang,
    first: document.querySelector('#form .row .name').textContent,
    sections: [...document.querySelectorAll('#form section h2')].map((h) => h.textContent).join('|'),
    title: document.title
  }));
  if (back.lang !== 'zh-CN' || back.first !== '扩展启用') problems.push(`切回中文没有生效：${JSON.stringify(back)}`);
  if (back.sections !== '帧生成|运动模糊|上采样超分|画面叠加|界面外观') problems.push(`中文分区不对：${back.sections}`);
  if (!back.title.includes('设置')) problems.push(`中文标题不对：${back.title}`);

  // 4b) 语言下拉要有全部支持的语言（70+），且切到俄语整页变成俄文
  const langCount = await page.evaluate(() => {
    const row = [...document.querySelectorAll('#form .row')].find((r) => r.querySelector('.name').textContent === '界面语言');
    const sel = row && row.querySelector('select');
    return sel ? [...sel.options].map((o) => o.textContent) : [];
  });
  if (langCount.length < 70) problems.push(`语言下拉只有 ${langCount.length} 种：${langCount.join(' / ')}`);
  for (const need of ['Русский', 'Deutsch', '日本語', '한국어', 'Português', 'Italiano', 'Français', 'Español', '繁體中文', 'العربية', 'हिन्दी', 'Kiswahili']) {
    if (!langCount.includes(need)) problems.push(`语言下拉缺少：${need}`);
  }
  if (!(await setCtl('界面语言', 'select', 'ru'))) problems.push('找不到语言选项（ru）');
  await new Promise((r) => setTimeout(r, 700));
  const ru = await page.evaluate(() => ({
    lang: document.documentElement.lang,
    first: document.querySelector('#form .row .name').textContent,
    sections: [...document.querySelectorAll('#form section h2')].map((h) => h.textContent).join('|'),
    summary: document.getElementById('summary').textContent
  }));
  if (ru.lang !== 'ru') problems.push(`切到俄语没有生效：${ru.lang}`);
  if (/[一-龥]/.test(ru.first + ru.sections + ru.summary)) problems.push(`俄语界面里还有中文：${ru.first} / ${ru.sections}`);
  // 切回中文：按选项值找语言下拉，避免依赖某种语言的选项名
  const backToZh = await page.evaluate(() => {
    const sel = [...document.querySelectorAll('#form select')].find((s) =>
      [...s.options].some((o) => o.value === 'zh-CN')
    );
    if (!sel) return false;
    sel.value = 'zh-CN';
    sel.dispatchEvent(new Event('change'));
    return true;
  });
  if (!backToZh) problems.push('俄语界面下找不到语言选项');
  await new Promise((r) => setTimeout(r, 300));

  // 4c) 每种语言都要能正常排版：不能横向溢出、控件不能被挤出窗口
  const overflowByLang = {};
  for (const code of ['de', 'fr', 'es', 'ru', 'ja', 'ko', 'pt', 'it', 'en', 'zh-CN']) {
    const ok = await page.evaluate((code) => {
      const sel = [...document.querySelectorAll('#form select')].find((s) =>
        [...s.options].some((o) => o.value === 'zh-CN')
      );
      if (!sel) return false;
      sel.value = code;
      sel.dispatchEvent(new Event('change'));
      return true;
    }, code);
    if (!ok) {
      problems.push(`找不到语言下拉（${code}）`);
      continue;
    }
    await new Promise((r) => setTimeout(r, 90));
    overflowByLang[code] = await page.evaluate(() => ({
      overflow: document.body.scrollWidth > window.innerWidth + 1,
      offscreen: [...document.querySelectorAll('#form .row .ctl')].filter(
        (c) => c.getBoundingClientRect().right > window.innerWidth + 1
      ).length
    }));
    if (overflowByLang[code].overflow) problems.push(`语言 ${code} 下页面横向溢出`);
    if (overflowByLang[code].offscreen) problems.push(`语言 ${code} 下有 ${overflowByLang[code].offscreen} 个控件超出窗口`);
  }
  await page.evaluate(() => {
    const sel = [...document.querySelectorAll('#form select')].find((s) =>
      [...s.options].some((o) => o.value === 'zh-CN')
    );
    sel.value = 'zh-CN';
    sel.dispatchEvent(new Event('change'));
  });
  await new Promise((r) => setTimeout(r, 150));

  // 5) 布局：不能横向溢出
  const layout = await page.evaluate(() => ({
    overflow: document.body.scrollWidth > window.innerWidth + 1,
    offscreen: [...document.querySelectorAll('#form .row .ctl')].filter((c) => c.getBoundingClientRect().right > window.innerWidth).length
  }));
  if (layout.overflow) problems.push('设置页出现横向溢出');
  if (layout.offscreen) problems.push(`有 ${layout.offscreen} 个控件超出窗口`);

  // 留着定制后的外观截图，滚到「界面外观」分区
  await page.evaluate(() => {
    const sec = [...document.querySelectorAll('#form section')].find((s) => /界面外观/.test(s.querySelector('h2').textContent));
    if (sec) sec.scrollIntoView({ block: 'start' });
  });
  await new Promise((r) => setTimeout(r, 200));
  await page.screenshot({ path: path.join(ROOT, 'test', 'out-appearance.png') });

  // 6) 恢复默认：外观回默认值，界面语言保留
  await page.click('#reset');
  await new Promise((r) => setTimeout(r, 250));
  const reset = await page.evaluate(() => ({ ...window.__store }));
  if (reset.uiAccent !== '#fb7299' || reset.uiLiquid !== false || reset.uiRadius !== 10 || reset.uiFont !== 13) {
    problems.push(`外观没有恢复默认：${JSON.stringify(reset)}`);
  }
  if (reset.lang !== 'zh-CN') problems.push(`恢复默认不该改界面语言：${reset.lang}`);

  if (errs.length) problems.push(`设置页有 JS 错误：${errs[0]}`);

  console.log(JSON.stringify({ kinds, look: { accent: look.accent, radius: look.radius, glass: look.glass, liquid: look.liquid }, englishSections: english.sections, summary: english.summary }, null, 1));

  await browser.close();
  server.close();

  if (problems.length) {
    console.error('FAILED:');
    for (const p of problems) console.error(' -', p);
    process.exitCode = 1;
  } else {
    console.log('APPEARANCE OK');
  }
})();
