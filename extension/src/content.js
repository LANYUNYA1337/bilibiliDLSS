/* 内容脚本：在 B 站页面上找到播放器、挂载引擎、与弹窗通信。 */
(function () {
  'use strict';

  const BFI = globalThis.BFI;
  if (!BFI || !BFI.Engine) return;
  if (globalThis.__BFI_CONTENT__) return;
  globalThis.__BFI_CONTENT__ = true;

  let settings = { ...BFI.DEFAULTS };
  let engine = null;
  let currentVideo = null;
  let timer = 0;

  // 神经导出模块需要当前播放器和引擎的实时帧率
  BFI.getEngine = () => engine;
  BFI.getVideo = () => currentVideo || bestVideo();

  function rectArea(v) {
    const r = v.getBoundingClientRect();
    return r.width >= 200 && r.height >= 120 && r.bottom > 0 && r.top < window.innerHeight
      ? r.width * r.height
      : 0;
  }

  function bestVideo() {
    let best = null;
    let bestArea = 0;
    for (const v of document.querySelectorAll('video')) {
      if (!v.currentSrc && v.readyState === 0) continue;
      const a = rectArea(v);
      if (a > bestArea) {
        bestArea = a;
        best = v;
      }
    }
    return best;
  }

  function teardown() {
    if (engine) {
      try {
        engine.dispose();
      } catch (e) {
        /* ignore */
      }
      engine = null;
    }
    currentVideo = null;
  }

  function ensure() {
    const v = bestVideo();

    // 已有播放器仍在正常工作时不抢占，除非新出现的大一圈以上。
    if (engine && currentVideo && currentVideo.isConnected && !engine.error) {
      const cur = rectArea(currentVideo);
      if (cur > 0 && (!v || v === currentVideo || rectArea(v) < cur * 1.4)) return;
    }

    if (!v) {
      teardown();
      return;
    }
    if (v === currentVideo && engine) return;

    teardown();
    currentVideo = v;
    try {
      engine = new BFI.Engine(v, settings);
      engine.start();
    } catch (e) {
      engine = null;
      currentVideo = null;
      BFI.lastError = String((e && e.message) || e);
      console.warn('[B站帧生成] 引擎启动失败：', e);
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'bfi:neuralExport') {
      const v = currentVideo || bestVideo();
      if (!v) return;
      BFI.neuralExport && BFI.neuralExport.show(v);
      sendResponse({ ok: true });
      return;
    }
    if (!msg || msg.type !== 'bfi:stats') return;
    if (!engine) return; // 这一帧没有播放器，交给有播放器的 frame 回答
    sendResponse({ ok: true, ...engine.getStats(), settings });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    BFI.loadSettings().then((s) => {
      settings = s;
      const langChanged = !!changes.lang;
      const after = () => { if (engine) engine.updateSettings(s); };
      if (langChanged) BFI.i18n.ensure(s.lang).then(after);
      else after();
    });
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) ensure();
  });

  window.addEventListener('pagehide', teardown);

  BFI.loadSettings().then((s) => {
    settings = s;
    // 字典是按需加载的：先把文案准备好，引擎的 HUD 才能一次就用对语言
    BFI.i18n.ensure(s.lang).then(() => {
      ensure();
      timer = setInterval(ensure, 1000);
    });
  });
})();
