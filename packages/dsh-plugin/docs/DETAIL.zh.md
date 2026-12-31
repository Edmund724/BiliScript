# BiliScript 视频桥接

DeepSeek Harness（DSH）原生插件，直连本机 [BiliScript](https://github.com/Edmund724/BiliScript) 浏览器扩展，读取 B 站与 YouTube 视频元信息、字幕、热评和关键帧，免装 CLI 或 MCP 服务。

## 核心能力

- **11 个原生工具**（9 只读 + 1 按需转写 + 1 受控打开）：
  - `biliscript_status`：检查桥接服务、扩展连接与脱敏 `asr` 诊断状态。
  - `biliscript_tabs`：列出已连接浏览器的 B 站与 YouTube 视频标签页。
  - `biliscript_parts`：读取分 P、合集或系列目录。
  - `biliscript_search_parts`：按 `keyword` 搜字幕，返回命中原句、跳播链接与覆盖情况（不触发转写）。
  - `biliscript_collections`：只读检索已登录 B 站的稍后再看、自建/订阅收藏夹与 UP 主合集（支持 `favlist`/稍后再看链接、`source: "all"`、排序、分页上限 50 与失效过滤；零本机凭据落盘）。
  - `biliscript_fetch`：一次拉取元信息、标签、分 P、章节、字幕（超 24 KiB 返回目录与预览）、热评（`<untrusted_community_context>` 隔离）及 `provenance`。
  - `biliscript_subtitles`：读取完整或 `[from, to]` 区间字幕（上限 48 KiB，支持 `nextFrom` 续读）与 `provenance`。
  - `biliscript_transcribe`：按需调用扩展配置的 ASR 模型（忽略自动转写开关，支持 B 站后台直拉与已打开的 YouTube 页；默认复用缓存，`force: true` 重转写），返回 `provenance.subtitleSource: "offscreen_asr"`。
  - `biliscript_comments`：拉取 UP 主置顶与高信号热评及楼中楼，含三态 `commentsStatus`、不可信边界隔离与 `provenance`。
  - `biliscript_frame`：按 `times`/`time`、`spanSeconds`（1–8s）与 `detail`（`"low"`/`"high"`）截帧，返回原生图片与分辨率/`< 720p` 告警 `provenance`。
  - `biliscript_open`：按白名单打开或复用 B 站（BV/av、`bangumi:ep|ss<id>`、`cheese:ep|ss<id>`、`/medialist/play/*`）或 YouTube 页面（拒裸 `ep`/`ss`；支持 `page`、`time`、`active`；同视频同分 P 优先页内跳播）。
- **`/biliscript` 斜杠技能**：以 `runtime` 优先级注册（用户与模型均可触发），覆盖旧版 `~/.agents/skills/biliscript`。
- **自适应回环桥接**：默认监听 `127.0.0.1:18492`；端口被外部 Daemon 占用时自动切为客户端模式复用。

## 快速上手

1. 在同一宿主机安装 BiliScript 扩展（Chrome / Edge 120+ 或桌面端 Firefox 153+）。
2. 在 DSH **插件 → 添加插件** 填入 `github:Edmund724/BiliScript#path:/packages/dsh-plugin` 并启用（不支持 `#path:` 时可下载该目录本地安装）。
3. 在 DSH 输入 `/biliscript` 或调用 `biliscript_status`，获取 4 位一次性配对码（2 分钟有效，错 3 次作废）。
4. 在扩展打开 **设置 → 外部连接**，点击 **去连接** 并输入配对码；后续自动重连。

## 无字幕语音转写（ASR）

- 在扩展 **设置 → 字幕识别**（非 DSH 凭据，非「AI 模型平台」）添加并启用 ASR 平台，填入凭据后点击 **测试**（授予域名权限）并 **保存**。
- `biliscript_fetch` 和 `biliscript_subtitles` 只读已有字幕或转写缓存。用户同意消耗配额后可调用 `biliscript_transcribe`。失败请查 `biliscript_status` 的脱敏 `asr` 字段。

## 可选配置

在 `cordis.patch.yml` 覆写：

```yaml
- id: biliscript
  name: '@edmund724/dsh-biliscript'
  config:
    port: 18492
    graceMs: 35000
    maxFrames: 6
    frameTimeoutMs: 95000
    agentTokenPath: ""
```

## 隐私与限制

- 扩展与桥接通信仅限 `127.0.0.1`；送入模型的视频内容遵循当前 DSH 模型路由与隐私设置。
- 首次配对使用 ECDH P-256 与 4 位一次性配对码，后续经双向 HMAC-SHA256 自动鉴权；明文令牌绝不返回模型。
- B 站普通视频、番剧、课堂及带单集 `bvid`/`oid` 的 `/medialist/play/*` 支持后台读取与转写（纯 `/medialist/play/watchlater` 仅用于 `biliscript_open`）；YouTube 须保持标签页打开。
- 禁用插件后自动移除全部 `biliscript_*` 工具与 `/biliscript` 技能，并释放端口。
