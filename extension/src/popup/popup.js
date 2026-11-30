(function () {
  'use strict';

  const BFI = globalThis.BFI;
  const $ = (id) => document.getElementById(id);
  const t = (k, v) => BFI.i18n.t(k, v);
  const ORDER = ['smooth', 'balanced', 'quality'];

  let settings = { ...BFI.DEFAULTS };
  let tabId = null;
  let timer = 0;

  function build() {
    const wrap = $('presets');
    for (const key of ORDER) {
      const b = document.createElement('button');
      b.textContent = t('preset.' + key);
      b.dataset.key = key;
      b.addEventListener('click', () => {
        const p = BFI.PRESETS[key];
        save({ flowQuality: p.flowQuality, maxHeight: p.maxHeight });
      });
      wrap.appendChild(b);
    }
    $('enable').addEventListener('click', () => save({ enabled: !settings.enabled }));
    $('hud').addEventListener('change', () => save({ showHud: $('hud').checked }));
    $('more').addEventListener('click', () => {
      chrome.runtime.openOptionsPage();
      window.close();
    });
  }

  function activePreset() {
    for (const key of ORDER) {
      const p = BFI.PRESETS[key];
      if (p.flowQuality === settings.flowQuality && p.maxHeight === settings.maxHeight) return key;
    }
    return null;
  }

  function applyLook() {
    BFI.theme.apply(document.documentElement, settings);
    BFI.i18n.apply(document);
    document.title = t('app.name');
  }

  function render() {
    applyLook();
    $('enable').setAttribute('aria-checked', String(settings.enabled));
    $('hud').checked = settings.showHud;
    const act = activePreset();
    for (const b of $('presets').children) b.classList.toggle('sel', b.dataset.key === act);
    const interp = settings.interp
      ? BFI.i18n.algo('interp', settings.interpAlgo, 'short')
      : t('popup.note.interpOff');
    const sr = settings.sr ? BFI.i18n.algo('sr', settings.srAlgo, 'short') : t('popup.note.srOff');
    const flow = BFI.i18n.flow(settings.flowQuality, true);
    $('presetNote').textContent = t('popup.note', { interp, sr, flow, cap: settings.maxHeight });
  }

  function save(patch) {
    settings = BFI.normalizeSettings({ ...settings, ...patch });
    if (patch.lang !== undefined) BFI.i18n.setLang(settings.lang);
    chrome.storage.local.set(settings);
    render();
    poll();
  }

  function setState(kind, sub, foot) {
    $('led').className = `led${kind ? ' ' + kind : ''}`;
    $('sub').textContent = sub;
    if (foot) {
      $('foot').textContent = foot;
      $('foot').className = `foot${kind === 'err' ? ' err' : ''}`;
    }
  }

  function clearStats() {
    for (const id of ['sIn', 'sOut', 'sRes', 'sDrop']) $(id).textContent = '—';
  }

  function offline() {
    clearStats();
    setState('', t('popup.offline.sub'), t('popup.offline.foot'));
  }

  function renderStats(s) {
    $('sIn').textContent = s.inputFps ? `${s.inputFps} fps` : '—';
    $('sOut').textContent = s.outputFps ? `${s.outputFps} fps` : '—';
    if (s.width && s.outWidth && s.outWidth !== s.width) {
      $('sRes').textContent = `${s.width}→${s.outWidth}`;
    } else {
      $('sRes').textContent = s.width ? `${s.width}×${s.height}` : '—';
    }
    $('sDrop').textContent = s.inputFps ? `${s.dropPct}%` : '—';

    if (s.error) {
      setState('err', t('popup.err.sub'), s.error);
      return;
    }
    if (!settings.enabled) {
      setState('', t('popup.paused.sub'), t('popup.paused.foot'));
      return;
    }
    if (s.inputFps && !BFI.fpsWithin(s.inputFps, settings.maxInputFps)) {
      setState('', t('popup.highSrc.sub', { fps: s.inputFps }), t('popup.highSrc.foot'));
      return;
    }
    if (!settings.interp) {
      setState('on', t('popup.srOnly.sub'), t('popup.srOnly.foot'));
      return;
    }
    if (s.active && s.inputFps > 0) {
      setState('on', `${s.inputFps} → ${s.outputFps} fps`, t('popup.active.foot'));
      return;
    }
    setState('', t('popup.idle.sub'), t('popup.idle.foot'));
  }

  function poll() {
    if (tabId == null) {
      offline();
      return;
    }
    chrome.tabs.sendMessage(tabId, { type: 'bfi:stats' }, (res) => {
      if (chrome.runtime.lastError || !res || !res.ok) {
        offline();
        return;
      }
      if (res.settings) {
        const incoming = BFI.normalizeSettings(res.settings);
        if (JSON.stringify(incoming) !== JSON.stringify(settings)) {
          const langChanged = incoming.lang !== settings.lang;
          settings = incoming;
          if (langChanged) BFI.i18n.ensure(settings.lang).then(render);
          else {
            BFI.i18n.setLang(settings.lang);
            render();
          }
        }
      }
      renderStats(res);
    });
  }

  BFI.loadSettings().then((s) => {
    settings = s;
    BFI.i18n.ensure(settings.lang).then(() => {
      build();
      render();
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      tabId = tabs && tabs[0] ? tabs[0].id : null;
        poll();
        timer = setInterval(poll, 600);
      });
    });
  });

  document.getElementById('neural').addEventListener('click', () => {
    if (tabId == null) return;
    chrome.tabs.sendMessage(tabId, { type: 'bfi:neuralExport' }, () => {
      void chrome.runtime.lastError;
      window.close();
    });
  });

  window.addEventListener('unload', () => clearInterval(timer));
})();
