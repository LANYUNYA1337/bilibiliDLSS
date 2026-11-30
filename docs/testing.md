# 测试

全部测试都用无头 Chrome 跑，不需要真的打开扩展：`npm install` 只装 `puppeteer-core`。

```bash
npm install          # 只装 puppeteer-core，用来跑测试
npm test             # 无头 Chrome：帧生成 + 运动模糊 + 超分 + 引擎 + 内容脚本 + 弹窗 + 设置页 + 外观/多语言
npm run test:neural  # 神经导出：造一段可 seek 的源，跑完整导出并解码产物（约 10 秒）
npm run live -- BV号  # 把同样的脚本注入真实 B 站页面，校验覆盖层与画面（需要联网）
npm run bench        # 各算法的单帧耗时
npm run icons        # 重新生成图标（纯 JS 写 PNG）
npm run build:anime4k # 从 tools/upstream/anime4k 的上游 GLSL 重新生成扩展里的 CNN 模块
```

`npm test` 会逐个算法跑一遍，任何一档退化都会让测试红掉：

1. **帧生成算法**：四档各跑一遍，合成有纹理的图，平移 (12,4) / (7,-3) / (22,9) 和一组前景遮挡（前景 18,4，背景 4,1），用真实中间帧当标准答案。逐档检查位移场是否找回位移、MAE 与两帧混叠的比值（阈值按各档实测值定，不是调出来的）；
2. **超分算法**：六种算法各测 2× 和 4×，外加一组加噪用例，逐档检查 PSNR 不低于浏览器双线性参考（容差按算法给）、锐度不低于参考、开着 RCAS 时锐度必须比关掉更高；再检查四个卷积网络在 2× 上都明显强过 Lanczos。任何一档退化都会红。
3. **引擎测试**：创建 30fps 的合成视频交给引擎，把 `requestAnimationFrame` 钉在 60Hz，默认档 / FSR 3 帧生成档 / 多假设档各跑一遍（每档独占一个页面，免得前几档的 GPU 负载把后一档的帧率带偏）。检查输出帧率、合成相位（α 中位数 ≈ 0.50）、中间帧里「移动的竖条只有一条」——两条就说明出重影了；这几项都按真实渲染时间测，所以机器同时在跑游戏或烤机时可能被饿到（表现是输入帧率读出 11 之类），先把负载降下来再重跑，别当成回归；另外验证帧率上限的边界：上限设 30 时 30fps 的源必须仍然生成新帧，设 24 时必须旁路。
4. **内容脚本测试**：用与 manifest 相同的脚本顺序加载，最小 `chrome` API 桩，检查覆盖层挂载位置、HUD、统计消息、切换光流档位后引擎会重建、关闭开关后画布隐藏。
5. **弹窗 + 设置页测试**：桩掉 `chrome` API，检查弹窗两种状态的文案与数值，并在亮色 / 暗色 / 浅色面板三种配色下逐个元素算对比度（低于 4.5:1 直接红，上一版的白字白底就是这么抓出来的）；设置页检查 39 个选项都在、数值项全部是滑块（有下拉框就红）、算法下拉框数量对、超分子项随开关置灰、改值写进 storage、恢复默认能回滚。
6. **运动模糊测试**：四档各跑一遍，检查开启后画面确有变化、梯度能量下降，而不是加了点噪声；同时检查「退回单帧」的拷贝路径也加了模糊（子帧累积档不加），并统计引擎运行时每一帧拷贝是否带模糊——这一条直接盯着上面那个"一帧糊一帧清"的回归。
7. **外观与多语言测试**：逐项改颜色 / 圆角 / 玻璃 / 太玻璃 / 背景图 / 字号 / 阴影 / 动画；语言下拉要有 70 项以上，切到英文检查分区、选项名、摘要、标题都没有中文残留，切到俄语整页变俄文，再切回中文；比对 CSS 变量、计算样式与落盘；上传真实 PNG 检查压缩结果与清除。
8. **朝向测试**：左上角画一个白块的图，分别走拷贝帧、带模糊的拷贝帧、合成帧、超分合成帧四条输出路径，逐条检查四个角——白块必须还在左上。直接上画布那次重写把 Y 轴翻反过一次，就是这条抓出来的。

真站点校验（`npm run live`）会在真实 B 站视频页按 manifest 顺序注入脚本，比对覆盖层与视频矩形的偏差（实测 0px）、HUD 是否出数、以及播放区域截图的亮度方差与跨帧变化，确认画布上真的是画面而不是黑块。

目录：

```
extension/            扩展本体（加载这个文件夹）
  manifest.json
  icons/              由 tools/make-icons.js 生成
  src/lib/namespace.js  设置项、算法表与预设
  src/lib/glutil.js     WebGL2 基础设施
  src/lib/shaders.js    全部 GLSL：光流、合成、各种放大核
  src/lib/sr.js         超分通道（Lanczos/FSR/Anime4K/ACNet + RCAS）
  src/lib/anime4k.js    由 tools/build-anime4k.js 生成的 CNN 通道（勿手改）
  src/lib/i18n.js       多语言字典（zh-CN / en 基准）与取词逻辑
  src/i18n/             其余 8 种语言（de fr es ru ja ko pt it）
  src/lib/theme.js      外观设置 → CSS 变量
  src/lib/interpolator.js 帧生成流水线
  src/lib/overlay.js    覆盖层与画布几何同步
  src/lib/engine.js     抓帧、时间线调度、统计
  src/neural/nn-page.js 页面主世界的神经推理（RIFE / Real-ESRGAN）
  src/neural/export.js  神经增强导出：抓帧、补帧、WebCodecs 编码、下载
  models/               RIFE 与 Real-ESRGAN 的 ONNX 权重
  lib/ort/              ONNX Runtime Web（WebGPU 后端）
  src/content.js        发现播放器、挂载引擎、与弹窗通信
  src/popup/            工具栏面板
  src/options/          设置页
  _locales/             manifest 的扩展名与说明（zh_CN / en）
test/                 测试与调试脚本（不参与扩展运行）
tools/                图标生成、Anime4K 上游 GLSL 与生成脚本（tools/upstream/）
```
