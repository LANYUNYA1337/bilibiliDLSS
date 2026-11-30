/* 设置页：所有选项由下面的 schema 生成，改动即存。
   文案全部走 BFI.i18n，外观走 BFI.theme（CSS 变量），两者都是即时生效。 */
(function () {
  'use strict';

  const BFI = globalThis.BFI;
  const t = (k, v) => BFI.i18n.t(k, v);
  // 传进来的是字典键就用译文，否则（比如算法全名）原样显示
  const tr = (s) => (BFI.i18n.has(s) ? t(s) : s);
  const rowLabel = (item) => tr('row.' + item.key + '.label');

  const algoOptions = (kind, table) => () =>
    Object.keys(table).map((k) => [k, BFI.i18n.algo(kind, k, 'label')]);

  const SCHEMA = [
    {
      id: 'frameGen',
      items: [
        { key: 'enabled', type: 'bool' },
        { key: 'interp', type: 'bool' },
        {
          key: 'interpAlgo',
          enabledWhen: 'interp',
          type: 'select',
          options: algoOptions('interp', BFI.INTERP_ALGOS)
        },
        {
          key: 'flowQuality',
          enabledWhen: 'interp',
          type: 'select',
          options: [
            ['fast', 'choice.flowQuality.fast'],
            ['standard', 'choice.flowQuality.standard'],
            ['fine', 'choice.flowQuality.fine']
          ]
        },
        { key: 'maxHeight', enabledWhen: 'interp', type: 'range', min: 360, max: 2160, step: 10, unit: 'p' },
        { key: 'fitDisplay', enabledWhen: 'interp', type: 'bool' },
        {
          key: 'flowSmooth',
          enabledWhen: 'interp',
          type: 'select',
          options: [
            ['none', 'choice.flowSmooth.none'],
            ['median', 'choice.flowSmooth.median'],
            ['guided', 'choice.flowSmooth.guided'],
            ['both', 'choice.flowSmooth.both']
          ]
        },
        {
          key: 'occlusion',
          enabledWhen: 'interp',
          type: 'select',
          options: [
            ['off', 'choice.occlusion.off'],
            ['standard', 'choice.occlusion.standard'],
            ['aggressive', 'choice.occlusion.aggressive']
          ]
        },
        { key: 'antiGhost', type: 'range', min: 0, max: 100, step: 5, unit: '%', enabledWhen: 'interp' },
        {
          key: 'pmRadius',
          enabledWhen: 'interp',
          onlyAlgo: { key: 'interpAlgo', values: ['pm'] },
          type: 'range',
          min: 2,
          max: 16,
          step: 1,
          unit: ' texel'
        },
        {
          key: 'pmPasses',
          enabledWhen: 'interp',
          onlyAlgo: { key: 'interpAlgo', values: ['pm'] },
          type: 'range',
          min: 1,
          max: 4,
          step: 1,
          unit: 'unit.rounds'
        },
        {
          key: 'fgEdge',
          enabledWhen: 'interp',
          onlyAlgo: { key: 'interpAlgo', values: ['fsr3'] },
          type: 'range',
          min: 0,
          max: 8,
          step: 0.5,
          decimals: 1
        },
        { key: 'maxInputFps', type: 'range', min: 24, max: 144, step: 1, unit: ' fps' }
      ]
    },
    {
      id: 'motionBlur',
      items: [
        { key: 'mb', type: 'bool' },
        {
          key: 'mbAlgo',
          enabledWhen: 'mb',
          type: 'select',
          options: [
            ['temporal', 'choice.mbAlgo.temporal'],
            ['vector', 'choice.mbAlgo.vector'],
            ['gaussian', 'choice.mbAlgo.gaussian'],
            ['radial', 'choice.mbAlgo.radial']
          ]
        },
        { key: 'mbStrength', enabledWhen: 'mb', type: 'range', min: 0, max: 100, step: 1, unit: '%' },
        { key: 'mbSamples', enabledWhen: 'mb', type: 'range', min: 2, max: 16, step: 1, unit: 'unit.samples' }
      ]
    },
    {
      id: 'sr',
      items: [
        { key: 'sr', type: 'bool' },
        {
          key: 'srAlgo',
          enabledWhen: 'sr',
          type: 'select',
          options: algoOptions('sr', BFI.SR_ALGOS)
        },
        { key: 'srAutoScale', enabledWhen: 'sr', type: 'bool' },
        {
          key: 'srScale',
          enabledWhen: 'sr',
          disabledWhen: 'srAutoScale',
          type: 'range',
          min: 1,
          max: 2,
          step: 0.05,
          decimals: 2,
          unit: '×'
        },
        { key: 'srMaxHeight', enabledWhen: 'sr', type: 'range', min: 720, max: 4320, step: 10, unit: 'p' },
        {
          key: 'acnetMode',
          enabledWhen: 'sr',
          onlyAlgo: { key: 'srAlgo', values: ['acnetS', 'acnetM'] },
          type: 'select',
          options: [
            ['hdn', 'choice.acnetMode.hdn'],
            ['neutral', 'choice.acnetMode.neutral']
          ]
        },
        { key: 'srSharpen', type: 'bool', enabledWhen: 'sr' },
        {
          key: 'srSharpness',
          enabledWhen: ['sr', 'srSharpen'],
          type: 'range',
          min: 0,
          max: 2,
          step: 0.05,
          decimals: 2,
          unit: ' stops'
        },
        { key: 'srDenoise', type: 'bool', enabledWhen: 'sr' }
      ]
    },
    {
      id: 'hud',
      items: [{ key: 'showHud', type: 'bool' }]
    },
    {
      id: 'appearance',
      items: [
        {
          key: 'lang',
          type: 'select',
          options: () =>
            BFI.i18n.locales().map((code) => [
              code,
              code === 'auto' ? 'choice.lang.auto' : BFI.i18n.label(code)
            ])
        },
        { key: 'uiAccent', type: 'color' },
        { key: 'uiBg', type: 'color' },
        { key: 'uiOpacity', type: 'range', min: 0, max: 100, step: 1, unit: '%' },
        { key: 'uiRadius', type: 'range', min: 0, max: 24, step: 1, unit: ' px' },
        { key: 'uiGlass', type: 'range', min: 0, max: 32, step: 1, unit: ' px' },
        { key: 'uiLiquid', type: 'bool' },
        { key: 'uiBgImage', type: 'image' },
        { key: 'uiBgBlur', type: 'range', min: 0, max: 32, step: 1, unit: ' px' },
        { key: 'uiFont', type: 'range', min: 10, max: 18, step: 1, unit: ' px' },
        { key: 'uiShadow', type: 'range', min: 0, max: 100, step: 1 },
        { key: 'uiAnim', type: 'bool' }
      ]
    }
  ];

  const form = document.getElementById('form');
  const hintEl = document.getElementById('hint');
  let settings = { ...BFI.DEFAULTS };
  let rows = [];
  let toastTimer = 0;

  function toast(text) {
    hintEl.textContent = text;
    hintEl.classList.add('ok');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      hintEl.textContent = '';
      hintEl.classList.remove('ok');
    }, 1400);
  }

  function applyTheme() {
    BFI.theme.apply(document.documentElement, settings);
  }

  function save(patch, labelKey) {
    settings = BFI.normalizeSettings({ ...settings, ...patch });
    chrome.storage.local.set(settings);
    if (patch.lang !== undefined) {
      BFI.i18n.ensure(settings.lang).then(() => {
        BFI.i18n.apply(document);
        document.title = t('options.title');
        document.getElementById('reset').textContent = t('options.reset');
        rebuild();
        render();
      });
    }
    applyTheme();
    render();
    toast(labelKey ? t('options.saved', { name: tr(labelKey) }) : t('options.savedPlain'));
  }

  /** 顶部一行摘要：不用翻完整页也知道现在是什么组合。 */
  function summary() {
    const el = document.getElementById('summary');
    if (!el) return;
    const interp = settings.interp ? BFI.i18n.algo('interp', settings.interpAlgo, 'short') : t('sum.off');
    const sr = settings.sr ? BFI.i18n.algo('sr', settings.srAlgo, 'short') : t('sum.off');
    const scale = settings.sr && !settings.srAutoScale ? ` · ${settings.srScale.toFixed(2)}×` : '';
    const mb = settings.mb ? t('sum.mb', { label: t('mb.' + settings.mbAlgo) }) : '';
    el.textContent = t('sum.line', { interp, sr, scale, mb, cap: settings.maxHeight });
  }

  function isOff(row) {
    const on = row.enabledWhen ? [].concat(row.enabledWhen) : [];
    const off = row.disabledWhen ? [].concat(row.disabledWhen) : [];
    return on.some((k) => !settings[k]) || off.some((k) => !!settings[k]);
  }

  /** 算法专属选项：只有当前选中的算法才显示，避免一堆用不上的滑块。 */
  function isHidden(row) {
    if (!row.onlyAlgo) return false;
    return !row.onlyAlgo.values.includes(settings[row.onlyAlgo.key]);
  }

  function render() {
    for (const r of rows) {
      const hide = isHidden(r);
      r.el.hidden = hide;
      r.el.classList.toggle('off', !hide && isOff(r));
      r.sync(settings);
    }
    summary();
  }

  /** 背景图：等比压到 1600px 宽以内再转 JPEG，避免把几 MB 的原图塞进 storage。 */
  function downscaleImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 1600 / (img.width || 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        let q = 0.72;
        let data = canvas.toDataURL('image/jpeg', q);
        while (data.length > 900000 && q > 0.36) {
          q -= 0.12;
          data = canvas.toDataURL('image/jpeg', q);
        }
        resolve(data);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('image'));
      };
      img.src = url;
    });
  }

  function buildItem(item) {
    const el = document.createElement('div');
    el.className = 'row';

    const meta = document.createElement('div');
    meta.className = 'meta';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = rowLabel(item);
    meta.appendChild(name);
    const hintText = tr('row.' + item.key + '.hint');
    if (hintText) {
      const hint = document.createElement('div');
      hint.className = 'hint';
      hint.textContent = hintText;
      meta.appendChild(hint);
    }
    el.appendChild(meta);

    const ctl = document.createElement('div');
    ctl.className = 'ctl';
    el.appendChild(ctl);

    let sync;

    if (item.type === 'bool') {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.setAttribute('aria-label', name.textContent);
      box.addEventListener('change', () => save({ [item.key]: box.checked }, 'row.' + item.key + '.label'));
      ctl.appendChild(box);
      sync = (s) => {
        box.checked = !!s[item.key];
      };
    } else if (item.type === 'select') {
      const sel = document.createElement('select');
      sel.setAttribute('aria-label', name.textContent);
      const pairs = typeof item.options === 'function' ? item.options() : item.options;
      for (const [value, text] of pairs) {
        const o = document.createElement('option');
        o.value = String(value);
        o.textContent = tr(text);
        sel.appendChild(o);
      }
      sel.addEventListener('change', () => {
        const raw = pairs[0][0];
        const v = typeof raw === 'number' ? Number(sel.value) : sel.value;
        save({ [item.key]: v }, 'row.' + item.key + '.label');
      });
      ctl.appendChild(sel);
      sync = (s) => {
        sel.value = String(s[item.key]);
      };
    } else if (item.type === 'color') {
      const box = document.createElement('input');
      box.type = 'color';
      box.className = 'color';
      box.setAttribute('aria-label', name.textContent);
      const val = document.createElement('span');
      val.className = 'val mono';
      const fill = () => {
        val.textContent = box.value;
        box.style.setProperty('--swatch', box.value);
      };
      box.addEventListener('input', fill);
      box.addEventListener('change', () => save({ [item.key]: box.value }, 'row.' + item.key + '.label'));
      ctl.appendChild(box);
      ctl.appendChild(val);
      sync = (s) => {
        box.value = s[item.key];
        fill();
      };
    } else if (item.type === 'image') {
      const thumb = document.createElement('span');
      thumb.className = 'thumb';
      const file = document.createElement('input');
      file.type = 'file';
      file.accept = 'image/*';
      file.className = 'file';
      file.setAttribute('aria-label', name.textContent);
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'ghost mini';
      clear.textContent = t('row.uiBgImage.clear');
      file.addEventListener('change', () => {
        const f = file.files && file.files[0];
        if (!f) return;
        downscaleImage(f)
          .then((data) => save({ uiBgImage: data }, 'row.' + item.key + '.label'))
          .catch(() => toast(t('row.uiBgImage.fail')));
      });
      clear.addEventListener('click', () => save({ uiBgImage: '' }, 'row.' + item.key + '.label'));
      ctl.appendChild(thumb);
      ctl.appendChild(file);
      ctl.appendChild(clear);
      sync = (s) => {
        const has = typeof s[item.key] === 'string' && s[item.key].startsWith('data:image/');
        thumb.style.backgroundImage = has ? `url("${s[item.key]}")` : 'none';
        thumb.classList.toggle('empty', !has);
        thumb.title = has ? '' : t('row.uiBgImage.none');
        clear.disabled = !has;
      };
    } else {
      const decimals = item.decimals || 0;
      const unit = item.unit ? tr(item.unit) : '';
      const fmt = (v) => Number(v).toFixed(decimals) + unit;
      const range = document.createElement('input');
      range.type = 'range';
      range.setAttribute('aria-label', name.textContent);
      range.min = String(item.min);
      range.max = String(item.max);
      range.step = String(item.step || 1);
      const val = document.createElement('span');
      val.className = 'val';
      const fill = () => {
        const pct = ((range.value - item.min) / (item.max - item.min)) * 100;
        range.style.setProperty('--fill', `${Math.max(0, Math.min(100, pct))}%`);
        val.textContent = fmt(range.value);
      };
      range.addEventListener('input', fill);
      range.addEventListener('change', () => save({ [item.key]: Number(range.value) }, 'row.' + item.key + '.label'));
      ctl.appendChild(range);
      ctl.appendChild(val);
      sync = (s) => {
        range.value = String(s[item.key]);
        fill();
      };
    }

    // 双击任意一行回到该项的默认值，比"全部恢复默认"更细
    el.title = t('options.dblclick');
    el.addEventListener('dblclick', () => {
      const def = BFI.DEFAULTS[item.key];
      if (settings[item.key] === def) return;
      save({ [item.key]: def });
      toast(t('options.resetItem', { name: rowLabel(item) }));
    });

    return {
      el,
      sync,
      item,
      enabledWhen: item.enabledWhen || null,
      disabledWhen: item.disabledWhen || null,
      onlyAlgo: item.onlyAlgo || null
    };
  }

  function rebuild() {
    form.textContent = '';
    rows = [];
    for (const group of SCHEMA) {
      const sec = document.createElement('section');
      const h2 = document.createElement('h2');
      h2.textContent = t('sec.' + group.id);
      sec.appendChild(h2);
      const desc = tr('sec.' + group.id + '.desc');
      if (desc) {
        const d = document.createElement('p');
        d.className = 'desc';
        d.textContent = desc;
        sec.appendChild(d);
      }
      for (const item of group.items) {
        const row = buildItem(item);
        rows.push(row);
        sec.appendChild(row.el);
      }
      form.appendChild(sec);
    }
  }

  document.getElementById('reset').addEventListener('click', () => {
    const keepLang = settings.lang;
    settings = BFI.normalizeSettings({ ...BFI.DEFAULTS, lang: keepLang });
    chrome.storage.local.set(settings);
    applyTheme();
    render();
    toast(t('options.resetAll'));
  });

  BFI.loadSettings().then((s) => {
    settings = s;
    BFI.i18n.ensure(settings.lang).then(() => {
      BFI.i18n.apply(document);
      document.title = t('options.title');
      document.getElementById('reset').textContent = t('options.reset');
      rebuild();
      applyTheme();
      render();
    });
  });
})();
