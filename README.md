# BiliFrameBoost · B 站帧生成 超分

把 B 站 30fps 的视频在浏览器里实时补到**显示器刷新率**——165Hz 的屏就出 165fps——再用上采样超分把画面铺满窗口。全部在 GPU 上跑，画面不上传。

![version](https://img.shields.io/badge/version-2.8.0-fb7299)
![manifest](https://img.shields.io/badge/Manifest-V3-00a1d6)
![chrome](https://img.shields.io/badge/Chrome%20%2F%20Edge-100%2B-22cc88)
![webgl2](https://img.shields.io/badge/WebGL2-required-8a7cff)
![languages](https://img.shields.io/badge/languages-76-f0a030)
![license](https://img.shields.io/badge/license-Apache--2.0-3ddc97)

![设置页](docs/screenshots/options.png)

## 它解决什么问题

30fps 的视频在 165Hz 的屏幕上，每一帧要被重复显示 5～6 次。横向平移、镜头推拉、人物走动这些连续运动因此看起来一顿一顿的，屏幕再好也救不回来。

帧生成的做法是：先在 GPU 上估计相邻两帧之间的**运动**，再沿运动轨迹从前后两帧分别取样、按遮挡可信度合成一张真正落在中间时刻的画面。它不是把两帧混在一起——那样只会看到重影。

## 功能

- **四种帧生成算法**：多假设运动补偿（默认）、FSR 3 帧生成思路、PatchMatch 运动估计、经典双向运动补偿，都带前后向一致性遮挡检测与光度一致性权重。
- **四种运动模糊**：子帧累积（物理正确）、位移场积分、高斯、径向，强度与采样数可调。
- **六种上采样超分**：Lanczos-3、AMD FSR 1.0（EASU + RCAS），以及四个在 GPU 上实时运行的卷积网络——Anime4K CNN S / M、ACNet f8b4 / f8b8。
- **76 种界面语言**：联合国六种工作语言齐全，含繁體中文与阿拉伯语、印地语、孟加拉语、泰语、越南语等；从右往左书写的语言自动翻转排版。
- **界面可调**：强调色、面板底色与不透明度、圆角、磨砂玻璃、液态玻璃、背景图、字号、阴影、过渡动画。
- **不打断播放**：弹幕、字幕、播放器控件照常工作；暂停、拖动进度条、切分辨率会自动回到原画。
- **神经推理离线导出**：用 RIFE 补帧 + Real-ESRGAN 放大导出一小段 WebM。

## 工作原理

```mermaid
flowchart LR
  A["源帧 30fps"] --> B["运动估计<br/>位移场金字塔"]
  B --> C["中间帧合成<br/>遮挡检测 + 光度权重"]
  C --> D["运动模糊<br/>可选"]
  D --> E["上采样超分<br/>可选"]
  E --> F["显示器刷新率"]
```

**运动估计**：在逐级缩小的灰度金字塔上求稠密位移场，粗层负责大位移、细层补细节；多假设档同时维护多组候选位移，遮挡处按前后向一致性挑可信的那一组。位移场金字塔的级数、快速 / 精细光流都在设置里可调。

**中间帧合成**：按相位 α 从前后两帧沿位移场取样加权。被判为遮挡的像素只采前景一侧，避免把被挡住的背景拖出来；光度一致性差的取样点直接降权。

**相位锁定**：输出相位按墙钟匀速前进，只用 ±2% 的速度修正贴合源时钟，目标延迟在 1.05～1.6 个源帧之间微调，保证后一帧永远已经到手。插值顺不顺不再被源帧率牵着走——旧调度每 5～6 个输出帧就有一次明显的相位踏步。

**上采样超分**：合成完在 GPU 上放大到窗口设备像素，EASU 重建边缘、RCAS 锐化，或者走卷积网络。

**代价**：多一帧延迟（30fps 下约 33ms）。帧生成必须先拿到后一帧才能算中间帧，这个延迟省不掉；看视频基本感知不到，但音频会比画面早约 33ms。

四种算法各自在做什么、为什么这样选、试过没留下的方案，见 [docs/algorithms.md](docs/algorithms.md)。

## 性能

本机 RTX 4060 Laptop（ANGLE / D3D11），单帧 GPU 时间用读回像素强制同步计时：

| 配置 | 720p | 1080p |
| --- | --- | --- |
| 多假设（默认） | 0.48 ms | 0.57 ms |
| FSR 3 帧生成 | 0.36 ms | 0.59 ms |
| PatchMatch | 0.37 ms | 0.59 ms |
| 双向 + 遮挡感知 | 0.47 ms | 0.5～0.6 ms |

超分（1080p → 1.5×，含 RCAS）：Lanczos-3 0.74 ms、FSR 1.0 0.67 ms、Anime4K S 1.07 ms、Anime4K M 1.87 ms、ACNet f8b4 3.84 ms、ACNet f8b8 5.44 ms。

**顺滑度**：相邻输出帧在源时间轴上的步长偏离中位步长 20% 以上的比例，越低越顺：

| 源帧率 | 旧调度 | 锁相环调度 |
| --- | --- | --- |
| 24 fps | 25.7% | 4.6% |
| 30 fps | 28.2% | 2.7% |
| 60 fps | 43.6% | 0% |

**165Hz 真机实测**（源 1080p30，画布 1920×1080，各 6 秒）：输出 **165.01 fps**，漏掉的垂直同步 0 次，主线程每帧 0.1 ms。6.06ms 的帧预算只花掉 1～2ms，剩下的余量够再开一档 FSR 超分；全屏 2554×1436 时合成帧 0.75 ms、加 FSR 1.0 1.81 ms、加 Anime4K S 4.39 ms、加 ACNet M 18.46 ms（后者实测只剩 45.71 fps，所以超分默认关）。

测法、完整数据与每一档的取舍见 [docs/performance.md](docs/performance.md)。

## 兼容性与已知限制

- 需要 **WebGL2 + 浮点渲染目标**（`EXT_color_buffer_float`）：近五年的独显与核显基本都有，老显卡会在设置页直接报错。
- 原生只接管 B 站页面（`www.bilibili.com` / `player.bilibili.com` / `m.bilibili.com`）。
- 多一帧延迟（30fps 源约 33ms），音频会比画面早。
- 超过「帧生成源帧率上限」的高帧率源会旁路，不做帧生成。
- 4K / 8K 源会先降到「处理分辨率上限」再处理，默认 1080p。
- 神经导出产物只有画面、没有音轨：WebCodecs 只编码视频。

## 安装

1. 打开 `chrome://extensions`（Edge 是 `edge://extensions`），右上角打开「开发者模式」。
2. 点「加载已解压的扩展程序」，选择本仓库的 **`extension`** 文件夹（不是仓库根目录）。
3. 打开任意 B 站视频页，点工具栏上的图标，确认开关是打开的。

首次播放后左上角会出现叠加信息，形如 `30→165 fps  1920×1080  掉帧 0%`（输出帧率跟着显示器刷新率走），说明已经接管画面。

![弹窗](docs/screenshots/popup.png)

## 鸣谢

这个扩展站在不少开源工作的肩膀上：

- [AMD FidelityFX FSR 1.0](https://github.com/GPUOpen-Effects/FidelityFX-FSR)（MIT）——EASU 边缘重建与 RCAS 锐化，移植自 `ffx_fsr1.h`，版权归 Advanced Micro Devices, Inc. 所有。
- [bloc97/Anime4K](https://github.com/bloc97/Anime4K)（MIT）——Anime4K CNN S / M 的卷积权重。
- [TianZerL/ACNetGLSL](https://github.com/TianZerL/ACNetGLSL)（MIT）——ACNet f8b4 / f8b8 亮度重建网络。
- [hzwer/ECCV2022-RIFE](https://github.com/hzwer/ECCV2022-RIFE)（MIT）——离线导出的 RIFE 补帧模型。
- [xinntao/Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN)（BSD-3-Clause）——离线导出的 Real-ESRGAN 放大模型。
- [microsoft/onnxruntime](https://github.com/microsoft/onnxruntime)（MIT）——ONNX Runtime Web 与 WebGPU 后端，负责跑上面两个模型。
- [Vanilagy/webm-muxer](https://github.com/Vanilagy/webm-muxer)（MIT）——WebCodecs 产物的 WebM 封装。
- [haasn/libplacebo](https://github.com/haasn/libplacebo)（LGPL-2.1）——Catmull-Rom 双三次与 Lanczos-3 插值核的实现思路参考。
- [哔哩哔哩](https://www.bilibili.com) 播放器与页面结构——本扩展依附其 `<video>` 元素工作。

本扩展为第三方项目，与哔哩哔哩无隶属或合作关系。

## 许可

扩展自身的代码以 [Apache License 2.0](LICENSE) 发布，可自由使用、修改、再分发，保留版权与许可声明即可。仓库内第三方代码与权重仍遵循各自原始许可（见上方「鸣谢」），不以本仓库的许可为转移。
