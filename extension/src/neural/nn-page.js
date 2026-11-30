/*
 * 神经推理（页面主世界）：RIFE 补帧 + Real-ESRGAN 超分。
 *
 * 为什么放在页面主世界：ONNX Runtime 的 WebGPU 后端要加载 wasm 和 ES module，
 * content script 的隔离世界对动态 import 有限制，而扩展自己的静态资源又能通过
 * web_accessible_resources 直接给页面加载。
 *
 * 内容脚本通过 window.postMessage 驱动它：
 *   { __bfiNn: 1, id, op: 'init' | 'rife' | 'sr', ... }
 * 回复：{ __bfiNn: 1, id, ok: true, result } 或 { ..., ok: false, error }
 */
(function () {
  'use strict';
  if (window.__BFI_NN) return;
  window.__BFI_NN = true;

  // 自己的资源都以本脚本所在目录为基准（content script 的隔离世界改不了页面 window 上的变量）
  const selfSrc = (document.currentScript && document.currentScript.src) || '';
  const cutAt = selfSrc.indexOf('src/neural/nn-page.js');
  const base = window.__BFI_NN_BASE || (cutAt >= 0 ? selfSrc.slice(0, cutAt) : '');
  const sessions = {};
  let ortLoading = null;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('无法加载 ' + src));
      (document.head || document.documentElement).appendChild(s);
    });
  }

  async function ensureOrt() {
    if (window.ort) return window.ort;
    if (!ortLoading) {
      ortLoading = (async () => {
        await loadScript(base + 'lib/ort/ort.webgpu.min.js');
        const ort = window.ort;
        if (!ort) throw new Error('onnxruntime 没有挂到 window 上');
        ort.env.wasm.wasmPaths = base + 'lib/ort/';
        ort.env.wasm.numThreads = 1;
        ort.env.logLevel = 'error';
        return ort;
      })();
    }
    return ortLoading;
  }

  async function getSession(which) {
    if (sessions[which]) return sessions[which];
    const ort = await ensureOrt();
    const file = which === 'rife' ? 'models/rife47.onnx' : 'models/esrgan4b.onnx';
    const res = await fetch(base + file);
    if (!res.ok) throw new Error('模型读取失败：' + file);
    const buf = new Uint8Array(await res.arrayBuffer());
    const eps = navigator.gpu ? ['webgpu', 'wasm'] : ['wasm'];
    sessions[which] = await ort.InferenceSession.create(buf, { executionProviders: eps });
    return sessions[which];
  }

  /** 把 RGB(A) 的 Uint8ClampedArray 拆成 NCHW 的 float32 [0,1]。 */
  function toCHW(data, w, h, padW, padH) {
    const plane = padW * padH;
    const out = new Float32Array(3 * plane);
    for (let y = 0; y < padH; y++) {
      const sy = Math.min(h - 1, y);
      for (let x = 0; x < padW; x++) {
        const sx = Math.min(w - 1, x);
        const i = (sy * w + sx) * 4;
        const p = y * padW + x;
        out[p] = data[i] / 255;
        out[plane + p] = data[i + 1] / 255;
        out[2 * plane + p] = data[i + 2] / 255;
      }
    }
    return out;
  }

  function fromCHW(arr, w, h, stride) {
    const out = new Uint8ClampedArray(w * h * 4);
    const plane = stride;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const s = y * stride + x;
        const d = (y * w + x) * 4;
        out[d] = Math.max(0, Math.min(255, arr[s] * 255));
        out[d + 1] = Math.max(0, Math.min(255, arr[plane + s] * 255));
        out[d + 2] = Math.max(0, Math.min(255, arr[2 * plane + s] * 255));
        out[d + 3] = 255;
      }
    }
    return out;
  }

  const align32 = (n) => Math.ceil(n / 32) * 32;

  /** RIFE：两张连续帧 + 时间步 → 中间帧。 */
  async function runRife(a, b, t) {
    const sess = await getSession('rife');
    const w = a.width;
    const h = a.height;
    const pw = align32(w);
    const ph = align32(h);
    const ort = window.ort;
    const feeds = {
      img0: new ort.Tensor('float32', toCHW(a.data, w, h, pw, ph), [1, 3, ph, pw]),
      img1: new ort.Tensor('float32', toCHW(b.data, w, h, pw, ph), [1, 3, ph, pw])
    };
    if (sess.inputNames.length > 2) {
      feeds[sess.inputNames[2]] = new ort.Tensor('float32', new Float32Array([t]), [1]);
    }
    const out = await sess.run(feeds);
    const data = out[sess.outputNames[0]].data;
    return { width: w, height: h, data: fromCHW(data, w, h, pw) };
  }

  /** Real-ESRGAN x4 → 按需缩放到目标倍数。 */
  async function runSr(img, targetW) {
    const sess = await getSession('sr');
    const w = img.width;
    const h = img.height;
    const ort = window.ort;
    const feeds = { [sess.inputNames[0]]: new ort.Tensor('float32', toCHW(img.data, w, h, w, h), [1, 3, h, w]) };
    const out = await sess.run(feeds);
    const d = out[sess.outputNames[0]].data;
    const ow = w * 4;
    const oh = h * 4;
    const full = fromCHW(d, ow, oh, ow);
    if (!targetW || targetW >= ow) return { width: ow, height: oh, data: full };
    // 缩小到目标宽度，用 canvas 的双三次即可
    const src = document.createElement('canvas');
    src.width = ow;
    src.height = oh;
    src.getContext('2d').putImageData(new ImageData(full, ow, oh), 0, 0);
    const dst = document.createElement('canvas');
    const scale = targetW / ow;
    dst.width = Math.round(ow * scale);
    dst.height = Math.round(oh * scale);
    const g = dst.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, dst.width, dst.height);
    return { width: dst.width, height: dst.height, data: g.getImageData(0, 0, dst.width, dst.height).data };
  }

  const ops = {
    async init() {
      const ort = await ensureOrt();
      let adapter = null;
      try {
        const ad = await navigator.gpu.requestAdapter();
        adapter = ad ? [ad.info && ad.info.vendor, ad.info && ad.info.architecture].filter(Boolean).join(' ') : null;
      } catch (e) {
        adapter = null;
      }
      return { webgpu: !!navigator.gpu && !!adapter, adapter, ort: ort.env.versions ? ort.env.versions.common : null };
    },
    async warm(which) {
      await getSession(which);
      return { ok: true };
    },
    rife: (p) => runRife(p.a, p.b, p.t === undefined ? 0.5 : p.t),
    sr: (p) => runSr(p.img, p.targetW)
  };

  window.addEventListener('message', async (ev) => {
    const m = ev.data;
    if (!m || m.__bfiNn !== 1 || m.dir !== 'to-page') return;
    const reply = (payload) => window.postMessage({ __bfiNn: 1, dir: 'to-content', id: m.id, ...payload }, '*');
    try {
      const fn = ops[m.op];
      if (!fn) throw new Error('未知操作：' + m.op);
      const result = await fn(m);
      reply({ ok: true, result });
    } catch (e) {
      reply({ ok: false, error: String((e && e.message) || e) });
    }
  });
})();
