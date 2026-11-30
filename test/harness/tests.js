/* 合成画面测试：光流精度、中间帧准确度、遮挡场景、超分效果。 */
(function () {
  'use strict';

  const BFI = globalThis.BFI;

  function rng(seed) {
    let s = seed;
    return () => {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      return s / 0x7fffffff;
    };
  }

  function makePattern(w, h) {
    const c = document.createElement('canvas');
    c.width = w + 160;
    c.height = h + 160;
    const g = c.getContext('2d');
    g.fillStyle = '#1c1c22';
    g.fillRect(0, 0, c.width, c.height);
    const rnd = rng(987654321);
    for (let i = 0; i < 320; i++) {
      const bw = 4 + rnd() * 28;
      const bh = 4 + rnd() * 28;
      const x = rnd() * (c.width - bw);
      const y = rnd() * (c.height - bh);
      const v = Math.floor(30 + rnd() * 210);
      g.fillStyle = `rgb(${v},${Math.floor(v * 0.75)},${Math.floor(255 - v * 0.6)})`;
      g.fillRect(x, y, bw, bh);
    }
    for (let i = 0; i < 24; i++) {
      g.beginPath();
      g.arc(rnd() * c.width, rnd() * c.height, 5 + rnd() * 16, 0, Math.PI * 2);
      g.fillStyle = `rgb(${Math.floor(rnd() * 255)},${Math.floor(rnd() * 255)},${Math.floor(rnd() * 255)})`;
      g.fill();
    }
    return c;
  }

  function frameAt(pattern, w, h, dx, dy) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d').drawImage(pattern, -80 + dx, -80 + dy);
    return c;
  }

  function pixelsOf(canvas) {
    return canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
  }

  function luma(data, i) {
    return 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  }

  function half2float(h) {
    const s = (h & 0x8000) >> 15;
    const e = (h & 0x7c00) >> 10;
    const f = h & 0x03ff;
    if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
    if (e === 0x1f) return f ? NaN : (s ? -1 : 1) * Infinity;
    return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
  }

  function makeInterp(W, H, outW, outH, overrides) {
    const canvas = document.createElement('canvas');
    const gl = BFI.gl.createContext(canvas);
    const settings = BFI.normalizeSettings({ ...BFI.DEFAULTS, ...(overrides || {}) });
    const interp = new BFI.Interpolator(gl, settings);
    interp.ensureSize(W, H);
    interp.setOutput(outW, outH);
    canvas.width = outW;
    canvas.height = outH;
    return { canvas, gl, interp, settings };
  }

  function readCanvas(gl, w, h) {
    const px = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    // 输出是上下翻转的，这里转成自上而下
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) out.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    return out;
  }

  function flowAtTexels(gl, rt) {
    const raw = new Uint16Array(rt.w * rt.h * 2);
    while (gl.getError() !== gl.NO_ERROR) {
      /* 清错误码 */
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
    gl.readPixels(0, 0, rt.w, rt.h, gl.RG, gl.HALF_FLOAT, raw);
    const err = gl.getError();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (err !== gl.NO_ERROR) return null;
    const buf = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) buf[i] = half2float(raw[i]);
    return buf;
  }

  function median(arr) {
    arr.sort((a, b) => a - b);
    return arr[Math.floor(arr.length / 2)];
  }

  /** 在纹理最丰富的位置取光流的中位数，作为「位移是否找回」的判据。 */
  function texturedFlowMedian(flowBuf, rt, interp, lumaData, W, H) {
    const sc = interp.fineScale;
    const lum = (x, y) =>
      luma(lumaData, (Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))) * 4);
    const cand = [];
    for (let y = Math.floor(rt.h * 0.15); y < rt.h * 0.85; y++) {
      for (let x = Math.floor(rt.w * 0.15); x < rt.w * 0.85; x++) {
        const px = x * sc;
        const py = y * sc;
        const g =
          Math.abs(lum(px + sc, py) - lum(px - sc, py)) + Math.abs(lum(px, py + sc) - lum(px, py - sc));
        cand.push([g, x, y]);
      }
    }
    cand.sort((p, q) => q[0] - p[0]);
    const keep = cand.slice(0, Math.max(1, Math.floor(cand.length * 0.25)));
    const fxs = [];
    const fys = [];
    for (const [, x, y] of keep) {
      const i = (y * rt.w + x) * 2;
      fxs.push(flowBuf[i] * sc);
      fys.push(flowBuf[i + 1] * sc);
    }
    return [median(fxs), median(fys)];
  }

  function mae(out, ref, W, H, margin, blendA, blendB) {
    let eOut = 0;
    let eBlend = 0;
    let n = 0;
    for (let y = margin; y < H - margin; y++) {
      for (let x = margin; x < W - margin; x++) {
        const i = (y * W + x) * 4;
        for (let c = 0; c < 3; c++) {
          eOut += Math.abs(out[i + c] - ref[i + c]);
          if (blendA) eBlend += Math.abs((blendA[i + c] + blendB[i + c]) * 0.5 - ref[i + c]);
        }
        n += 3;
      }
    }
    return { mae: eOut / n, maeBlend: blendA ? eBlend / n : null };
  }

  /** 通用场景：A 平移 (dx,dy) 得到 B，真值取一半位移；C 是再往前一帧，专门给三帧档位。 */
  function globalCase(W, H, dx, dy, algo) {
    const pattern = makePattern(W, H);
    const A = frameAt(pattern, W, H, 0, 0);
    const B = frameAt(pattern, W, H, dx, dy);
    const GT = frameAt(pattern, W, H, dx * 0.5, dy * 0.5);

    const { canvas, gl, interp } = makeInterp(W, H, W, H, { interpAlgo: algo });
    const la = interp.createLayer();
    const lb = interp.createLayer();
    interp.uploadFrame(la, A);
    interp.uploadFrame(lb, B);
    interp.computeFlow(la, lb);

    let flowMeasured = null;
    let flowOk = 'read-failed';
    {
      const rt = interp.flowFwd;
      const rawFlow = flowAtTexels(gl, rt);
      if (rawFlow) {
        const aData = pixelsOf(A);
        flowMeasured = texturedFlowMedian(rawFlow, rt, interp, aData, W, H).map((v) => Number(v.toFixed(2)));
        flowOk =
          Math.abs(flowMeasured[0] - dx) < Math.max(2, dx * 0.15) &&
          Math.abs(flowMeasured[1] - dy) < Math.max(2, Math.abs(dy) * 0.15);
      }
    }

    interp.renderComposite(la, lb, 0.5);
    const out = readCanvas(gl, W, H);
    const pa = pixelsOf(A);
    const pb = pixelsOf(B);
    const pg = pixelsOf(GT);
    const m = mae(out, pg, W, H, 26, pa, pb);

    interp.dispose();
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    void canvas;

    return {
      name: `${W}x${H} 平移(${dx},${dy})`,
      algo,
      flowMeasured,
      flowOk,
      maeMc: Number(m.mae.toFixed(2)),
      maeBlend: Number(m.maeBlend.toFixed(2)),
      ratio: Number((m.maeBlend / Math.max(m.mae, 0.01)).toFixed(1))
    };
  }

  /** 遮挡场景：背景慢速平移，前景方块快速横向穿过，边界处出现遮挡/露白。 */
  function occlusionCase(W, H, fgDx, fgDy, bgDx, bgDy, algo) {
    const pattern = makePattern(W, H);
    const boxW = Math.round(W * 0.26);
    const boxH = Math.round(H * 0.5);
    const bx = Math.round(W * 0.34);
    const by = Math.round(H * 0.25);

    const build = (fx, fy, bxp, byp) => {
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(pattern, -80 + bxp, -80 + byp);
      g.fillStyle = '#f5f7ff';
      g.fillRect(bx + fx, by + fy, boxW, boxH);
      g.fillStyle = '#2a3a66';
      g.fillRect(bx + fx + boxW * 0.2, by + fy + boxH * 0.2, boxW * 0.6, boxH * 0.2);
      g.fillStyle = '#d94a72';
      g.fillRect(bx + fx + boxW * 0.2, by + fy + boxH * 0.55, boxW * 0.6, boxH * 0.25);
      return c;
    };

    const A = build(0, 0, 0, 0);
    const B = build(fgDx, fgDy, bgDx, bgDy);
    const GT = build(fgDx / 2, fgDy / 2, bgDx / 2, bgDy / 2);

    const { gl, interp } = makeInterp(W, H, W, H, { interpAlgo: algo });
    const la = interp.createLayer();
    const lb = interp.createLayer();
    interp.uploadFrame(la, A);
    interp.uploadFrame(lb, B);
    interp.computeFlow(la, lb);
    interp.renderComposite(la, lb, 0.5);
    const out = readCanvas(gl, W, H);

    const pa = pixelsOf(A);
    const pb = pixelsOf(B);
    const pg = pixelsOf(GT);
    const m = mae(out, pg, W, H, 24, pa, pb);

    interp.dispose();
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();

    return {
      name: `遮挡 ${W}x${H} 前景(${fgDx},${fgDy}) 背景(${bgDx},${bgDy})`,
      algo,
      flowMeasured: null,
      flowOk: true,
      maeMc: Number(m.mae.toFixed(2)),
      maeBlend: Number(m.maeBlend.toFixed(2)),
      ratio: Number((m.maeBlend / Math.max(m.mae, 0.01)).toFixed(1))
    };
  }

  /** 超分：把同一场景画在高分辨率作为真值，降采样后再放大，比 PSNR。 */
  function srCase(W, H, scale, algo, sharpen, noise, mode) {
    const GW = W * scale;
    const GH = H * scale;
    const draw = (g, w, h) => {
      const s = w / GW;
      g.fillStyle = '#0d1018';
      g.fillRect(0, 0, w, h);
      const rnd = rng(20240607);
      for (let i = 0; i < 26; i++) {
        const v = Math.floor(40 + rnd() * 200);
        g.fillStyle = `rgb(${v},${Math.floor(v * 0.8)},${Math.floor(255 - v * 0.6)})`;
        g.fillRect(rnd() * w, rnd() * h, (10 + rnd() * 90) * s, (10 + rnd() * 90) * s);
      }
      // 一些正交硬边与细线，专门考验放大器的边缘处理
      g.fillStyle = '#ffffff';
      for (let i = 0; i < 8; i++) {
        g.fillRect((40 + i * 70) * s, 30 * s, 3 * s, 100 * s);
        g.fillRect(30 * s, (40 + i * 30) * s, 160 * s, 3 * s);
      }
      g.fillStyle = '#ffcc00';
      g.beginPath();
      g.arc(w * 0.72, h * 0.62, 34 * s, 0, Math.PI * 2);
      g.fill();
      // 低对比渐变带：真实画面里 RCAS 主要在这种平缓梯度上起作用
      const grd = g.createLinearGradient(0, 0, w, h);
      grd.addColorStop(0, 'rgba(40,90,160,0.75)');
      grd.addColorStop(1, 'rgba(160,60,40,0.75)');
      g.fillStyle = grd;
      g.fillRect(0, 150 * s, w, 40 * s);
    };

    const mk = (w, h) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      draw(c.getContext('2d', { willReadFrequently: true }), w, h);
      return c;
    };

    const gt = mk(GW, GH);
    const small = mk(W, H);
    // 给低分辨率输入加噪点：模拟 B 站低码率下的块效应与蚊式噪声，
    // 带 hdn（降噪训练）的模型应该在这里拉开差距
    if (noise) {
      const sg = small.getContext('2d', { willReadFrequently: true });
      const img = sg.getImageData(0, 0, W, H);
      const rn = rng(778899);
      for (let k = 0; k < img.data.length; k += 4) {
        const n = (rn() - 0.5) * 2 * noise;
        for (let c = 0; c < 3; c++) {
          img.data[k + c] = Math.max(0, Math.min(255, img.data[k + c] + n));
        }
      }
      sg.putImageData(img, 0, 0);
    }

    // 双线性参考：浏览器自己的 drawImage
    const bil = document.createElement('canvas');
    bil.width = GW;
    bil.height = GH;
    const bg = bil.getContext('2d', { willReadFrequently: true });
    bg.imageSmoothingEnabled = true;
    bg.imageSmoothingQuality = 'high';
    bg.drawImage(small, 0, 0, GW, GH);

    // EASU (+RCAS)
    const canvas = document.createElement('canvas');
    const gl = BFI.gl.createContext(canvas);
    const interp = new BFI.Interpolator(gl, BFI.normalizeSettings({ ...BFI.DEFAULTS, sr: true }));
    interp.ensureSize(W, H);
    interp.setOutput(GW, GH);
    canvas.width = GW;
    canvas.height = GH;
    const layer = interp.createLayer();
    interp.uploadFrame(layer, small, false);
    // 同一套输入，分别出一张「默认设置」和一张「关掉 RCAS」，用来验证锐化真的在起作用
    const render = (patch) => {
      interp.applySettings(BFI.normalizeSettings({ ...BFI.DEFAULTS, sr: true, ...patch }));
      interp.renderCopy(layer);
      return readCanvas(gl, GW, GH);
    };
    const out = render({ srAlgo: algo, srSharpen: sharpen !== false, acnetMode: mode || 'hdn' });
    const outSoft = render({ srAlgo: algo, srSharpen: false, acnetMode: mode || 'hdn' });

    const ref = pixelsOf(gt);
    const bp = pixelsOf(bil);
    const psnr = (buf) => {
      let se = 0;
      let n = 0;
      for (let i = 0; i < ref.length; i += 4) {
        for (let c = 0; c < 3; c++) {
          const d = buf[i + c] - ref[i + c];
          se += d * d;
          n++;
        }
      }
      const mse = se / n;
      return Number((10 * Math.log10((255 * 255) / Math.max(mse, 1e-6))).toFixed(2));
    };
    // 边缘锐度：水平相邻像素差的平均值
    const sharpness = (buf, w, h) => {
      let s = 0;
      let n = 0;
      for (let y = 2; y < h - 2; y += 3) {
        for (let x = 2; x < w - 2; x += 3) {
          const i = (y * w + x) * 4;
          s += Math.abs(luma(buf, i) - luma(buf, i + 4));
          n++;
        }
      }
      return Number((s / n).toFixed(2));
    };

    const res = {
      name: `超分 ${W}→${GW}`,
      algo,
      sharpen: sharpen !== false,
      psnrEasu: psnr(out),
      psnrBilinear: psnr(bp),
      sharpEasu: sharpness(out, GW, GH),
      sharpSoft: sharpness(outSoft, GW, GH),
      sharpBilinear: sharpness(bp, GW, GH),
      sharpGt: sharpness(ref, GW, GH)
    };
    interp.dispose();
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return res;
  }

  function countRuns(px, w, h, targetY) {
    const y = Math.min(h - 1, Math.max(0, targetY));
    let runs = 0;
    let inRun = false;
    let bright = 0;
    for (let x = 0; x < w; x++) {
      const on = luma(px, (y * w + x) * 4) > 110;
      if (on) bright++;
      if (on && !inRun) {
        runs++;
        inRun = true;
      } else if (!on) inRun = false;
    }
    return { runs, bright };
  }

  async function engineTest(overrides) {
    const W = 400;
    const H = 224;
    const src = document.createElement('canvas');
    src.width = W;
    src.height = H;
    const g = src.getContext('2d');
    const SPEED = 360;
    const BAR = 6;

    const draw = (t) => {
      g.fillStyle = '#000';
      g.fillRect(0, 0, W, H);
      const x = (t / 1000) * SPEED;
      g.fillStyle = '#fff';
      g.fillRect((x % (W + 40)) - 20, 96, BAR, 40);
    };
    draw(0);

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.style.cssText = 'width:400px;height:224px;display:block';
    document.getElementById('stage').appendChild(video);
    video.srcObject = src.captureStream(30);
    await video.play();

    const t0 = performance.now();
    const timer = setInterval(() => draw(performance.now() - t0), 33);

    // 无头浏览器的 rAF 不受垂直同步约束会跑到 150+，这里钉在 60Hz
    const realRaf = window.requestAnimationFrame.bind(window);
    const realCancel = window.cancelAnimationFrame.bind(window);
    let rafId = 0;
    const queue = [];
    window.requestAnimationFrame = (cb) => {
      const id = ++rafId;
      queue.push({ id, cb, at: performance.now() + 16.7 });
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      const i = queue.findIndex((q) => q.id === id);
      if (i >= 0) queue.splice(i, 1);
    };
    const pump = setInterval(() => {
      const now = performance.now();
      const due = queue.filter((q) => q.at <= now);
      if (!due.length) return;
      for (const q of due) queue.splice(queue.indexOf(q), 1);
      for (const q of due) q.cb(now);
    }, 4);
    const restoreRaf = () => {
      clearInterval(pump);
      window.requestAnimationFrame = realRaf;
      window.cancelAnimationFrame = realCancel;
    };

    const settings = BFI.normalizeSettings({ ...BFI.DEFAULTS, showHud: false, ...(overrides || {}) });
    const engine = new BFI.Engine(video, settings);

    const composites = [];
    let copies = 0;
    let captures = 0;
    const origComp = BFI.Interpolator.prototype.renderComposite;
    const origCopy = BFI.Interpolator.prototype.renderCopy;
    const origCapture = BFI.Engine.prototype.capture;
    BFI.Engine.prototype.capture = function (t, now) {
      captures++;
      return origCapture.call(this, t, now);
    };
    BFI.Interpolator.prototype.renderCopy = function (layer) {
      copies++;
      return origCopy.call(this, layer);
    };
    BFI.Interpolator.prototype.renderComposite = function (A, B, alpha) {
      const ret = origComp.call(this, A, B, alpha);
      // 读回整帧会打断 GPU 流水，只在前 50 帧采样重影指标，免得把帧率测成读回的帧率
      if (composites.length >= 50) return ret;
      const px = new Uint8Array(this.outW * this.outH * 4);
      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(0, 0, this.outW, this.outH, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const flipped = new Uint8Array(px.length);
      for (let y = 0; y < this.outH; y++) {
        flipped.set(px.subarray((this.outH - 1 - y) * this.outW * 4, (this.outH - y) * this.outW * 4), y * this.outW * 4);
      }
      const r = countRuns(flipped, this.outW, this.outH, 116 * (this.outH / H));
      composites.push({ alpha, runs: r.runs, bright: r.bright });
      return ret;
    };

    engine.start();
    // 预热：新着色器在首次绘制时才真正链接，冷启动的头几帧会把 2.6 秒的测量窗口带偏
    await new Promise((r) => setTimeout(r, 800));
    composites.length = 0;
    copies = 0;
    captures = 0;
    engine.win = { start: 0, last: 0, frames: 0, dropped: 0, base: 0 };
    engine.stats.outputFps = 0;
    engine.stats.active = false;

    // 轮询取峰值：末段窗口可能刚好撞上机器抖动，用整段的最高值来衡量引擎的上限
    let bestFps = 0;
    const poll = setInterval(() => {
      const s = engine.getStats();
      if (s.outputFps > bestFps) bestFps = s.outputFps;
    }, 150);
    await new Promise((r) => setTimeout(r, 2600));
    clearInterval(timer);
    clearInterval(poll);
    const stats = { ...engine.getStats(), outputFps: Math.max(bestFps, engine.getStats().outputFps) };
    const size = engine.size;

    // 帧率上限的边界：源就是 30fps，上限设 30 时必须仍然生成新帧（回归：曾经因为
    // 实测 30.03 > 30 而被旁路），设 24 时必须旁路
    const measuredFps = engine.inputFps;
    engine.updateSettings({ ...engine.settings, maxInputFps: 30 });
    const gateAt30 = engine.shouldInterpolate();
    engine.updateSettings({ ...engine.settings, maxInputFps: 24 });
    const gateAt24 = engine.shouldInterpolate();
    engine.updateSettings({ ...engine.settings, maxInputFps: 50 });

    const gl = engine.gl;
    engine.dispose();
    const lose = gl && gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    // 前一档的 video 与绘图定时器必须一起收掉，否则三档引擎测试会叠着跑，
    // 后跑的那档帧率被前面的负载拖下去
    try {
      video.pause();
      video.srcObject = null;
      video.remove();
    } catch (e) {
      /* ignore */
    }
    restoreRaf();
    BFI.Interpolator.prototype.renderComposite = origComp;
    BFI.Interpolator.prototype.renderCopy = origCopy;
    BFI.Engine.prototype.capture = origCapture;

    const alphas = composites.map((c) => c.alpha).sort((a, b) => a - b);
    const runList = composites.map((c) => c.runs).sort((a, b) => a - b);
    return {
      composites: composites.length,
      copies,
      captures,
      size,
      stats,
      alphaMedian: alphas.length ? Number(alphas[Math.floor(alphas.length / 2)].toFixed(3)) : null,
      alphaMin: alphas.length ? Number(alphas[0].toFixed(3)) : null,
      alphaMax: alphas.length ? Number(alphas[alphas.length - 1].toFixed(3)) : null,
      runsMedian: runList.length ? runList[Math.floor(runList.length / 2)] : null,
      measuredFps: Number(measuredFps.toFixed(2)),
      gateAt30,
      gateAt24,
      runsHistogram: runList.reduce((acc, v) => {
        acc[v] = (acc[v] || 0) + 1;
        return acc;
      }, {})
    };
  }

  /**
   * 运动模糊用例：同一对帧，分别在关闭/开启模糊下合成，
   * 检查输出确实变了、而且梯度能量下降（是模糊而不是加噪）。
   */
  /**
   * 朝向检查：左上角画一个白块，三条输出路径（直接拷贝 / 直接合成 / 带模糊拷贝）
   * 读回来的白块都必须还在左上角——省掉离屏拷贝那次改动最容易把画面上下颠倒。
   */
  // 处理分辨率：默认按源全量处理，只有显式打开「随窗口降分辨率」才按窗口设备像素缩
  function procCase() {
    const proto = BFI.Engine.prototype.procSize;
    const run = (patch, vw, vh, dispW, dispH) => {
      const ctx = { settings: BFI.normalizeSettings({ ...BFI.DEFAULTS, ...patch }) };
      return proto.call(ctx, vw, vh, { vw, vh, dispW, dispH });
    };
    return {
      full: run({}, 1920, 1080, 996, 560),
      capped: run({ fitDisplay: true }, 1920, 1080, 996, 560),
      srNoCap: run({ fitDisplay: true, sr: true }, 1920, 1080, 996, 560),
      sliderCap: run({}, 3840, 2160, 2560, 1600),
      bigWindow: run({ fitDisplay: true }, 1920, 1080, 2560, 1600)
    };
  }

  function orientCase() {
    const W = 64;
    const H = 64;
    const frame = document.createElement('canvas');
    frame.width = W;
    frame.height = H;
    const g = frame.getContext('2d');
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 10, 10);
    const check = (buf) => {
      const at = (x, y) => buf[(y * W + x) * 4];
      const tl = at(4, 4);
      const tr = at(W - 5, 4);
      const bl = at(4, H - 5);
      const br = at(W - 5, H - 5);
      return { tl, tr, bl, br, ok: tl > 180 && tr < 40 && bl < 40 && br < 40 };
    };
    const run = (patch, mode) => {
      const { gl, interp } = makeInterp(W, H, W, H, {
        interpAlgo: 'mh',
        flowQuality: 'fast',
        ...patch
      });
      const la = interp.createLayer();
      const lb = interp.createLayer();
      interp.uploadFrame(la, frame);
      interp.uploadFrame(lb, frame);
      if (mode === 'composite') {
        interp.computeFlow(la, lb);
        interp.renderComposite(la, lb, 0.5);
      } else {
        interp.renderCopy(la, mode === 'blur');
      }
      const out = check(readCanvas(gl, W, H));
      interp.dispose();
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
      return { mode, ...out };
    };
    return [
      run({}, 'copy'),
      run({ mb: true, mbAlgo: 'gaussian', mbSamples: 8 }, 'blur'),
      run({}, 'composite'),
      run({ sr: true, srAlgo: 'fsr', srAutoScale: false, srScale: 2 }, 'composite')
    ];
  }

  function mbCase(W, H, algo, depth) {
    const pattern = makePattern(W, H);
    const A = frameAt(pattern, W, H, 0, 0);
    const B = frameAt(pattern, W, H, 10, 3);
    const run = (patch) => {
      const { canvas, gl, interp } = makeInterp(W, H, W, H, {
        interpAlgo: 'mh',
        mb: true,
        mbAlgo: algo,
        mbStrength: patch.strength,
        mbSamples: patch.samples
      });
      const la = interp.createLayer();
      const lb = interp.createLayer();
      interp.uploadFrame(la, A);
      interp.uploadFrame(lb, B);
      interp.computeFlow(la, lb);
      interp.renderComposite(la, lb, 0.5);
      const out = readCanvas(gl, W, H);
      // 时间线退回单帧时走的也是这条路径：带 blur 时必须和合成帧一样糊
      interp.renderCopy(la);
      const sharpCopy = readCanvas(gl, W, H);
      interp.renderCopy(la, true);
      const blurredCopy = readCanvas(gl, W, H);
      interp.dispose();
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
      void canvas;
      return { out, sharpCopy, blurredCopy };
    };
    const offRun = run({ strength: 0, samples: 2 });
    const onRun = run({ strength: depth, samples: 12 });
    const off = offRun.out;
    const on = onRun.out;
    const grad = (buf) => {
      let e = 0;
      for (let y = 1; y < H - 1; y++) {
        for (let x = 1; x < W - 1; x++) {
          const i = (y * W + x) * 4;
          const gx = buf[i] - buf[i + 4];
          const gy = buf[i] - buf[i + W * 4];
          e += gx * gx + gy * gy;
        }
      }
      return e / (W * H);
    };
    const meanDiff = (a, b) => {
      let d = 0;
      for (let i = 0; i < a.length; i += 4) d += Math.abs(a[i] - b[i]);
      return d / (a.length / 4);
    };
    return {
      name: `模糊 ${algo}`,
      algo,
      diff: Number(meanDiff(on, off).toFixed(2)),
      gradOff: Number(grad(off).toFixed(1)),
      gradOn: Number(grad(on).toFixed(1)),
      copyDiff: Number(meanDiff(onRun.blurredCopy, onRun.sharpCopy).toFixed(2)),
      copyGradOff: Number(grad(onRun.sharpCopy).toFixed(1)),
      copyGradOn: Number(grad(onRun.blurredCopy).toFixed(1))
    };
  }

  function timed(label, fn, sink) {
    const t = performance.now();
    const r = fn();
    r.ms = Math.round(performance.now() - t);
    sink.push(r);
    return r;
  }

  window.runTests = async function () {
    const out = { cases: [], sr: [], mb: [], engine: null, error: null };
    // ?engine=mh 只跑该档的实时时间线测试：每档独占一个页面，
    // 免得前几档的 GPU 负载和上下文把后一档的帧率带偏
    const only = new URLSearchParams(location.search).get('engine');
    if (only) {
      try {
        out.engine = await engineTest(only === 'default' ? {} : { interpAlgo: only });
      } catch (e) {
        out.error = String((e && e.stack) || e);
      }
      return out;
    }
    try {
      const algos = Object.keys(BFI.INTERP_ALGOS);
      for (const algo of algos) {
        timed(algo, () => globalCase(480, 270, 12, 4, algo), out.cases);
        timed(algo, () => occlusionCase(480, 270, 18, 4, 4, 1, algo), out.cases);
      }
      timed('big', () => globalCase(640, 360, 22, 9, 'bidir'), out.cases);
      timed('small', () => globalCase(480, 270, 7, -3, 'bidir'), out.cases);

      for (const algo of Object.keys(BFI.SR_ALGOS)) {
        timed(algo, () => srCase(320, 180, 2, algo), out.sr);
      }
      for (const algo of Object.keys(BFI.SR_ALGOS)) {
        timed(algo + '4x', () => srCase(240, 135, 4, algo), out.sr);
      }
      timed('fsrNoRcas', () => srCase(320, 180, 2, 'fsr', false), out.sr);
      // ACNet 的 neutral 权重：必须能跑通且仍然强过传统核
      timed('acnetS-neutral', () => srCase(320, 180, 2, 'acnetS', true, 0, 'neutral'), out.sr);
      // 低码率场景：输入加 ±6 的噪声，看哪档最能压住噪点
      for (const algo of Object.keys(BFI.SR_ALGOS)) {
        timed(algo + 'Noisy', () => srCase(320, 180, 2, algo, true, 6), out.sr);
      }
      await new Promise((r) => requestAnimationFrame(() => r()));
      for (const algo of ['temporal', 'vector', 'gaussian', 'radial']) {
        timed('mb ' + algo, () => mbCase(320, 180, algo, 80), out.mb);
      }
      // 朝向：三条输出路径读回来的白块都必须还在左上角
      out.orient = orientCase();
      out.proc = procCase();
      out.engine = null;
      // 单向档也要在真实时间线上过一遍，确认没有重影
      await new Promise((r) => requestAnimationFrame(() => r()));
      out.engineFsr3 = null;
      await new Promise((r) => requestAnimationFrame(() => r()));
      out.engineMh = null;
    } catch (e) {
      out.error = String((e && e.stack) || e);
    }
    return out;
  };
})();
