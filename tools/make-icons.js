/* 生成扩展图标（纯 JS 写 PNG，不依赖任何图形库）。用法：node tools/make-icons.js */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(w, h, rgba) {
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

const ss = 4; // 超采样倍数

function roundedRect(x, y, r) {
  const dx = Math.max(Math.abs(x - 0.5) - (0.5 - r), 0);
  const dy = Math.max(Math.abs(y - 0.5) - (0.5 - r), 0);
  return dx * dx + dy * dy <= r * r;
}

function inRect(x, y, x0, y0, x1, y1) {
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

// 七段数码管：a 上 / b 右上 / c 右下 / d 下 / e 左下 / f 左上 / g 中
function segment(x, y, X, Y, W, H, t, name) {
  const mid = Y + H / 2;
  switch (name) {
    case 'a': return inRect(x, y, X + t * 0.6, Y, X + W - t * 0.6, Y + t);
    case 'd': return inRect(x, y, X + t * 0.6, Y + H - t, X + W - t * 0.6, Y + H);
    case 'g': return inRect(x, y, X + t * 0.6, mid - t / 2, X + W - t * 0.6, mid + t / 2);
    case 'f': return inRect(x, y, X, Y, X + t, mid + t / 2);
    case 'b': return inRect(x, y, X + W - t, Y, X + W, mid + t / 2);
    case 'e': return inRect(x, y, X, mid - t / 2, X + t, Y + H);
    case 'c': return inRect(x, y, X + W - t, mid - t / 2, X + W, Y + H);
    default: return false;
  }
}

const GLYPHS = {
  0: ['a', 'b', 'c', 'd', 'e', 'f'],
  6: ['a', 'c', 'd', 'e', 'f', 'g']
};

function render(size) {
  const n = size * ss;
  const acc = new Float32Array(size * size * 4);

  const W = 0.255;
  const H = 0.44;
  const t = 0.072;
  const gap = 0.1;
  const totalW = W * 2 + gap;
  const x0 = (1 - totalW) / 2;
  const y0 = (1 - H) / 2;
  const digits = [6, 0];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const nx = (x * ss + sx + 0.5) / n;
          const ny = (y * ss + sy + 0.5) / n;
          let cr = 0;
          let cg = 0;
          let cb = 0;
          let ca = 0;
          if (roundedRect(nx, ny, 0.24)) {
            const k = Math.min(1, Math.max(0, (nx + ny) / 2));
            cr = 255 * (1 - k) + 226 * k;
            cg = 141 * (1 - k) + 62 * k;
            cb = 173 * (1 - k) + 116 * k;
            ca = 255;
            outer: for (let d = 0; d < digits.length; d++) {
              const X = x0 + d * (W + gap);
              for (const s of GLYPHS[digits[d]]) {
                if (segment(nx, ny, X, y0, W, H, t, s)) {
                  cr = 255;
                  cg = 255;
                  cb = 255;
                  break outer;
                }
              }
            }
          }
          r += cr;
          g += cg;
          b += cb;
          a += ca;
        }
      }
      const cnt = ss * ss;
      const o = (y * size + x) * 4;
      acc[o] = r / cnt;
      acc[o + 1] = g / cnt;
      acc[o + 2] = b / cnt;
      acc[o + 3] = a / cnt;
    }
  }

  const out = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    out[i * 4] = Math.round(acc[i * 4]);
    out[i * 4 + 1] = Math.round(acc[i * 4 + 1]);
    out[i * 4 + 2] = Math.round(acc[i * 4 + 2]);
    out[i * 4 + 3] = Math.round(acc[i * 4 + 3]);
  }
  return encodePng(size, size, out);
}

const dir = path.join(__dirname, '..', 'extension', 'icons');
fs.mkdirSync(dir, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const file = path.join(dir, `icon${size}.png`);
  fs.writeFileSync(file, render(size));
  console.log(`${file}  ${fs.statSync(file).size} bytes`);
}
