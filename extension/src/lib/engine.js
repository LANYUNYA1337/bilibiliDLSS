/* 引擎：接管视频帧、驱动帧生成流水线、把结果按正确的时间相位铺回画面。 */
(function () {
  'use strict';

  const BFI = globalThis.BFI;

  const POOL = 4; // 可供 A/B 使用的帧层数量
  const MAX_FRAMES = 3; // 时间线上最多保留几帧

  function evenDown(n) {
    return n - (n & 1);
  }

  class Engine {
    constructor(video, settings) {
      this.video = video;
      this.settings = settings;
      this.overlay = null;
      this.gl = null;
      this.interp = null;
      this.pool = [];
      this.rawLayer = null;
      this.frames = [];
      this.frameSeq = 0;
      this.anchor = null; // 源时间锚点 { media, wall }，残差低通后外推
      this.anchorErr = 0;
      this.playT = -1; // 输出帧在源时间轴上的位置
      this.speed = 1; // 相位修正速度，限制在 ±2%
      this.lastTickNow = -1;
      this.lastFrameT = -1;
      this.lastT = -1;
      this.frameDt = 0;
      this.dtRing = [];
      this.inputFps = 0;
      this.delayFrames = 1.2; // 目标延迟（源帧数），保证 B 帧永远已经到手
      this.starve = 0;
      this.flowA = null;
      this.flowB = null;
      this.flowGen = -1;
      this.geomDirty = true;
      this.tickCount = 0;
      this.stillT = -1;
      this.running = false;
      this.error = null;
      this.vfcHandle = 0;
      this.rafId = 0;
      this.ro = null;
      this.stats = {
        inputFps: 0,
        outputFps: 0,
        width: 0,
        height: 0,
        outWidth: 0,
        outHeight: 0,
        dropPct: 0,
        active: false
      };
      this.win = { start: 0, frames: 0, dropped: 0, base: 0, last: 0 };
    }

    start() {
      this.overlay = new BFI.Overlay(this.video);
      BFI.i18n.setLang(this.settings.lang);
      this.overlay.applyTheme(this.settings);
      this.gl = BFI.gl.createContext(this.overlay.canvas);
      this.interp = new BFI.Interpolator(this.gl, this.settings);

      this.overlay.canvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        this.error = BFI.i18n.t('err.webgl');
        this.dispose();
      });

      this.ro = new ResizeObserver(() => {
        this.geomDirty = true;
      });
      this.ro.observe(this.video);
      if (this.video.parentElement) this.ro.observe(this.video.parentElement);

      this.onMediaEvent = () => {
        this.geomDirty = true;
        this.resetTimeline();
      };
      this.video.addEventListener('loadedmetadata', this.onMediaEvent);
      this.video.addEventListener('emptied', this.onMediaEvent);
      this.video.addEventListener('seeked', this.onMediaEvent);
      this.video.addEventListener('ratechange', this.onMediaEvent);

      this.running = true;
      this.vfcHandle = this.video.requestVideoFrameCallback(this.onVideoFrame);
      this.rafId = requestAnimationFrame(this.tick);
    }

    onVideoFrame = (now, meta) => {
      if (!this.running) return;
      this.vfcHandle = this.video.requestVideoFrameCallback(this.onVideoFrame);
      try {
        this.capture(meta.mediaTime, now);
      } catch (e) {
        this.error = String(e && e.message ? e.message : e);
        this.dispose();
      }
    };

    /** 当前源是否参与帧生成（源本身已经是高帧率就旁路放行）。 */
    shouldInterpolate() {
      return this.settings.interp && BFI.fpsWithin(this.inputFps, this.settings.maxInputFps);
    }

    capture(t, now) {
      const v = this.video;

      // 帧率估计与时间线解耦：即使当前判成"不生成新帧"也要一直更新。
      // 先掐掉最长/最短各 20% 的间隔（偶发卡顿、捕获抖动），再取均值：
      // 帧率是「总时长 / 帧数」，间隔中位数在抖动偏斜时会系统性高估帧率
      // （实测 30fps 的源用中位数读出 31.2，会被上限 30 误判成高帧率源）。
      if (this.lastFrameT >= 0) {
        const dt = t - this.lastFrameT;
        if (dt > 0.001 && dt < 1.2) {
          this.dtRing.push(dt);
          if (this.dtRing.length > 15) this.dtRing.shift();
          const sorted = this.dtRing.slice().sort((a, b) => a - b);
          const trim = Math.floor(sorted.length * 0.2);
          const mid = sorted.slice(trim, sorted.length - trim);
          let sum = 0;
          for (const v of mid) sum += v;
          this.frameDt = sum / mid.length;
          this.inputFps = 1 / this.frameDt;
        }
      }
      this.lastFrameT = t;

      if (!this.size || !this.pool.length) return;
      if (v.paused || v.ended) return;

      // 拖动进度条、循环播放、码流跳变：整条时间线作废。
      if (this.anchor && (t <= this.lastT + 1e-4 || Math.abs(t - this.estimate(now)) > 0.4)) {
        this.resetTimeline();
      }
      this.lastT = t;

      const layer = this.takeLayer();
      if (!layer) return;
      // 不生成新帧时只需要颜色（超分），不用建金字塔
      if (!this.interp.uploadFrame(layer, v, this.shouldInterpolate())) {
        this.pool.push(layer);
        return;
      }
      layer.id = ++this.frameSeq;
      layer.t = t;
      layer.hasData = true;
      this.frames.push({ layer, t, id: layer.id });
      while (this.frames.length > MAX_FRAMES) {
        const old = this.frames.shift();
        if (old.layer !== this.rawLayer) {
          old.layer.hasData = false;
          this.pool.push(old.layer);
        }
      }

      this.lockClock(t, now);
    }

    takeLayer() {
      for (let i = 0; i < this.pool.length; i++) {
        const l = this.pool[i];
        if (!this.frames.some((f) => f.layer === l)) {
          this.pool.splice(i, 1);
          return l;
        }
      }
      return null;
    }

    resetTimeline() {
      for (const f of this.frames) {
        if (f.layer !== this.rawLayer) {
          f.layer.hasData = false;
          this.pool.push(f.layer);
        }
      }
      this.frames = [];
      this.anchor = null;
      this.anchorErr = 0;
      this.playT = -1;
      this.speed = 1;
      this.lastTickNow = -1;
      this.lastT = -1;
      this.delayFrames = 1.2;
      this.starve = 0;
      this.flowA = null;
      this.flowB = null;
    }

    /**
     * 源时间锚点：以墙钟外推，只对残差做低通。
     * 每来一帧就把时钟 65% 拽向实测值的话，源帧一抖相位就跟着跳，
     * 30fps 的源在 165Hz 上等于每 33ms 跺一次脚——这就是「不顺滑」的来源。
     */
    lockClock(t, now) {
      if (!this.anchor) {
        this.anchor = { media: t, wall: now };
        this.anchorErr = 0;
        return;
      }
      const rate = this.video.playbackRate || 1;
      const pred = this.anchor.media + ((now - this.anchor.wall) / 1000) * rate;
      const err = t - pred;
      // 跳变（seek、码流切换、循环回绕）直接重新锚定，不参与低通
      if (Math.abs(err) > 0.25) {
        this.anchor = { media: t, wall: now };
        this.anchorErr = 0;
        this.playT = -1;
        return;
      }
      this.anchorErr += (err - this.anchorErr) * 0.12;
      this.anchor = { media: pred + this.anchorErr, wall: now };
    }

    estimate(now) {
      if (!this.anchor) return 0;
      const rate = this.video.playbackRate || 1;
      return this.anchor.media + ((now - this.anchor.wall) / 1000) * rate;
    }

    /**
     * 处理分辨率：跟随视频原始像素，按上限裁剪，并取偶数。
     * 超分关闭时输出就是处理分辨率的 1:1 拷贝，超出窗口设备像素的部分根本显示不出来，
     * 这里直接按显示像素裁掉：画面上看不出区别，每帧却少算一半以上的像素。
     */
    procSize(vw, vh, info) {
      const s = this.settings;
      const cap = s.maxHeight > 0 ? s.maxHeight : 2160;
      let w = vw;
      let h = vh;
      if (!s.sr && s.fitDisplay && info && info.dispW > 0 && info.dispH > 0) {
        const fit = Math.min(1, info.dispW / vw, info.dispH / vh);
        w = Math.max(2, Math.round(vw * fit));
        h = Math.max(2, Math.round(vh * fit));
      }
      if (h > cap) {
        w = Math.round((w * cap) / h);
        h = cap;
      }
      return { w: Math.max(64, evenDown(w)), h: Math.max(64, evenDown(h)) };
    }

    /** 输出分辨率：开超分时按倍率和显示尺寸放大，否则等于处理分辨率。 */
    outSize(proc, info) {
      const s = this.settings;
      if (!s.sr) return { w: proc.w, h: proc.h };
      const factor = BFI.srScaleFactor(s.srAutoScale, s.srScale, proc.w, info.dispW);
      let w = Math.round(proc.w * factor);
      let h = Math.round(proc.h * factor);
      // 跟随显示像素时，超过窗口实际像素就是白烧；手动倍率则按使用者选的算
      if (s.srAutoScale) {
        w = Math.min(w, Math.max(proc.w, info.dispW));
        h = Math.min(h, Math.max(proc.h, info.dispH));
      }
      const cap = s.srMaxHeight;
      if (h > cap) {
        w = Math.round((w * cap) / h);
        h = cap;
      }
      return { w: Math.max(proc.w, evenDown(w)), h: Math.max(proc.h, evenDown(h)) };
    }

    syncGeometry() {
      const info = this.overlay.sync();
      if (!info) return false;
      const proc = this.procSize(info.vw, info.vh, info);
      const out = this.outSize(proc, info);
      this.overlay.setCanvasSize(out.w, out.h);
      this.interp.setOutput(out.w, out.h);
      this.stats.outWidth = out.w;
      this.stats.outHeight = out.h;
      if (this.interp.w !== proc.w || this.interp.h !== proc.h) this.rebuild(proc.w, proc.h);
      return true;
    }

    rebuild(w, h) {
      this.interp.ensureSize(w, h);
      for (const l of this.pool) this.interp.destroyLayer(l);
      for (const f of this.frames) this.interp.destroyLayer(f.layer);
      if (this.rawLayer) this.interp.destroyLayer(this.rawLayer);
      this.pool = [];
      this.frames = [];
      for (let i = 0; i < POOL; i++) this.pool.push(this.interp.createLayer());
      this.rawLayer = this.interp.createLayer();
      this.size = { w, h };
      this.flowA = null;
      this.flowB = null;
      this.anchor = null;
      this.anchorErr = 0;
      this.playT = -1;
      this.lastTickNow = -1;
      this.lastFrameT = -1;
      this.lastT = -1;
      this.dtRing = [];
      this.stillT = -1;
      this.stats.width = w;
      this.stats.height = h;
    }

    /** 时间线上退回单帧时也要带模糊，否则一帧糊一帧清，看上去像在缩放。 */
    blurCopies() {
      const s = this.settings;
      return !!(s.mb && s.interp && s.mbAlgo !== 'temporal');
    }

    /** 暂停/卡顿时仍然出一帧，保证超分一直生效、画面不会闪回原画。 */
    renderStill() {
      const v = this.video;
      if (!this.rawLayer || v.readyState < 2) return;
      if (this.stillT !== v.currentTime) {
        if (!this.interp.uploadFrame(this.rawLayer, v, false)) return;
        this.stillT = v.currentTime;
      }
      this.interp.renderCopy(this.rawLayer);
    }

    tick = (now) => {
      if (!this.running) return;
      this.rafId = requestAnimationFrame(this.tick);
      this.tickCount++;

      if (this.geomDirty || (this.tickCount & 31) === 1) {
        this.geomDirty = false;
        this.syncGeometry();
      }
      if (!this.size) return;

      if (!this.settings.enabled) {
        this.overlay.setVisible(false);
        this.accumulate(now);
        return;
      }

      const video = this.video;
      if (video.paused || video.ended || video.seeking || video.readyState < 2) {
        this.overlay.setVisible(true);
        this.renderStill();
        this.accumulate(now);
        return;
      }

      if (this.frames.length === 0) {
        this.overlay.setVisible(false);
        this.accumulate(now);
        return;
      }

      this.overlay.setVisible(true);
      const last = this.frames.length - 1;

      if (!this.shouldInterpolate() || this.frames.length < 2) {
        this.interp.renderCopy(this.frames[last].layer);
        this.accumulate(now);
        return;
      }

      const period = this.frameDt || 0.0333;
      // 相位步进：每帧按墙钟前进，速度只做 ±2% 的慢修正。
      // 这样相邻输出帧在源时间轴上的步长才是均匀的——顺滑的关键在这里，
      // 合成器只是按给定的 alpha 采样，它不会自己把钳过的相位变顺。
      const rate = video.playbackRate || 1;
      if (this.lastTickNow < 0) this.lastTickNow = now;
      const dtn = Math.min(60, Math.max(1, now - this.lastTickNow)) / 1000;
      this.lastTickNow = now;

      const target = this.estimate(now) - this.delayFrames * period;
      if (this.playT < 0) this.playT = target;
      else {
        const err = target - this.playT;
        if (Math.abs(err) > 0.15) this.playT = target;
        else {
          this.speed = Math.max(0.98, Math.min(1.02, 1 + err * 0.8));
          this.playT += dtn * rate * this.speed;
        }
      }

      if (this.playT >= this.frames[last].t) {
        // 追上了最新一帧：先停在它上面，并把目标延迟轻微加大
        this.playT = this.frames[last].t;
        this.interp.renderCopy(this.frames[last].layer, this.blurCopies());
        this.starve++;
        this.delayFrames = Math.min(1.6, this.delayFrames + 0.002);
        this.accumulate(now);
        return;
      }
      if (this.playT < this.frames[0].t) this.playT = this.frames[0].t;

      if (this.starve > 0) this.starve--;
      else if (this.delayFrames > 1.05) this.delayFrames = Math.max(1.05, this.delayFrames - 0.001);

      let i = 0;
      for (let k = 0; k < last; k++) if (this.frames[k].t <= this.playT) i = k;
      const A = this.frames[i];
      const B = this.frames[i + 1];
      let alpha = (this.playT - A.t) / Math.max(1e-6, B.t - A.t);
      alpha = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;

      // 端点附近不再退回原帧：退回的那一帧会往后退半个相位，
      // 每一帧都来一次就是肉眼可见的一哆嗦；alpha≈0/1 时合成帧本来就等于原帧。
      if (this.flowA !== A.layer || this.flowB !== B.layer || this.flowGen !== this.interp.generation) {
        this.interp.computeFlow(A.layer, B.layer);
        this.flowA = A.layer;
        this.flowB = B.layer;
        this.flowGen = this.interp.generation;
      }
      this.interp.renderComposite(A.layer, B.layer, alpha);
      this.accumulate(now);
    };

    accumulate(now) {
      const w = this.win;
      if (!w.start) {
        w.start = now;
        w.last = now;
        return;
      }
      const dt = now - w.last;
      w.last = now;
      w.frames++;
      if (!w.base || dt < w.base) w.base = dt;
      if (dt > Math.max(24, w.base * 1.6)) w.dropped++;

      const span = now - w.start;
      if (span >= 900) {
        this.stats.outputFps = Math.round((w.frames * 1000) / span);
        this.stats.inputFps = Math.round(this.inputFps);
        this.stats.dropPct = w.frames ? Math.round((w.dropped * 100) / w.frames) : 0;
        this.stats.active = true;
        if (this.settings.showHud) {
          const size = this.settings.sr && this.stats.outWidth !== this.size.w
            ? `${this.size.w}×${this.size.h}→${this.stats.outWidth}×${this.stats.outHeight}`
            : `${this.size.w}×${this.size.h}`;
          const label = this.shouldInterpolate()
            ? `${this.stats.inputFps}→${this.stats.outputFps} fps`
            : `${this.stats.inputFps} fps ${BFI.i18n.t('hud.bypass')}`;
          this.overlay.setHud(BFI.i18n.t('hud.line', { label, size, drop: this.stats.dropPct }), true);
        } else {
          this.overlay.setHud('', false);
        }
        w.start = now;
        w.frames = 0;
        w.dropped = 0;
        w.base = 0;
      }
    }

    updateSettings(next) {
      const prev = this.settings;
      this.settings = next;
      BFI.i18n.setLang(next.lang);
      if (this.overlay) this.overlay.applyTheme(next);
      this.interp.applySettings(next);
      // 换帧生成算法要重编着色器；已有的帧可能没建亮度金字塔（线性混合不建），
      // 所以整条时间线作废，让后续帧按新算法重新上传
      if (next.interpAlgo !== prev.interpAlgo) this.resetTimeline();
      // 换光流档位会重编程序并清空光流缓存，必须立刻按当前尺寸重建，否则下一帧读到空缓存
      if (this.size && (this.interp.w !== this.size.w || this.interp.h !== this.size.h)) {
        this.rebuild(this.size.w, this.size.h);
      }
      if (
        next.sr !== prev.sr ||
        next.srAutoScale !== prev.srAutoScale ||
        next.srScale !== prev.srScale ||
        next.srMaxHeight !== prev.srMaxHeight ||
        next.maxHeight !== prev.maxHeight
      ) {
        this.geomDirty = true;
      }
      if (!next.showHud) this.overlay.setHud('', false);
      if (!next.enabled) this.overlay.setVisible(false);
    }

    dispose() {
      this.running = false;
      cancelAnimationFrame(this.rafId);
      try {
        this.video.cancelVideoFrameCallback(this.vfcHandle);
      } catch (e) {
        /* ignore */
      }
      if (this.ro) this.ro.disconnect();
      if (this.onMediaEvent) {
        this.video.removeEventListener('loadedmetadata', this.onMediaEvent);
        this.video.removeEventListener('emptied', this.onMediaEvent);
        this.video.removeEventListener('seeked', this.onMediaEvent);
        this.video.removeEventListener('ratechange', this.onMediaEvent);
      }
      if (this.interp) {
        for (const l of this.pool) this.interp.destroyLayer(l);
        for (const f of this.frames) this.interp.destroyLayer(f.layer);
        if (this.rawLayer) this.interp.destroyLayer(this.rawLayer);
        this.interp.dispose();
      }
      if (this.overlay) this.overlay.destroy();
      const gl = this.gl;
      if (gl) {
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      }
      this.pool = [];
      this.frames = [];
    }

    getStats() {
      return {
        ...this.stats,
        active: !!this.size && this.settings.enabled && !this.video.paused,
        error: this.error
      };
    }
  }

  BFI.Engine = Engine;
})();
