/* 外观：把设置里的颜色、圆角、玻璃、背景换算成 CSS 变量。
   设置页、弹窗、画面叠加信息共用这一套，改一项三处同时变。 */
(function () {
  'use strict';

  const BFI = (globalThis.BFI = globalThis.BFI || {});

  function num(v, lo, hi, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, n));
  }

  function parseHex(hex) {
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    let h = m[1];
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }

  function rgba(hex, alpha) {
    const c = parseHex(hex) || [21, 22, 28];
    const a = num(alpha, 0, 1, 1);
    return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
  }

  /** sRGB 相对亮度，用来决定面板上的字该用深色还是浅色。 */
  function luminance(c) {
    const f = (v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  }

  /** 亮化/暗化一个色，用来给液态玻璃叠高光。 */
  function shift(hex, k) {
    const c = parseHex(hex) || [21, 22, 28];
    const f = (v) => Math.max(0, Math.min(255, Math.round(v + 255 * k)));
    return `rgb(${f(c[0])},${f(c[1])},${f(c[2])})`;
  }

  function vars(s) {
    const cfg = s || {};
    const D = BFI.DEFAULTS || {};
    const accent = parseHex(cfg.uiAccent) ? cfg.uiAccent : D.uiAccent;
    const bg = parseHex(cfg.uiBg) ? cfg.uiBg : D.uiBg;
    const alpha = num(cfg.uiOpacity, 0, 100, D.uiOpacity) / 100;
    const radius = num(cfg.uiRadius, 0, 24, D.uiRadius);
    const glass = num(cfg.uiGlass, 0, 32, D.uiGlass);
    const bgBlur = num(cfg.uiBgBlur, 0, 32, D.uiBgBlur);
    const font = num(cfg.uiFont, 10, 18, D.uiFont);
    const shadow = num(cfg.uiShadow, 0, 100, D.uiShadow) / 100;
    const image = typeof cfg.uiBgImage === 'string' && /^data:image\//.test(cfg.uiBgImage) ? cfg.uiBgImage : '';
    // 面板上的文字颜色不能跟着页面走：面板本身可能是深色的。
    // 不透明度很低时下面就是视频，固定用浅色字更稳。
    const light = luminance(parseHex(bg) || [21, 22, 28]) < 0.55 || alpha < 0.3;
    const on = light ? [242, 244, 248] : [20, 22, 28];
    return {
      '--bf-accent': accent,
      '--bf-accent-soft': rgba(accent, 0.18),
      '--bf-accent-line': rgba(accent, 0.55),
      '--bf-panel': rgba(bg, alpha),
      '--bf-on-panel': `rgb(${on[0]},${on[1]},${on[2]})`,
      '--bf-on-panel-dim': `rgba(${on[0]},${on[1]},${on[2]},0.7)`,
      '--bf-on-panel-line': `rgba(${on[0]},${on[1]},${on[2]},0.16)`,
      '--bf-field': shift(bg, light ? 0.08 : -0.08),
      '--bf-panel-solid': bg,
      '--bf-panel-hi': shift(bg, alpha > 0.5 ? 0.06 : 0.1),
      '--bf-radius': `${radius}px`,
      '--bf-radius-sm': `${Math.max(0, radius - 4)}px`,
      '--bf-glass': `${glass}px`,
      '--bf-bg-blur': `${bgBlur}px`,
      '--bf-bg-image': image ? `url("${image}")` : 'none',
      '--bf-font': `${font}px`,
      '--bf-shadow':
        shadow <= 0 ? 'none' : `0 ${Math.round(6 * shadow + 2)}px ${Math.round(28 * shadow + 4)}px rgba(0,0,0,${(0.45 * shadow).toFixed(2)})`
    };
  }

  function apply(el, s) {
    const v = vars(s);
    if (!el || !el.style) return v;
    for (const k of Object.keys(v)) el.style.setProperty(k, v[k]);
    el.dataset.liquid = s && s.uiLiquid ? 'on' : 'off';
    el.dataset.anim = s && s.uiAnim === false ? 'off' : 'on';
    return v;
  }

  BFI.theme = { vars, apply, rgba, shift, parseHex };
})();
