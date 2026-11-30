/*
 * 超分通道：四种放大核 + 可选的 RCAS 锐化。
 *   bilinear  采样器的双线性（几乎免费）
 *   bicubic   Catmull-Rom 双三次，4x4 精确纹素取样
 *   lanczos   Lanczos-3，6x6 取样 + 抗振铃钳位
 *   fsr       AMD FidelityFX Super Resolution 1.0 的 EASU（下面这份）
 *
 * FSR 算法来自 GPUOpen-Effects/FidelityFX-FSR（MIT 许可）：
 *   https://github.com/GPUOpen-Effects/FidelityFX-FSR
 *   ffx-fsr/ffx_fsr1.h  —— FsrEasuF / FsrEasuSetF / FsrEasuTapF / FsrRcasF
 *
 * 移植说明：
 *   - 参考实现用 gather4 一次取四个纹素；WebGL2（GLSL ES 3.00）没有 textureGather，
 *     这里改成 12 次精确纹素采样，抽头位置和权重与原文一一对应。
 *   - 参考实现的 pp 由输出像素下标算出；为了兼容画布 Y 轴翻转，这里用图像空间的 uv 反推，
 *     数学上等价（pp = uv * inSize - 0.5）。
 *   - APrxLoRcpF1 / APrxLoRsqF1 这类近似指令换成精确除法与 inversesqrt。
 */
(function () {
  'use strict';

  const BFI = globalThis.BFI;

  const EASU = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uInSize;
uniform float uFlipY;
in vec2 vUV;
out vec4 o;

// 按"角点坐标"取一个纹素：fp 为基准纹素左下角的整数坐标，off 为纹素偏移。
vec3 tapAt(vec2 off, vec2 fp, vec2 texel) {
  return texture(uSrc, clamp((fp + off + 0.5) * texel, vec2(0.0), vec2(1.0))).rgb;
}

// 累积一个抽头。off 是相对采样点的偏移，dir/len2/lob/clp 由梯度分析给出。
void tapAcc(inout vec3 acc, inout float wsum, vec2 off, vec2 dir, vec2 len2, float lob, float clp, vec3 c) {
  vec2 v;
  v.x = off.x * dir.x + off.y * dir.y;
  v.y = off.x * (-dir.y) + off.y * dir.x;
  v *= len2;
  float d2 = dot(v, v);
  d2 = min(d2, clp);
  // 无 sin/sqrt 的 lanczos2 近似
  float wB = (2.0 / 5.0) * d2 - 1.0;
  float wA = lob * d2 - 1.0;
  wB *= wB;
  wA *= wA;
  wB = (25.0 / 16.0) * wB - (25.0 / 16.0 - 1.0);
  float w = wB * wA;
  acc += c * w;
  wsum += w;
}

// 单侧梯度：方向取 + 形差分，长度把梯度反转压到 0
void setDir(inout vec2 dir, inout float len, float w,
            float lA, float lB, float lC, float lD, float lE) {
  float dc = lD - lC;
  float cb = lC - lB;
  float denX = max(abs(dc), abs(cb));
  float dirX = lD - lB;
  dir.x += dirX * w;
  float lx = denX < 1e-6 ? 0.0 : clamp(abs(dirX) / denX, 0.0, 1.0);
  len += lx * lx * w;

  float ec = lE - lC;
  float ca = lC - lA;
  float denY = max(abs(ec), abs(ca));
  float dirY = lE - lA;
  dir.y += dirY * w;
  float ly = denY < 1e-6 ? 0.0 : clamp(abs(dirY) / denY, 0.0, 1.0);
  len += ly * ly * w;
}

void main() {
  vec2 pp = vUV * uInSize - 0.5;
  vec2 fp = floor(pp);
  vec2 fr = pp - fp;
  vec2 texel = 1.0 / uInSize;

  vec3 b = tapAt(vec2( 0.0, -1.0), fp, texel);
  vec3 c = tapAt(vec2( 1.0, -1.0), fp, texel);
  vec3 e = tapAt(vec2(-1.0,  0.0), fp, texel);
  vec3 f = tapAt(vec2( 0.0,  0.0), fp, texel);
  vec3 g = tapAt(vec2( 1.0,  0.0), fp, texel);
  vec3 h = tapAt(vec2( 2.0,  0.0), fp, texel);
  vec3 i = tapAt(vec2(-1.0,  1.0), fp, texel);
  vec3 j = tapAt(vec2( 0.0,  1.0), fp, texel);
  vec3 k = tapAt(vec2( 1.0,  1.0), fp, texel);
  vec3 l = tapAt(vec2( 2.0,  1.0), fp, texel);
  vec3 n = tapAt(vec2( 0.0,  2.0), fp, texel);
  vec3 q = tapAt(vec2( 1.0,  2.0), fp, texel);

  // 亮度乘 2 的廉价近似
  float bL = b.b * 0.5 + (b.r * 0.5 + b.g);
  float cL = c.b * 0.5 + (c.r * 0.5 + c.g);
  float eL = e.b * 0.5 + (e.r * 0.5 + e.g);
  float fL = f.b * 0.5 + (f.r * 0.5 + f.g);
  float gL = g.b * 0.5 + (g.r * 0.5 + g.g);
  float hL = h.b * 0.5 + (h.r * 0.5 + h.g);
  float iL = i.b * 0.5 + (i.r * 0.5 + i.g);
  float jL = j.b * 0.5 + (j.r * 0.5 + j.g);
  float kL = k.b * 0.5 + (k.r * 0.5 + k.g);
  float lL = l.b * 0.5 + (l.r * 0.5 + l.g);
  float nL = n.b * 0.5 + (n.r * 0.5 + n.g);
  float qL = q.b * 0.5 + (q.r * 0.5 + q.g);

  vec2 dir = vec2(0.0);
  float len = 0.0;
  setDir(dir, len, (1.0 - fr.x) * (1.0 - fr.y), bL, eL, fL, gL, jL);
  setDir(dir, len, fr.x * (1.0 - fr.y), cL, fL, gL, hL, kL);
  setDir(dir, len, (1.0 - fr.x) * fr.y, fL, iL, jL, kL, nL);
  setDir(dir, len, fr.x * fr.y, gL, jL, kL, lL, qL);

  vec2 dir2 = dir * dir;
  float dirR = dir2.x + dir2.y;
  bool zro = dirR < (1.0 / 32768.0);
  dirR = inversesqrt(max(dirR, 1e-12));
  dirR = zro ? 1.0 : dirR;
  dir.x = zro ? 1.0 : dir.x;
  dir *= dirR;
  len *= 0.5;
  len *= len;

  float mx = max(abs(dir.x), abs(dir.y));
  float stretch = (dir.x * dir.x + dir.y * dir.y) / max(mx, 1e-6);
  vec2 len2 = vec2(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);
  float lob = 0.5 + ((1.0 / 4.0 - 0.04) - 0.5) * len;
  float clp = 1.0 / lob;

  vec3 min4 = min(min(f, h), min(c, k));
  vec3 max4 = max(max(f, h), max(c, k));

  vec3 aC = vec3(0.0);
  float aW = 0.0;
  tapAcc(aC, aW, vec2( 0.0, -1.0) - fr, dir, len2, lob, clp, b);
  tapAcc(aC, aW, vec2( 1.0, -1.0) - fr, dir, len2, lob, clp, c);
  tapAcc(aC, aW, vec2(-1.0,  1.0) - fr, dir, len2, lob, clp, i);
  tapAcc(aC, aW, vec2( 0.0,  1.0) - fr, dir, len2, lob, clp, j);
  tapAcc(aC, aW, vec2( 0.0,  0.0) - fr, dir, len2, lob, clp, f);
  tapAcc(aC, aW, vec2(-1.0,  0.0) - fr, dir, len2, lob, clp, e);
  tapAcc(aC, aW, vec2( 1.0,  1.0) - fr, dir, len2, lob, clp, k);
  tapAcc(aC, aW, vec2( 2.0,  1.0) - fr, dir, len2, lob, clp, l);
  tapAcc(aC, aW, vec2( 2.0,  0.0) - fr, dir, len2, lob, clp, h);
  tapAcc(aC, aW, vec2( 1.0,  0.0) - fr, dir, len2, lob, clp, g);
  tapAcc(aC, aW, vec2( 1.0,  2.0) - fr, dir, len2, lob, clp, q);
  tapAcc(aC, aW, vec2( 0.0,  2.0) - fr, dir, len2, lob, clp, n);

  vec3 pix = min(max4, max(min4, aC / max(aW, 1e-6)));
  o = vec4(pix, 1.0);
}`;

const RCAS = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uSize;
uniform float uSharpness;   // 2^-stops
uniform bool uDenoise;
uniform float uFlipY;
in vec2 vUV;
out vec4 o;

const float RCAS_LIMIT = 0.25 - (1.0 / 16.0);

float lumaT(vec3 c) { return c.b * 0.5 + (c.r * 0.5 + c.g); }

void main() {
  vec2 uv = vUV;
  vec2 t = 1.0 / uSize;
  vec3 b = texture(uSrc, uv + vec2( 0.0, -t.y)).rgb;
  vec3 d = texture(uSrc, uv + vec2(-t.x,  0.0)).rgb;
  vec3 e = texture(uSrc, uv).rgb;
  vec3 f = texture(uSrc, uv + vec2( t.x,  0.0)).rgb;
  vec3 h = texture(uSrc, uv + vec2( 0.0,  t.y)).rgb;

  float bL = lumaT(b);
  float dL = lumaT(d);
  float eL = lumaT(e);
  float fL = lumaT(f);
  float hL = lumaT(h);

  // 噪声检测：十字平均与中心的差异
  float nz = 0.25 * bL + 0.25 * dL + 0.25 * fL + 0.25 * hL - eL;
  float rng = max(max(max(bL, dL), max(eL, fL)), hL) - min(min(min(bL, dL), min(eL, fL)), hL);
  nz = clamp(abs(nz) / max(rng, 1e-6), 0.0, 1.0);
  nz = -0.5 * nz + 1.0;

  vec3 mn4 = min(min(b, d), min(f, h));
  vec3 mx4 = max(max(b, d), max(f, h));

  vec3 hitMin = min(mn4, e) / (4.0 * max(mx4, vec3(1e-6)));
  vec3 hitMax = (1.0 - max(mx4, e)) / (4.0 * mn4 - 4.0);
  vec3 lobe3 = max(-hitMin, hitMax);
  float lobe = clamp(max(max(lobe3.r, lobe3.g), lobe3.b), -RCAS_LIMIT, 0.0) * uSharpness;
  if (uDenoise) lobe *= nz;

  float rcpL = 1.0 / (4.0 * lobe + 1.0);
  vec3 pix = (lobe * (b + d + h + f) + e) * rcpL;
  o = vec4(pix, 1.0);
}`;

  /**
   * Anime4K 的多通道 CNN（bloc97/Anime4K，MIT）：
   * 每个通道是一层 3×3 卷积（权重写在着色器里），最后一层做 depth-to-space 并叠加残差。
   * 由 tools/build-anime4k.js 从 mpv 版的 GLSL 生成，这里只负责按顺序跑并管理中间纹理。
   */
  class Anime4K {
    constructor(gl, quad, key) {
      this.gl = gl;
      this.quad = quad;
      this.spec = BFI.ANIME4K[key];
      this.targets = new Map();
      this.programs = this.spec.passes.map((p) => BFI.gl.program(gl, BFI.shaders.vert, this.shaderFor(p)));
    }

    shaderFor(pass) {
      const decl = [];
      for (const b of pass.binds) {
        decl.push(`uniform sampler2D u_${b};`);
        decl.push(`uniform vec2 s_${b};`);
        decl.push(`#define ${b}_pos vUV`);
        decl.push(`#define ${b}_pt (1.0 / s_${b})`);
        decl.push(`#define ${b}_size s_${b}`);
        decl.push(`#define ${b}_tex(c) texture(u_${b}, (c))`);
        decl.push(`#define ${b}_texOff(o) texture(u_${b}, vUV + (o) * (1.0 / s_${b}))`);
      }
      return `#version 300 es
precision highp float;
precision highp int;
uniform float uFlipY;
in vec2 vUV;
out vec4 o;
${decl.join('\n')}
${pass.body}
void main() { o = hook(); }`;
    }

    target(name, w, h) {
      const gl = this.gl;
      let t = this.targets.get(name);
      if (t && t.w === w && t.h === h) return t;
      if (t) gl.deleteTexture(t.tex);
      const tex = BFI.gl.texture(gl, w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      t = { tex, fbo, w, h };
      this.targets.set(name, t);
      return t;
    }

    /**
     * 跑完整条链：srcTex(inW×inH) → 2 倍分辨率的纹理。
     * 返回 { tex, w, h }，由调用方决定怎么落到画布。
     */
    run(srcTex, inW, inH) {
      const gl = this.gl;
      const sizes = new Map([
        ['MAIN', { w: inW, h: inH }],
        ['LUMA', { w: inW, h: inH }]
      ]);
      let last = null;
      this.spec.passes.forEach((pass, i) => {
        const dim = pass.width || { tex: pass.binds[0], axis: 'w', mul: 1 };
        const dh = pass.height || dim;
        const base = sizes.get(dim.tex) || sizes.get(pass.binds[0]);
        const sw = Math.max(2, Math.round(base.w * (dim.mul || 1)));
        const sh = Math.max(2, Math.round(base.h * (dh.mul || 1)));
        const isFinal = i === this.spec.passes.length - 1;

        const rt = isFinal ? this.target('__out', sw, sh) : this.target(pass.save, sw, sh);
        sizes.set(pass.save, { w: sw, h: sh });

        gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
        gl.viewport(0, 0, sw, sh);
        const prog = this.programs[i].use().f('uFlipY', 1);
        for (const b of pass.binds) {
          const s = sizes.get(b) || { w: inW, h: inH };
          const tex = b === 'MAIN' || b === 'LUMA' ? srcTex : this.targets.get(b).tex;
          prog.tex(`u_${b}`, pass.binds.indexOf(b), tex).v2(`s_${b}`, s.w, s.h);
        }
        this.quad.draw(this.programs[i]);
        last = rt;
      });
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return last;
    }

    dispose() {
      for (const t of this.targets.values()) {
        this.gl.deleteTexture(t.tex);
        this.gl.deleteFramebuffer(t.fbo);
      }
      this.targets.clear();
      this.programs.forEach((p) => p.dispose());
    }
  }

  /** 超分通道：可选的放大核 + 可选的 RCAS 锐化，输出到画布。 */
  class SuperRes {
    constructor(gl, quad, scratch) {
      this.gl = gl;
      this.quad = quad;
      this.scratch = scratch;
      this.easu = BFI.gl.program(gl, BFI.shaders.vert, EASU);
      this.rcas = BFI.gl.program(gl, BFI.shaders.vert, RCAS);
      this.bicubic = BFI.gl.program(gl, BFI.shaders.vert, BFI.shaders.srBicubic);
      this.lanczos = BFI.gl.program(gl, BFI.shaders.vert, BFI.shaders.srLanczos);
      this.blit = BFI.gl.program(gl, BFI.shaders.vert, BFI.shaders.copy);
      this.luma = BFI.gl.program(gl, BFI.shaders.vert, BFI.shaders.srLuma);
      this.combine = BFI.gl.program(gl, BFI.shaders.vert, BFI.shaders.srLumaCombine);
      this.texs = new Map();
      this.mid = null;
      this.a4k = {};
    }

    /** Anime4K 的两个规模按需创建（每个都要编译好几条通道）。 */
    a4kFor(key) {
      if (!this.a4k[key]) this.a4k[key] = new Anime4K(this.gl, this.quad, key);
      return this.a4k[key];
    }

    /** 按名字复用一张中间纹理；尺寸或格式变了就重建。 */
    tex(name, w, h, internal, format, type) {
      const gl = this.gl;
      const key = `${name}|${w}x${h}|${internal}`;
      let t = this.texs.get(name);
      if (t && t.key === key) return t.tex;
      if (t) gl.deleteTexture(t.tex);
      const tex = BFI.gl.texture(gl, w, h, internal, format, type, gl.LINEAR);
      this.texs.set(name, { tex, key });
      return tex;
    }

    /**
     * 只吃亮度的 CNN（ACNet / ARNet，来自 Anime4KCPP 的 GLSL 实现）：
     * 色度走 EASU，亮度细节由 CNN 在 2 倍分辨率上重建后叠回去。
     */
    resolveLumaCnn(srcTex, inW, inH, outW, outH, opts) {
      const gl = this.gl;
      const sharpen = opts.sharpen || 0;
      const w2 = inW * 2;
      const h2 = inH * 2;
      const r8 = [gl.R8, gl.RED, gl.UNSIGNED_BYTE];
      const rgba8 = [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE];

      // 1) 源亮度
      const lumaSrc = this.tex('lumaSrc', inW, inH, ...r8);
      this.scratch.to(lumaSrc, inW, inH);
      this.luma.use().f('uFlipY', 1).tex('uSrc', 0, srcTex);
      this.quad.draw(this.luma);

      // 2) CNN 在 2 倍分辨率上重建亮度（hdn / neutral 两套权重）
      const model =
        opts.mode === 'neutral'
          ? opts.algo === 'acnetS'
            ? 'acnetSN'
            : 'acnetMN'
          : opts.algo;
      const hi = this.a4kFor(model).run(lumaSrc, inW, inH);

      // 3) 色度：EASU 放大原图到 2 倍
      const mid2 = this.tex('mid2', w2, h2, ...rgba8);
      this.scratch.to(mid2, w2, h2);
      this.draw('fsr', srcTex, inW, inH, w2, h2, 1);

      // 4) 同一尺寸的亮度基准，用来把 CNN 输出变成"细节层"
      const lumaMid = this.tex('lumaMid', w2, h2, ...r8);
      this.scratch.to(lumaMid, w2, h2);
      this.luma.use().f('uFlipY', 1).tex('uSrc', 0, mid2);
      this.quad.draw(this.luma);

      const comb = this.tex('comb', w2, h2, ...rgba8);
      this.scratch.to(comb, w2, h2);
      this.combine
        .use()
        .f('uFlipY', 1)
        .tex('uColor', 0, mid2)
        .tex('uLumaHi', 1, hi.tex)
        .tex('uLumaLo', 2, lumaMid);
      this.quad.draw(this.combine);

      // 5) 落到画布：正好 2 倍就直接出，否则重采样到目标尺寸
      const direct = outW === w2 && outH === h2;
      if (sharpen > 0) {
        this.ensure(outW, outH);
        this.scratch.to(this.mid, outW, outH);
        if (direct) this.blitTo(comb, outW, outH, 1);
        else this.draw('bicubic', comb, w2, h2, outW, outH, 1);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, outW, outH);
        this.rcas
          .use()
          .f('uFlipY', -1)
          .v2('uSize', outW, outH)
          .f('uSharpness', sharpen)
          .b('uDenoise', opts.denoise)
          .tex('uSrc', 0, this.mid);
        this.quad.draw(this.rcas);
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, outW, outH);
        if (direct) this.blitTo(comb, outW, outH, -1);
        else this.draw('bicubic', comb, w2, h2, outW, outH, -1);
      }
    }

    /** 放大核：bilinear 就是采样器的双线性，其余各自一个 program。 */
    kernel(algo) {
      if (algo === 'bicubic') return this.bicubic;
      if (algo === 'lanczos') return this.lanczos;
      if (algo === 'bilinear') return this.blit;
      return this.easu;
    }

    draw(algo, srcTex, inW, inH, outW, outH, flip) {
      const p = this.kernel(algo);
      p.use().f('uFlipY', flip).tex('uSrc', 0, srcTex);
      if (algo !== 'bilinear') p.v2('uInSize', inW, inH);
      if (algo === 'fsr') p.v2('uOutSize', outW, outH);
      this.quad.draw(p);
    }

    ensure(w, h) {
      const gl = this.gl;
      if (!this.mid) {
        this.mid = BFI.gl.texture(gl, w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
        this.midW = w;
        this.midH = h;
        return;
      }
      if (this.midW !== w || this.midH !== h) {
        gl.deleteTexture(this.mid);
        this.mid = BFI.gl.texture(gl, w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
        this.midW = w;
        this.midH = h;
      }
    }

    /**
     * srcTex(inW×inH) → 画布(outW×outH)
     * opts: { algo, sharpen（RCAS 强度，0 表示跳过）, denoise }
     */
    resolve(srcTex, inW, inH, outW, outH, opts) {
      const gl = this.gl;
      const algo = opts.algo || 'fsr';
      const sharpen = opts.sharpen || 0;

      // 只吃亮度的 CNN：色度走 EASU，亮度细节由网络重建后叠回
      if (algo === 'acnetS' || algo === 'acnetM') {
        this.resolveLumaCnn(srcTex, inW, inH, outW, outH, opts);
        return;
      }

      // Anime4K 的中间特征图是 RGBA16F，8 层卷积意味着 8 张全尺寸纹理，
      // 分辨率越高显存与带宽占用越大——是否值得由使用者自己权衡，这里不做拦截。
      if (algo === 'anime4kS' || algo === 'anime4kM') {
        const up = this.a4kFor(algo).run(srcTex, inW, inH);
        if (sharpen > 0) {
          this.ensure(outW, outH);
          this.scratch.to(this.mid, outW, outH);
          this.blitTo(up.tex, outW, outH, 1);
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, outW, outH);
          this.rcas
            .use()
            .f('uFlipY', -1)
            .v2('uSize', outW, outH)
            .f('uSharpness', sharpen)
            .b('uDenoise', opts.denoise)
            .tex('uSrc', 0, this.mid);
          this.quad.draw(this.rcas);
        } else {
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, outW, outH);
          this.blitTo(up.tex, outW, outH, -1);
        }
        return;
      }

      if (sharpen > 0) {
        this.ensure(outW, outH);
        this.scratch.to(this.mid, outW, outH);
        this.draw(algo, srcTex, inW, inH, outW, outH, 1);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, outW, outH);
        this.rcas
          .use()
          .f('uFlipY', -1)
          .v2('uSize', outW, outH)
          .f('uSharpness', sharpen)
          .b('uDenoise', opts.denoise)
          .tex('uSrc', 0, this.mid);
        this.quad.draw(this.rcas);
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, outW, outH);
        this.draw(algo, srcTex, inW, inH, outW, outH, -1);
      }
    }

    blitTo(src, w, h, flip) {
      this.blit.use().f('uFlipY', flip).tex('uSrc', 0, src);
      this.quad.draw(this.blit);
    }

    dispose() {
      const gl = this.gl;
      if (this.mid) gl.deleteTexture(this.mid);
      for (const a of Object.values(this.a4k)) a.dispose();
      for (const t of this.texs.values()) gl.deleteTexture(t.tex);
      this.texs.clear();
      this.mid = null;
      this.easu.dispose();
      this.rcas.dispose();
      this.bicubic.dispose();
      this.lanczos.dispose();
      this.blit.dispose();
    }
  }

  BFI.SuperRes = SuperRes;
})();
