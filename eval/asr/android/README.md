# Android 端 SenseVoice 原生推理评测

**现有 int8 权重可以在 Android CPU 上运行。建议先在 arm64 真机复测复用输出缓冲区的方案。** 当前仅为仪器测试。正式应用仍使用已配置的云端转写服务。

## 文字和切片

2026-12-20，使用 [AISHELL-1 基线](../baseline.md)的 20 名说话人、100 条普通话录音。单句和连续两组分别处理同一批 502.744 秒音频、1,481 个参考字符。扩展基线在 Node.js 25.8.0 运行 ONNX Runtime Web 1.31.1，WASM 单线程。Android 使用 API 37 的 `test_phone_37`，x86_64、4 核、2 GiB 内存、192 MiB 应用堆上限，ONNX Runtime Android 1.24.3，CPU 算子内线程数为 2。基于仓库 `dcc8fbc7` 构建。

| 输入 | 会话 / 分片 | 扩展编辑次数 / CER | Android 编辑次数 / CER | 规范化文字不同的会话 | 起止时间序列不同的会话 |
|---|---:|---:|---:|---:|---:|
| 逐条提交 | 100 / 101 | 108 / 7.29% | 109 / 7.36% | 3 / 100 | 7 / 100 |
| 每人连续 5 句 | 20 / 56 | 119 / 8.04% | 121 / 8.17% | 3 / 20 | 10 / 20 |

- 四轮 Android 输出的文字和时间轴逐条一致。每轮 157 个切点记录与扩展一致，送入模型的每片 560 维特征序列按 float32 字节计算 SHA-256，全部与扩展重算结果一致。
- 计入标点时两组分别有 5、9 次会话与扩展原文不同。例如单句 `BAC009S0907W0166` 中，扩展得到「积累」，Android 得到「积磊」。模型输入一致，运行时版本和执行后端同时不同，差异原因未进一步拆分。
- 两端复用[同一评分逻辑](../common.mjs)，保留数字写法差异。字幕起止序列按行比较，分行变化也计入。没有人工时间边界，不能据此评价对齐精度。

## 内存与处理时间

按复用、复制、复制、复用顺序独立启动仪器测试。每次创建一个模型会话，预热首条录音一次，再串行处理单句和连续组。三轮预检提示 Swap 占用偏高，未固定系统负载。

| 模式 | 模型加载（秒） | 单句 / 连续耗时（秒） | 进程峰值 RSS（MiB） | 连续组结束 PSS（MiB） | 关闭后 PSS（MiB） |
|---|---:|---:|---:|---:|---:|
| 复用 1 | 2.035 | 6.614 / 6.468 | 696.4 | 501.9 | 215.4 |
| 复制 1 | 2.203 | 7.377 / 6.903 | 748.1 | 543.9 | 183.8 |
| 复制 2 | 2.009 | 7.178 / 7.027 | 752.4 | 543.8 | 184.0 |
| 复用 2 | 2.047 | 6.549 / 6.516 | 697.7 | 500.3 | 213.5 |

另用独立构建目录验收一次复用方案，全部分片、特征哈希、字幕和时间轴与上表一致。此轮与普通包构建重叠，处理合计 17.37 秒，单独记录，不计入四轮对照。

[复制方式](https://onnxruntime.ai/docs/api/java/ai/onnxruntime/OnnxTensor.html)每片通过 `getFloatBuffer()` 获取输出副本。[复用方式](https://onnxruntime.ai/docs/api/java/ai/onnxruntime/OrtSession.html)将 `ctc_logits` 绑定到预分配的直接缓冲区，按 15 秒分片上限容纳 254 × 25,055 个 float32，约 24.3 MiB。两轮平均峰值 RSS 下降 53.2 MiB，两组处理时间之和由 14.24 秒降至 13.07 秒。关闭会话及 QuickJS 后立即采样，复用组 PSS 仍较复制组高约 31 MiB。没有强制垃圾回收或追踪后续常驻量。

模型加载从首次获取 ORT 环境计至创建会话完成，排除模型解包与校验。加载前 PSS 约 110 MiB，加载后约 433 MiB。RSS 峰值读取进程生命周期的 `VmHWM`，PSS 使用 [Debug.getPss()](https://developer.android.com/reference/android/os/Debug#getPss())。二者都包含应用、仪器框架和原生库。处理时间从内存中的 PCM 交给 QuickJS 开始，涵盖切片、特征、模型推理、贪心解码和字幕合并，减去特征哈希计时。模拟器数据不能预测手机速度、温升或电量消耗。

## 实现与接入边界

- [FunASR 的 SenseVoice 实现](https://github.com/modelscope/FunASR/blob/main/runtime/onnxruntime/src/sensevoice-small.cpp)和[扩展前端](../../../apps/extension/src/asr/sensevoice-frontend.ts)用于核对滤波器组、拼帧与归一化。使用[原权重](../../../apps/extension/src/asr/offline-model-registry.ts)及外置参数。[sherpa-onnx](https://k2-fsa.github.io/sherpa/onnx/sense-voice/pretrained.html)使用单独导出的模型和词表，本次没有对它做性能比较。
- [Kotlin](src/NativeSenseVoiceTest.kt)从私有临时文件按路径加载模型。QuickJS 复用 Android 的 PCM 转换及核心切片，调用 Kotlin [提取特征](src/SenseVoiceFeatures.kt)、推理并取各帧最大值编号。[测试脚本](worker.mjs)将编号映射到片内词表，保留空白符和重复关系，复用扩展贪心解码及共享字幕合并。此方法仅适用于依赖最大值编号的解码。
- 测试起点是 16 kHz 单声道 PCM。未覆盖 B 站取流、AAC 解码到本地识别的联调、模型下载管理、前后台切换、任务取消及缓存写入。测试绑定同步执行，产品接入需验证推理中的取消和长视频的内存回收。建议先限制为单个活跃推理会话，在 arm64 手机上对比首句等待、持续转写、温升和重复加载释放。

## 复测

按[扩展评测说明](../README.md)准备语料和模型，按[Android 测试指南](../../../apps/android/README.md#仪器测试)配置 SDK。以下命令在仓库根目录使用 PowerShell 7。评测只在显式启用时引入仪器依赖和测试资产，构建到 `app/build/asr-eval`。测试使用标准设备锁和默认无账号 AVD。

```powershell
$model = 'eval/audio/sensevoice'
python -B -X utf8 eval/asr/prepare.py
node eval/asr/run.mjs $model
if ($LASTEXITCODE) { throw '扩展基线运行失败' }
$baseline = (Get-ChildItem eval/out/asr/*.json | Sort-Object Name -Descending | Select-Object -First 1).FullName
node eval/asr/android/prepare.mjs $model
if ($LASTEXITCODE) { throw '评测数据准备失败' }
$env:BILISCRIPT_ASR_EVAL = '1'
try {
    pnpm --dir apps/android build:instrument
    if ($LASTEXITCODE) { throw '评测构建失败' }
    foreach ($name in 'reuse-1','copy-1','copy-2','reuse-2') {
        $mode = $name.Split('-')[0]
        $log = "eval/out/android-asr/$name.log"
        pnpm --dir apps/android test:instrument -- --install --classes NativeSenseVoiceTest --arg "output=$mode" |
            Tee-Object -FilePath $log
        if ($LASTEXITCODE) { throw "仪器测试失败 $name" }
        node eval/asr/android/score.mjs $baseline $log
        if ($LASTEXITCODE) { throw "对照评分失败 $name" }
    }
} finally {
    Remove-Item Env:BILISCRIPT_ASR_EVAL
}
pnpm --dir apps/android build:instrument
pnpm --dir apps/android test:instrument -- --install --classes 'NativeAudioTest,AsrTaskTest'
```

`eval/out/android-asr/` 保存测试输入、按轮次覆盖的日志和按时间新建的逐条 JSON。评分会检查仪器状态、模型与语料标识、会话数、分片位置、时间范围及输入帧数，另列特征校验、文字和时间差异。最后两条命令恢复普通仪器包并回归现有解码和云端测试。
