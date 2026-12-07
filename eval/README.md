# ASR 模型速度评测工具

对比硅基流动托管的各语音转写模型转写**同一段音频**的速度。评测在 Node 进程内直调扩展真实适配器（`extension/asr/adapters/openai-transcriptions.ts`）与调度引擎（`extension/asr/engine.ts`），不改扩展代码，无需 B 站登录：每模型跑 N 次取均值，输出段均耗时、墙钟耗时、实时率 RTF 与时间戳检测，生成 `report.json` / `report.md` 并在控制台打印摘要。

## 准备与配置

1. **环境**：Node 18+（内置 `fetch` / `FormData` / `Blob`）与仓库锁定的 pnpm 12.x（`pnpm install`）。
2. **标准 PCM WAV 音频**：放到 `eval/audio/`（已进 `.gitignore`）。可用 ffmpeg 从视频提取：`ffmpeg -i video.mp4 -ac 1 -ar 16000 out.wav`（非 16k mono 的标准 PCM WAV 会由脚本内部重采样转 16k mono 再切片，规避硅基流动约 1 小时 / 50MB 单文件上限）。
3. **API Key**：`export SILICONFLOW_API_KEY=sk-...`（仅走环境变量，切勿写入代码或 git）。
4. **配置**：`cp eval/config.example.json eval/config.json`，完整字段注释见 `eval/config.example.json`。注意点：
   - `chunkSeconds`：`eval/run.ts` 代码缺省 `120` 秒，`eval/config.example.json` 速度评测示例设为 `300` 秒；生产 ASR 分片策略独立定义于 `extension/asr/chunker.ts`（`openai-transcriptions` 首片 `15s` / 后续 `60s`，`deepseek-asr` `25s`）。
   - `audioSeconds`：仅评测前 N 秒；省略则评测全量。

## 运行评测

```bash
pnpm run eval:run                 # 打包并默认读取 eval/config.json
node eval/run.mjs my.json         # 已有 eval/run.mjs 时可传自定义配置
```

流程：读配置与 Key → 切片 → 安装计时 fetch → `/models` 过滤离线模型 → 逐模型跑 N 次（含 `verbose_json` → `json` 降级二次请求，全计入耗时）→ 双通道时间戳判定 → 写报告 → 还原全局 fetch。首片遇确定性 4xx（400/401/404）或 0 片成功时跳过该模型并继续后续模型。

## 输出指标与排障

- **段均均值ms（`segmentMeanMean`）**：各成功 run 中 2xx API 请求往返耗时的均值，反映模型单请求处理速度，与并发无关。
- **墙钟均值ms（`wallMean`）**：推入全部片到结算的整次耗时均值，含并发调度与重试，反映真实体感。
- **RTF（`rtfMean`）**：墙钟 ÷ 音频总时长，`< 1` 表示快于实时，可跨不同时长音频比较。
- **时间戳**：双通道判定——① 响应含 `segments` 结构；② 文本命中 `inlineTimestampPatterns`（如 `[mm:ss]`、`{数字}`）。硅基流动多数模型仅返回 `{ text }`，时间戳多内嵌于文本。
- **成功次数 / `sampleText` / `skipped`**：某 run 0 片完成或无 2xx 请求计 FAIL 且不入均值；`sampleText` 截断约 300 字符供核对；`skipReason` 标注跳过原因。
- **不覆盖旧报告**：重跑时自动递增编号（`report-2.json/md`、`sweep-report-2...`）。
- **常见报错**：缺 Key 先 `export SILICONFLOW_API_KEY`；读音频失败检查路径与标准 PCM WAV 格式（非 mp3/m4a）；全模型跳过按 `skipReason` 与 `report.json` 状态码排查余额/权限/端点。

## 并发上限扫描（`eval:sweep`）

独立测试单账号 API 有效并发上限：对单模型按 `sweep.concurrencyLevels`（默认 `1 → 2 → 4 → 8 → 16 → 32`，完整参数见 `eval/config.example.json` 的 `sweep` 块）逐档完整转写并输出 `eval/out/sweep-report.{json,md}`。

```bash
pnpm run eval:sweep
```

- **判读**：低于上限时墙钟近似按并发倍数下降；**拐点后墙钟平台化、段均被服务端排队拉长、可能伴随 429**——首次 429 档与"相对上一档加速 `< 1.2x`"首档（报告自动标注）即有效并发上限估计。
- **成本提醒**：每档都会完整上传一次所用音频（默认前 30 分钟 ≈ 57 MB），档位越多上传流量与费用越大。
