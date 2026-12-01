# BiliScript 视频桥接

DeepSeek Harness（DSH）原生插件，直接连接本机 [BiliScript](https://github.com/Edmund724/BiliScript) 浏览器扩展，在对话中读取 B 站与 YouTube 视频元信息、章节、字幕、热门评论和关键帧，无需额外安装外部 CLI 或 MCP 桥接服务。

## 核心能力

- **7 个原生工具（6 个只读 + 1 个按需语音转写）**：
  - `biliscript_status`：检查本机桥接服务与浏览器扩展的连接状态。
  - `biliscript_tabs`：列出已连接浏览器中打开的 B 站与 YouTube 视频标签页。
  - `biliscript_fetch`：单次获取视频元信息（含 B 站真实投稿标签）、分 P、章节、字幕（超过 24 KiB 自动返回目录与开头预览）、重排热评（提取 UP 主置顶与高信号评论并包裹于 `<untrusted_community_context>`）以及顶层证据溯源（`provenance`）。
  - `biliscript_subtitles`：读取完整字幕或指定 `[from, to]` 时间区间（单次上限 48 KiB，支持 `nextFrom` 分段续读）并返回 `provenance`。
  - `biliscript_transcribe`：按需调用扩展内配置的语音识别（ASR）模型对视频音轨转写（无需提前开启自动转写开关，支持 B 站后台直拉与已打开标签页的 YouTube，默认复用有效 ASR 缓存，传 `force: true` 可强制重转写），返回字幕与 `provenance.subtitleSource: "offscreen_asr"`。
  - `biliscript_comments`：拉取 UP 主置顶、高信号重排热评与高赞楼中楼，附带三态 `commentsStatus`、`<untrusted_community_context>` 不可信边界隔离与 `provenance`。
  - `biliscript_frame`：截取当前播放画面或指定时间戳关键帧（支持 `times` / `time`、`spanSeconds` 1–8 秒邻域展开与 `detail: "low" | "high"` 清晰度档位），直接返回 DSH 原生图片附件与画面溯源 `provenance`（含源/输出分辨率及低清 `< 720p` 告警）。
- **`/biliscript` 斜杠技能**：以 `runtime` 优先级注册（支持用户主动输入或模型自动触发），自动覆盖旧版 `~/.agents/skills/biliscript` CLI 技能，避免重复条目。
- **自适应本机回环桥接**：启用时在进程内监听 `127.0.0.1:18492`（兼容外部 CLI / MCP 客户端）；若端口已被外部 BiliScript Daemon 占用，则自动切换为客户端模式复用连接。

## 快速上手

1. 在同一宿主机安装 BiliScript 浏览器扩展（Chrome / Edge 120+ 或 Firefox 153+）。
2. 在 DSH **插件 → 添加插件** 中填入 GitHub 安装地址 `github:Edmund724/BiliScript#path:/packages/dsh-plugin` 并启用（若不支持 `#path:` 子目录语法，可下载仓库内 `packages/dsh-plugin` 目录按本地插件安装）。
3. 在浏览器扩展中打开 **设置 → 本地 Agent**，开启连接并任选其一完成 64 位十六进制握手令牌配对：
   - 将本机自动生成的 `~/.biliscript/agent-token` 内容填入扩展的 **握手令牌** 输入框；或
   - 将扩展中的令牌存入 DSH 凭据 `BILISCRIPT_AGENT_TOKEN`（或凭据项 `biliscript:agent-token`）。
4. 在扩展中点击 **连接**，随后在 DSH 中输入 `/biliscript` 或直接发送 B 站 / YouTube 视频链接、BV 号即可使用。

## 无字幕语音转写（ASR）配置

- **配置位置**：ASR API Key 需填写在 **浏览器扩展的「设置 → 语音识别」**（不是 DSH 凭据，也不是扩展的「AI 模型平台」）。
- **生效步骤**：添加并勾选激活语音识别平台（推荐硅基流动免费模型），填入 API Key 后点击 **「测试」**（完成浏览器域名权限授权）并 **「保存」**。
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
- 握手令牌明文不会返回到任何模型工具输出中。
- B 站支持后台读取及语音转写（需在扩展中启用）；YouTube 视频需在浏览器标签页中打开后读取。
- 禁用插件后会自动移除全部 `biliscript_*` 工具与 `/biliscript` 技能，并释放本机监听端口。
