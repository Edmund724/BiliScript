# 本地语音转写评测

[SenseVoice Small int8 基线报告](baseline.md)使用 AISHELL-1 的人工转写文本。评测从 16 kHz 单声道 PCM 开始，调用扩展的[离屏转写会话](../../apps/extension/src/entry/offscreen-asr-session.ts)和[字幕合并](../../packages/core/src/asr/pipeline.ts)。Node 提供本地文件、音频源和消息端口。推理使用扩展安装的 ONNX Runtime Web，无需浏览器、API Key 或云端转写服务。

## 复测

在仓库根目录使用 Python 3.10+、Node.js 22+ 和项目指定的 pnpm 12。已有依赖时可跳过安装。

```powershell
pnpm install
python -B -X utf8 eval/asr/prepare.py
node eval/asr/run.mjs eval/audio/sensevoice
```

运行最后一条命令前，将 [SenseVoiceSmall-onnx](https://www.modelscope.cn/models/iic/SenseVoiceSmall-onnx) 的 `model_quant.onnx`、`tokens.json`、`am.mvn`、`config.yaml` 放入 `eval/audio/sensevoice/`，或把最后一个参数改成已有模型目录。文件须匹配[扩展模型清单](../../apps/extension/src/asr/offline-model-registry.ts)的 SHA-256。模型权重遵循[上游许可](https://github.com/QwenAudio/SenseVoice#license)。

首次准备语料时从 [AISHELL-1 镜像](https://huggingface.co/datasets/shenyunhang/AISHELL-1)下载标注和选中的测试录音，缓存于 `eval/audio/aishell-1/`。网络中断后重跑即可复用已下载文件。若校验失败，移走损坏的缓存文件，再运行准备脚本。备齐素材后，评测全程可以断网运行。

## 采样和评分

- [AISHELL-1](https://www.openslr.org/33/) 由北京希尔贝壳发布，采用 Apache-2.0 许可。[原始论文](https://arxiv.org/abs/1709.05522)介绍了人工转写流程与数据分区。使用测试分区 20 名说话人的 7,176 条标注，按说话人分组，将每组的录音 ID 按 UTF-8 字节的 SHA-256 升序排序，取前 5 条。保留原音频，不依识别结果选样。
- `prepare.py` 保存去除分词空格的参考文本、录音 ID、说话人和采样数，按相同顺序写出 PCM。评测前核验 `reference.json` 与 `speech.pcm` 依次拼接的 SHA-256，避免错用不同录音或标注。
- 单句模式每条录音独立提交。连续模式将同一说话人的 5 条录音按抽样顺序送入同一次会话，保留录音自带的静音，不额外补静音。两组使用相同的音频和参考文本，每次会话均由扩展决定实际切点。
- 字符错误率（CER）按各会话编辑距离之和除以参考字符总数计算。参考和输出都做 NFKC 规范化、转小写，只保留 Unicode 字母和数字，按码点计数。标点、空白和分段不计分。汉字数字和阿拉伯数字仍有区别。整段匹配指该会话的规范化编辑距离为零。
- 实时率（RTF）为转写耗时总和除以音频总时长，越低越快。单列模型加载时间，首条录音预热一次，不计入成绩。每次会话从提交到分片结果合并完毕计时，包含 PCM 转换和推理，排除下载、文件读取、校验及评分。
- `eval/out/asr/` 每次生成一份独立的 JSON，含版本、校验值、逐条参考和输出、分片位置、字幕时间及汇总。分片失败或跳过解码会中止评测。音频、模型、逐次原始结果都留在本机。仓库收录汇总报告。
