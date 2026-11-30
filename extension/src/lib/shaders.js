/* 所有 GLSL ES 3.00 着色器源码。 */
(function () {
  'use strict';

  const BFI = globalThis.BFI;
  const S = (BFI.shaders = {});

  // 全屏大三角。顶点 p = (0,0)/(2,0)/(0,2)，裁剪空间坐标 p*2-1 = -1..3；
  // 屏幕可见范围内的 p 恰好是 0..1，所以 vUV 必须直接取 p（不能减半）。
  // uFlipY = -1 用于最终输出到画布（画布原点在左下，纹理原点在左上）。
  S.vert = `#version 300 es
precision highp float;
uniform float uFlipY;
out vec2 vUV;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUV = p;
  vec2 c = p * 2.0 - 1.0;
  gl_Position = vec4(c.x, c.y * uFlipY, 0.0, 1.0);
}`;

  // 视频帧 → 亮度（顺便 2x2 缩小）。用 texelFetch 精确取四个纹素，不受过滤方式影响。
  S.lumaFromColor = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSrc;
in vec2 vUV;
out vec4 o;
float L(ivec2 p, ivec2 hi) {
  vec3 c = texelFetch(uSrc, clamp(p, ivec2(0), hi), 0).rgb;
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}
void main() {
  ivec2 hi = textureSize(uSrc, 0) - 1;
  ivec2 s = ivec2(gl_FragCoord.xy) * 2;
  float v = L(s, hi) + L(s + ivec2(1, 0), hi) + L(s + ivec2(0, 1), hi) + L(s + ivec2(1, 1), hi);
  o = vec4(v * 0.25, 0.0, 0.0, 1.0);
}`;

  // 亮度金字塔逐级缩小。
  S.downsample = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSrc;
in vec2 vUV;
out vec4 o;
float L(ivec2 p, ivec2 hi) { return texelFetch(uSrc, clamp(p, ivec2(0), hi), 0).r; }
void main() {
  ivec2 hi = textureSize(uSrc, 0) - 1;
  ivec2 s = ivec2(gl_FragCoord.xy) * 2;
  float v = L(s, hi) + L(s + ivec2(1, 0), hi) + L(s + ivec2(0, 1), hi) + L(s + ivec2(1, 1), hi);
  o = vec4(v * 0.25, 0.0, 0.0, 1.0);
}`;

  // 视频帧降采样到处理分辨率（仅当源尺寸与处理尺寸不一致时使用）。
  S.resample = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
in vec2 vUV;
out vec4 o;
void main() {
  o = texture(uSrc, vUV);
}`;

  // 金字塔块匹配。radius/patch 通过 JS 展开成常量，循环可被完全展开。
  /** 分层块匹配：src 的每个像素在 dst 里落在哪。 */
  S.blockMatch = function (radius, patch, subpixel) {
    const offs =
      patch >= 3
        ? [
            [-1, -1], [0, -1], [1, -1],
            [-1, 0], [0, 0], [1, 0],
            [-1, 1], [0, 1], [1, 1]
          ]
        : [[0, 0], [1, 0], [0, 1], [1, 1]];

    const taps = offs
      .map(([ox, oy]) => {
        const q = `clamp(p + ivec2(${ox}, ${oy}), ivec2(0), uSize - 1)`;
        return `  s += abs(texelFetch(uLumA, ${q}, 0).r - texelFetch(uLumB, clamp(${q} + d, ivec2(0), uSize - 1), 0).r);`;
      })
      .join('\n');

    return `#version 300 es
precision highp float;
precision highp int;
#define R ${radius}
uniform sampler2D uLumA;
uniform sampler2D uLumB;
uniform sampler2D uInit;
uniform ivec2 uSize;
uniform float uInitScale;
uniform bool uHasInit;
uniform float uRegular;
uniform float uKeepRatio;
in vec2 vUV;
out vec4 o;

float sadAt(ivec2 p, ivec2 d) {
  float s = 0.0;
${taps}
  return s;
}

float parab(float sm, float s0, float sp) {
  float den = sm - 2.0 * s0 + sp;
  if (abs(den) < 1e-6) return 0.0;
  return clamp(0.5 * (sm - sp) / den, -0.5, 0.5);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 c = ivec2(0);
  if (uHasInit) {
    vec2 f = texture(uInit, (vec2(p) + 0.5) / vec2(uSize)).rg;
    c = ivec2(round(f * uInitScale));
  }
  float best = 1e20;
  ivec2 bd = c;
  for (int dy = -R; dy <= R; ++dy) {
    for (int dx = -R; dx <= R; ++dx) {
      ivec2 d = c + ivec2(dx, dy);
      float s = sadAt(p, d) + uRegular * float(abs(dx) + abs(dy));
      if (s < best) {
        best = s;
        bd = d;
      }
    }
  }
  // 与"沿用初始位移"相比收益不足时退回初始值：平坦区域里任何方向都很像，
  // 让块匹配瞎猜会毁掉生成结果，宁可按静止处理。
  // 注意这里比较的是没有加正则项的原始 SAD，否则惩罚项会把真实的改进吃掉。
  float sInit = sadAt(p, c);
  float sBest = sadAt(p, bd);
  if (sBest >= sInit * uKeepRatio) bd = c;

  vec2 res = vec2(bd);
${
  subpixel
    ? `  float s0 = sadAt(p, bd);
  float smx = sadAt(p, bd - ivec2(1, 0));
  float spx = sadAt(p, bd + ivec2(1, 0));
  float smy = sadAt(p, bd - ivec2(0, 1));
  float spy = sadAt(p, bd + ivec2(0, 1));
  res += vec2(parab(smx, s0, spx), parab(smy, s0, spy));`
    : ''
}
  o = vec4(res, 0.0, 1.0);
}`;
  };

  // PatchMatch 位移细化：邻域传播 + 随机搜索，替代穷举块匹配（Barnes 2009；Stich 2013 用于帧插值）。
  // 每轮只评估 6 个候选（自身、左右上下邻居、随机偏移），搜索范围由 uRand 决定，
  // 所以同样的耗时可以把搜索半径从穷举的 ±R 扩到 ±4R 以上。
  S.patchMatch = function (patch) {
    const offs =
      patch >= 3
        ? [
            [-1, -1], [0, -1], [1, -1],
            [-1, 0], [0, 0], [1, 0],
            [-1, 1], [0, 1], [1, 1]
          ]
        : [[0, 0], [1, 0], [0, 1], [1, 1]];

    const taps = offs
      .map(([ox, oy]) => {
        const q = `clamp(p + ivec2(${ox}, ${oy}), ivec2(0), uSize - 1)`;
        return `  s += abs(texelFetch(uLumA, ${q}, 0).r - texelFetch(uLumB, clamp(${q} + d, ivec2(0), uSize - 1), 0).r);`;
      })
      .join('\n');

    return `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uLumA;
uniform sampler2D uLumB;
uniform sampler2D uFlow;
uniform ivec2 uSize;
uniform int uStep;
uniform float uRand;
uniform float uSeed;
uniform float uRegular;
uniform float uMargin;
in vec2 vUV;
out vec4 o;

float sadAt(ivec2 p, ivec2 d) {
  float s = 0.0;
${taps}
  return s;
}

ivec2 flowAt(ivec2 p) {
  return ivec2(round(texelFetch(uFlow, clamp(p, ivec2(0), uSize - 1), 0).rg));
}

float hash01(ivec2 p, float k) {
  uint h = uint(p.x) * 1597u + uint(p.y) * 51749u + uint(k * 65535.0) * 2654435761u;
  h ^= h >> 15;
  h *= 2246822519u;
  h ^= h >> 13;
  h *= 3266489917u;
  h ^= h >> 16;
  return float(h) * (1.0 / 4294967295.0);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 own = flowAt(p);
  ivec2 bd = own;
  float best = sadAt(p, own);

  ivec2 nb[4];
  nb[0] = flowAt(p - ivec2(uStep, 0));
  nb[1] = flowAt(p + ivec2(uStep, 0));
  nb[2] = flowAt(p - ivec2(0, uStep));
  nb[3] = flowAt(p + ivec2(0, uStep));
  for (int i = 0; i < 4; ++i) {
    float s = sadAt(p, nb[i]) + uRegular * float(abs(nb[i].x - own.x) + abs(nb[i].y - own.y));
    if (s < best) {
      best = s;
      bd = nb[i];
    }
  }

  // 随机搜索按 PatchMatch 的经典做法逐轮减半：从 uRand 一路收到亚纹素，
  // 一轮内扫过 5 个尺度，比"一轮一个随机候选"的收敛概率高一个量级
  float amp = uRand;
  for (int k = 0; k < 5; ++k) {
    vec2 r = vec2(
      hash01(p + ivec2(k * 13, k * 7), uSeed + float(k)),
      hash01(p + ivec2(101 + k * 29, 37 + k * 11), uSeed + float(k) + 0.5)
    ) * 2.0 - 1.0;
    ivec2 cand = bd + ivec2(round(r.x * amp), round(r.y * amp));
    // 随机候选要明显优于当前解才采纳：遮挡区里"碰巧长得像"的随机匹配 SAD 也不高，
    // 不设门槛会让位移场在遮挡边界上乱跳
    if (sadAt(p, cand) < best * uMargin) {
      best = sadAt(p, cand);
      bd = cand;
    }
    amp *= 0.5;
  }

  o = vec4(vec2(bd), 0.0, 1.0);
}`;
  };

  // 光流平滑：中值滤波压离群值，引导滤波保运动边缘；uMode 决定用哪个。
  S.smoothFlow = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uFlow;
uniform sampler2D uLum;
uniform ivec2 uSize;
uniform int uMode;   // 0 = 中值, 1 = 引导, 2 = 两者混合
in vec2 vUV;
out vec4 o;

float med9(float v[9]) {
  for (int i = 1; i < 9; i++) {
    float key = v[i];
    int j = i - 1;
    while (j >= 0 && v[j] > key) {
      v[j + 1] = v[j];
      j--;
    }
    v[j + 1] = key;
  }
  return v[4];
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float l0 = texelFetch(uLum, clamp(p, ivec2(0), uSize - 1), 0).r;
  float xs[9];
  float ys[9];
  vec2 acc = vec2(0.0);
  float wsum = 0.0;
  int k = 0;
  for (int y = -1; y <= 1; ++y) {
    for (int x = -1; x <= 1; ++x) {
      ivec2 q = clamp(p + ivec2(x, y), ivec2(0), uSize - 1);
      vec2 f = texelFetch(uFlow, q, 0).rg;
      xs[k] = f.x;
      ys[k] = f.y;
      k++;
      float dl = texelFetch(uLum, q, 0).r - l0;
      float w = exp(-dl * dl * 140.0) * ((x == 0 && y == 0) ? 4.0 : 1.0);
      acc += f * w;
      wsum += w;
    }
  }
  vec2 med = vec2(med9(xs), med9(ys));
  vec2 gd = acc / max(wsum, 1e-6);
  vec2 res = uMode == 0 ? med : (uMode == 1 ? gd : mix(med, gd, 0.5));
  o = vec4(res, 0.0, 1.0);
}`;

  // 前后向一致性：|f(x) + b(x + f(x))|，两个方向对不上就说明遮挡或误匹配。
  S.consistency = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uFwd;
uniform sampler2D uBwd;
uniform ivec2 uSize;
uniform float uFlowToPx;
uniform float uSigma;
in vec2 vUV;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 uv = (vec2(p) + 0.5) / vec2(uSize);
  vec2 f = texelFetch(uFwd, p, 0).rg;
  vec2 b = texelFetch(uBwd, p, 0).rg;
  vec2 fpx = f * uFlowToPx;
  vec2 bpx = b * uFlowToPx;
  vec2 bAtF = texture(uBwd, uv + f / vec2(uSize)).rg * uFlowToPx;
  vec2 fAtB = texture(uFwd, uv + b / vec2(uSize)).rg * uFlowToPx;
  float s2 = uSigma * uSigma;
  vec2 eF = fpx + bAtF;
  vec2 eB = bpx + fAtB;
  o = vec4(exp(-dot(eF, eF) / s2), exp(-dot(eB, eB) / s2), 0.0, 1.0);
}`;

  // 双边上采样光流 + 亮度，几个合成器共用。
  const COMPOSITE_HELPER = `
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// 亮度引导的双边上采样：光流在低分辨率上算，运动边缘不该被摊平
vec2 flowAt(sampler2D flow, vec2 uv, float l0) {
  vec2 fc = uv * uFlowSize - 0.5;
  vec2 base = floor(fc);
  vec2 frac = fc - base;
  vec2 acc = vec2(0.0);
  float wsum = 0.0;
  for (int y = 0; y < 2; ++y) {
    for (int x = 0; x < 2; ++x) {
      ivec2 tc = clamp(ivec2(base) + ivec2(x, y), ivec2(0), ivec2(uFlowSize) - 1);
      float dl = texelFetch(uLumA, tc, 0).r - l0;
      float wl = exp(-dl * dl * 90.0);
      float wb = (x == 0 ? 1.0 - frac.x : frac.x) * (y == 0 ? 1.0 - frac.y : frac.y) + 1e-4;
      acc += texelFetch(flow, tc, 0).rg * (wl * wb);
      wsum += wl * wb;
    }
  }
  return acc / max(wsum, 1e-6);
}

vec2 clampFlow(vec2 f) {
  float m = length(f);
  return m > uMaxFlowPx ? f * (uMaxFlowPx / m) : f;
}

// 逐通道中值（四个样本）：总和减去最小、最大，剩下两个取平均
vec3 median4(vec3 a, vec3 b, vec3 c, vec3 d) {
  vec3 lo = min(min(a, b), min(c, d));
  vec3 hi = max(max(a, b), max(c, d));
  return 0.5 * (a + b + c + d - lo - hi);
}`;

  /**
   * 运动补偿合成器。
   *   mci    只算正向位移场，两个方向共用一个向量，光度差决定融合还是单帧回退
   *   bidir  正反两向位移场 + 前后向一致性，遮挡处退回时间上更近的一帧
   *   mh     四组候选假设取逐通道中值：遮挡边界不靠阈值判定，而由中值统计剔除离群假设
   */
  S.composite = function (mode) {
    const bidir = true;
    const fsr3 = mode === 'fsr3';
    const mh = mode === 'mh' || mode === 'fsr3' || mode === 'motion';

    const bidirHead = bidir
      ? `  vec2 fb = clampFlow(flowAt(uFlowB, vUV, l0) * uFlowToPx);
  // 前后向一致时两个位移其实是同一个向量（ff ≈ -fb），取平均能压掉估计噪声
  vec2 gap = ff + fb;
  float agree = exp(-dot(gap, gap) / (uAgreeSigma * uAgreeSigma));
  vec2 favg = 0.5 * (ff - fb);
  ff = mix(ff, favg, agree);
  fb = mix(fb, -favg, agree);`
      : '';

    const synthesis = mh
      ? `  // 四组假设：正/反两个位移场各自把 A、B 沿自己的轨迹推到 α 时刻
  vec3 hA1 = texture(uA, vUV - uAlpha * ff / uSize).rgb;
  vec3 hB1 = texture(uB, vUV + (1.0 - uAlpha) * ff / uSize).rgb;
  vec3 hA2 = texture(uA, vUV + uAlpha * fb / uSize).rgb;
  vec3 hB2 = texture(uB, vUV - (1.0 - uAlpha) * fb / uSize).rgb;
  vec3 med = median4(hA1, hB1, hA2, hB2);
  vec3 near = uAlpha < 0.5 ? hA1 : hB1;

  vec2 conf = texture(uConf, vUV).rg;
  float trust = clamp(max(conf.r, conf.g) * (1.0 + uTrustScale), 0.0, 1.0);
${fsr3
  ? `  // FSR 3 帧生成把"该不该融合"拆成两个来源：去遮挡（前后向对不上）
  // 与边缘保护（梯度大处融合会把运动边缘抹成双层）。这里没有引擎给的深度图，
  // 去遮挡用前后向一致性代替。
  float dis = clamp(1.0 - trust, 0.0, 1.0);
  ivec2 ls = textureSize(uLumA, 0);
  ivec2 lp = ivec2(clamp(vUV * vec2(ls), vec2(0.5), vec2(ls) - 0.5));
  float lx = texelFetch(uLumA, clamp(lp + ivec2(1, 0), ivec2(0), ls - 1), 0).r
           - texelFetch(uLumA, clamp(lp - ivec2(1, 0), ivec2(0), ls - 1), 0).r;
  float ly = texelFetch(uLumA, clamp(lp + ivec2(0, 1), ivec2(0), ls - 1), 0).r
           - texelFetch(uLumA, clamp(lp - ivec2(0, 1), ivec2(0), ls - 1), 0).r;
  float edge = clamp(length(vec2(lx, ly)) * uEdgeGain, 0.0, 1.0);
  trust = clamp(max(dis, edge), 0.0, 1.0);`
  : ''}
  float d = luma(hA1) - luma(hB1);
  trust *= mix(1.0, exp(-(d * d) / (uPhotoSigma * uPhotoSigma)), uPhotoWeight);
  o = vec4(mix(near, med, trust), 1.0);`
      : `  // ff 是 A→B 位移；B 侧要反号才是同一时刻的取样位置
  vec3 cA = texture(uA, vUV - uAlpha * ff / uSize).rgb;
${bidir
  ? '  vec3 cB = texture(uB, vUV - (1.0 - uAlpha) * fb / uSize).rgb;'
  : '  vec3 cB = texture(uB, vUV + (1.0 - uAlpha) * ff / uSize).rgb;'}

  float d = luma(cA) - luma(cB);
  float trust;
  float blendW = uAlpha;
${bidir
  ? `  vec2 conf = texture(uConf, vUV).rg;
  float wA = (1.0 - uAlpha) * conf.r;
  float wB = uAlpha * conf.g;
  float sum = wA + wB;
  blendW = sum > 1e-4 ? wB / sum : step(0.5, uAlpha);
  // 两向一致时没有遮挡不对称可言，相位就该是干净的 α，别让可信度把权值带偏
  blendW = mix(blendW, uAlpha, agree);
  // 位移场可信 → 融合；不可信（遮挡/误匹配）→ 退回时间上更近的一帧
  trust = clamp(max(conf.r, conf.g) * (1.0 + uTrustScale), 0.0, 1.0);`
  : '  trust = 1.0;'}
  trust *= mix(1.0, exp(-(d * d) / (uPhotoSigma * uPhotoSigma)), uPhotoWeight);
  vec3 pix = mix(cA, cB, mix(step(0.5, uAlpha), blendW, trust));
  o = vec4(pix, 1.0);`;

    return `#version 300 es
precision highp float;
uniform sampler2D uA;
uniform sampler2D uB;
uniform sampler2D uFlowF;
${bidir ? 'uniform sampler2D uFlowB;\nuniform sampler2D uConf;' : ''}
uniform sampler2D uLumA;
uniform vec2 uSize;
uniform vec2 uFlowSize;
uniform float uFlowToPx;
uniform float uAlpha;
uniform float uMaxFlowPx;
uniform float uTrustScale;
uniform float uPhotoWeight;
uniform float uPhotoSigma;
uniform float uAgreeSigma;
uniform float uShutter;
uniform int uSamples;
${fsr3 ? 'uniform float uEdgeGain;' : ''}
in vec2 vUV;
out vec4 o;
${COMPOSITE_HELPER}
${mode === 'motion'
  ? `vec3 synth(float alpha, vec2 uv, vec2 ff, vec2 fb) {
  vec3 hA1 = texture(uA, uv - alpha * ff / uSize).rgb;
  vec3 hB1 = texture(uB, uv + (1.0 - alpha) * ff / uSize).rgb;
  vec3 hA2 = texture(uA, uv + alpha * fb / uSize).rgb;
  vec3 hB2 = texture(uB, uv - (1.0 - alpha) * fb / uSize).rgb;
  return median4(hA1, hB1, hA2, hB2);
}`
  : ''}

void main() {
  float l0 = luma(texture(uA, vUV).rgb);
  vec2 ff = clampFlow(flowAt(uFlowF, vUV, l0) * uFlowToPx);
${bidirHead}
${mode === 'motion'
  ? `  // 在快门区间内取 K 个子时刻各合成一次，再平均——真实运动模糊的定义
  int n = max(2, uSamples);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 16; ++i) {
    if (i >= n) break;
    float t = clamp(uAlpha + (float(i) / float(n - 1) - 0.5) * uShutter, 0.0, 1.0);
    acc += synth(t, vUV, ff, fb);
  }
  o = vec4(acc / float(n), 1.0);`
  : synthesis}
}`;
  };

  // 亮度提取：给只吃亮度的 CNN（ACNet / ARNet）准备输入，也用来算同一尺寸的亮度基准
  S.srLuma = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform float uFlipY;
in vec2 vUV;
out vec4 o;
void main() {
  vec3 c = texture(uSrc, vUV).rgb;
  o = vec4(dot(c, vec3(0.2126, 0.7152, 0.0722)), 0.0, 0.0, 1.0);
}`;

  // 亮度细节回填：色度来自 EASU，高频细节来自 CNN 的亮度输出，
  // 两者相加保证颜色不变、只把重建出来的线条叠回去
  S.srLumaCombine = `#version 300 es
precision highp float;
uniform sampler2D uColor;
uniform sampler2D uLumaHi;
uniform sampler2D uLumaLo;
uniform float uFlipY;
in vec2 vUV;
out vec4 o;
void main() {
  vec3 c = texture(uColor, vUV).rgb;
  float hi = texture(uLumaHi, vUV).r;
  float lo = texture(uLumaLo, vUV).r;
  o = vec4(clamp(c + (hi - lo), 0.0, 1.0), 1.0);
}`;

  /**
   * 运动模糊（后处理档）：沿位移场方向积分 = 快门开角模糊；
   * 高斯档是纯空间模糊，径向档沿画面中心向外积分（模拟变焦）。
   */
  S.motionBlur = function (mode) {
    const kind = mode === 'gaussian' ? 1 : mode === 'radial' ? 2 : 0;
    return `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSrc;
uniform sampler2D uFlow;
uniform vec2 uSize;
uniform vec2 uFlowSize;
uniform float uFlowToPx;
uniform float uShutter;   // 位移场乘数：快门开角对应的那一段运动
uniform float uRadius;    // 高斯/径向的模糊半径（像素）
uniform int uSamples;
in vec2 vUV;
out vec4 o;

void main() {
  int n = max(2, uSamples);
  vec3 acc = vec3(0.0);
${kind === 0
  ? `  vec2 f = texture(uFlow, vUV).rg * uFlowToPx * uShutter;
  for (int i = 0; i < 16; ++i) {
    if (i >= n) break;
    float t = float(i) / float(n - 1) - 0.5;
    acc += texture(uSrc, vUV + f * t / uSize).rgb;
  }`
  : kind === 1
    ? `  // 高斯：极坐标抖动，半径按 sqrt 分布保证面积均匀
  for (int i = 0; i < 16; ++i) {
    if (i >= n) break;
    float a = float(i) * 2.39996323;
    float r = sqrt(float(i) + 0.5) / sqrt(float(n)) * uRadius;
    acc += texture(uSrc, vUV + vec2(cos(a), sin(a)) * r / uSize).rgb;
  }`
    : `  // 径向：沿指向画面中心的连线积分
  vec2 dir = vUV - 0.5;
  for (int i = 0; i < 16; ++i) {
    if (i >= n) break;
    float t = (float(i) / float(n - 1) - 0.5) * uRadius / max(length(dir * uSize), 1.0);
    acc += texture(uSrc, vUV + dir * t).rgb;
  }`}
  o = vec4(acc / float(n), 1.0);
}`;
  };

  // 直接拷贝一帧（暂停、跳转、源本身就是高帧率时使用）。
  S.copy = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
in vec2 vUV;
out vec4 o;
void main() { o = texture(uSrc, vUV); }`;

  // ---- 传统插值核：Catmull-Rom 双三次 / Lanczos-3（带抗振铃钳位） ----
  // 全部用 texelFetch 取精确纹素，避免采样器的双线性把核本身抹平。
  const SR_HEAD = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSrc;
uniform vec2 uInSize;
in vec2 vUV;
out vec4 o;

ivec2 clampi(ivec2 p) { return clamp(p, ivec2(0), ivec2(uInSize) - 1); }
vec3 tap(ivec2 p) { return texelFetch(uSrc, clampi(p), 0).rgb; }

// 抗振铃：把结果钳制到采样点周围 2x2 纹素的取值范围，去掉过冲产生的白边
vec3 antiRing(vec3 c, vec2 pp) {
  ivec2 b = ivec2(floor(pp));
  vec3 a0 = tap(b);
  vec3 a1 = tap(b + ivec2(1, 0));
  vec3 a2 = tap(b + ivec2(0, 1));
  vec3 a3 = tap(b + ivec2(1, 1));
  vec3 mn = min(min(a0, a1), min(a2, a3));
  vec3 mx = max(max(a0, a1), max(a2, a3));
  return clamp(c, mn, mx);
}
`;

  S.srBicubic = `${SR_HEAD}
// Catmull-Rom（B=0, C=0.5）的核，等价于 libplacebo 的 bicubic 默认档
float cubicW(float t) {
  t = abs(t);
  if (t < 1.0) return 1.5 * t * t * t - 2.5 * t * t + 1.0;
  if (t < 2.0) return -0.5 * t * t * t + 2.5 * t * t - 4.0 * t + 2.0;
  return 0.0;
}

void main() {
  vec2 pp = vUV * uInSize - 0.5;
  vec2 base = floor(pp);
  vec2 f = pp - base;
  ivec2 ib = ivec2(base);
  vec3 acc = vec3(0.0);
  float wsum = 0.0;
  for (int j = 0; j < 4; ++j) {
    float wy = cubicW(f.y - float(j - 1));
    for (int i = 0; i < 4; ++i) {
      float wx = cubicW(f.x - float(i - 1));
      acc += tap(ib + ivec2(i - 1, j - 1)) * (wx * wy);
      wsum += wx * wy;
    }
  }
  o = vec4(acc / max(wsum, 1e-6), 1.0);
}`;

  S.srLanczos = `${SR_HEAD}
// Lanczos-3：sinc(x) * sinc(x/3)，窗口 6 个纹素
float lanczosW(float t) {
  float a = abs(t);
  if (a < 1e-5) return 1.0;
  if (a >= 3.0) return 0.0;
  const float PI = 3.14159265;
  return (sin(PI * a) / (PI * a)) * (sin(PI * a / 3.0) / (PI * a / 3.0));
}

void main() {
  vec2 pp = vUV * uInSize - 0.5;
  vec2 base = floor(pp);
  vec2 f = pp - base;
  ivec2 ib = ivec2(base);
  vec3 acc = vec3(0.0);
  float wsum = 0.0;
  for (int j = 0; j < 6; ++j) {
    float wy = lanczosW(f.y - float(j - 2));
    for (int i = 0; i < 6; ++i) {
      float wx = lanczosW(f.x - float(i - 2));
      acc += tap(ib + ivec2(i - 2, j - 2)) * (wx * wy);
      wsum += wx * wy;
    }
  }
  o = vec4(antiRing(acc / max(wsum, 1e-6), pp), 1.0);
}`;
})();
