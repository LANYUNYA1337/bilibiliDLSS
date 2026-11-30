/*
 * 把 mpv 的多通道 GLSL 卷积网络转成扩展能用的模块。
 * 输入：tools/upstream/anime4k/*.glsl（bloc97/Anime4K，MIT）
 *       tools/upstream/acnetglsl/*.glsl（TianZerL/ACNetGLSL，MIT）
 * 输出：extension/src/lib/anime4k.js
 *
 * 转换做的事：
 *   - 按 //!DESC 切分通道，读出 BIND / SAVE / COMPONENTS / WIDTH / HEIGHT
 *   - 把通道体原样包起来，由 sr.js 在运行时补上 MAIN_pos 之类的宏
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'tools', 'upstream');
const OUT = path.join(ROOT, 'extension', 'src', 'lib', 'anime4k.js');

const VARIANTS = [
  { key: 'anime4kS', file: 'anime4k/Anime4K_Upscale_CNN_x2_S.glsl', name: 'Anime4K v3.2 CNN ×2 (S)' },
  { key: 'anime4kM', file: 'anime4k/Anime4K_Upscale_CNN_x2_M.glsl', name: 'Anime4K v3.2 CNN ×2 (M)' },
  // ACNet / ARNet 只处理亮度（mpv 里色度由播放器单独放大），
  // 这里按"亮度细节层"用，色度仍走 EASU
  { key: 'acnetS', file: 'acnetglsl/acnet_f8b4_hdn.glsl', name: 'ACNet f8b4 (hdn) 亮度 CNN ×2' },
  { key: 'acnetM', file: 'acnetglsl/acnet_f8b8_hdn.glsl', name: 'ACNet f8b8 (hdn) 亮度 CNN ×2' },
  { key: 'acnetSN', file: 'acnetglsl/acnet_f8b4.glsl', name: 'ACNet f8b4 (neutral) 亮度 CNN ×2' },
  { key: 'acnetMN', file: 'acnetglsl/acnet_f8b8.glsl', name: 'ACNet f8b8 (neutral) 亮度 CNN ×2' },
];

function parseDim(expr) {
  const parts = expr.trim().split(/\s+/);
  const [texName, comp] = parts[0].split('.');
  const mul = parts.length >= 3 && parts[2] === '*' ? Number(parts[1]) : 1;
  return { tex: texName, axis: comp, mul };
}

function parseFile(text) {
  const chunks = text.split(/\/\/!DESC\s+/).slice(1);
  const passes = [];
  for (const chunk of chunks) {
    const lines = chunk.split('\n');
    const directives = {};
    let i = 1; // 第 0 行是 //!DESC 后面的通道名
    for (; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line.startsWith('//!')) break;
      const m = /^\/\/!(\w+)\s*(.*)$/.exec(line);
      if (!m) continue;
      const [, key, val] = m;
      if (key === 'BIND') (directives.BIND = directives.BIND || []).push(val.trim());
      else if (key === 'WIDTH' || key === 'HEIGHT') directives[key] = val.trim();
      else directives[key] = val.trim() || true;
    }
    const body = lines.slice(i).join('\n').trim();
    if (!body) continue;
    passes.push({
      binds: directives.BIND || [],
      save: directives.SAVE,
      width: directives.WIDTH ? parseDim(directives.WIDTH) : null,
      height: directives.HEIGHT ? parseDim(directives.HEIGHT) : null,
      body
    });
  }
  return passes;
}

const out = { generated: new Date().toISOString(), variants: {} };

for (const v of VARIANTS) {
  const text = fs.readFileSync(path.join(SRC, v.file), 'utf8');
  const passes = parseFile(text);
  out.variants[v.key] = { name: v.name, source: v.file, passes };
  console.log(`${v.key}: ${passes.length} 个通道`);
  for (const p of passes) {
    const w = p.width ? `${p.width.tex}.${p.width.axis}×${p.width.mul}` : '?';
    console.log(`  ${p.binds.join('+')} → ${p.save} @ ${w}`);
  }
}

const js = `/* 由 tools/build-anime4k.js 从 bloc97/Anime4K 与 TianZerL/ACNetGLSL（均为 MIT）的 mpv GLSL 生成，请勿手改。 */
(function () {
  'use strict';
  const BFI = globalThis.BFI;
  BFI.ANIME4K = ${JSON.stringify(out.variants, null, 1).replace(/\n/g, '\n  ')};
})();
`;

fs.writeFileSync(OUT, js);
console.log(`已写出 ${path.relative(ROOT, OUT)}（${(js.length / 1024).toFixed(0)} KB）`);
