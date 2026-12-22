# 本地画面字幕与语音转写对照

评测分开回答三个问题。画面缺句时能补回多少口播，已有文字时换字是否可靠，Android 在两种模型生命周期下各占多少内存。脚本只写本地评测目录，不启用产品功能、登录、下载模型或调用转写服务。

## 浏览器采集和回放

需要项目依赖、Chromium 构建产物、Edge、[SenseVoice 模型](../asr/README.md)以及[画面字幕实验](../ocr/README.md)留存的本地文件。模型和样片不随仓库分发。用仓库根目录下的 PowerShell 7 执行。

```powershell
pnpm build
node eval/fusion/capture.mjs eval/audio/sensevoice
```

将首行输出的目录传给回放脚本。已留存采集结果时可直接回放，不启动浏览器。

```powershell
$run = (Get-ChildItem -Directory eval/out/fusion | Where-Object { Test-Path (Join-Path $_.FullName 'b360.json') } | Sort-Object Name -Descending | Select-Object -First 1).FullName
node eval/fusion/replay.mjs $run
node eval/fusion/replay.mjs $run eval/out/fusion/speech.json
```

第二条回放命令额外要求本地口播参考稿。UTF-8 JSON 对象的 `A`、`B` 分别为两条完整音轨的按序字符串数组。每条音轨按全文计分，忽略分段。记录参考稿 SHA-256。没有听录稿时只运行第一条，不能把画面文字直接用作语音真值。

| 标识 | 本地 MP4 文件名，不含扩展名 | 时段（秒） | 用途 |
|---|---|---|---|
| A、a360 | BV1FyHn6JE86-64、-16 | 0–30 | 中文口播 |
| B、b360 | BV1mAam6tEL8-64、-16 | 0–152 | 课堂讲解 |
| C | BV1sPqDBVEeq-64 | 0–152 | 英文口播和中文译文隔离 |
| D | BV1yf4y1k7mN-16 | 0–32 | 无稳定对白字幕，保留独立语音轨 |

- 从 `eval/out/ocr/input/` 读取视频、检测器和识别器，模型文件对照扩展清单校验。字典使用 `baseline/tiny.json`。通过仓库的无头 Edge 管道和回环服务加载扩展源码，使用跨源隔离页面、WebCodecs 和 ONNX Runtime Web。遇到需手动框选的区间时记录并跳过。没有启动扩展 Worker。
- 从同一 MP4 按音频时间戳渲染 16 kHz 单声道 PCM。复用内置切片器、SenseVoice 引擎返回的 CTC 词元和字幕合并。用重叠区中点拼接词元，核对规范化后与合并文字相同。词元时间仅用于选取片段。
- 整片和分段分别推理。分段对每个符合长度要求的 OCR 空白前后各扩 3 秒，合并重叠窗口后独立切片和转写。两种模式都完整解码原音频。报告的秒数为实际模型输入时长之和，包含切片重叠，不能推算耗时、流量和峰值内存。
- 每次采集保存两路原文、分片、词元、框选请求和视频摘要。回放核验原片摘要，用 `baseline/`、`validation/` 的 `truth.tsv` 和 `boundaries.json` 重建画面标注。课堂依次拼接 B、E、G、P、U，演讲拼接 C、F、H、Q、V，跨界同句只算一次。课堂 30–32 秒需核对没有新增对白字幕，30 秒处前一句仍在显示。中文组按顺序检查每行起点偏差不超过 250 毫秒，行数或起点不对应时中止，避免错配。
- 新目录中的 `review.md` 供逐句核对。`report.json` 包含原始匹配下标、时间、来源、校对候选和遮挡案例。数字和汉字数词保持区别。评分沿用[基线的规范化与编辑距离](../asr/common.mjs)，各片先独立计数再求和。同一视频的两档清晰度分别报告。

## 扩展端补缺与校对

在 B 站普通投稿的字幕轨菜单选中「画面字幕」，再选「语音补缺」或「全文校对」。仅在确认后生成独立的「画面＋语音」轨。补句标出语音来源，改字需逐句保存。再次从画面轨生成时会提示替换之前的派生轨。未安装语音模型时需用户主动下载。缺口密集时，合并后的处理时长可能接近整片。

扩展测试使用临时配置和本机模型。Edge 用画面编辑器复现低清识别中的错字，验证缺模型、取消、分段补句、重新生成、手动改字、重载和原轨完整性。Firefox 核验整片识别、全文校对和媒体规则清理。

```powershell
$env:BILISCRIPT_SENSEVOICE_DIR = 'eval/audio/sensevoice'
pnpm build
pnpm harness:scenario ocr-subtitles -- --speech
pnpm build:firefox
pnpm smoke:firefox -- --core-only --ocr --speech
```

用 `capture.mjs` 的 `clips` 列表准备新增样片，放在 `eval/out/fusion/extra/<BV号>-<清晰度编号>.mp4`。时长单位为秒，均从开头截取。已有原始采集结果时可跳过采集。

```powershell
node eval/fusion/capture.mjs $env:BILISCRIPT_SENSEVOICE_DIR --extra
$extra = (Get-ChildItem -Directory eval/out/fusion | Where-Object { Test-Path (Join-Path $_.FullName 'office.json') } | Sort-Object Name -Descending | Select-Object -First 1).FullName
$report = (Get-ChildItem $run -Filter report.json -Recurse | Sort-Object FullName -Descending | Select-Object -First 1).FullName
node eval/fusion/review.mjs $report $extra eval/out/fusion/extra/verified.json
```

最后一个参数可省略。标注 JSON 按样片名索引，每项包含原片 `sha256` 和按 OCR 行顺序逐帧核验的 `truth` 字符串数组。断行重复、帧上没有完整单句或无法确认时填 `null`。无标注的样片只检查保留原轨、时间轴和语种隔离，不计分。

`review-*.json` 用扩展源码回放。每例只遮掉一行，保留相邻自然空白，按整个缺口的输出计算编辑距离。短句按被遮行显示时长不超过 1.5 秒筛选。三列共用完整音轨的词元，`conservative` 和 `baseline` 分别用原算法的 1.5 秒和 0.5 秒门槛，`current` 使用扩展实现。自然缺口的 `partial` 来自按需窗口单独推理。局部转写的文字可能与整片不同。校对分别统计提出建议、全部采用后更好和更差的行数。

### 短句回放结果

下表统计归一化后与画面标注一致的短句数。初始两组使用相同视频。新增组取办公室短剧、新闻对话、游戏、物理科普和烹饪五段，按 OCR 行中间帧复核，136 行中有 16 行因字幕被拆分、重复或难以核实而排除。其余五段只检查原轨保留与语种隔离。

| 样片 | 短句数 | 旧算法 1.5 秒 | 旧算法 0.5 秒 | 扩展实现 | 扩展编辑距离超过留空的案例 |
|---|---:|---:|---:|---:|---:|
| A、B | 46 | 16 | 24 | 28 | 0 |
| a360、b360 | 46 | 14 | 23 | 27 | 0 |
| 新增中文 | 68 | 13 | 24 | 29 | 7 |

新增组中，6 个编辑距离超过留空的案例来自新闻对话，1 个来自游戏。遮掉一行时，相邻自然空缺里补回的其他口播也会计入编辑距离。按需窗口在新闻片段实际生成 7 条补句。分段转写没有复现全文校对在游戏片段提出的换字建议。两种模式仍需人工核对。以上样本参与规则调试，不作为独立测试集。

## 读数

| 字段 | 含义 |
|---|---|
| `visual`、`spoken` | 相对画面标注和听录稿的编辑次数，分母为各自的 `chars` |
| `ocr`、`asr` | 单路基线 |
| `screen`、`calibrated` | 保留 OCR 原文，用语音填空。后者先估计整段时差 |
| `speech` | 保留语音词元，对符合条件的等长差异试用 OCR 文字 |
| `replace` | 反向试用 ASR 替换 OCR，不补缺，用于测量误改 |
| `gap0.5`、`gap1.5`、`gap2.5` | 只转写达到相应秒数的空缺附近，使用该批词元独立校时 |
| `corrections` | 反向换字后更好、变差的行数。360p 另看 720p 同时刻唯一且无存疑的 OCR 是否支持 ASR |
| `single`、`triple` | 依次遮掉一行或连续三行 OCR。各例只对空缺补文和被遮行的画面标注计分，连续三行的窗口彼此重叠 |
| `eligible` | 遮掉一行后能达到各时长门槛的案例数，只衡量触发机会 |
| `shiftEdits` | 整条 ASR 时间轴平移后单行遮挡的编辑数，正数表示语音时间戳变晚 |

在相邻 OCR 行附近找时间和文字都接近的连续词元。相似度为 1 减编辑距离除以较长串的字符数。校对仅试验相似度至少 0.75、规范化等长、没有争用语音词元的非存疑行。数字、常见汉字数词、拉丁字母和否定词不一致时跳过。没有专名识别。两种替换都只写对照结果。

补缺比较整句落入空白（`whole`）、按词元起点截取（`timed`）、要求所有存在的相邻行都能对齐（`aligned`）、至少一侧对齐且空白达到半秒（`hybrid`），以及先校时再用后一种方法（`calibrated`）。补文至少含两个汉字且汉字占规范化字符的一半以上。校时选取起点附近 1.2 秒内唯一精确匹配、至少四字的可见行。至少三处时取起点差的上中位数。每个遮挡案例排除被遮行后重算。遮挡和移时复用全片推理结果，不代表重新识别被遮画面的表现。

## Android 内存对照

按[原生 ASR 评测](../asr/android/README.md)准备 AISHELL-1、单句和连续组扩展基线及 Android SDK。另需 `eval/out/ocr/ff-workers/R.mp4`。仅使用 ASR 评测包，复用正式应用的 OCR 引擎。普通包不含评测代码或模型。

```powershell
node eval/asr/android/prepare.mjs eval/audio/sensevoice
Copy-Item -LiteralPath eval/out/ocr/input/det.onnx,eval/out/ocr/input/tiny.onnx,eval/out/ocr/input/tiny.yml,eval/out/ocr/ff-workers/R.mp4 -Destination eval/out/android-asr/assets
$env:BILISCRIPT_ASR_EVAL = '1'
pnpm --dir apps/android build:instrument
```

为每组独立启动测试。在同一 PowerShell 会话中将 `$mode` 设为 `alone`、`release` 或 `resident`，将 `$baseline` 指向不带 `--compare` 的扩展基线。每次使用新日志。

```powershell
$mode = 'release'
$extra = if ($mode -ne 'alone') { @('--arg', "ocr=$mode") }
$log = "eval/out/android-asr/$mode-$(Get-Date -Format 'yyyyMMdd-HHmmss').log"
pnpm --dir apps/android test:instrument -- --install --classes NativeSenseVoiceTest --arg output=reuse @extra --idle-timeout 320 2>&1 | Tee-Object -FilePath $log
if ($LASTEXITCODE) { throw '评测未通过，请检查仪器日志。' }
node eval/asr/android/score.mjs $baseline $log
```

全部完成后清除本次会话的评测变量，按原生 ASR 指南恢复普通包。

```powershell
Remove-Item Env:BILISCRIPT_ASR_EVAL
pnpm --dir apps/android build:instrument
pnpm --dir apps/android test:instrument -- --install --classes 'NativeAudioTest,AsrTaskTest'
```

`alone` 直接运行 ASR。其余两组用本地 Range 响应读取 30 秒 R 样片，验证 240 个采样时刻和非空识别结果。两组都先关闭视频解码器，`release` 在 ASR 前关闭 OCR，`resident` 在 ASR 后关闭 OCR。两种推理不并发。ASR 复用输出缓冲区。用评分文件的 `closed.memory.highWaterKiB / 1024` 比较进程峰值 RSS，`continuous.sessions.at(-1).memory.pssKiB / 1024` 比较连续组结束时的 PSS，`closed.ocr` 记录各 OCR 阶段。两路使用不同素材，只评估模型驻留成本。
