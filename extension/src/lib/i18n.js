/* 多语言：字典按需从 i18n/<code>.json 加载，只取当前语言与英文兜底。
   70+ 种语言如果都当内容脚本注入，每个页面要多解析近 1MB 脚本，所以改成运行时 fetch。
   缺键时回退英文，再缺就原样显示键名。算法名沿用 en 字典里的英文写法。 */
(function () {
  'use strict';

  const BFI = (globalThis.BFI = globalThis.BFI || {});

  BFI.I18N = BFI.I18N || {};
  BFI.FALLBACK_LOCALE = 'en';

  // 支持的语言（选择框按这个顺序排，母语名不翻译）
  BFI.LANGS = ['en', 'zh-CN', 'zh-TW', 'af', 'am', 'ar', 'az', 'be', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'es', 'et', 'fa', 'fi', 'fil', 'fr', 'ga', 'gu', 'ha', 'he', 'hi', 'hr', 'hu', 'hy', 'id', 'is', 'it', 'ja', 'ka', 'kk', 'km', 'kn', 'ko', 'ku', 'lo', 'lt', 'lv', 'mk', 'ml', 'mn', 'mr', 'ms', 'mt', 'my', 'nb', 'ne', 'nl', 'pa', 'pl', 'ps', 'pt', 'ro', 'ru', 'si', 'sk', 'sl', 'so', 'sq', 'sr', 'sv', 'sw', 'ta', 'te', 'th', 'tr', 'uk', 'ur', 'uz', 'vi', 'yo', 'zu'];
  BFI.I18N_LABELS = { 'en': 'English', 'zh-CN': '简体中文', 'zh-TW': '繁體中文', 'af': 'Afrikaans', 'am': 'አማርኛ', 'ar': 'العربية', 'az': 'Azərbaycan dili', 'be': 'Беларуская', 'bg': 'Български', 'bn': 'বাংলা', 'ca': 'Català', 'cs': 'Čeština', 'da': 'Dansk', 'de': 'Deutsch', 'el': 'Ελληνικά', 'es': 'Español', 'et': 'Eesti', 'fa': 'فارسی', 'fi': 'Suomi', 'fil': 'Filipino', 'fr': 'Français', 'ga': 'Gaeilge', 'gu': 'ગુજરાતી', 'ha': 'Hausa', 'he': 'עברית', 'hi': 'हिन्दी', 'hr': 'Hrvatski', 'hu': 'Magyar', 'hy': 'Հայերեն', 'id': 'Bahasa Indonesia', 'is': 'Íslenska', 'it': 'Italiano', 'ja': '日本語', 'ka': 'ქართული', 'kk': 'Қазақша', 'km': 'ខ្មែរ', 'kn': 'ಕನ್ನಡ', 'ko': '한국어', 'ku': 'Kurdî', 'lo': 'ລາວ', 'lt': 'Lietuvių', 'lv': 'Latviešu', 'mk': 'Македонски', 'ml': 'മലയാളം', 'mn': 'Монгол', 'mr': 'मराठी', 'ms': 'Bahasa Melayu', 'mt': 'Malti', 'my': 'မြန်မာ', 'nb': 'Norsk bokmål', 'ne': 'नेपाली', 'nl': 'Nederlands', 'pa': 'ਪੰਜਾਬੀ', 'pl': 'Polski', 'ps': 'پښتو', 'pt': 'Português', 'ro': 'Română', 'ru': 'Русский', 'si': 'සිංහල', 'sk': 'Slovenčina', 'sl': 'Slovenščina', 'so': 'Soomaali', 'sq': 'Shqip', 'sr': 'Српски', 'sv': 'Svenska', 'sw': 'Kiswahili', 'ta': 'தமிழ்', 'te': 'తెలుగు', 'th': 'ไทย', 'tr': 'Türkçe', 'uk': 'Українська', 'ur': 'اردو', 'uz': 'Oʻzbekcha', 'vi': 'Tiếng Việt', 'yo': 'Yorùbá', 'zu': 'isiZulu' };

  // 从右往左书写
  const RTL = { ar: 1, he: 1, fa: 1, ur: 1, ps: 1 };
  // 地区变体 → 语言
  const REGION = {
    'zh-hant': 'zh-TW', 'zh-tw': 'zh-TW', 'zh-hk': 'zh-TW', 'zh-mo': 'zh-TW',
    'zh-hans': 'zh-CN', 'zh-cn': 'zh-CN', 'zh-sg': 'zh-CN',
    'nn': 'nb', 'nb-no': 'nb', 'no': 'nb', 'pt-br': 'pt', 'pt-pt': 'pt', 'fil-ph': 'fil'
  };

  const pending = {};
  let current = BFI.FALLBACK_LOCALE;

  function urlFor(code) {
    try {
      return chrome.runtime.getURL('i18n/' + code + '.json');
    } catch (e) {
      return null;
    }
  }

  function load(code) {
    if (BFI.I18N[code]) return Promise.resolve(BFI.I18N[code]);
    if (pending[code]) return pending[code];
    const url = urlFor(code);
    if (!url || typeof fetch !== 'function') return Promise.resolve(null);
    pending[code] = fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) BFI.I18N[code] = d;
        return d;
      })
      .catch(() => null);
    return pending[code];
  }

  const i18n = {
    /** 选择框里的语言列表：auto + 所有支持的语言 */
    locales() {
      return ['auto'].concat(BFI.LANGS);
    },

    label(code) {
      return (BFI.I18N_LABELS && BFI.I18N_LABELS[code]) || code;
    },

    /** 设置值或浏览器语言 → 清单里的语言码 */
    resolve(setting) {
      if (BFI.LANGS.indexOf(setting) >= 0) return setting;
      let nav = 'en';
      try {
        nav = (navigator.languages && navigator.languages[0]) || navigator.language || "en";
      } catch (e) {
        nav = "en";
      }
      const full = String(nav).toLowerCase();
      if (REGION[full]) return REGION[full];
      for (const c of BFI.LANGS) if (c.toLowerCase() === full) return c;
      const prefix = full.split('-')[0];
      if (REGION[prefix]) return REGION[prefix];
      for (const c of BFI.LANGS) if (c.toLowerCase().split('-')[0] === prefix) return c;
      return 'en';
    },

    /** 加载字典（英文兜底 + 目标语言），然后切过去。所有入口在渲染前都要 await 它。 */
    ensure(setting) {
      const code = i18n.resolve(setting);
      return Promise.all([load(BFI.FALLBACK_LOCALE), load(code)]).then(() => {
        i18n.setLang(code);
        return code;
      });
    },

    setLang(setting) {
      current = i18n.resolve(setting);
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.lang = current;
        document.documentElement.dataset.lang = current;
        document.documentElement.dir = RTL[current.split('-')[0]] ? 'rtl' : 'ltr';
      }
      return current;
    },

    lang() {
      return current;
    },

    rtl() {
      return !!RTL[current.split('-')[0]];
    },

    dict(lang) {
      return BFI.I18N[lang || current] || BFI.I18N[BFI.FALLBACK_LOCALE] || {};
    },

    has(key, lang) {
      return i18n.dict(lang)[key] !== undefined;
    },

    t(key, vars) {
      let s = i18n.dict()[key];
      if (s === undefined) s = i18n.dict(BFI.FALLBACK_LOCALE)[key];
      if (s === undefined) return key;
      if (vars) {
        for (const k of Object.keys(vars)) s = s.split('{' + k + '}').join(String(vars[k]));
      }
      return s;
    },

    /** 算法短名 / 全名 / 说明：有翻译用翻译，没有就用 namespace 里的原文。 */
    algo(kind, id, field) {
      const key = `algo.${kind}.${id}.${field}`;
      if (i18n.has(key)) return i18n.t(key);
      const table = kind === 'interp' ? BFI.INTERP_ALGOS : BFI.SR_ALGOS;
      const src = table && table[id];
      return (src && src[field]) || id;
    },

    flow(id, short) {
      if (i18n.has('algo.flow.' + id)) return i18n.t('algo.flow.' + id);
      return short ? (BFI.FLOW_SHORT[id] || id) : (BFI.FLOW_LABEL[id] || id);
    },

    /** 把 [data-i18n] / [data-i18n-title] / [data-i18n-aria] 填上文案。 */
    apply(root) {
      const scope = root || document;
      if (!scope.querySelectorAll) return;
      for (const n of scope.querySelectorAll('[data-i18n]')) n.textContent = i18n.t(n.dataset.i18n);
      for (const n of scope.querySelectorAll('[data-i18n-title]')) n.title = i18n.t(n.dataset.i18nTitle);
      for (const n of scope.querySelectorAll('[data-i18n-aria]')) n.setAttribute('aria-label', i18n.t(n.dataset.i18nAria));
    }
  };

  BFI.i18n = i18n;
  if (typeof navigator !== 'undefined') i18n.setLang('auto');
})();
