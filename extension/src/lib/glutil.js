/* WebGL2 基础设施：着色器程序、渲染目标、全屏三角形。 */
(function () {
  'use strict';

  const BFI = globalThis.BFI;
  const G = (BFI.gl = {});

  G.FLOAT_RENDER_EXT = 'EXT_color_buffer_float';

  G.createContext = function (canvas) {
    const attrs = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance'
    };
    const gl = canvas.getContext('webgl2', attrs);
    if (!gl) throw new Error('这个浏览器没有可用的 WebGL2');
    if (!gl.getExtension(G.FLOAT_RENDER_EXT)) {
      throw new Error('显卡不支持浮点渲染目标（EXT_color_buffer_float）');
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    return gl;
  };

  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh) || '';
      gl.deleteShader(sh);
      const lines = src.split('\n');
      const numbered = lines.map((l, i) => `${i + 1}: ${l}`).join('\n');
      throw new Error(`着色器编译失败：${log}\n${numbered}`);
    }
    return sh;
  }

  G.program = function (gl, vsSrc, fsSrc) {
    const vs = compile(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) || '';
      gl.deleteProgram(prog);
      throw new Error(`着色器链接失败：${log}`);
    }

    const locs = new Map();
    const loc = (name) => {
      let l = locs.get(name);
      if (l === undefined) {
        l = gl.getUniformLocation(prog, name);
        locs.set(name, l);
      }
      return l;
    };

    return {
      handle: prog,
      use() {
        gl.useProgram(prog);
        return this;
      },
      f(name, v) {
        gl.uniform1f(loc(name), v);
        return this;
      },
      i(name, v) {
        gl.uniform1i(loc(name), v);
        return this;
      },
      b(name, v) {
        gl.uniform1i(loc(name), v ? 1 : 0);
        return this;
      },
      v2(name, x, y) {
        gl.uniform2f(loc(name), x, y);
        return this;
      },
      v2i(name, x, y) {
        gl.uniform2i(loc(name), x | 0, y | 0);
        return this;
      },
      tex(name, unit, texture) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.uniform1i(loc(name), unit);
        return this;
      },
      dispose() {
        gl.deleteProgram(prog);
      }
    };
  };

  G.texture = function (gl, w, h, internal, format, type, filter) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };

  G.target = function (gl, w, h, opts) {
    const o = opts || { internal: gl.RG16F, format: gl.RG, type: gl.HALF_FLOAT, filter: gl.LINEAR };
    const tex = G.texture(gl, w, h, o.internal, o.format, o.type, o.filter);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) throw new Error('渲染目标创建失败');
    return { tex, fbo, w, h, opts: o };
  };

  G.resizeTarget = function (gl, rt, w, h) {
    if (!rt) return;
    if (rt.w === w && rt.h === h) return;
    const o = rt.opts;
    gl.bindTexture(gl.TEXTURE_2D, rt.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, o.internal, w, h, 0, o.format, o.type, null);
    rt.w = w;
    rt.h = h;
  };

  G.freeTarget = function (gl, rt) {
    if (!rt) return;
    gl.deleteTexture(rt.tex);
    gl.deleteFramebuffer(rt.fbo);
  };

  G.bindTarget = function (gl, rt) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt ? rt.fbo : null);
    if (rt) gl.viewport(0, 0, rt.w, rt.h);
  };

  // 可复用的离屏 FBO：把任意纹理临时挂上来渲染（用于把视频帧重采样到处理分辨率）。
  G.scratch = function (gl) {
    const fbo = gl.createFramebuffer();
    return {
      fbo,
      to(tex, w, h) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        gl.viewport(0, 0, w, h);
      }
    };
  };

  G.quad = function (gl) {
    const vao = gl.createVertexArray();
    return {
      vao,
      draw(program) {
        gl.bindVertexArray(vao);
        program.use();
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    };
  };
})();
