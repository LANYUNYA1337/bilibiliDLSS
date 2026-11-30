/* 覆盖层：把画布精确摆在视频画面之上，随播放器尺寸/全屏/布局变化同步。
   叠加层单独挂在播放器父节点的末尾，这样它能压在弹幕层上面。 */
(function () {
  'use strict';

  const BFI = globalThis.BFI;

  class Overlay {
    constructor(video) {
      this.video = video;
      this.repositioned = false;

      this.root = document.createElement('div');
      this.root.className = 'bfi-layer';
      this.root.style.cssText = [
        'position:absolute',
        'pointer-events:none',
        'overflow:hidden',
        'margin:0',
        'padding:0',
        'border:0',
        'z-index:auto',
        'display:block'
      ].join(';');

      this.canvas = document.createElement('canvas');
      this.canvas.className = 'bfi-canvas';
      this.canvas.style.cssText =
        'display:block;width:100%;height:100%;margin:0;padding:0;border:0;background:transparent;';
      this.root.appendChild(this.canvas);

      this.hud = document.createElement('div');
      this.hud.className = 'bfi-hud';
      this.hud.style.cssText = [
        'position:absolute',
        'pointer-events:none',
        'margin:0',
        'padding:0',
        'border:0',
        'display:block'
      ].join(';');

      this.badge = document.createElement('span');
      this.badge.className = 'bfi-hud-badge';
      this.badge.style.cssText = [
        'position:absolute',
        'left:10px',
        'top:10px',
        'padding:3px 8px',
        'border-radius:var(--bf-radius,6px)',
        'border:1px solid var(--bf-on-panel-line,rgba(255,255,255,.14))',
        'background:var(--bf-panel,rgba(0,0,0,.55))',
        'color:var(--bf-on-panel,#fff)',
        'font:var(--bf-font,11px)/1.5 ui-monospace,Menlo,Consolas,monospace',
        'letter-spacing:.02em',
        'white-space:pre',
        'user-select:none',
        'opacity:.92',
        'backdrop-filter:blur(var(--bf-glass,0px)) saturate(1.4)',
        '-webkit-backdrop-filter:blur(var(--bf-glass,0px)) saturate(1.4)',
        'box-shadow:var(--bf-shadow,none)'
      ].join(';');
      this.hud.appendChild(this.badge);

      this.attach();
    }

    attach() {
      const video = this.video;
      const parent = video.parentElement;
      if (!parent) return false;
      if (getComputedStyle(parent).position === 'static') {
        parent.style.position = 'relative';
        this.repositioned = true;
      }
      if (this.root.parentElement !== parent) parent.insertBefore(this.root, video.nextSibling);
      if (this.hud.parentElement !== parent) parent.appendChild(this.hud);
      return true;
    }

    detach() {
      if (this.root.parentElement) this.root.parentElement.removeChild(this.root);
      if (this.hud.parentElement) this.hud.parentElement.removeChild(this.hud);
    }

    destroy() {
      this.detach();
      if (this.repositioned && this.video.parentElement) {
        this.video.parentElement.style.position = '';
      }
      this.repositioned = false;
    }

    /** 外观设置：颜色、圆角、玻璃、字号都写到 hud 上，badge 用 var() 继承。 */
    applyTheme(settings) {
      if (!BFI.theme || !this.hud) return;
      BFI.theme.apply(this.hud, settings);
      const liquid = !!(settings && settings.uiLiquid);
      this.badge.style.backgroundImage = liquid
        ? 'linear-gradient(160deg,rgba(255,255,255,.28),rgba(255,255,255,.02) 42%,rgba(255,255,255,.12))'
        : 'none';
      this.badge.style.boxShadow = liquid
        ? 'inset 0 1px 0 rgba(255,255,255,.38), var(--bf-shadow, none)'
        : 'var(--bf-shadow, none)';
    }

    setVisible(v) {
      const d = v ? 'block' : 'none';
      if (this.root.style.display !== d) this.root.style.display = d;
    }

    setHud(text, show) {
      const d = show ? 'block' : 'none';
      if (this.hud.style.display !== d) this.hud.style.display = d;
      if (show && this.badge.textContent !== text) this.badge.textContent = text;
    }

    setCanvasSize(w, h) {
      if (this.canvas.width !== w) this.canvas.width = w;
      if (this.canvas.height !== h) this.canvas.height = h;
    }

    /** 同步几何，返回视频像素尺寸与显示尺寸（设备像素）。null 表示视频当前不可用。 */
    sync() {
      const video = this.video;
      const parent = this.root.parentElement;
      if (!parent) return null;
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) return null;

      const boxW = video.clientWidth;
      const boxH = video.clientHeight;
      if (boxW < 32 || boxH < 32) return null;

      // 视频元素的 object-fit 会在盒子内留出黑边，画布要贴着真正的画面矩形走。
      const fit = getComputedStyle(video).objectFit || 'fill';
      let cw;
      let ch;
      if (fit === 'contain' || fit === 'none') {
        const s = fit === 'none' ? 1 : Math.min(boxW / vw, boxH / vh);
        cw = vw * s;
        ch = vh * s;
      } else {
        cw = boxW;
        ch = boxH;
      }
      cw = Math.min(cw, boxW);
      ch = Math.min(ch, boxH);

      const left = video.offsetLeft + video.clientLeft + (boxW - cw) / 2;
      const top = video.offsetTop + video.clientTop + (boxH - ch) / 2;
      const box = ['left', `${Math.round(left)}px`, 'top', `${Math.round(top)}px`, 'width', `${Math.round(cw)}px`, 'height', `${Math.round(ch)}px`];
      for (const el of [this.root, this.hud]) {
        const st = el.style;
        for (let i = 0; i < box.length; i += 2) {
          if (st[box[i]] !== box[i + 1]) st[box[i]] = box[i + 1];
        }
      }

      const dpr = window.devicePixelRatio || 1;
      return {
        vw,
        vh,
        dispW: Math.round(cw * dpr),
        dispH: Math.round(ch * dpr)
      };
    }
  }

  BFI.Overlay = Overlay;
})();
