/* 帧生成流水线：亮度金字塔 → 双向块匹配光流 → 一致性检验 → 遮挡感知合成 → 超分输出。 */
(function () {
  'use strict';

  const BFI = globalThis.BFI;
  const G = BFI.gl;
  const S = BFI.shaders;

  const MIP_COUNT = 4; // /2 /4 /8 /16

  // 遮挡档位 → 一致性权重的松紧；越负越倾向于单帧回退而不是融合
  const TRUST_SCALE = { off: 4.0, standard: 0.8, aggressive: 0.0 };
  const SMOOTH_MODE = { none: -1, median: 0, guided: 1, both: 2 };

  class Interpolator {
    constructor(gl, settings) {
      this.gl = gl;
      this.quad = G.quad(gl);
      this.scratch = G.scratch(gl);
      this.sr = new BFI.SuperRes(gl, this.quad, this.scratch);
      this.settings = { ...settings };
      this.programs = null;
      this.qualityKey = null;
      this.w = 0;
      this.h = 0;
      this.outW = 0;
      this.outH = 0;
      this.generation = 0;
      this.levels = [];
      this.active = [];
      this.mipDims = [];
      this.flowF = [];
      this.flowFs = [];
      this.flowB = [];
      this.flowBs = [];
      this.conf = null;
      this.scene = null;
      this.post = null;
      this.buildPrograms(this.settings.flowQuality, this.settings.interpAlgo);
    }

    /** 按光流精度档位编译块匹配程序；换档才需要重编。 */
    buildPrograms(quality, algo) {
      const q = BFI.FLOW_LEVELS[quality] ? quality : 'standard';
      const key = `${q}|${algo}`;
      if (this.qualityKey === key) return;
      this.qualityKey = key;
      this.levels = BFI.FLOW_LEVELS[q].map((l, i) => ({
        scale: l.scale,
        mip: Math.log2(l.scale) - 1,
        radius: l.radius,
        patch: l.patch,
        subpixel: !!l.subpixel,
        index: i
      }));
      this.fineScale = this.levels[this.levels.length - 1].scale;
      this.fineMip = this.levels[this.levels.length - 1].mip;

      const gl = this.gl;
      const v = S.vert;
      if (this.programs) this.disposePrograms();
      this.programs = {
        luma: G.program(gl, v, S.lumaFromColor),
        down: G.program(gl, v, S.downsample),
        resample: G.program(gl, v, S.resample),
        bm: this.levels.map((l) => G.program(gl, v, S.blockMatch(l.radius, l.patch, l.subpixel))),
        bmBoot: G.program(gl, v, S.blockMatch(1, 3, false)),
        pm: G.program(gl, v, S.patchMatch(3)),
        smooth: G.program(gl, v, S.smoothFlow),
        conf: G.program(gl, v, S.consistency),
        compositeBidir: G.program(gl, v, S.composite('bidir')),
        compositeMh: G.program(gl, v, S.composite('mh')),
        compositeFsr3: G.program(gl, v, S.composite('fsr3')),
        compositeMotion: G.program(gl, v, S.composite('motion')),
        blurVector: G.program(gl, v, S.motionBlur('vector')),
        blurGaussian: G.program(gl, v, S.motionBlur('gaussian')),
        blurRadial: G.program(gl, v, S.motionBlur('radial')),
        copy: G.program(gl, v, S.copy)
      };
      this.releaseFlow();
      this.w = 0;
      this.h = 0;
      this.generation++;
    }

    applySettings(next) {
      const prevQuality = this.settings.flowQuality;
      const prevAlgo = this.settings.interpAlgo;
      this.settings = { ...next };
      if (next.flowQuality !== prevQuality || next.interpAlgo !== prevAlgo) {
        this.buildPrograms(next.flowQuality, next.interpAlgo);
      }
    }

    /** 设定处理分辨率；返回 true 表示尺寸变了（调用方必须重建帧缓存）。 */
    ensureSize(w, h) {
      w = Math.max(64, Math.round(w));
      h = Math.max(64, Math.round(h));
      if (this.w === w && this.h === h) return false;
      this.w = w;
      this.h = h;
      this.generation++;

      // 太小就丢掉最粗的那几层：15x9 的块匹配只会产生噪声。
      let active = this.levels;
      while (active.length > 2 && (w / active[0].scale < 32 || h / active[0].scale < 20)) {
        active = active.slice(1);
      }
      this.active = active;

      const gl = this.gl;
      this.releaseFlow();
      const dims = active.map((l) => ({
        w: Math.max(2, Math.round(w / l.scale)),
        h: Math.max(2, Math.round(h / l.scale))
      }));
      this.pmPing = [0, 1].map(() => G.target(gl, dims[0].w, dims[0].h));
      this.flowF = dims.map((d) => G.target(gl, d.w, d.h));
      this.flowFs = dims.map((d) => G.target(gl, d.w, d.h));
      this.flowB = dims.map((d) => G.target(gl, d.w, d.h));
      this.flowBs = dims.map((d) => G.target(gl, d.w, d.h));

      const fine = dims[dims.length - 1];
      this.conf = G.target(gl, fine.w, fine.h, {
        internal: gl.RG8,
        format: gl.RG,
        type: gl.UNSIGNED_BYTE,
        filter: gl.LINEAR
      });
      for (const t of [this.scene, this.post]) if (t) gl.deleteTexture(t);
      this.scene = G.texture(gl, w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
      this.post = G.texture(gl, w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);

      this.mipDims = [];
      for (let i = 0; i < MIP_COUNT; i++) {
        const d = 2 << i;
        this.mipDims.push({ w: Math.max(1, Math.round(w / d)), h: Math.max(1, Math.round(h / d)) });
      }
      this.maxFlowPx = Math.max(32, 0.2 * Math.min(w, h));
      if (!this.outW || !this.outH) {
        this.outW = w;
        this.outH = h;
      }
      return true;
    }

    setOutput(outW, outH) {
      this.outW = Math.max(2, Math.round(outW));
      this.outH = Math.max(2, Math.round(outH));
    }

    createLayer() {
      const gl = this.gl;
      const tex = G.texture(gl, this.w, this.h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
      const mips = this.mipDims.map((d) =>
        G.texture(gl, d.w, d.h, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.NEAREST)
      );
      return {
        tex,
        mips,
        src: null,
        srcW: 0,
        srcH: 0,
        w: this.w,
        h: this.h,
        id: 0,
        t: 0,
        hasData: false
      };
    }

    destroyLayer(layer) {
      if (!layer) return;
      const gl = this.gl;
      gl.deleteTexture(layer.tex);
      layer.mips.forEach((m) => gl.deleteTexture(m));
      if (layer.src) gl.deleteTexture(layer.src);
    }

    /** 把一帧图像搬进 layer；需要生成新帧时再建亮度金字塔。source 可以是 video 或 canvas。 */
    uploadFrame(layer, source, withPyramid) {
      const gl = this.gl;
      const vw = source.videoWidth || source.width;
      const vh = source.videoHeight || source.height;
      if (!vw || !vh) return false;

      gl.bindTexture(gl.TEXTURE_2D, layer.tex);
      if (vw === this.w && vh === this.h) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
      } else {
        if (!layer.src || layer.srcW !== vw || layer.srcH !== vh) {
          if (layer.src) gl.deleteTexture(layer.src);
          layer.src = G.texture(gl, vw, vh, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
          layer.srcW = vw;
          layer.srcH = vh;
        }
        gl.bindTexture(gl.TEXTURE_2D, layer.src);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
        this.scratch.to(layer.tex, this.w, this.h);
        this.programs.resample.use().f('uFlipY', 1).tex('uSrc', 0, layer.src);
        this.quad.draw(this.programs.resample);
      }

      if (withPyramid !== false) this.buildPyramid(layer);
      layer.hasData = true;
      return true;
    }

    buildPyramid(layer) {
      const gl = this.gl;
      const p = this.programs.luma;
      this.scratch.to(layer.mips[0], this.mipDims[0].w, this.mipDims[0].h);
      p.use().f('uFlipY', 1).tex('uSrc', 0, layer.tex);
      this.quad.draw(p);

      const d = this.programs.down;
      for (let i = 1; i < MIP_COUNT; i++) {
        this.scratch.to(layer.mips[i], this.mipDims[i].w, this.mipDims[i].h);
        d.use().f('uFlipY', 1).tex('uSrc', 0, layer.mips[i - 1]);
        this.quad.draw(d);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    /** 拉一条由粗到细的块匹配链：src 的每个像素在 dst 里落在哪。 */
    runFlowChain(src, dst, raw, sm) {
      const gl = this.gl;
      const mode = SMOOTH_MODE[this.settings.flowSmooth] ?? 0;
      const patchMatch = this.settings.interpAlgo === 'pm';
      let initTex = null;
      let initScale = 1;
      let prevScale = 0;
      this.active.forEach((lv, i) => {
        const rt = raw[i];
        // PatchMatch 档在最粗一层用 ±1 的穷举做引导，再靠传播 + 随机搜索把范围撑开
        const boot = patchMatch && i === 0;
        const prog = this.programs.bm[lv.index];
        if (initTex) initScale = prevScale / lv.scale;
        G.bindTarget(gl, rt);
        prog
          .use()
          .f('uFlipY', 1)
          .v2i('uSize', rt.w, rt.h)
          .f('uInitScale', initScale)
          .b('uHasInit', !!initTex)
          .f('uRegular', lv.radius >= 4 ? 0.02 : 0.005)
          .f('uKeepRatio', 0.92)
          .tex('uLumA', 0, src.mips[lv.mip])
          .tex('uLumB', 1, dst.mips[lv.mip]);
        if (initTex) prog.tex('uInit', 2, initTex);
        this.quad.draw(prog);

        let flowTex = rt.tex;
        if (boot && this.pmPing.length === 2) {
          // 最粗层负责把搜索范围撑开，细层只做局部细化
          // 振幅逐轮减半，轮数与起始振幅都由设置决定
          const start = Math.max(2, Math.round(this.settings.pmRadius || 4));
          const amps = [];
          for (let k = 0, a = start; k < (this.settings.pmPasses || 2); k++, a = Math.max(1, Math.round(a / 2))) {
            amps.push(a);
          }
          for (let k = 0; k < amps.length; k++) {
            const target = this.pmPing[k & 1];
            G.bindTarget(gl, target);
            this.programs.pm
              .use()
              .f('uFlipY', 1)
              .v2i('uSize', target.w, target.h)
              .i('uStep', 1)
              .f('uRand', amps[k])
              .f('uSeed', k + 1)
              .f('uRegular', 0.02)
              .f('uMargin', 0.85)
              .tex('uLumA', 0, src.mips[lv.mip])
              .tex('uLumB', 1, dst.mips[lv.mip])
              .tex('uFlow', 2, flowTex);
            this.quad.draw(this.programs.pm);
            flowTex = target.tex;
          }
        }

        const out = sm[i];
        G.bindTarget(gl, out);
        this.programs.smooth
          .use()
          .f('uFlipY', 1)
          .v2i('uSize', out.w, out.h)
          .i('uMode', Math.max(0, mode))
          .tex('uFlow', 0, flowTex)
          .tex('uLum', 1, src.mips[lv.mip]);
        this.quad.draw(this.programs.smooth);

        initTex = out.tex;
        prevScale = lv.scale;
      });
    }

    /** 光流：正反两个方向各拉一条金字塔链，再算前后向一致性。 */
    computeFlow(A, B) {
      const gl = this.gl;
      if (!this.flowF.length) return;

      this.runFlowChain(A, B, this.flowF, this.flowFs);
      this.runFlowChain(B, A, this.flowB, this.flowBs);

      // 一致性只跑在最细一层
      const fine = this.flowFwd;
      G.bindTarget(gl, this.conf);
      this.programs.conf
        .use()
        .f('uFlipY', 1)
        .v2i('uSize', fine.w, fine.h)
        .f('uFlowToPx', this.fineScale)
        .f('uSigma', 3.0)
        .tex('uFwd', 0, fine.tex)
        .tex('uBwd', 1, this.flowBwd.tex);
      this.quad.draw(this.programs.conf);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    get flowFwd() {
      return this.flowFs[this.flowFs.length - 1];
    }

    get flowBwd() {
      return this.flowBs[this.flowBs.length - 1];
    }

    /** 这一帧是否真的要走超分通道（只有输出比处理分辨率大时才有放大可做）。 */
    srActive() {
      const s = this.settings;
      return !!(s.sr && this.outW > this.w && this.outH > this.h);
    }

    /**
     * 合成 t = alpha 处的中间帧。
     * 不需要超分、也不需要后处理模糊时直接画到画布，省掉「写离屏纹理 + 拷回画布」这一整趟。
     */
    renderComposite(A, B, alpha) {
      const gl = this.gl;
      const s = this.settings;
      const algo = s.interpAlgo;
      if (!this.flowF.length) return this.renderCopy(A);

      const temporalBlur = s.mb && s.mbAlgo === 'temporal';
      const postMode = s.mb && !temporalBlur;
      const srOn = this.srActive();
      const direct = !srOn && !postMode;
      if (direct) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, this.outW, this.outH);
      } else {
        this.scratch.to(this.scene, this.w, this.h);
      }
      const fwd = this.flowFwd;
      const p = temporalBlur
        ? this.programs.compositeMotion
        : algo === 'fsr3'
          ? this.programs.compositeFsr3
          : algo === 'bidir'
            ? this.programs.compositeBidir
            : this.programs.compositeMh;

      p.use()
        .f('uFlipY', direct ? -1 : 1)
        .v2('uSize', this.w, this.h)
        .v2('uFlowSize', fwd.w, fwd.h)
        .f('uFlowToPx', this.fineScale)
        .f('uAlpha', alpha)
        .f('uMaxFlowPx', this.maxFlowPx)
        .f('uTrustScale', TRUST_SCALE[s.occlusion] !== undefined ? TRUST_SCALE[s.occlusion] : 0)
        .f('uPhotoWeight', s.antiGhost / 100)
        .f('uPhotoSigma', 0.11)
        .f('uAgreeSigma', 2.0)
        .f('uShutter', (s.mbStrength === undefined ? 50 : s.mbStrength) / 100)
        .i('uSamples', Math.max(2, s.mbSamples || 8));
      if (algo === 'fsr3') p.f('uEdgeGain', s.fgEdge === undefined ? 8 : s.fgEdge);
      p
        .tex('uA', 0, A.tex)
        .tex('uB', 1, B.tex)
        .tex('uFlowF', 2, fwd.tex)
        .tex('uLumA', 5, A.mips[this.fineMip]);
      p.tex('uFlowB', 3, this.flowBwd.tex).tex('uConf', 4, this.conf.tex);
      this.quad.draw(p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (direct) return;
      if (!postMode) return this.resolve();
      if (srOn) {
        this.postBlur(this.scene, this.post);
        return this.resolve(this.post);
      }
      this.postBlur(this.scene, null);
    }

    /**
     * 后处理档运动模糊：沿位移场 / 高斯 / 径向积分，结果写进 post 纹理。
     * 传 null 表示这一帧不做后处理。
     */
    postBlur(src, target) {
      // 子帧累积档不是后处理模糊：单帧没有子帧可积，原样输出才对
      if (!src || !this.post || this.settings.mbAlgo === 'temporal') return this.scene;
      if (!this.flowFs || !this.flowFs.length) return this.scene;
      const s = this.settings;
      const gl = this.gl;
      // target 省略 = 写进 post 纹理；target 传 null = 直接画到画布（不超分时省一次拷贝）
      const toScreen = target === null;
      const prog =
        s.mbAlgo === 'gaussian'
          ? this.programs.blurGaussian
          : s.mbAlgo === 'radial'
            ? this.programs.blurRadial
            : this.programs.blurVector;
      if (toScreen) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, this.outW, this.outH);
      } else {
        this.scratch.to(target || this.post, this.w, this.h);
      }
      prog
        .use()
        .f('uFlipY', toScreen ? -1 : 1)
        .v2('uSize', this.w, this.h)
        .v2('uFlowSize', this.flowFwd.w, this.flowFwd.h)
        .f('uFlowToPx', this.fineScale)
        .f('uShutter', ((s.mbStrength === undefined ? 50 : s.mbStrength) / 100) * 0.5)
        .f('uRadius', Math.max(1, ((s.mbStrength === undefined ? 50 : s.mbStrength) / 100) * Math.min(this.w, this.h) * 0.06))
        .i('uSamples', Math.max(2, s.mbSamples || 8))
        .tex('uSrc', 0, src)
        .tex('uFlow', 1, this.flowFwd.tex);
      this.quad.draw(prog);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return toScreen ? null : target || this.post;
    }

    /**
     * 原样输出一帧（暂停、拖动进度条、源本身高帧率时使用）。
     * blur=true 时走同一套后处理模糊：时间线上退回单帧的那些输出帧不能突然变清晰，
     * 否则会一帧模糊一帧清晰，看上去画面在不停缩放（高斯/径向最明显）。
     */
    renderCopy(layer, blur) {
      const gl = this.gl;
      const p = this.programs.copy;
      const wantBlur = blur && this.settings.mb && this.settings.mbAlgo !== 'temporal';
      // 不超分时输出就是处理分辨率的 1:1 拷贝，直接把那一帧画到画布，
      // 需要模糊就再把模糊叠在画布上，完全不经过离屏场景纹理。
      if (!this.srActive()) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, this.outW, this.outH);
        p.use().f('uFlipY', -1).tex('uSrc', 0, layer.tex);
        this.quad.draw(p);
        if (wantBlur) this.postBlur(layer.tex, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return;
      }
      this.scratch.to(this.scene, this.w, this.h);
      p.use().f('uFlipY', 1).tex('uSrc', 0, layer.tex);
      this.quad.draw(p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      // 暂停/跳转不传 blur：静止画面加模糊只会糊，而且跳转时画面本来就在变
      const post = wantBlur ? this.postBlur(this.scene) : null;
      this.resolve(post || undefined);
    }

    /** 把一帧输出到画布：开了超分就走超分通道，否则原样缩放拷贝。 */
    resolve(tex) {
      const gl = this.gl;
      const s = this.settings;
      const src = tex || this.scene;
      const same = this.outW === this.w && this.outH === this.h;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.outW, this.outH);

      if (s.sr && this.outW > this.w && this.outH > this.h) {
        this.sr.resolve(src, this.w, this.h, this.outW, this.outH, {
          algo: s.srAlgo,
          // 设置里的锐度按 FSR 的 stops 记（0 最锐、2 最软），着色器要的是 exp2(-stops)
          sharpen: s.srSharpen ? Math.pow(2, -s.srSharpness) : 0,
          denoise: s.srDenoise,
          mode: s.acnetMode
        });
        return;
      }
      if (!same) gl.viewport(0, 0, this.outW, this.outH);
      this.programs.copy.use().f('uFlipY', -1).tex('uSrc', 0, src);
      this.quad.draw(this.programs.copy);
    }

    /** 释放位移场金字塔与一致性图（换分辨率、换档位、销毁时调用）。 */
    releaseFlow() {
      const gl = this.gl;
      for (const list of [this.flowF, this.flowFs, this.flowB, this.flowBs, this.pmPing]) {
        if (Array.isArray(list)) for (const rt of list) G.freeTarget(gl, rt);
      }
      if (this.conf) G.freeTarget(gl, this.conf);
      this.flowF = [];
      this.flowFs = [];
      this.flowB = [];
      this.flowBs = [];
      this.pmPing = [];
      this.conf = null;
    }

    disposePrograms() {
      const gl = this.gl;
      const drop = (p) => {
        if (!p) return;
        if (Array.isArray(p)) {
          for (const q of p) drop(q);
          return;
        }
        if (p.handle) gl.deleteProgram(p.handle);
      };
      for (const p of Object.values(this.programs || {})) drop(p);
      this.programs = null;
    }

    dispose() {
      this.releaseFlow();
      if (this.scene) this.gl.deleteTexture(this.scene);
      if (this.post) this.gl.deleteTexture(this.post);
      this.scene = null;
      this.post = null;
      this.disposePrograms();
      this.sr.dispose();
      this.gl.deleteVertexArray(this.quad.vao);
      this.gl.deleteFramebuffer(this.scratch.fbo);
    }
  }

  BFI.Interpolator = Interpolator;
})();
