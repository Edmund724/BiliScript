# 画面字幕离线评测

这里的脚本独立于扩展。评测输入、浏览器采集脚本快照和报告保存在 Git 忽略的 `eval/out/ocr/`，仅克隆仓库不包含这些文件。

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
