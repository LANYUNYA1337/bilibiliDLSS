// 生成新的 i18n.js：字典改为按需 fetch i18n/<code>.json
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dir = path.join(root, 'extension/i18n');
const codes = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.replace('.json', ''));

// 母语名
const LABELS = {
  af: 'Afrikaans', am: 'አማርኛ', ar: 'العربية', az: 'Azərbaycan dili', be: 'Беларуская', bg: 'Български',
  bn: 'বাংলা', ca: 'Català', cs: 'Čeština', da: 'Dansk', de: 'Deutsch', el: 'Ελληνικά', en: 'English',
  es: 'Español', et: 'Eesti', fa: 'فارسی', fi: 'Suomi', fil: 'Filipino', fr: 'Français', ga: 'Gaeilge',
  gu: 'ગુજરાતી', ha: 'Hausa', he: 'עברית', hi: 'हिन्दी', hr: 'Hrvatski', hu: 'Magyar', hy: 'Հայերեն',
  id: 'Bahasa Indonesia', is: 'Íslenska', it: 'Italiano', ja: '日本語', ka: 'ქართული', kk: 'Қазақша',
  km: 'ខ្មែរ', kn: 'ಕನ್ನಡ', ko: '한국어', ku: 'Kurdî', lo: 'ລາວ', lt: 'Lietuvių', lv: 'Latviešu',
  mk: 'Македонски', ml: 'മലയാളം', mn: 'Монгол', mr: 'मराठी', ms: 'Bahasa Melayu', mt: 'Malti',
  my: 'မြန်မာ', nb: 'Norsk bokmål', ne: 'नेपाली', nl: 'Nederlands', pa: 'ਪੰਜਾਬੀ', pl: 'Polski',
  ps: 'پښتو', pt: 'Português', ro: 'Română', ru: 'Русский', si: 'සිංහල', sk: 'Slovenčina',
  sl: 'Slovenščina', so: 'Soomaali', sq: 'Shqip', sr: 'Српски', sv: 'Svenska', sw: 'Kiswahili',
  ta: 'தமிழ்', te: 'తెలుగు', th: 'ไทย', tr: 'Türkçe', uk: 'Українська', ur: 'اردو', uz: 'Oʻzbekcha',
  vi: 'Tiếng Việt', yo: 'Yorùbá', 'zh-CN': '简体中文', 'zh-TW': '繁體中文', zu: 'isiZulu'
};

const missing = codes.filter((c) => !LABELS[c]);
if (missing.length) throw new Error('缺母语名：' + missing.join(','));

// 排序：英文、简繁中文靠前，其余按字母序
const PRIORITY = ['en', 'zh-CN', 'zh-TW'];
const ORDER = PRIORITY.concat(codes.filter((c) => PRIORITY.indexOf(c) < 0).sort());

const lines = [];
lines.push('/* 多语言：字典按需从 i18n/<code>.json 加载，只取当前语言与英文兜底。');
lines.push('   70+ 种语言如果都当内容脚本注入，每个页面要多解析近 1MB 脚本，所以改成运行时 fetch。');
lines.push('   缺键时回退英文，再缺就原样显示键名。算法名沿用 en 字典里的英文写法。 */');
lines.push('(function () {');
lines.push("  'use strict';");
lines.push('');
lines.push('  const BFI = (globalThis.BFI = globalThis.BFI || {});');
lines.push('');
lines.push('  BFI.I18N = BFI.I18N || {};');
lines.push("  BFI.FALLBACK_LOCALE = 'en';");
lines.push('');
lines.push('  // 支持的语言（选择框按这个顺序排，母语名不翻译）');
lines.push('  BFI.LANGS = [' + ORDER.map((c) => "'" + c + "'").join(', ') + '];');
lines.push('  BFI.I18N_LABELS = { ' + ORDER.map((c) => "'" + c + "': '" + LABELS[c] + "'").join(', ') + ' };');
lines.push('');
lines.push('  // 从右往左书写');
lines.push("  const RTL = { ar: 1, he: 1, fa: 1, ur: 1, ps: 1 };");
lines.push('  // 地区变体 → 语言');
lines.push('  const REGION = {');
lines.push("    'zh-hant': 'zh-TW', 'zh-tw': 'zh-TW', 'zh-hk': 'zh-TW', 'zh-mo': 'zh-TW',");
lines.push("    'zh-hans': 'zh-CN', 'zh-cn': 'zh-CN', 'zh-sg': 'zh-CN',");
lines.push("    'nn': 'nb', 'nb-no': 'nb', 'no': 'nb', 'pt-br': 'pt', 'pt-pt': 'pt', 'fil-ph': 'fil'");
lines.push('  };');
lines.push('');
lines.push('  const pending = {};');
lines.push('  let current = BFI.FALLBACK_LOCALE;');
lines.push('');
lines.push('  function urlFor(code) {');
lines.push('    try {');
lines.push("      return chrome.runtime.getURL('i18n/' + code + '.json');");
lines.push('    } catch (e) {');
lines.push('      return null;');
lines.push('    }');
lines.push('  }');
lines.push('');
lines.push('  function load(code) {');
lines.push('    if (BFI.I18N[code]) return Promise.resolve(BFI.I18N[code]);');
lines.push('    if (pending[code]) return pending[code];');
lines.push('    const url = urlFor(code);');
lines.push("    if (!url || typeof fetch !== 'function') return Promise.resolve(null);");
lines.push('    pending[code] = fetch(url)');
lines.push('      .then((r) => (r.ok ? r.json() : null))');
lines.push('      .then((d) => {');
lines.push('        if (d) BFI.I18N[code] = d;');
lines.push('        return d;');
lines.push('      })');
lines.push('      .catch(() => null);');
lines.push('    return pending[code];');
lines.push('  }');
lines.push('');
lines.push('  const i18n = {');
lines.push("    /** 选择框里的语言列表：auto + 所有支持的语言 */");
lines.push("    locales() {");
lines.push("      return ['auto'].concat(BFI.LANGS);");
lines.push('    },');
lines.push('');
lines.push('    label(code) {');
lines.push("      return (BFI.I18N_LABELS && BFI.I18N_LABELS[code]) || code;");
lines.push('    },');
lines.push('');
lines.push('    /** 设置值或浏览器语言 → 清单里的语言码 */');
lines.push('    resolve(setting) {');
lines.push('      if (BFI.LANGS.indexOf(setting) >= 0) return setting;');
lines.push("      let nav = 'en';");
lines.push('      try {');
lines.push('        nav = (navigator.languages && navigator.languages[0]) || navigator.language || "en";');
lines.push('      } catch (e) {');
lines.push('        nav = "en";');
lines.push('      }');
lines.push('      const full = String(nav).toLowerCase();');
lines.push('      if (REGION[full]) return REGION[full];');
lines.push('      for (const c of BFI.LANGS) if (c.toLowerCase() === full) return c;');
lines.push("      const prefix = full.split('-')[0];");
lines.push('      if (REGION[prefix]) return REGION[prefix];');
lines.push("      for (const c of BFI.LANGS) if (c.toLowerCase().split('-')[0] === prefix) return c;");
lines.push("      return 'en';");
lines.push('    },');
lines.push('');
lines.push('    /** 加载字典（英文兜底 + 目标语言），然后切过去。所有入口在渲染前都要 await 它。 */');
lines.push('    ensure(setting) {');
lines.push('      const code = i18n.resolve(setting);');
lines.push('      return Promise.all([load(BFI.FALLBACK_LOCALE), load(code)]).then(() => {');
lines.push('        i18n.setLang(code);');
lines.push('        return code;');
lines.push('      });');
lines.push('    },');
lines.push('');
lines.push('    setLang(setting) {');
lines.push('      current = i18n.resolve(setting);');
lines.push("      if (typeof document !== 'undefined' && document.documentElement) {");
lines.push('        document.documentElement.lang = current;');
lines.push('        document.documentElement.dataset.lang = current;');
lines.push("        document.documentElement.dir = RTL[current.split('-')[0]] ? 'rtl' : 'ltr';");
lines.push('      }');
lines.push('      return current;');
lines.push('    },');
lines.push('');
lines.push('    lang() {');
lines.push('      return current;');
lines.push('    },');
lines.push('');
lines.push('    rtl() {');
lines.push("      return !!RTL[current.split('-')[0]];");
lines.push('    },');
lines.push('');
lines.push('    dict(lang) {');
lines.push('      return BFI.I18N[lang || current] || BFI.I18N[BFI.FALLBACK_LOCALE] || {};');
lines.push('    },');
lines.push('');
lines.push('    has(key, lang) {');
lines.push('      return i18n.dict(lang)[key] !== undefined;');
lines.push('    },');
lines.push('');
lines.push('    t(key, vars) {');
lines.push('      let s = i18n.dict()[key];');
lines.push('      if (s === undefined) s = i18n.dict(BFI.FALLBACK_LOCALE)[key];');
lines.push('      if (s === undefined) return key;');
lines.push('      if (vars) {');
lines.push("        for (const k of Object.keys(vars)) s = s.split('{' + k + '}').join(String(vars[k]));");
lines.push('      }');
lines.push('      return s;');
lines.push('    },');
lines.push('');
lines.push('    /** 算法短名 / 全名 / 说明：有翻译用翻译，没有就用 namespace 里的原文。 */');
lines.push('    algo(kind, id, field) {');
lines.push('      const key = `algo.${kind}.${id}.${field}`;');
lines.push('      if (i18n.has(key)) return i18n.t(key);');
lines.push("      const table = kind === 'interp' ? BFI.INTERP_ALGOS : BFI.SR_ALGOS;");
lines.push("      const src = table && table[id];");
lines.push('      return (src && src[field]) || id;');
lines.push('    },');
lines.push('');
lines.push('    flow(id, short) {');
lines.push("      if (i18n.has('algo.flow.' + id)) return i18n.t('algo.flow.' + id);");
lines.push("      return short ? (BFI.FLOW_SHORT[id] || id) : (BFI.FLOW_LABEL[id] || id);");
lines.push('    },');
lines.push('');
lines.push('    /** 把 [data-i18n] / [data-i18n-title] / [data-i18n-aria] 填上文案。 */');
lines.push('    apply(root) {');
lines.push('      const scope = root || document;');
lines.push('      if (!scope.querySelectorAll) return;');
lines.push("      for (const n of scope.querySelectorAll('[data-i18n]')) n.textContent = i18n.t(n.dataset.i18n);");
lines.push("      for (const n of scope.querySelectorAll('[data-i18n-title]')) n.title = i18n.t(n.dataset.i18nTitle);");
lines.push("      for (const n of scope.querySelectorAll('[data-i18n-aria]')) n.setAttribute('aria-label', i18n.t(n.dataset.i18nAria));");
lines.push('    }');
lines.push('  };');
lines.push('');
lines.push('  BFI.i18n = i18n;');
lines.push("  if (typeof navigator !== 'undefined') i18n.setLang('auto');");
lines.push('})();');

fs.writeFileSync(path.join(root, 'extension/src/lib/i18n.js'), lines.join('\n') + '\n');
console.log('wrote i18n.js', lines.length, 'lines; languages', ORDER.length);
