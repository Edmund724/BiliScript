# BiliScript 视频桥接

DeepSeek Harness（DSH）原生插件，直接连接本机 [BiliScript](https://github.com/Edmund724/BiliScript) 浏览器扩展，在对话中读取 B 站与 YouTube 视频元信息、章节、字幕、热门评论和关键帧，无需额外安装外部 CLI 或 MCP 桥接服务。

## 核心能力

- **11 个原生工具（9 个只读 + 1 个按需语音转写 + 1 个受控视频打开）**：
  - `biliscript_status`：检查本机桥接服务与浏览器扩展的连接状态。
  - `biliscript_tabs`：列出已连接浏览器中打开的 B 站与 YouTube 视频标签页。
  - `biliscript_parts` 读取分 P、合集或系列目录。`biliscript_search_parts` 按 `keyword` 搜字幕，返回命中原句、跳播链接与覆盖情况，不触发转写。
  - `biliscript_collections`：通过已登录 B 站的浏览器扩展只读检索稍后再看、自建收藏夹、订阅收藏夹与 UP 主 UGC 合集（支持目录列举、标题一步直达、完整 `favlist`/稍后再看链接直解含他人公开夹、`source: "all"` 跨源并发搜索、排序、上限 50 分页与失效视频过滤；零本机凭据落盘）。
  - `biliscript_fetch`：单次获取视频元信息（含 B 站真实投稿标签）、分 P、章节、字幕（超过 24 KiB 自动返回目录与开头预览）、重排热评（提取 UP 主置顶与高信号评论并包裹于 `<untrusted_community_context>`）以及顶层证据溯源（`provenance`）。
  - `biliscript_subtitles`：读取完整字幕或指定 `[from, to]` 时间区间（单次上限 48 KiB，支持 `nextFrom` 分段续读）并返回 `provenance`。
  - `biliscript_transcribe`：按需调用扩展内配置的语音识别（ASR）模型对视频音轨转写（无需提前开启自动转写开关，支持 B 站后台直拉与已打开标签页的 YouTube，默认复用有效 ASR 缓存，传 `force: true` 可强制重转写），返回字幕与 `provenance.subtitleSource: "offscreen_asr"`。
  - `biliscript_comments`：拉取 UP 主置顶、高信号重排热评与高赞楼中楼，附带三态 `commentsStatus`、`<untrusted_community_context>` 不可信边界隔离与 `provenance`。
  - `biliscript_frame`：截取当前播放画面或指定时间戳关键帧（支持 `times` / `time`、`spanSeconds` 1–8 秒邻域展开与 `detail: "low" | "high"` 清晰度档位），直接返回 DSH 原生图片附件与画面溯源 `provenance`（含源/输出分辨率及低清 `< 720p` 告警）。
  - `biliscript_open`：按双站严格白名单打开或复用 B 站（普通视频 BV/av、番剧 `bangumi:ep|ss<id>`、课堂 `cheese:ep|ss<id>`、`/medialist/play/*` 播单入口）或 YouTube 播放页（拒绝裸 `ep`/`ss` 须带前缀消歧；支持可选 `page`、`time` 与 `active` 默认前台置顶窗口 / `false` 后台静默开页；跨实例命中同视频同分 P 标签页时优先页内无刷新跳播）。
- **`/biliscript` 斜杠技能**：以 `runtime` 优先级注册（支持用户主动输入或模型自动触发），自动覆盖旧版 `~/.agents/skills/biliscript` CLI 技能，避免重复条目。
- **自适应本机回环桥接**：启用时在进程内监听 `127.0.0.1:18492`（兼容外部 CLI / MCP 客户端）；若端口已被外部 BiliScript Daemon 占用，则自动切换为客户端模式复用连接。

## 快速上手

1. 在同一宿主机安装 BiliScript 浏览器扩展（Chrome / Edge 120+ 或 Firefox 153+）。
2. 在 DSH **插件 → 添加插件** 中填入 GitHub 安装地址 `github:Edmund724/BiliScript#path:/packages/dsh-plugin` 并启用（若不支持 `#path:` 子目录语法，可下载仓库内 `packages/dsh-plugin` 目录按本地插件安装）。
3. 在 DSH 中输入 `/biliscript` 或调用 `biliscript_status` 获取 4 位一次性配对码（2 分钟内有效，输错 3 次作废）。
4. 在浏览器扩展中打开 **设置 → 本地 Agent 连接**，点击 **去连接** 并输入该 4 位配对码完成配对，此后自动连接免重复操作。

## 无字幕语音转写（ASR）配置

- **配置位置**：ASR API Key 需填写在 **浏览器扩展的「设置 → 语音识别」**（不是 DSH 凭据，也不是扩展的「AI 模型平台」）。
- **生效步骤**：添加并勾选激活语音识别平台（推荐阿里云百炼、Groq［需国外网络］或腾讯云 ASR 等免费额度平台），填入凭据后点击 **「测试」**（完成浏览器域名权限授权）并 **「保存」**。
- **调用与自检**：扩展未开启自动转写时，也可在 DSH 中直接调用 `biliscript_transcribe` 按需转写；若仍无法转写，运行 `biliscript_status` 查看返回的脱敏 `asr` 诊断字段即可确认是否缺 Key、未激活平台或未授予域名权限。

## 可选配置

可在 `cordis.patch.yml` 中按需覆写插件配置：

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

- 扩展与桥接之间的全部通信仅在本机回环地址 `127.0.0.1` 上进行；送入模型分析的视频内容遵循当前 DSH 模型路由与隐私设置。
- 本机持久化桥接凭据明文不会返回到任何模型工具输出中；首次配对采用 ECDH P-256 + 4 位一次性配对码防离线爆破握手。
- B 站支持普通视频（BV/av）、番剧（`bangumi:ep|ss<id>` 或完整链接）、课堂（`cheese:ep|ss<id>` 或完整链接）及携带单集 `bvid`/`oid` 的 `/medialist/play/*` 后台读取与语音转写（无匹配标签页时自动优选已登录 B 站的扩展实例）；裸 `ep`/`ss` 须带前缀或完整链接消歧，纯 `/medialist/play/watchlater` 仅用于 `biliscript_open`（检索片单请用 `biliscript_collections`）；YouTube 视频需在浏览器标签页中打开后读取。
- 禁用插件后会自动移除全部 `biliscript_*` 工具与 `/biliscript` 技能，并释放本机监听端口。
