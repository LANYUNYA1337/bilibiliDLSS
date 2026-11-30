/* 共享命名空间：内容脚本、弹窗、设置页都会加载本文件（经典脚本，挂在 globalThis.BFI 上）。 */
(function () {
  'use strict';

  const BFI = (globalThis.BFI = globalThis.BFI || {});

  // 位移场金字塔：从粗到细，scale 表示该层一个纹素对应原始画面的多少像素。
  // radius 是块匹配搜索半径（单位：该层纹素），patch 是匹配块边长。
  const L16 = { scale: 16, radius: 4, patch: 3 };
  const L8 = { scale: 8, radius: 2, patch: 3 };
  const L4 = { scale: 4, radius: 1, patch: 3, subpixel: true };
  const L2 = { scale: 2, radius: 1, patch: 2, subpixel: true };

  // 位移场精度档位：层级越多收敛范围越大、末级越细。
  BFI.FLOW_LEVELS = {
    fast: [L16, { ...L8, subpixel: true }],
    standard: [L16, L8, L4],
    fine: [L16, L8, L4, L2]
  };

  BFI.FLOW_SHORT = { fast: '两级', standard: '三级', fine: '四级' };

  BFI.FLOW_LABEL = {
    fast: '快速 · 两级金字塔',
    standard: '标准 · 三级金字塔',
    fine: '精细 · 四级金字塔'
  };

  // 帧生成算法：按运动估计与合成的复杂度排序。
  BFI.INTERP_ALGOS = {
    bidir: {
      short: '双向 MC',
      label: '双向运动补偿 + 前后向一致性遮挡检测（Bidirectional MC + FB-Consistency）',
      note: '同时估计 A→B 与 B→A 位移场，用前后向一致性度量区分遮挡区与稠密区，遮挡区退回时间上更近的一帧。'
    },
    mh: {
      short: '多假设 MC',
      label: '多假设运动补偿（Multi-Hypothesis MC）',
      note: '在双向位移场上生成四组候选假设（正向、反向各沿前后向位移取样），逐像素取中值合成，遮挡边界不靠阈值判定而是由中值统计自动剔除离群假设。'
    },
    fsr3: {
      short: 'FSR 3 FG',
      label: 'FSR 3 帧生成（AMD FidelityFX Frame Generation · 移植）',
      note: '按 FSR 3 帧生成的思路合成：四组候选假设取中值，再用去遮挡（前后向一致性）与边缘保护（亮度梯度）决定哪些像素退回时间上更近的一帧。游戏里去遮挡靠引擎提供的深度图，视频里没有，这里用前后向一致性代替。'
    },
    pm: {
      short: 'PatchMatch',
      label: 'PatchMatch 双向运动估计 + 多假设合成（PatchMatch ME + MH）',
      note: '用邻域传播 + 随机搜索替代穷举块匹配（Barnes 2009；Stich 2013 用于帧插值），单层搜索半径从 ±4 扩到 ±16 纹素，覆盖快速横摇的大位移，同时把每层候选数从 81 降到 6。合成沿用多假设中值。'
    }
  };

  // 超分算法：按"插值核 → 边缘自适应 → 卷积神经网络"的谱系排列。
  BFI.SR_ALGOS = {
    lanczos: { short: 'Lanczos-3', label: 'Lanczos-3 抗振铃（AR-clamped）', note: '6×6 的 sinc 窗核，结果钳制在邻域值域内以抑制过冲白边。' },
    fsr: { short: 'FSR 1.0', label: 'AMD FSR 1.0（EASU + RCAS）', note: '默认。梯度方向估计驱动的边缘自适应上采样，配合对比度自适应锐化。' },
    anime4kS: { short: 'Anime4K S', label: 'Anime4K v3.2 CNN ×2（S）', note: '3 层 3×3 卷积的轻量 CNN（4/8 通道），depth-to-space 重建，面向动画线条。' },
    acnetS: {
      short: 'ACNet f8b4',
      label: 'ACNet f8b4 · hdn（亮度 CNN ×2）',
      note: 'Anime4KCPP 的 ACNet 轻量模型（2.7k 参数，4 层 3×3 卷积），hdn 变体在训练时带轻度降噪，对低码率压缩的线条更友好。只重建亮度，色度走 EASU。'
    },
    acnetM: {
      short: 'ACNet f8b8',
      label: 'ACNet f8b8 · hdn（亮度 CNN ×2）',
      note: 'ACNet 中等规模（5.1k 参数，8 层卷积），比 f8b4 多一倍通道深度，线条重建更完整。'
    },
    anime4kM: { short: 'Anime4K M', label: 'Anime4K v3.2 CNN ×2（M）', note: '8 层卷积的中等规模 CNN（8/16 通道），线条重建更完整，GPU 开销约为 S 的 3 倍。' }
  };

  // 弹窗里的快捷档位，只是把下面几个具体选项打包。
  BFI.PRESETS = {
    smooth: { key: 'smooth', label: '流畅', flowQuality: 'fast', maxHeight: 720 },
    balanced: { key: 'balanced', label: '均衡', flowQuality: 'standard', maxHeight: 1080 },
    quality: { key: 'quality', label: '高质量', flowQuality: 'fine', maxHeight: 1080 }
  };

  BFI.DEFAULTS = {
    enabled: true,

    // 帧生成
    interp: true,
    interpAlgo: 'mh',
    maxInputFps: 50,
    flowQuality: 'standard',
    maxHeight: 1080, // 处理分辨率上限，0 = 不限制
    fitDisplay: false, // 开启后按窗口设备像素封顶处理分辨率（窗口比视频小时省 GPU）
    flowSmooth: 'median', // none | median | guided | both
    occlusion: 'standard', // off | standard | aggressive
    antiGhost: 50, // 0..100
    pmRadius: 4, // PatchMatch 随机搜索振幅（层纹素）
    pmPasses: 2, // PatchMatch 迭代轮数
    fgEdge: 8, // FSR 3 帧生成的边缘保护强度

    // 运动模糊
    mb: false,
    mbAlgo: 'temporal', // temporal | vector | gaussian | radial
    mbStrength: 50, // 0..100
    mbSamples: 8, // 2..16

    // 超分
    sr: false,
    srAlgo: 'fsr',
    srAutoScale: true, // 倍率跟随显示像素
    srScale: 1.5, // 手动倍率，1..2
    srMaxHeight: 1440,
    srSharpen: true,
    srSharpness: 0.2, // RCAS stops，0 = 最锐
    srDenoise: true,
    acnetMode: 'hdn', // hdn | neutral

    // 显示
    showHud: true,

    // 界面外观：只改界面本身，不参与画面处理
    lang: 'auto', // auto | zh-CN | en
    uiAccent: '#fb7299',
    uiBg: '#15161c',
    uiOpacity: 80, // 面板底色不透明度 0..100
    uiRadius: 10, // 圆角 px
    uiGlass: 12, // 磨砂玻璃（backdrop-filter）px
    uiLiquid: false, // 太玻璃 / 液态玻璃高光
    uiBgImage: '', // 背景图片 data URL
    uiBgBlur: 0, // 背景图片高斯模糊 px
    uiFont: 13, // 基准字号 px
    uiShadow: 40, // 阴影强度 0..100
    uiAnim: true // 过渡动画
  };

  const BOOL_KEYS = [
    'enabled', 'interp', 'mb', 'sr', 'srAutoScale', 'srSharpen', 'srDenoise', 'showHud',
    'uiLiquid', 'uiAnim', 'fitDisplay'
  ];
  const NUM_RANGE = {
    maxInputFps: [24, 144],
    maxHeight: [360, 2160],
    srMaxHeight: [720, 4320],
    srScale: [1, 2],
    antiGhost: [0, 100],
    srSharpness: [0, 2],
    mbStrength: [0, 100],
    mbSamples: [2, 16],
    pmRadius: [2, 16],
    pmPasses: [1, 4],
    fgEdge: [0, 8],
    uiOpacity: [0, 100],
    uiRadius: [0, 24],
    uiGlass: [0, 32],
    uiBgBlur: [0, 32],
    uiFont: [10, 18],
    uiShadow: [0, 100]
  };
  // 字符串项：颜色必须是 #rgb/#rrggbb，背景图只收 data:image/ 前缀的 data URL
  const STRING_KEYS = {
    uiAccent: /^#[0-9a-f]{6}$/i,
    uiBg: /^#[0-9a-f]{6}$/i,
    uiBgImage: /^data:image\/[a-z+.-]+;/i
  };
  const ENUMS = {
    interpAlgo: Object.keys(BFI.INTERP_ALGOS),
    srAlgo: Object.keys(BFI.SR_ALGOS),
    flowQuality: Object.keys(BFI.FLOW_LEVELS),
    flowSmooth: ['none', 'median', 'guided', 'both'],
    occlusion: ['off', 'standard', 'aggressive'],
    acnetMode: ['hdn', 'neutral'],
    mbAlgo: ['temporal', 'vector', 'gaussian', 'radial']
  };

  BFI.normalizeSettings = function (s) {
    const out = { ...BFI.DEFAULTS };
    if (!s || typeof s !== 'object') return out;
    for (const k of BOOL_KEYS) if (typeof s[k] === 'boolean') out[k] = s[k];
    for (const k of Object.keys(NUM_RANGE)) {
      const v = Number(s[k]);
      if (Number.isFinite(v)) out[k] = Math.min(NUM_RANGE[k][1], Math.max(NUM_RANGE[k][0], v));
    }
    // 旧版把 0 当作"跟随原始分辨率"、把 'auto' 当作倍率档位，迁移到新语义
    if (Number(s.maxHeight) === 0) out.maxHeight = NUM_RANGE.maxHeight[1];
    if (s.srScale === 'auto') {
      out.srAutoScale = true;
    } else if (s.srScale !== undefined && !Number.isFinite(Number(s.srScale))) {
      out.srAutoScale = true;
    }
    for (const k of Object.keys(ENUMS)) if (ENUMS[k].includes(s[k])) out[k] = s[k];
    // 语言码必须是已加载的字典（i18n.js 及其语言包），否则回到跟随浏览器
    // 语言清单是静态的（字典按需加载，不一定已经在内存里），所以按 LANGS 校验
    if (typeof s.lang === 'string' && (s.lang === 'auto' || (BFI.LANGS || []).indexOf(s.lang) >= 0)) out.lang = s.lang;
    for (const k of Object.keys(STRING_KEYS)) {
      if (typeof s[k] === 'string' && STRING_KEYS[k].test(s[k]) && s[k].length < 4 * 1024 * 1024) out[k] = s[k];
    }
    return out;
  };

  BFI.loadSettings = function () {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(BFI.DEFAULTS, (v) => resolve(BFI.normalizeSettings(v)));
      } catch (e) {
        resolve({ ...BFI.DEFAULTS });
      }
    });
  };

  /**
   * 源帧率是否在上限之内。帧率由帧间隔中位数反推，量化误差和播放器抖动会让
   * 30fps 的源测出 29.9～31.5，所以留 max(2fps, 3%) 的测量容差，
   * 否则"≤ 30fps"会把正好 30fps 的源漏掉。
   */
  BFI.fpsWithin = function (fps, max) {
    const m = Number(max);
    return fps > 0 && fps <= m + Math.max(2, m * 0.03);
  };

  /** 上采样倍率：跟随显示像素时按窗口实际像素算，否则用手动倍率。 */
  BFI.srScaleFactor = function (auto, factor, nativeW, displayW) {
    if (auto) return displayW > 0 ? Math.max(1, displayW / nativeW) : 1;
    return Number(factor) || 1;
  };
})();
