/* 内容脚本集成测试：用同样的脚本顺序加载，检查播放器被接管、HUD 与统计消息正常。 */
(function () {
  'use strict';

  window.runContentTest = async function () {
    const out = { steps: [], error: null };
    try {
      const video = document.getElementById('v');
      const src = document.createElement('canvas');
      src.width = 480;
      src.height = 270;
      const g = src.getContext('2d');
      let t0 = performance.now();
      const draw = () => {
        const t = (performance.now() - t0) / 1000;
        g.fillStyle = '#000';
        g.fillRect(0, 0, 480, 270);
        g.fillStyle = '#fff';
        g.fillRect(((t * 240) % 520) - 20, 100, 8, 60);
        g.fillStyle = '#fb7299';
        g.fillRect(60, 40, 80, 40);
      };
      draw();
      video.srcObject = src.captureStream(30);
      await video.play();
      const timer = setInterval(draw, 33);

      await new Promise((r) => setTimeout(r, 2500));

      const layer = document.querySelector('.bfi-layer');
      const hud = document.querySelector('.bfi-hud');
      const canvas = document.querySelector('.bfi-canvas');
      out.steps.push({
        step: 'overlay',
        layer: !!layer,
        parentIsPlayer: layer ? layer.parentElement.id === 'player' : false,
        canvasPixels: canvas ? [canvas.width, canvas.height] : null,
        cssBox: layer ? [layer.style.width, layer.style.height] : null,
        display: layer ? layer.style.display : null
      });

      out.steps.push({ step: 'hud', text: hud ? hud.textContent : null });

      // 外观：设置里的颜色/圆角/玻璃/字号必须落到叠加信息上
      const badge = document.querySelector('.bfi-hud-badge');
      const hudCs = hud ? getComputedStyle(hud) : null;
      const bcs = badge ? getComputedStyle(badge) : null;
      out.steps.push({
        step: 'theme',
        panelVar: hudCs ? hudCs.getPropertyValue('--bf-panel').trim() : null,
        accentVar: hudCs ? hudCs.getPropertyValue('--bf-accent').trim() : null,
        radiusVar: hudCs ? hudCs.getPropertyValue('--bf-radius').trim() : null,
        liquid: hud ? hud.dataset.liquid : null,
        bg: bcs ? bcs.backgroundColor : null,
        radius: bcs ? bcs.borderRadius : null,
        font: bcs ? bcs.fontSize : null,
        pad: bcs ? bcs.paddingTop : null
      });

      const stats = await new Promise((resolve) => {
        let answered = false;
        const ret = window.__msg ? window.__msg({ type: 'bfi:stats' }, {}, (r) => {
          answered = true;
          resolve(r);
        }) : null;
        void ret;
        setTimeout(() => {
          if (!answered) resolve(null);
        }, 800);
      });
      out.steps.push({ step: 'stats', stats });

      // 时间线的兜底帧（拷贝路径）必须也带模糊：否则一帧糊一帧清，画面看着像在缩放
      const copies = [];
      const proto = BFI.Interpolator.prototype;
      const origCopy = proto.renderCopy;
      proto.renderCopy = function (layer, blur) {
        copies.push(blur ? 1 : 0);
        return origCopy.apply(this, arguments);
      };
      await new Promise((r) => setTimeout(r, 900));
      proto.renderCopy = origCopy;
      // 顺滑调度之后时间线很少再退回单帧（那本来就是旧实现的抖动源），
      // 所以除了统计实际发生的拷贝，还直接问引擎每个模糊档打算怎么处理拷贝帧。
      const eng = BFI.getEngine && BFI.getEngine();
      let decided = null;
      if (eng && typeof eng.blurCopies === 'function') {
        const saved = eng.settings;
        decided = ['temporal', 'vector', 'gaussian', 'radial'].map((algo) => {
          eng.settings = { ...saved, mb: true, mbAlgo: algo };
          return eng.blurCopies();
        });
        eng.settings = saved;
      }
      out.steps.push({ step: 'blurCopy', calls: copies.length, unblurred: copies.filter((v) => !v).length, decided });

      // 运行时改设置：换档位/换算法会重编着色器、重建帧缓存，是最容易崩的一条路径
      const switchTo = async (patch, label) => {
        const changes = {};
        for (const k of Object.keys(patch)) changes[k] = { newValue: patch[k] };
        window.__changed(changes, 'local');
        await new Promise((r) => setTimeout(r, 700));
        const s = await new Promise((resolve) => {
          window.__msg({ type: 'bfi:stats' }, {}, resolve);
          setTimeout(() => resolve(null), 800);
        });
        out.steps.push({ step: label, settings: s && s.settings, size: s && [s.width, s.height] });
      };

      if (window.__changed) {
        await switchTo({ flowQuality: 'fast' }, 'afterPresetChange');
        await switchTo({ interpAlgo: 'pm' }, 'afterInterpPm');
        await switchTo({ interpAlgo: 'bidir', sr: true, srAlgo: 'lanczos' }, 'afterSrLanczos');
        await switchTo({ sr: false }, 'afterSrOff');
      }

      // 关掉扩展：画布应当隐藏，露出原视频
      if (window.__changed) {
        window.__changed({ enabled: { newValue: false } }, 'local');
        await new Promise((r) => setTimeout(r, 600));
        const l = document.querySelector('.bfi-layer');
        out.steps.push({ step: 'afterDisable', display: l ? l.style.display : null });
      }

      clearInterval(timer);
    } catch (e) {
      out.error = String((e && e.stack) || e);
    }
    return out;
  };
})();
