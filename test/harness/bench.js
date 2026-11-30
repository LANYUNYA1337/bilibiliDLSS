/* 性能探针：在给定分辨率下测「一帧光流 + 一次合成」的真实 GPU 耗时。 */
(function () {
  'use strict';
  const BFI = globalThis.BFI;

  function pattern(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = '#1c1c22';
    g.fillRect(0, 0, w, h);
    let s = 987654321;
    const rnd = () => {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      return s / 0x7fffffff;
    };
    for (let i = 0; i < 420; i++) {
      const v = Math.floor(30 + rnd() * 210);
      g.fillStyle = `rgb(${v},${Math.floor(v * 0.75)},${Math.floor(255 - v * 0.6)})`;
      g.fillRect(rnd() * w, rnd() * h, 4 + rnd() * 28, 4 + rnd() * 28);
    }
    return c;
  }

  function renderer(gl) {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
  }

  function median(a) {
    const b = a.slice().sort((x, y) => x - y);
    return b[b.length >> 1];
  }

  /** 一个配置：建两帧、跑 ITER 次「光流 + 合成」，返回每帧毫秒数的中位数。 */
  function measure(W, H, label, patch, ITER, scale) {
    const s = scale || 1;
    const oW = Math.round(W * s);
    const oH = Math.round(H * s);
    const st = BFI.normalizeSettings({ ...BFI.DEFAULTS, ...patch });
    const canvas = document.createElement('canvas');
    const gl = BFI.gl.createContext(canvas);
    const interp = new BFI.Interpolator(gl, st);
    interp.ensureSize(W, H);
    interp.setOutput(oW, oH);
    canvas.width = oW;
    canvas.height = oH;

    const A = document.createElement('canvas');
    A.width = W;
    A.height = H;
    A.getContext('2d').drawImage(pattern(W + 64, H + 64), 0, 0);
    const B = document.createElement('canvas');
    B.width = W;
    B.height = H;
    B.getContext('2d').drawImage(pattern(W + 64, H + 64), -6, -2);

    const la = interp.createLayer();
    const lb = interp.createLayer();
    interp.uploadFrame(la, A);
    interp.uploadFrame(lb, B);

    // gl.finish() 在 ANGLE/D3D11 上并不真正等待 GPU，读回 1 个像素才会强制同步。
    const px = new Uint8Array(4);
    const sync = () => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    };
    const flow = true;
    const run = (n) => {
      for (let i = 0; i < n; i++) {
        if (flow) interp.computeFlow(la, lb);
        interp.renderComposite(la, lb, 0.5 + (i % 2 ? 0.01 : -0.01));
      }
      sync();
    };
    run(5);
    // 单帧不到 1ms，计时器分辨率不够；计时整块再平均。
    const samples = [];
    for (let k = 0; k < 5; k++) {
      const t = performance.now();
      run(ITER);
      gl.finish();
      samples.push((performance.now() - t) / ITER);
    }
    const ms = median(samples);
    interp.dispose();
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return { label, ms: Number(ms.toFixed(3)), totalMs: Number((ms * ITER).toFixed(2)) };
  }

  /** 只测超分这一段：场景纹理 → 放大 → (RCAS) → 画布。 */
  function measureSR(W, H, algo, sharpen, ITER) {
    const oW = Math.round(W * 1.5);
    const oH = Math.round(H * 1.5);
    const st = BFI.normalizeSettings({ ...BFI.DEFAULTS, sr: true, srAlgo: algo, srSharpen: sharpen });
    const canvas = document.createElement('canvas');
    const gl = BFI.gl.createContext(canvas);
    canvas.width = oW;
    canvas.height = oH;
    const interp = new BFI.Interpolator(gl, st);
    interp.ensureSize(W, H);
    interp.setOutput(oW, oH);
    const layer = interp.createLayer();
    interp.uploadFrame(layer, pattern(W, H), false);

    const px = new Uint8Array(4);
    const run = (n) => {
      for (let i = 0; i < n; i++) interp.renderCopy(layer);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    };
    run(5);
    const samples = [];
    for (let k = 0; k < 5; k++) {
      const t = performance.now();
      run(ITER);
      samples.push((performance.now() - t) / ITER);
    }
    const ms = median(samples);
    interp.dispose();
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return {
      label: `超分 ${algo}${sharpen ? ' +RCAS' : ''} 1080p→1.5x`,
      ms: Number(ms.toFixed(3)),
      totalMs: Number((ms * ITER).toFixed(2))
    };
  }

  window.runDebug = function () {
    const probe = document.createElement('canvas');
    const gl = BFI.gl.createContext(probe);
    const name = renderer(gl);
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();

    const interp = [];
    for (const [W, H, res] of [
      [1280, 720, '720p'],
      [1920, 1080, '1080p']
    ]) {
      for (const algo of ['bidir', 'mh', 'fsr3', 'pm']) {
        interp.push(measure(W, H, `${res} ${algo}`, { interpAlgo: algo }, 40));
      }
      for (const q of ['fast', 'fine']) {
        interp.push(measure(W, H, `${res} bidir/${q}`, { interpAlgo: 'bidir', flowQuality: q }, 40));
      }
      interp.push(measure(W, H, `${res} bidir → 1.5x`, { interpAlgo: 'bidir' }, 40, 1.5));
    }
    const sr = [];
    for (const algo of ['lanczos', 'fsr', 'anime4kS', 'anime4kM', 'acnetS', 'acnetM']) {
      sr.push(measureSR(1920, 1080, algo, true, 20));
    }

    return { renderer: name, interp, sr, budget60fps: 16.7 };
  };
})();
