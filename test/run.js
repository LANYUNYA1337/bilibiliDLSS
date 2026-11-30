/* 测试入口：起本地静态服务，用本机 Chrome 跑帧生成算法测试、内容脚本集成测试，并校验 manifest。 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, 'extension');
const PORT = 8123;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png'
};

const CHROME =
  process.env.CHROME_PATH ||
  (process.platform === 'win32'
    ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
    : '/usr/bin/google-chrome');

function serve() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = decodeURIComponent(req.url.split('?')[0]);
      const file = path.join(ROOT, path.normalize(url));
      if (!file.startsWith(ROOT)) {
        res.writeHead(403).end();
        return;
      }
      fs.readFile(file, (err, buf) => {
        if (err) {
          res.writeHead(404).end('not found');
          return;
        }
        res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
        res.end(buf);
      });
    });
    server.on('error', reject);
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

// 多语言与外观：字典完整性、方案覆盖、manifest 的 _locales、CSS 变量换算
function checkI18nAndTheme() {
  const problems = [];
  const nsPath = path.join(EXT, 'src/lib/namespace.js');
  const i18nPath = path.join(EXT, 'src/lib/i18n.js');
  const themePath = path.join(EXT, 'src/lib/theme.js');
  require(nsPath);
  require(themePath);
  require(i18nPath);
  const BFI = globalThis.BFI;
  const { i18n, I18N } = BFI;
  // 字典是运行时按需 fetch 的 JSON：测试这边直接读盘注入
  const locDir = path.join(EXT, 'i18n');
  const files = fs.readdirSync(locDir).filter((n) => n.endsWith('.json'));
  for (const f of files) {
    const code = f.replace(/\.json$/, '');
    I18N[code] = JSON.parse(fs.readFileSync(path.join(locDir, f), 'utf8'));
  }
  const zh = I18N['zh-CN'];
  const en = I18N.en;
  if (!zh || !en) return ['i18n 缺少 zh-CN 或 en 字典'];
  const fileCodes = files.map((f) => f.replace(/\.json$/, '')).sort();
  const listCodes = BFI.LANGS.slice().sort();
  if (fileCodes.join(',') !== listCodes.join(',')) {
    const miss = listCodes.filter((c) => fileCodes.indexOf(c) < 0);
    const extra = fileCodes.filter((c) => listCodes.indexOf(c) < 0);
    problems.push(`语言清单和字典文件对不上（缺 ${miss.join(',') || '无'} / 多 ${extra.join(',') || '无'}）`);
  }
  if (BFI.LANGS.length < 70) problems.push(`语言太少：${BFI.LANGS.length}`);
  for (const code of BFI.LANGS) {
    if (!BFI.I18N_LABELS[code]) problems.push(`语言缺少母语名：${code}`);
  }
  // 每种语言都要覆盖英文的全部键（zh-CN 的算法名沿用 namespace 原文，允许缺 algo.*）
  for (const code of BFI.LANGS) {
    const d = I18N[code];
    if (!d) continue;
    for (const k of Object.keys(en)) {
      if (d[k] === undefined && !(code === 'zh-CN' && k.startsWith('algo.'))) {
        problems.push(`${code} 缺少文案：${k}`);
        if (problems.length > 40) break;
      }
    }
    for (const k of Object.keys(d)) {
      if (!String(d[k]).trim() && !k.endsWith('.desc')) problems.push(`${code} 的空文案：${k}`);
    }
  }
  // RTL 语言要能翻方向
  for (const code of ['ar', 'he', 'fa', 'ur', 'ps']) {
    i18n.setLang(code);
    if (!i18n.rtl()) problems.push(`从右到左没有生效：${code}`);
  }
  i18n.setLang('en');
  if (i18n.rtl()) problems.push('英文被误判成从右到左');
  i18n.setLang('zh-CN');

  // 1) 键集合：zh 是基准，en 必须全覆盖；en 多出来的只允许是 algo.*（覆盖 namespace 里的中文原文）
  for (const k of Object.keys(zh)) if (en[k] === undefined) problems.push(`英文缺少文案：${k}`);
  for (const k of Object.keys(en)) {
    if (zh[k] === undefined && !k.startsWith('algo.')) problems.push(`中文缺少文案：${k}`);
  }
  // 2) 空文案（分区说明允许为空）
  for (const [lang, d] of [['zh-CN', zh], ['en', en]]) {
    for (const k of Object.keys(d)) {
      if (!String(d[k]).trim() && !k.endsWith('.desc')) problems.push(`${lang} 的空文案：${k}`);
    }
  }
  // 3) 英文里不能残留中文（语言名本身除外）
  for (const k of Object.keys(en)) {
    if (k === 'choice.lang.zh-CN') continue;
    if (/[一-鿿]/.test(en[k])) problems.push(`英文文案里还有中文：${k} → ${en[k]}`);
  }
  // 4) 方案里的每个设置项 / 分区 / 下拉选项都有文案
  const optSrc = fs.readFileSync(path.join(EXT, 'src/options/options.js'), 'utf8');
  for (const k of Object.keys(BFI.DEFAULTS)) {
    for (const field of ['label', 'hint']) {
      const key = `row.${k}.${field}`;
      if (!zh[key] || !en[key]) problems.push(`缺文案：${key}`);
    }
  }
  for (const m of optSrc.matchAll(/id: '(\w+)',\s+items:/g)) {
    for (const lang of ['zh-CN', 'en']) {
      if (!I18N[lang][`sec.${m[1]}`]) problems.push(`${lang} 缺分区文案：sec.${m[1]}`);
    }
  }
  for (const m of optSrc.matchAll(/'(choice\.[\w.-]+)'/g)) {
    if (!zh[m[1]] || !en[m[1]]) problems.push(`缺下拉文案：${m[1]}`);
  }
  // 5) 中文算法名必须和 namespace.js 里的原文一致（防止字典和实现各写一套）
  for (const kind of ['interp', 'sr']) {
    const table = kind === 'interp' ? BFI.INTERP_ALGOS : BFI.SR_ALGOS;
    i18n.setLang('zh-CN');
    for (const id of Object.keys(table)) {
      for (const field of ['short', 'label', 'note']) {
        if (i18n.algo(kind, id, field) !== table[id][field]) problems.push(`中文算法文案漂移：${kind}.${id}.${field}`);
      }
    }
    i18n.setLang('en');
    for (const id of Object.keys(table)) {
      for (const field of ['short', 'label', 'note']) {
        if (!en[`algo.${kind}.${id}.${field}`]) problems.push(`英文缺算法文案：algo.${kind}.${id}.${field}`);
      }
    }
  }
  i18n.setLang('zh-CN');

  // 6) manifest 的 _locales 与 __MSG__ 引用
  const raw = fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8');
  if (!/"default_locale"\s*:\s*"zh_CN"/.test(raw)) problems.push('manifest 没有声明 default_locale');
  for (const msg of raw.matchAll(/__MSG_(\w+)__/g)) {
    // 界面语言走 i18n/*.json；manifest 的 _locales 只放扩展名/描述的 zh_CN 与 en
    const chromeLocales = ['zh_CN', 'en'];
    for (const loc of chromeLocales) {
      const f = path.join(EXT, '_locales', loc, 'messages.json');
      if (!fs.existsSync(f)) {
        problems.push(`缺少语言包：_locales/${loc}/messages.json`);
        break;
      }
      const table = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (!table[msg[1]] || !table[msg[1]].message) problems.push(`_locales/${loc} 缺 __MSG_${msg[1]}__`);
    }
  }

  // 6b) 每一种界面语言：键集合、占位符、中文残留、是否真的被加载
  const C = String.fromCharCode;
  const cjk = new RegExp('[' + C(0x4e00) + '-' + C(0x9fff) + ']');
  const chinesePunct = /[，；“”‘’]/;
  const placeholders = (str) =>
    String(str)
      .split('{')
      .slice(1)
      .map((part) => part.split('}')[0])
      .filter((name) => name.length > 0 && name.length < 24);
  const locales = i18n.locales().filter((c) => c !== 'auto' && c !== 'zh-CN');
  const mjson = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
  const contentJs = mjson.content_scripts[0].js;
  const pages = [
    path.join(EXT, 'src/options/options.html'),
    path.join(EXT, 'src/popup/popup.html'),
    path.join(ROOT, 'test/harness/index.html'),
    path.join(ROOT, 'test/harness/content.html'),
    path.join(ROOT, 'test/harness/neural.html')
  ];
  for (const loc of locales) {
    const d = I18N[loc];
    if (!d) {
      problems.push(`语言包没有加载：${loc}`);
      continue;
    }
    if (!BFI.I18N_LABELS || !BFI.I18N_LABELS[loc]) problems.push(`语言 ${loc} 没有自己的显示名`);
    for (const k of Object.keys(zh)) {
      if (d[k] === undefined) problems.push(`[${loc}] 缺少文案：${k}`);
    }
    for (const k of Object.keys(d)) {
      if (zh[k] === undefined && !k.startsWith('algo.')) problems.push(`[${loc}] 多出未知键：${k}`);
    }
    let same = 0;
    for (const [k, v] of Object.entries(d)) {
      if (typeof v !== 'string') {
        problems.push(`[${loc}] ${k} 不是字符串`);
        continue;
      }
      if (!v.trim() && !k.endsWith('.desc')) problems.push(`[${loc}] 空文案：${k}`);
      // 日语本来就要用汉字：只禁止中文标点，并单独检查整包里有假名（见下）
      const han = k !== 'choice.lang.zh-CN' && cjk.test(v);
      if (han && loc !== 'ja' && loc !== 'zh-TW') problems.push(`[${loc}] 残留中文：${k} → ${v}`);
      if (han && loc === 'ja' && chinesePunct.test(v)) problems.push(`[ja] 中文标点：${k} → ${v}`);
      const want = placeholders(zh[k] || '');
      const got = placeholders(v);
      for (const ph of want) {
        if (!got.includes(ph)) problems.push(`[${loc}] ${k} 缺少占位符 {${ph}}`);
      }
      for (const ph of got) {
        if (!want.includes(ph)) problems.push(`[${loc}] ${k} 多出占位符 {${ph}}`);
      }
      if (loc !== 'en' && v === en[k]) same++;
    }
    if (same > Object.keys(zh).length * 0.6) problems.push(`[${loc}] 有 ${same} 条直接照抄英文，像是没翻译`);
    if (loc === 'ja') {
      const kana = new RegExp('[' + C(0x3041) + '-' + C(0x3093) + C(0x30a1) + '-' + C(0x30f6) + ']');
      if (!kana.test(Object.values(d).join(''))) problems.push('ja 里一个假名都没有，像是中文或英文');
    }
  }
  // 语言包改成运行时 fetch：manifest 必须把 i18n/*.json 暴露给页面，脚本里不能再有旧的 src/i18n 引用
  const war = (mjson.web_accessible_resources || []).map((w) => w.resources || []).reduce((a, b) => a.concat(b), []);
  if (!war.includes('i18n/*.json')) problems.push('manifest 的 web_accessible_resources 没有暴露 i18n/*.json');
  for (const file of contentJs) {
    if (/src\/i18n\//.test(file)) problems.push(`manifest 还在注入旧语言包：${file}`);
  }
  for (const page of pages) {
    const html = fs.readFileSync(page, 'utf8');
    if (/i18n\/[a-z-]+\.js/.test(html)) problems.push(`${path.relative(ROOT, page)} 还在引用旧语言包`);
  }
  if (typeof i18n.ensure !== 'function') problems.push('i18n 没有 ensure()，页面无法按需加载字典');

  // 7) 主题变量换算
  const vars = BFI.theme.vars({
    uiAccent: '#00a1d6',
    uiBg: '#101010',
    uiOpacity: 50,
    uiRadius: 14,
    uiGlass: 18,
    uiBgImage: 'data:image/jpeg;base64,AAAA',
    uiBgBlur: 6,
    uiFont: 15,
    uiShadow: 0
  });
  const want = {
    '--bf-accent': '#00a1d6',
    '--bf-panel': 'rgba(16,16,16,0.5)',
    '--bf-radius': '14px',
    '--bf-glass': '18px',
    '--bf-bg-blur': '6px',
    '--bf-font': '15px',
    '--bf-shadow': 'none'
  };
  for (const [k, v] of Object.entries(want)) {
    if (vars[k] !== v) problems.push(`主题变量 ${k} 不对：${vars[k]} ≠ ${v}`);
  }
  if (!/url\("data:image\/jpeg/.test(vars['--bf-bg-image'])) problems.push('背景图没有写进 CSS 变量');
  const clamp = BFI.theme.vars({ uiRadius: 999, uiGlass: -5, uiOpacity: 400 });
  if (clamp['--bf-radius'] !== '24px') problems.push(`圆角没有夹到上限：${clamp['--bf-radius']}`);
  if (clamp['--bf-glass'] !== '0px') problems.push(`玻璃模糊没有夹到下限：${clamp['--bf-glass']}`);
  if (clamp['--bf-panel'] !== 'rgba(21,22,28,1)') problems.push(`不透明度没有夹到 100%：${clamp['--bf-panel']}`);
  const bad = BFI.theme.vars({ uiAccent: 'rgb(1,2,3)', uiBgImage: 'javascript:alert(1)' });
  if (bad['--bf-accent'] !== BFI.DEFAULTS.uiAccent) problems.push('非法颜色没有被拒绝');
  if (bad['--bf-bg-image'] !== 'none') problems.push('非 data:image 的背景图没有被拒绝');
  return problems;
}

function checkManifest() {
  const problems = [];
  const raw = fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8');
  const m = JSON.parse(raw);
  for (const f of m.content_scripts.flatMap((c) => c.js)) {
    if (!fs.existsSync(path.join(EXT, f))) problems.push(`manifest 引用了不存在的文件：${f}`);
  }
  if (!fs.existsSync(path.join(EXT, m.action.default_popup))) problems.push('manifest 的弹窗页面不存在');
  for (const p of Object.values(m.icons || {})) {
    if (!fs.existsSync(path.join(EXT, p))) problems.push(`manifest 的图标不存在：${p}`);
  }
  const last = m.content_scripts[0].js[m.content_scripts[0].js.length - 1];
  if (!last.endsWith('content.js')) problems.push('content.js 必须是最后一个被加载的脚本');
  return problems;
}

// 每种超分算法的期望：PSNR 至少要跟双线性参考打平（参考由浏览器自己放大算出）
const SR_PSNR_SLACK = { lanczos: 0.2, fsr: 0.2, anime4kS: 0.2, anime4kM: 0.2, acnetS: 0.2, acnetM: 0.2 };

function checkSR(results) {
  const problems = [];
  const rows = results.sr || [];
  if (!rows.length) problems.push('超分测试没有跑出结果');
  const seen = new Set(rows.map((r) => r.algo));
  for (const algo of ['lanczos', 'fsr', 'anime4kS', 'anime4kM', 'acnetS', 'acnetM']) {
    if (!seen.has(algo)) problems.push(`超分算法 ${algo} 没有跑`);
  }
  for (const c of rows) {
    const tag = `${c.name} [${c.algo}]`;
    if (c.sharpen) {
      if (!(c.sharpEasu > c.sharpSoft)) problems.push(`${tag}: RCAS 没有起到锐化作用 (${c.sharpEasu} vs 关锐化 ${c.sharpSoft})`);
    }
    if (!(c.sharpEasu >= c.sharpBilinear * 0.95)) problems.push(`${tag}: 放大后比双线性还软 (${c.sharpEasu} vs ${c.sharpBilinear})`);
    const slack = SR_PSNR_SLACK[c.algo] === undefined ? 0.2 : SR_PSNR_SLACK[c.algo];
    if (!(c.psnrEasu > c.psnrBilinear - slack)) problems.push(`${tag}: PSNR 明显低于双线性 (${c.psnrEasu} vs ${c.psnrBilinear})`);
  }
  const neutral = rows.find((r) => r.algo === 'acnetS' && r.name === '超分 320→640' && r.psnrEasu !== undefined && r.acnetMode === 'neutral');
  void neutral;
  // 2 倍那一组里，卷积网络必须明显强过传统核，否则等于白接
  const two = (algo) => rows.find((r) => r.algo === algo && r.name === '超分 320→640');
  const lz = two('lanczos');
  for (const algo of ['anime4kS', 'anime4kM', 'acnetS', 'acnetM']) {
    const c = two(algo);
    if (lz && c && !(c.psnrEasu > lz.psnrEasu + 1.0)) {
      problems.push(`${algo} 没有明显强过 Lanczos (PSNR ${c.psnrEasu} vs ${lz.psnrEasu})`);
    }
  }
  return problems;
}

// 帧生成每档的底线：blend 是基线，其余必须有明显收益
// 实测（480x270 合成用例，MAE 越低越好）：mci 2.75/2.01、bidir 3.92/2.14、mh 2.36/1.75、pm 2.36/1.80
const FLOW_LIMITS = {
  mci: { ratio: 4, mae: 8 },
  bidir: { ratio: 3.5, mae: 10 },
  mh: { ratio: 6, mae: 4 },
  fsr3: { ratio: 5, mae: 5 },
  pm: { ratio: 5, mae: 4 }
};

function checkFlow(results) {
  const problems = [];
  const seen = new Set(results.cases.map((c) => c.algo));
  for (const algo of ['bidir', 'mh', 'fsr3', 'pm']) {
    if (!seen.has(algo)) problems.push(`帧生成算法 ${algo} 没有跑`);
  }
  for (const c of results.cases) {
    const tag = `${c.name} [${c.algo}]`;
    if (c.flowOk !== true) problems.push(`${tag}: 光流位移不对 (测得 ${JSON.stringify(c.flowMeasured)})`);
    const lim = FLOW_LIMITS[c.algo] || { ratio: 3.5, mae: 10 };
    if (!(c.ratio >= lim.ratio)) problems.push(`${tag}: 运动补偿收益不足 (blend/mc = ${c.ratio})`);
    if (!(c.maeMc < lim.mae)) problems.push(`${tag}: 合成帧与真实中间帧差太多 (MAE ${c.maeMc})`);
  }
  // 默认双向档 + 单向档各跑一遍真实时间线
  for (const [label, e] of [
    ['双向', results.engine],
    ['FSR 3 帧生成', results.engineFsr3],
    ['多假设', results.engineMh]
  ]) {
    if (!e) {
      problems.push(`${label}档的引擎测试没有返回结果`);
      continue;
    }
    if (e.composites < 40) problems.push(`${label}档引擎合成帧太少 (${e.composites})`);
    if (!(e.alphaMedian > 0.35 && e.alphaMedian < 0.65)) problems.push(`${label}档合成相位不对 (alpha 中位数 ${e.alphaMedian})`);
    if (e.runsMedian !== 1) problems.push(`${label}档中间帧出现了重影 (亮区分段数中位数 ${e.runsMedian})`);
    if (!(e.stats.outputFps >= 45)) problems.push(`${label}档输出帧率不够 (${e.stats.outputFps})`);
    if (e.stats.inputFps < 26 || e.stats.inputFps > 34) problems.push(`${label}档输入帧率识别不准 (${e.stats.inputFps})`);
    // 30fps 的源 + 上限 30 必须仍然生成新帧（"等于"要生效），上限 24 必须旁路
    if (e.gateAt30 !== true) problems.push(`${label}档：上限设 30 时 30fps 的源被旁路了 (实测 ${e.measuredFps}fps)`);
    if (e.gateAt24 !== false) problems.push(`${label}档：上限设 24 时 30fps 的源仍然生成新帧 (实测 ${e.measuredFps}fps)`);
  }
  return problems;
}

// 运动模糊：四档都必须真的改变画面，且梯度能量下降（是模糊不是加噪）
function checkMB(results) {
  const problems = [];
  const rows = results.mb || [];
  if (rows.length < 4) problems.push(`运动模糊测试没有跑全（${rows.length} 档）`);
  for (const r of rows) {
    if (!(r.diff > 1)) problems.push(`${r.name}: 开启后画面几乎没变 (diff ${r.diff})`);
    if (!(r.gradOn < r.gradOff * 0.98)) problems.push(`${r.name}: 梯度能量没有下降 (${r.gradOn} vs ${r.gradOff})`);
    // 时间线上退回单帧的那些帧也必须带模糊，否则一帧糊一帧清，画面看着像在缩放
    if (r.algo === 'temporal') {
      if (!(r.copyDiff < 0.5)) problems.push(`${r.name}: 子帧累积档不该给单帧加后处理模糊 (diff ${r.copyDiff})`);
    } else {
      if (!(r.copyDiff > 1)) problems.push(`${r.name}: 单帧回退时没有加模糊 (diff ${r.copyDiff})`);
      if (!(r.copyGradOn < r.copyGradOff * 0.98)) {
        problems.push(`${r.name}: 单帧回退的模糊没有生效 (${r.copyGradOn} vs ${r.copyGradOff})`);
      }
    }
  }
  return problems;
}

function checkContent(results) {
  const problems = [];
  const byStep = Object.fromEntries(results.steps.map((s) => [s.step, s]));
  const ov = byStep.overlay;
  if (!ov || !ov.layer) problems.push('内容脚本没有挂上覆盖层');
  else {
    if (!ov.parentIsPlayer) problems.push('覆盖层没有插到播放器父节点里');
    if (!ov.canvasPixels || ov.canvasPixels[0] < 100) problems.push('画布尺寸异常');
  }
  if (!byStep.hud || !byStep.hud.text || !/→/.test(byStep.hud.text)) {
    problems.push(`HUD 没有显示帧率 (${byStep.hud && byStep.hud.text})`);
  }
  const bc = byStep.blurCopy;
  if (!bc) problems.push('没有拿到拷贝路径的渲染状态');
  else if (bc.unblurred > 0) problems.push(`有 ${bc.unblurred}/${bc.calls} 帧走了无模糊的拷贝路径（会一帧糊一帧清）`);
  else if (!bc.calls) {
    const d = bc.decided;
    if (!d) problems.push('没有观察到拷贝路径的渲染');
    else {
      if (d[0] !== false) problems.push('子帧累积档不该给拷贝帧加后处理模糊');
      if (!d[1] || !d[2] || !d[3]) problems.push(`矢量/高斯/径向档的拷贝帧必须带模糊（${JSON.stringify(d)}）`);
    }
  }

  const th = byStep.theme;
  if (!th) problems.push('没有拿到叠加信息的外观状态');
  else {
    if (th.accentVar !== '#22cc88') problems.push(`叠加信息没拿到强调色（${th.accentVar}）`);
    if (th.panelVar !== 'rgba(16,20,24,0.7)') problems.push(`叠加信息的面板底色不对（${th.panelVar}）`);
    if (th.radiusVar !== '16px' || th.radius !== '16px') problems.push(`叠加信息的圆角不对（${th.radiusVar} / ${th.radius}）`);
    if (th.bg !== 'rgba(16, 20, 24, 0.7)') problems.push(`叠加信息的背景色不对（${th.bg}）`);
    if (th.font !== '12px') problems.push(`叠加信息的字号不对（${th.font}）`);
    if (th.liquid !== 'on') problems.push(`太玻璃没有作用到叠加信息（${th.liquid}）`);
  }

  const st = byStep.stats && byStep.stats.stats;
  if (!st || !st.ok) problems.push('bfi:stats 消息没有得到响应');
  else if (!(st.inputFps >= 25 && st.inputFps <= 35)) problems.push(`统计里的输入帧率不对 (${st.inputFps})`);
  const pc = byStep.afterPresetChange;
  if (!pc || !pc.settings || pc.settings.flowQuality !== 'fast') problems.push(`切换光流档位没有生效 (${pc && pc.settings && pc.settings.flowQuality})`);
  const expect = [
    ['afterInterpPm', (s) => s.interpAlgo === 'pm', '切到 PatchMatch'],
    ['afterSrLanczos', (s) => s.interpAlgo === 'bidir' && s.sr === true && s.srAlgo === 'lanczos', '开超分并切到 Lanczos']
  ];
  for (const [step, ok, label] of expect) {
    const st = byStep[step];
    if (!st || !st.settings) problems.push(`${label}后没有拿到统计`);
    else if (!ok(st.settings)) problems.push(`${label}没有生效 (${JSON.stringify({ algo: st.settings.interpAlgo, sr: st.settings.sr, srAlgo: st.settings.srAlgo })})`);
    else if (!st.size || st.size[0] !== 480 || st.size[1] !== 270) problems.push(`${label}后几何被改坏了 (${st.size})`);
  }
  const dis = byStep.afterDisable;
  if (!dis || dis.display !== 'none') problems.push('关闭开关后画布没有隐藏');
  return problems;
}

(async () => {
  const server = await serve();
  let browser;
  const problems = [...checkManifest(), ...checkI18nAndTheme()];
  try {
    browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: true,
      args: [
        '--no-sandbox',
        '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist',
        '--autoplay-policy=no-user-gesture-required',
        '--mute-audio',
        '--window-size=900,700',
        // 后台标签页会把定时器压到 1Hz，合成视频就只剩几帧，帧率测试必然误判
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding'
      ]
    });

    const flowPage = await browser.newPage();
    flowPage.on('pageerror', (e) => console.log(`[flow pageerror] ${e.message}`));
    await flowPage.goto(`http://127.0.0.1:${PORT}/test/harness/index.html`, { waitUntil: 'load' });
    const flow = await flowPage.evaluate(() => window.runTests());
    await flowPage.close();
    // 每档实时时间线单独开一个页面：同页连跑三档时后两档会被前面的 GPU 负载拖慢
    for (const [key, algo] of [['engine', 'default'], ['engineFsr3', 'fsr3'], ['engineMh', 'mh']]) {
      const p = await browser.newPage();
      await p.bringToFront();
      p.on('pageerror', (e) => console.log(`[engine ${algo} pageerror] ${e.message}`));
      await p.goto(`http://127.0.0.1:${PORT}/test/harness/index.html?engine=${algo}`, { waitUntil: 'load' });
      const r = await p.evaluate(() => window.runTests());
      if (r.error) problems.push(`引擎测试(${algo})崩溃：${r.error}`);
      flow[key] = r.engine;
      await p.close();
    }
    if (flow.proc) {
      const p = flow.proc;
      const eq = (a, w, h) => a && a.w === w && a.h === h;
      if (!eq(p.full, 1920, 1080)) problems.push(`默认没有按源分辨率处理（${JSON.stringify(p.full)}）`);
      if (!eq(p.capped, 996, 560)) problems.push(`随窗口降分辨率没生效（${JSON.stringify(p.capped)}）`);
      if (!eq(p.srNoCap, 1920, 1080)) problems.push(`开超分时不该按窗口缩（${JSON.stringify(p.srNoCap)}）`);
      if (!eq(p.sliderCap, 1920, 1080)) problems.push(`处理分辨率上限没有封顶（${JSON.stringify(p.sliderCap)}）`);
      if (!eq(p.bigWindow, 1920, 1080)) problems.push(`窗口比视频大时不该缩（${JSON.stringify(p.bigWindow)}）`);
    } else if (!flow.error) {
      problems.push('没有拿到处理分辨率测试结果');
    }

    if (flow.orient) {
      for (const o of flow.orient) {
        if (!o.ok) problems.push(`输出朝向不对（${o.mode}）：左上 ${o.tl} / 右上 ${o.tr} / 左下 ${o.bl} / 右下 ${o.br}`);
      }
      if (flow.orient.length < 4) problems.push(`朝向用例没跑全（${flow.orient.length} 条）`);
    } else if (!flow.error) {
      problems.push('没有拿到朝向测试结果');
    }

    console.log('=== 帧生成算法 ===');
    console.log(JSON.stringify(flow.cases, null, 1));
    console.log('=== 运动模糊 ===');
    console.log(JSON.stringify(flow.mb, null, 1));
    console.log('=== 超分 ===');
    console.log(JSON.stringify(flow.sr, null, 1));
    console.log(JSON.stringify(flow.engine, null, 1));
    console.log(JSON.stringify(flow.engineFsr3, null, 1));
    console.log(JSON.stringify(flow.engineMh, null, 1));
    if (flow.error) problems.push(`算法测试崩溃：${flow.error}`);
    else problems.push(...checkFlow(flow), ...checkSR(flow), ...checkMB(flow));

    const contentPage = await browser.newPage();
    contentPage.on('pageerror', (e) => console.log(`[content pageerror] ${e.message}`));
    await contentPage.goto(`http://127.0.0.1:${PORT}/test/harness/content.html`, { waitUntil: 'load' });
    const content = await contentPage.evaluate(() => window.runContentTest());
    console.log('=== 内容脚本 ===');
    console.log(JSON.stringify(content, null, 1));
    if (content.error) problems.push(`内容脚本测试崩溃：${content.error}`);
    else problems.push(...checkContent(content));

    await contentPage.screenshot({ path: path.join(ROOT, 'test', 'out-content.png') });
  } catch (e) {
    console.error(e);
    problems.push(`运行异常：${e.message}`);
  } finally {
    if (browser) await browser.close();
    server.close();
  }

  if (problems.length) {
    console.error('\nFAILED:');
    for (const p of problems) console.error(' -', p);
    process.exitCode = 1;
  } else {
    console.log('\nALL CHECKS PASSED');
  }
})();
