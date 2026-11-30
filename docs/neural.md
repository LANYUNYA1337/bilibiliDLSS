# 神经推理离线导出（RIFE + Real-ESRGAN）

实时档位里的神经网络是 **Anime4K**（编译进着色器的卷积网络，见上一节）。这里说的是另一种：**通用推理框架**上的大模型，它们的瓶颈不在算法而在调度——实测（RTX 4060 Laptop，ONNX Runtime Web + WebGPU 后端）：

| 模型 | 输入 | 单帧耗时 | 60fps 预算 |
| --- | --- | --- | --- |
| RIFE 4.7（补帧） | 512×288 | 270～320 ms | 16.7 ms |
| Real-ESRGAN 4B（超分） | 320×180 → 1280×720 | 133 ms | 16.7 ms |

差了 8～20 倍。原因不是网络太大，而是**算子和派发的开销**：RIFE 有上百个卷积层，ORT 每层都要一次 WebGPU 派发，128×128 这么小的尺寸也要 129 ms。同一台机器上，把网络编译进着色器（Anime4K，8 层卷积）只要 2.27 ms——差了近百倍，差别全在"谁来调度"。

所以大模型只能离线跑，这也是 video2x / SVP 那类工具的工作方式。

于是有了「神经推理离线导出」：点工具栏图标 → 「神经推理离线导出…」→ 拖片段时长滑块（1～30 秒）→ 开始。导出按**源分辨率**进行，不做任何降采样；时长和分辨率都由你定，代价是耗时随时长与分辨率线性增长。扩展会把这一段：

1. 逐帧 seek 取出原始帧（25～60ms/帧）；
2. 用 **RIFE 4.7** 在每两帧之间生成中间帧，30fps → 60fps；
3. 可选 **Real-ESRGAN 4B** 把每帧放大 2×（这一步比补帧还慢，默认关闭）；
4. 用 **WebCodecs** 按 1/60 秒的精确时间戳编码成 VP9，再用 webm-muxer 封装；
5. 浏览器直接下载成 `.webm`。

在 24fps 的合成测试源上导出 1 秒：**47 帧、48fps、0.96 秒片长**，产物能被浏览器解码。输出帧率跟着素材的实际节奏走（RIFE 在每两帧之间插一帧，所以是源帧率的两倍），不会像早期版本那样写死 60fps 把 24fps 素材播快 1.28 倍。**注意产物只有画面、没有音轨**——WebCodecs 只编码视频，音频需要另外解码重封装，这部分没做。

和实时档位比，神经补帧在真实画面上的 PSNR 大约是 34dB，本扩展的双向合成是 32dB，两帧平均是 33.5dB——**神经网确实更强，但没有数量级的差距**，而代价是二十倍耗时。这也是为什么默认仍然是实时算法。

扩展目录因此有约 48MB：RIFE 21.5MB + Real-ESRGAN 5.2MB + ONNX Runtime 21.3MB。模型都在 `extension/models/` 和 `extension/lib/ort/` 下，不联网、不上传任何画面。

许可：Anime4K（[bloc97/Anime4K](https://github.com/bloc97/Anime4K)）MIT；ACNetGLSL（[TianZerL/ACNetGLSL](https://github.com/TianZerL/ACNetGLSL)）MIT；RIFE（[hzwer/ECCV2022-RIFE](https://github.com/hzwer/ECCV2022-RIFE)）MIT；Real-ESRGAN（[xinntao/Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN)）BSD-3-Clause；ONNX Runtime MIT；webm-muxer MIT。
