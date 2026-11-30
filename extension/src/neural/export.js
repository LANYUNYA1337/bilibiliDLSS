/*
 * 神经增强导出：把当前视频的一小段用 RIFE 补帧（30→60fps）、可选 Real-ESRGAN 放大，
 * 用 WebCodecs 编码、webm-muxer 封装，最后下载成 WebM 文件。
 *
 * 为什么是"导出"而不是实时：实测 RIFE 在 512×288 上要 270～320ms/帧、Real-ESRGAN 4B
 * 在 320×180 上要 133ms/帧，而 60fps 的预算是 16.7ms。神经网只能离线跑。
 */
(function () {
  'use strict';
  const BFI = globalThis.BFI;
  if (!BFI || globalThis.__BFI_EXPORT__) return;
  const T = (k, v) => (BFI.i18n ? BFI.i18n.t(k, v) : k);
  globalThis.__BFI_EXPORT__ = true;


  const BASE = chrome.runtime && chrome.runtime.getURL ? chrome.runtime.getURL('') : '';

  const state = {
    panel: null,
    video: null,
    running: false,
    cancel: false,
    injected: false,
    seconds: 1,
    rife: true,
    sr: false
  };

  // ---- 与页面主世界的神经运行时通信 ----
  let seq = 0;
  const pending = new Map();

  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (!m || m.__bfiNn !== 1 || m.dir !== 'to-content') return;
    const cb = pending.get(m.id);
    if (!cb) return;
    pending.delete(m.id);
    if (m.ok) cb.resolve(m.result);
    else cb.reject(new Error(m.error || T('nx.err.fail')));
  });

  function nnCall(op, args, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(T('nx.err.timeout', { op })));
      }, timeoutMs || 120000);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        }
      });
      window.postMessage({ __bfiNn: 1, dir: 'to-page', id, op, ...args }, '*');
    });
  }

  function ensureRuntime() {
    if (state.injected) return Promise.resolve();
    state.injected = true;
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = BASE + 'src/neural/nn-page.js';
      s.onload = () => resolve();
      s.onerror = () => {
        state.injected = false;
        reject(new Error(T('nx.err.inject')));
      };
      (document.head || document.documentElement).appendChild(s);
    });
  }

  // ---- 面板 ----
  const CSS = `
.bfi-nx{position:fixed;z-index:2147483000;right:18px;bottom:18px;width:286px;padding:14px 14px 12px;
  background:var(--bf-panel,#16181d);color:var(--bf-on-panel,#e7e9ee);border:1px solid var(--bf-accent-line,rgba(255,255,255,.14));
  border-radius:var(--bf-radius,12px);box-shadow:var(--bf-shadow,0 12px 32px rgba(0,0,0,.5));
  backdrop-filter:blur(var(--bf-glass,0px)) saturate(1.5);-webkit-backdrop-filter:blur(var(--bf-glass,0px)) saturate(1.5);
  font:var(--bf-font,13px)/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
.bfi-nx h3{margin:0 0 2px;font-size:calc(var(--bf-font,13px) + 1px);font-weight:600}
.bfi-nx .sub{color:var(--bf-on-panel-dim,#8b93a1);font-size:calc(var(--bf-font,13px) - 1.5px);margin-bottom:10px}
.bfi-nx .row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:7px 0}
.bfi-nx label{color:var(--bf-on-panel-dim,#c3c9d4)}
.bfi-nx select{background:var(--bf-field,rgba(0,0,0,.25));color:var(--bf-on-panel,#e7e9ee);border:1px solid var(--bf-accent-line,rgba(255,255,255,.14));border-radius:var(--bf-radius-sm,7px);padding:3px 6px;font:inherit}
.bfi-nx input[type=range]{flex:1;accent-color:var(--bf-accent,#3b82f6);min-width:0}
.bfi-nx .sec{font-variant-numeric:tabular-nums;color:var(--bf-on-panel-dim,#c3c9d4);min-width:34px;text-align:right}
.bfi-nx .acts{display:flex;gap:8px;margin-top:12px}
.bfi-nx button{flex:1;border:0;border-radius:var(--bf-radius-sm,8px);padding:7px 0;font:inherit;font-weight:600;cursor:pointer}
.bfi-nx .go{background:var(--bf-accent,#3b82f6);color:#fff}
.bfi-nx .go[disabled]{background:#2b3550;color:#7c869c;cursor:default}
.bfi-nx .stop{background:var(--bf-field,#2b2f37);color:var(--bf-on-panel-dim,#c3c9d4)}
.bfi-nx .bar{height:5px;margin-top:10px;border-radius:3px;background:#22262e;overflow:hidden}
.bfi-nx .bar i{display:block;height:100%;width:0;background:var(--bf-accent,#3b82f6);transition:width .2s}
.bfi-nx .msg{margin-top:8px;font-size:11.5px;color:#8b93a1;min-height:16px}
.bfi-nx .msg.err{color:#f87171}
.bfi-nx .msg.ok{color:#4ade80}
`;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }

  function buildPanel() {
    if (state.panel) return state.panel;
    const style = el('style');
    style.textContent = CSS;
    document.documentElement.appendChild(style);

    const p = el('div', 'bfi-nx');
    p.innerHTML = `
      <h3 data-i18n="nx.title"></h3>
      <div class="sub" data-i18n="nx.sub"></div>
      <div class="row"><label data-i18n="nx.seconds"></label><input type="range" data-k="seconds" min="1" max="30" step="1"><b class="sec"></b></div>
      <div class="row"><label data-i18n="nx.rife"></label><input type="checkbox" data-k="rife" checked></div>
      <div class="row"><label data-i18n="nx.sr"></label><input type="checkbox" data-k="sr"></div>
      <div class="bar"><i></i></div>
      <div class="msg" data-i18n="nx.hint"></div>
      <div class="acts"><button class="go" data-i18n="nx.start"></button><button class="stop" data-i18n="nx.stop"></button></div>`;
    document.documentElement.appendChild(p);
    if (BFI.i18n) BFI.i18n.apply(p);
    // 面板跟着外观设置走：颜色、圆角、玻璃、字号都取同一套变量
    if (BFI.theme && BFI.i18n) {
      BFI.loadSettings().then((s) => {
        BFI.i18n.setLang(s.lang);
        BFI.theme.apply(p, s);
        BFI.i18n.apply(p);
      });
    }

    const secRange = p.querySelector('[data-k="seconds"]');
    const secLabel = p.querySelector('.sec');
    const syncSec = () => {
      secLabel.textContent = `${secRange.value} s`;
    };
    secRange.value = String(state.seconds);
    syncSec();
    p.querySelector('[data-k="rife"]').checked = state.rife;
    p.querySelector('[data-k="sr"]').checked = state.sr;
    secRange.addEventListener('input', syncSec);
    secRange.addEventListener('change', (e) => {
      state.seconds = Number(e.target.value);
    });
    p.querySelector('[data-k="rife"]').addEventListener('change', (e) => {
      state.rife = e.target.checked;
    });
    p.querySelector('[data-k="sr"]').addEventListener('change', (e) => {
      state.sr = e.target.checked;
    });
    p.querySelector('.go').addEventListener('click', () => start());
    p.querySelector('.stop').addEventListener('click', () => {
      if (state.running) state.cancel = true;
      else hide();
    });
    state.panel = p;
    return p;
  }

  function progress(pct, text, kind) {
    const p = state.panel;
    if (!p) return;
    p.querySelector('.bar i').style.width = Math.max(0, Math.min(100, pct)) + '%';
    const msg = p.querySelector('.msg');
    msg.className = 'msg' + (kind ? ' ' + kind : '');
    msg.textContent = text;
  }

  function hide() {
    if (state.panel) state.panel.style.display = 'none';
  }

  function show(video) {
    state.video = video;
    const p = buildPanel();
    p.style.display = 'block';
    progress(0, T('nx.progress.prep'));
    ensureRuntime()
      .then(() => nnCall('init', {}, 60000))
      .then((r) => {
        if (!state.running) {
          progress(0, r.webgpu ? T('nx.progress.webgpu', { adapter: r.adapter || 'GPU' }) : T('nx.progress.wasm'));
        }
      })
      .catch((e) => progress(0, e.message, 'err'));
  }

  // ---- 导出流水线 ----
  // 按源分辨率导出，不做任何降采样：帧数由时长决定，清晰度交给源和 Real-ESRGAN。
  function fitSize(v) {
    const w = v.videoWidth || 640;
    const h = v.videoHeight || 360;
    return { w: Math.max(2, Math.round(w) & ~1), h: Math.max(2, Math.round(h) & ~1) };
  }

  function sourceFps() {
    const eng = BFI.getEngine && BFI.getEngine();
    const v = eng && eng.getStats ? eng.getStats().inputFps : 0;
    return Math.min(240, Math.max(1, Math.round(v || 30)));
  }

  function seek(v, t) {
    return new Promise((resolve) => {
      const done = () => {
        v.removeEventListener('seeked', done);
        resolve();
      };
      v.addEventListener('seeked', done);
      v.currentTime = t;
      setTimeout(done, 1200);
    });
  }

  async function start() {
    if (state.running) return;
    const v = state.video;
    if (!v || !v.videoWidth) {
      progress(0, T('nx.err.noVideo'), 'err');
      return;
    }
    state.running = true;
    state.cancel = false;
    const go = state.panel.querySelector('.go');
    go.disabled = true;
    const wasPaused = v.paused;
    const t0 = v.currentTime;
    try {
      progress(2, T('nx.progress.models'));
      await ensureRuntime();
      const init = await nnCall('init', {}, 60000);

      const fps = sourceFps();
      // 输出帧率跟着实际节奏走：RIFE 在每两帧之间插一帧，所以是源帧率的两倍。
      // 原来写死 60，24fps 的源导出后会被按 60fps 打时间戳，播放就快了 1.28 倍。
      const outFps = state.rife ? fps * 2 : fps;
      const size = fitSize(v);
      const frames = Math.max(2, Math.round(state.seconds * fps));
      const canvas = document.createElement('canvas');
      canvas.width = size.w;
      canvas.height = size.h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      // 1) 抓帧
      v.pause();
      const src = [];
      for (let i = 0; i < frames; i++) {
        if (state.cancel) throw new Error(T('nx.err.cancel'));
        await seek(v, t0 + i / fps);
        ctx.drawImage(v, 0, 0, size.w, size.h);
        src.push(ctx.getImageData(0, 0, size.w, size.h));
        progress(2 + (i / frames) * 28, T('nx.progress.grab', { i: i + 1, n: frames }));
      }

      // 2) 神经处理
      const out = [];
      const work = state.rife ? frames * 2 - 1 : frames;
      let done = 0;
      const mark = (label) => {
        done++;
        progress(30 + (done / work) * 50, `${label} ${done}/${work}${init.webgpu ? '' : T('nx.progress.slow')}`);
      };
      for (let i = 0; i < frames; i++) {
        if (state.cancel) throw new Error(T('nx.err.cancel'));
        let img = src[i];
        if (state.sr) {
          const s = await nnCall('sr', { img: { width: img.width, height: img.height, data: img.data }, targetW: img.width * 2 }, 300000);
          img = { width: s.width, height: s.height, data: s.data };
        }
        out.push(img);
        mark(state.sr ? T('nx.mark.sr') : T('nx.mark.fg'));
        if (state.rife && i < frames - 1) {
          const mid = await nnCall(
            'rife',
            { a: { width: src[i].width, height: src[i].height, data: src[i].data }, b: { width: src[i + 1].width, height: src[i + 1].height, data: src[i + 1].data }, t: 0.5 },
            300000
          );
          let mimg = { width: mid.width, height: mid.height, data: mid.data };
          if (state.sr) {
            const s = await nnCall('sr', { img: { width: mimg.width, height: mimg.height, data: mimg.data }, targetW: mimg.width * 2 }, 300000);
            mimg = { width: s.width, height: s.height, data: s.data };
          }
          out.push(mimg);
          mark(state.sr ? T('nx.mark.sr') : T('nx.mark.fg'));
        }
      }

      // 3) 编码
      progress(82, T('nx.progress.encode'));
      const blob = await encode(out, outFps);
      const name = `bfi-neural-${Math.round(t0)}s-${Date.now().toString(36)}.webm`;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.documentElement.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(a.href);
        a.remove();
      }, 10000);
      progress(100, T('nx.progress.done', { w: out[0].width, h: out[0].height, n: out.length, fps: outFps, mb: (blob.size / 1048576).toFixed(1) }), 'ok');
    } catch (e) {
      progress(0, String((e && e.message) || e), 'err');
    } finally {
      state.running = false;
      go.disabled = false;
      try {
        v.currentTime = t0;
        if (!wasPaused) v.play().catch(() => {});
      } catch (err) {
        /* ignore */
      }
    }
  }

  async function encode(frames, outFps) {
    const w = frames[0].width;
    const h = frames[0].height;
    const target = new WebMMuxer.ArrayBufferTarget();
    const muxer = new WebMMuxer.Muxer({
      target,
      video: { codec: 'V_VP9', width: w, height: h, frameRate: outFps }
    });
    const errors = [];
    const encoder = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: (e) => errors.push(e)
    });
    encoder.configure({ codec: 'vp09.00.10.08', width: w, height: h, bitrate: 12_000_000, framerate: outFps });

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const step = 1e6 / outFps;
    for (let i = 0; i < frames.length; i++) {
      if (errors.length) throw errors[0];
      const f = frames[i];
      ctx.putImageData(new ImageData(f.data, f.width, f.height), 0, 0);
      const vf = new VideoFrame(canvas, { timestamp: Math.round(i * step), duration: Math.round(step) });
      encoder.encode(vf, { keyFrame: i % Math.max(1, Math.round(outFps)) === 0 });
      vf.close();
      while (encoder.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 4));
      if (i % 15 === 0) progress(82 + (i / frames.length) * 15, T('nx.progress.encodeN', { i, n: frames.length }));
    }
    await encoder.flush();
    encoder.close();
    muxer.finalize();
    return new Blob([target.buffer], { type: 'video/webm' });
  }

  BFI.neuralExport = {
    toggle(video) {
      const p = buildPanel();
      if (p.style.display === 'none' || !p.style.display) {
        if (state.running) return;
        show(video);
      } else {
        hide();
      }
    },
    show
  };
})();
