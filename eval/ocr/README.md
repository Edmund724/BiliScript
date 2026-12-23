# 画面字幕离线评测

评测输入、浏览器采集脚本快照和报告保存在 Git 忽略的 `eval/out/ocr/`，仅克隆仓库不包含这些文件。离线回放使用留存记录，扩展场景运行实际构建产物。

## Android 原生识别

在仓库根目录执行。需要本地保留的三份模型文件、30 秒的 `ff-workers/R.mp4` 和 `validation/truth.tsv`。R 使用 H.264 High、YUV 4:2:0、1280 × 720、30 fps，共 900 帧。评测包与常规包分开构建。构建和运行评测期间，避免在同一工作区同时构建其他 Android 包。

```powershell
$assets = 'eval/out/android-ocr/assets'
New-Item -ItemType Directory -Force -Path $assets | Out-Null
Copy-Item -LiteralPath eval/out/ocr/input/det.onnx,eval/out/ocr/input/tiny.onnx,eval/out/ocr/input/tiny.yml,eval/out/ocr/ff-workers/R.mp4,eval/out/ocr/validation/truth.tsv -Destination $assets
$env:BILISCRIPT_OCR_EVAL = '1'
try {
    pnpm --dir apps/android build:instrument
    if ($LASTEXITCODE -ne 0) { throw 'OCR 评测包构建失败' }
    pnpm --dir apps/android test:instrument -- --install --classes 'OcrTaskTest' --idle-timeout 320 2>&1 | Tee-Object -FilePath eval/out/android-ocr/validation.log
} finally {
    Remove-Item Env:BILISCRIPT_OCR_EVAL
}
```

测试通过 OkHttp 拦截外部请求，主下载源返回损坏的文件，备用源返回真实权重。视频端按 Range 返回样片。测试从 `ReaderHost` 启动，走模型校验、MediaExtractor、MediaCodec、ONNX Runtime、QuickJS 合句和 SQLite 缓存，检查首次处理进度出现时尚未读完整片、字幕时间顺序、按轨重读和重新打开视频。日志中的 `ocrEval` 记录已读取的视频字节数和输出字幕。

R 沿用 P 的 18 行人工标注。去掉汉字、英文字母和数字以外的字符后，按整行文本是否出现在识别结果中计数，要求至少匹配 17 行。该指标不衡量漏字位置、额外行数或时间偏差。另一项测试收到首批识别进度后立即取消，检查重新打开时没有残留字幕或任务。单条样片的结果仅用于回归。

在 API 37 的 `test_phone_37` 模拟器上，R 样片输出 18 条，规范化后匹配 17 条。「李白」识别为「李自」。报告首批 2 秒进度时共读取 532,550 字节，全片 4,464,710 字节。该结果使用本地固定 HTTP 响应，无法据此推算公网首句等待时间或真机功耗。

## 浏览器取帧和扩展验收

在仓库根目录安装依赖并构建 Chromium 扩展。取帧对照需要 `validation/R.mp4`、`T.mp4` 和 `boundaries.json`。这两条 720p 样片是同一段课堂视频的人工位移变体。每段取 240 个目标时刻，每 125 毫秒一次。Edge 交替运行隐藏播放器逐点跳转和 Mediabunny + WebCodecs，均读取缩小画面的像素，记录视频帧时间戳、图像摘要及浏览器收到的响应正文大小。时间偏差超过 34 毫秒计漏采，按标注精度保留四位小数后判断短句覆盖。取帧耗时不含 OCR。

```powershell
pnpm build
node eval/ocr/frames.mjs
node eval/ocr/windows.mjs
node eval/ocr/windows.mjs --packed
pnpm harness:scenario ocr-subtitles
pnpm harness:scenario ocr-subtitles -- --review
pnpm harness:scenario ocr-subtitles -- --srt --empty
pnpm harness:scenario ocr-subtitles -- --empty
pnpm harness:scenario ocr-subtitles -- --empty --missing
pnpm harness:scenario ocr-subtitles -- --download
pnpm harness:scenario ocr-subtitles -- --profile
```

`windows.mjs` 通过仓库的无头 Edge 管道运行扩展源码中的 OCR 引擎。使用构建目录里的 WASM、`input/` 下的 `det.onnx` 和 `tiny.onnx`、`baseline/tiny.json` 字典、`validation/` 下的 T、R、S 三段 MP4 和 P 的文字与时间标注。三段按顺序接成 90 秒时间轴。T 在第 15 秒换位，R 延续新位置，S 遮住对白并保留课件。前两段复用同一组 18 句标注，按顺序核对规范化文本和起点（允许偏差 250 毫秒）。第三段应停下来框选，脚本选择跳过。另核对最终字幕与预览完全一致。取帧记录、预览核验结果和字幕保存在 `windows/<运行时间>/report.json`。

`elapsedMs` 统计整次扫描，含取帧、首次创建模型会话和推理，不含读入视频包与模型文件。`--packed` 还计入格式转换，耗时只在相同模式下比较。`inferenceCounts` 按模型和输入高度统计实际推理次数。检测高度 352 包含全图定位和全图复查。对照时同时核对文字、起止时间、存疑标记、框选位置和预览。

首个窗口自动定位使用 12 个全图探测点。上一窗口有结果且当前窗口至少 3 秒时，先用其中 6 点局部复核原来的自动区域或手动选区。只用置信度至少 0.9 的文字判断能否沿用，要求至少三种文字、首尾各两点内都有命中且位置匹配。复核失配或沿用后未生成字幕时，重新做完整的 12 点全图探测。仍有歧义时，错开原间隔的 40% 补采 12 点，只有重新定位支持上一窗口的区域时才沿用。

两个候选区的字高接近、各有至少三种文字且先后出现时，在最后一次旧位置命中与首次新位置命中之间同时扫描两处。复核后时间重叠、缺少一段或位置仍存疑时保留框选。未命中或跳过的窗口不传递区域。单句重扫独立框选。`windows.mjs` 在 `calls[].full` 记录每批取帧的全图检测次数，检查 R 的稳定区域和 S 的遮挡区域均从局部复核开始，S 随后回到全图探测。

自动定位后，画面变化但局部未读到中文时，检测器在字幕范围内仍有响应才补做全图复查。响应判定在过滤过小、过短和低分的候选框之前进行。低置信度结果及手动选区内的变化漏读仍会复查。每个识别器在本次扫描内保留最近的高置信度文字行。框位置和尺寸相同，且逐通道与局部平均像素差均较小时才复用。复用时仍按当前帧的时间参与合句。

`--srt` 在不预置模型的情况下用文件选择框导入两句本地字幕，验证跳转、改字、相邻句和刷新恢复。配合 `--empty` 可验证无站点字幕页的导入入口。

扩展场景在独立的无头 Edge 中使用公开投稿 `BV1mAam6tEL8`。默认从字幕菜单手动识别。`--empty` 仅替换站点字幕列表响应，验证关闭自动语音转写后仍可按需识别。两者使用 `input/det.onnx`、`tiny.onnx`、`tiny.yml` 预置本机模型，校验、读流、解码、推理、取消、重试和缓存由扩展执行。遇到位置存疑时，脚本根据该视频的对白位置换帧框选。计时和视频字节数从重试开始，包含演示框选，不含首次取消前的开销。`--missing` 不预置模型，检查缺模型提示和本机存储，不点击授权或下载。

`--download` 单独使用，在带界面的临时 Edge 配置中保留默认关闭状态，不预置模型和域名权限。脚本从字幕菜单开启识别并发起下载。在该窗口核对并确认魔搭域名的原生权限提示。脚本检查同步设置的本机值、下载来源和本机落盘文件，使用 Web Crypto 重新计算 SHA-256 并逐个对照安装清单，再跑识别和重载。此模式通过 CDP 模拟页面获得焦点，避免窗口被遮挡后暂停分批渲染。下载时间以首次观察到下载中和已就绪之间的差值估算，排除等待授权的时间。临时配置在结束后清理。

扩展场景检查 Chromium 的单个 OCR Worker 是否在识别时运行、取消和完成后释放。`--profile` 只采集离屏页的 CPU 采样分布，汇总在 `evidence.json` 的 `cpu` 字段，不含 Worker 内的模型推理。`windows.mjs` 在普通网页中串行执行推理，用于核对识别结果和模型调用次数。比较扩展耗时应使用未开启采样的默认场景。每轮先核对站点、视频和框选区间，再逐项对照 `lines` 中的文字与起点。状态轮询间隔约 300 毫秒，框选等待时间从对应区间起点的进度提示到首次出现框选界面。进度卡片截图保存在同目录的 `progress.png`。

`--review` 使用课堂视频第 278.31 秒处的存疑句。重载后点「存疑」，检查直接打开编辑框且未启动识别，再点「框选识别」重新框选该处没有对白的画面，检查空选区允许重选、确认无对白后仅移除这一句。视频版本或返回清晰度改变可能导致此处的识别结果不同。

取帧和扩展结果分别写入 `frames/<运行时间>/report.json` 和 `extension/<运行时间>/evidence.json`。以下命令回算最近一次完整对照和整片识别。扩展评测使用 B、E、G、P、U 的人工标注，覆盖第 0–30 秒和 32–152 秒。规范化文字一致、起点偏差不超过 250 毫秒才配对，每行只用一次。该指标仅评估已标注部分，不等同于离线回放的时间交并比。

```powershell
$frames = Get-ChildItem eval/out/ocr/frames/*/report.json | Sort-Object FullName -Descending | Select-Object -First 1
$scan = Get-ChildItem eval/out/ocr/extension/*/evidence.json | Sort-Object FullName -Descending | Where-Object { (Get-Content -Raw -LiteralPath $_.FullName | ConvertFrom-Json).lines } | Select-Object -First 1
python -B -X utf8 eval/ocr/score_extension.py $frames.FullName $scan.FullName
```

### Firefox 整片识别

在仓库根目录执行以下命令。常规 Firefox 冒烟检查模型初始状态和字幕菜单，只有指定 `--ocr` 才下载模型、读取公开投稿。

```powershell
pnpm build:firefox
pnpm smoke:firefox -- --core-only --ocr
```

临时 Firefox 配置将事件页空闲阈值设为 8 秒，预授权魔搭下载域名，保留默认关闭的画面识别开关。脚本在 `BV1mAam6tEL8` 的字幕菜单中开启识别，下载并校验模型，扫描开始后取消、重试。检查预览、短句时间、暂停状态、重载后全部文字与起点、开关和模型状态，以及任务前后的会话规则 ID。此测试不覆盖原生权限弹窗。视频内容或返回的清晰度变化导致需要人工框选时，应核对失败时的进度和选区。

结果保存到 `firefox/<运行时间>/evidence.json`。可用上面的 `score_extension.py` 对照相同标注。计时从重试开始，Firefox 未统计视频流量，`mediaBytes` 为 `null`。在 Edge 中运行 `windows.mjs --packed` 会把同一套 T、R、S 样片轮流转为 BGRX、RGBA、BGRA、RGBX 帧，沿用原有定位、文字、时间轴和预览检查。默认运行保留解码器原始格式。

## 回放

在仓库根目录用 Python 3.10 或以上版本执行。回放只用标准库，结果以 JSON 输出到终端。缺少 `baseline/` 时，将本地留存的 `OCR-lab.zip` 解压到该目录，保留其中的 JSON 和 TSV 文件名。原始脚本快照依赖采集机器的目录，回放无需执行快照。

```powershell
python -B -X utf8 eval/ocr/replay.py
```

传入一次完整的浏览器对照记录目录可比较原版 tiny、压缩权重组合和加宽识别框。目录中应同时包含这三组记录。以下命令在 PowerShell 中选择时间最近的一次。

```powershell
$run = Get-ChildItem -Directory eval/out/ocr/runs | Sort-Object Name -Descending | Select-Object -First 1
python -B -X utf8 eval/ocr/replay.py $run.FullName
```

- `baseline/truth.tsv` 是人工标注，`boundaries.json` 根据原视频帧估计换句时间。A 为顶部口播，B、E、G 为课堂片段，C、F、H 为双语演讲，D 为带水印的游戏负样本。两条 360p 记录复用 A、B 的标注。每个片段的同名 JSON 保存采样数和媒体来源。
- 每条逐帧记录包含微秒时间戳、检测框和逐框识别结果。检测框来自 640 × 352 画面，采集脚本只保留靠近水平中心且位于上方或下方的候选。回放无法找回已被过滤的框。
- 每段等分 12 份，默认取各份中点。按垂直位置比较不同中文文本数、出现次数和跨度，确定一条候选字幕带。优先从高度和中心接近中位数的帧选字。分散抽样判定使用采集完成的记录，计时包含全量推理。
- `intervals` 回放 4、2、1 帧/秒。各列表按起点从第 0 帧依次偏移，每步 250 毫秒。各组共用定位结果。`probe` 单独改变 12 个定位点在各分段内的位置。`negative` 使用同样的四组定位点检查负样本。
- 按原时间轴合并窗口交界处的相同字幕。预测与参考的时间交并比至少为 0.3，每条参考只接受最佳匹配。规范化时忽略空白、标点和大小写。漏句、多余句、全文字符编辑距离和已匹配句的边界平均绝对偏差分开统计。窗口边缘可能截断对白。

## 重新采集

本机留存的 `input/` 含视频包和权重，`baseline/` 含字典及解码元数据。`source/measure.py` 和 `source/bench.mjs` 为独立实验的采集快照。采集使用项目已有的 ONNX Runtime Web、本地 Edge 和带 Playwright 的实验环境。回环服务仅提供列出的资源，每轮输出到新的 `runs/` 子目录。

`pack_weights.py` 仅用于重新生成 `input/det8.onnx` 和 `input/small8.onnx`，需要已有的 NumPy 和 ONNX。源文件为 PP-OCRv6 tiny 检测器和 small 识别器的 ONNX 导出文件，分别命名为 `det.onnx` 和 `small.onnx`。卷积和矩阵乘的权重按输出通道做对称 int8 压缩，图内还原成 float32 后计算。只比较文件体积，不能据此推断运行内存或整数推理速度。

## tiny 自动定位与采样

`experiment.py` 在独立 Edge 页面加载原版 PP-OCRv6 tiny 检测器、识别器和字典。它复用本地实验环境的 `eval/out/ocr/source/measure.py` 提供的回环文件服务。原始记录写入新的 `eval/out/ocr/sampling/<时间戳>/`。采集需要实验环境中的 Python Playwright、Edge、项目已有的 ONNX Runtime Web 和本地样片。评分只用 Python 标准库。

```powershell
python -B -X utf8 eval/ocr/experiment.py --rounds 3
python -B -X utf8 eval/ocr/experiment.py --keys P Q R S T --rounds 3
python -B -X utf8 eval/ocr/experiment.py --keys U V --rounds 3
$run = Get-ChildItem -Directory eval/out/ocr/sampling | Sort-Object Name -Descending | Select-Object -First 1
python -B -X utf8 eval/ocr/score_sampling.py $run.FullName
```

默认每轮轮换四组的执行顺序。所有组使用同一套合句与评分规则。

| 模式 | 定位与采样 |
|---|---|
| `full` | 每 250 毫秒对完整画面检测文字，沿用上下居中的候选限制，事后从 12 个时刻推断字幕位置。 |
| `fixed` | 先用 12 个全图探测点选区，再每 250 毫秒在选区内检测文字。 |
| `adaptive` | 在选区中心每 125 毫秒检查亮度边缘，只有变化、确认、定期复查或尾帧触发识别。 |
| `checked` | 在动态采样上保留较短的行。低置信度或画面变化后未读到中文时，补做一次全图检测，仍只认选区内的行。不同时间段各有明显且相距较远的候选区域时，返回不确定。 |

### 定位

每个 30 或 32 秒的窗口单独定位。分散抽样不预设上、下位置。先剔除在相同位置重复至少半数采样点的中文，再按字高、横向中心和行高相近的候选聚类。同一时刻的多行合在一起计算文本种数，避免把多行课件当作多次换句。命中需要至少三种文字、三个采样点，首末跨度至少为窗口的四分之一。两处候选得分接近时保留不确定状态。

检测图宽 640、高 352。局部检测保留全宽，上下各取约 2.5 个典型框高，边界对齐 32 像素。变化检测只看字幕中心附近，减轻其他画面运动的干扰。偏心框混入连续拉丁字母时，使用对称窄框复核。仅在汉字一致、窄框结果更短且置信度达到 0.9 时采用窄框结果。

### 采样与合句

按视频时间戳取帧。亮度平面沿水平、垂直方向计算强边缘。当前掩码和上次识别帧的异或像素数，除以两帧边缘总数与掩码面积 4% 中的较大值。变化达到 0.18 时立即识别，稳定约 250 毫秒后再确认。约一秒无变化时复查。跳过的帧只延长可见区间，不增加投票。

合句优先使用位置、字高稳定的识别结果。相邻长句在框形异常时容许极少数字符差异。相同汉字后缀混入其他字符时，用置信度更高的短候选复核。可能合并只差一两个字的真实对白，需检查逐帧记录。评分输出中的 `originalVote` 保留主样本使用原合句规则的对照。

### 对照数据

主样本沿用 A–H 和 360p 版本。额外输入位于本地 `validation/`，P、Q 为课堂和演讲的第 92–122 秒，U、V 为第 122–152 秒。R 将 P 向左上平移，S 遮住 P 的对白区，T 从中途开始平移。三个变体单独评估，不计入自然视频样本数。R、T 复用 P 的原文与时间轴。

计时从本地视频包读取完成后开始，覆盖实际解码、定位、边缘检查、检测和识别。定位组先解码抽样再解码扫描，额外开销已计入。Python 合句另计。模型初始化、网络、解封装、人工标注和评分不计入浏览器耗时。采样只改变 OCR 调用频率，不能用该耗时推断节省的视频流量。
