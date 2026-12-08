# 本地 Agent 桥接指南

BiliScript 通过本机 WebSocket 桥接对外提供视频字幕、热门评论与多时间点关键帧读取能力，支持 **DSH 原生插件**（面向 DeepSeek Harness）、**Skill + CLI**（面向其他编程 Agent）与 **MCP Server**（面向桌面对话客户端）三种接入方式。扩展与本地 Bridge 之间的数据仅经本机 `127.0.0.1` 传输，首次通过 4 位一次性配对码（ECDH P-256 密钥交换）完成配对，后续自动使用双向 HMAC-SHA256 凭据鉴权，不经过任何第三方服务器；后续分析产生的数据传输遵循所用客户端或 Agent 自身的模型与隐私设置。

## 前置要求

- 已在 Chrome / Edge 120+ 或桌面端 Firefox 153+ 安装 BiliScript 扩展。
- 宿主机已安装 **Node.js 22.20+**（DSH 原生插件直接复用 DSH 内置运行时，无需额外安装 CLI）。
- Bridge 必须与浏览器运行在同一宿主机环境中（非容器、非沙箱、非 WSL）；若编程 Agent 运行在隔离沙箱内，需由用户在本机终端执行安装命令。

## 接入方式选型

| 维度 | 方式 A：DSH 原生插件（`@edmund724/dsh-biliscript`） | 方式 B：编程 Agent（Skill + CLI） | 方式 C：桌面对话客户端（MCP Server） |
| :--- | :--- | :--- | :--- |
| 适用客户端 | DeepSeek Harness（Desktop / Web / CLI） | Kimi Code、Claude Code、Codex 等支持 Skill 与终端工具的编程 Agent | Claude Desktop、Cherry Studio、ChatWise 等支持标准 MCP `stdio` 的桌面对话客户端 |
| 调用方式 | 注册 9 个原生工具（7 只读 + 1 按需 ASR 转写 + 1 受控打开视频）与 `/biliscript` 技能，内置自适应 Bridge（免装 CLI） | 按 Skill 工作流执行 `node <skill-dir>/scripts/biliscript.mjs <cmd>` | 在客户端注册 `node <skill-dir>/scripts/biliscript.mjs mcp`（零第三方依赖） |
| 长字幕处理 | 纯内存智能分段（≤ 24 KiB 直出，超长返回目录与 180 秒预览，区间上限 48 KiB + `nextFrom` 游标） | `subtitle.items` 超过 12 KiB 自动落盘 `.txt`，由 Agent 用本地文件工具分段精读 | 同方式 A（纯内存 24 KiB / 48 KiB 分段 + `nextFrom` 游标） |
| 多时间点截帧 | `biliscript_frame` 默认上限 **6 帧**（可配 1–12 帧），直接返回 DSH 原生图片附件（零临时文件） | `--times` / `--time` 单次上限 **12 帧**，落盘 JPEG 后调用读图工具查看 | `biliscript_frame` 的 `times` / `time` 单次上限 **6 帧**，直接返回原生 JPEG 图片（零临时文件） |

> [!IMPORTANT]
> **同一客户端请勿重复启用多种接入方式**：在 DeepSeek Harness 中安装 `@edmund724/dsh-biliscript` 后无需再配置 CLI 或 MCP（插件注册的 `runtime` 级 `/biliscript` 技能会自动覆盖用户目录旧版 `~/.agents/skills/biliscript`）。

## 启用与安装

### 1. 开启扩展桥接并完成首次 4 位码配对

打开任意 B 站或 YouTube 视频页的文摘面板，进入「设置 → 本地 Agent 连接」，开启开关并点击「去连接」。

- 桥接默认关闭，仅监听与连接 `ws://127.0.0.1:18492`（可在「连接地址」子页测试连通性、修改端口或恢复默认）。
- **4 位一次性配对码**：首次连接（或重装扩展）时，安装脚本、`biliscript pair` 命令，以及 DSH 插件 / MCP 工具在检测到未配对时都会自动生成一个 4 位数字配对码（2 分钟内有效，连续输错 3 次自动作废）。在扩展点击「去连接」输入该 4 位配对码后，双方通过 ECDH P-256 协商会话密钥并安全同步本机持久化凭据（默认位于 `~/.biliscript/agent-token`，权限 `0600`），此后永久免配对自动重连。
- 若本机尚未安装 Bridge，连接失败弹出的引导窗提供 **「Skill（CLI）」**、**「桌面端（MCP）」** 与 **「DSH 插件」** 三标签页，可按当前系统与端口一键复制安装指令、GitHub 安装地址或 `mcpServers` JSON 配置。

### 2. 方式 A：DeepSeek Harness 原生插件（无需安装 CLI）

在 DeepSeek Harness 中打开 **插件 → 添加插件**，填入 GitHub 安装地址 `github:Edmund724/BiliScript#path:/packages/dsh-plugin`（若客户端不支持 `#path:` 子目录语法，可下载仓库中的 `packages/dsh-plugin` 目录按本地插件安装）。

- **自适应进程模型**：插件激活时优先在 DSH 进程内常驻监听 `127.0.0.1:18492`（完整兼容外部 CLI/MCP 接入，卸载时干净释放端口）；若端口已被外部 Bridge Daemon 占用，则自动切换为短连客户端复用已有连接，多客户端共存零端口冲突。
- **配置项（可选）**：可在 DSH Profile 的 `cordis.patch.yml` 中覆盖以下字段：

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

- 安装启用后直接输入 `/biliscript` 或粘贴 B 站 / YouTube 视频链接即可；首次未配对时工具会自动返回 4 位配对码，在扩展点击「去连接」输入后即可使用。

### 3. 方式 B / C：运行宿主机一键安装脚本（Skill + CLI / MCP）

在宿主机终端执行对应系统的命令（两种接入方式均需执行此步骤以准备 `~/.agents/skills/biliscript/scripts/biliscript.mjs` 与本地 Bridge，无需 `npx` 或 `git clone`）：

- **Windows（PowerShell）**

  ```powershell
  irm https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.ps1 | iex
  ```

- **macOS / Linux（POSIX Shell）**

  ```bash
  curl -fsSL https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.sh | sh
  ```

若在扩展中修改过桥接端口（例如改为 `19000`），安装时附带 `BILISCRIPT_BRIDGE_PORT` 环境变量即可：

```powershell
# Windows (PowerShell)
$env:BILISCRIPT_BRIDGE_PORT='19000'; irm https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.ps1 | iex
```

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.sh | BILISCRIPT_BRIDGE_PORT=19000 sh
```

脚本会将 Skill 与内置 CLI 免交互安装至 `~/.agents/skills/biliscript`，自动启动本地 Bridge、校验扩展连接状态，并在终端打印当前宿主机真实绝对路径对应的 `mcpServers` JSON 配置片段。下载优先走 GitHub 归档，失败后自动切换至 jsDelivr；失效的会话代理仅在当前安装进程内绕开，不会修改系统代理配置。

**版本升级**：直接重新运行上方对应系统的一键安装命令即可，脚本会自动覆盖旧版 Skill / CLI、终止旧 Bridge 进程并拉起新版。

### 4. 完成方式 B / C 客户端接入

#### 方式 B：编程 Agent（Skill + CLI）

运行一键安装脚本后，支持 `~/.agents/skills` 目录的编程 Agent 可直接加载技能。如需安装至 Claude Code 等其他 Agent 的全局技能目录，可执行：

```bash
pnpm dlx skills add Edmund724/BiliScript -g -y
```

安装后按 [skills/biliscript/SKILL.md](../skills/biliscript/SKILL.md) 中的说明调用即可。

#### 方式 C：桌面对话客户端（MCP Server）

完成第 3 步安装后，将终端输出（或扩展引导弹窗「桌面端（MCP）」标签页生成）的 `mcpServers` JSON 粘贴到 Claude Desktop、Cherry Studio、ChatWise 等客户端的 MCP 配置文件中，并将路径中的 `<你的用户名>` 替换为本机实际主目录（或直接复用安装脚本输出的绝对路径）：

- **默认端口（`18492`）示例（macOS，Windows / Linux 替换为对应绝对路径）**

  ```json
  {
    "mcpServers": {
      "biliscript": {
        "command": "node",
        "args": [
          "/Users/<你的用户名>/.agents/skills/biliscript/scripts/biliscript.mjs",
          "mcp"
        ]
      }
    }
  }
  ```

- **自定义端口（如 `19000`）示例**

  ```json
  {
    "mcpServers": {
      "biliscript": {
        "command": "node",
        "args": [
          "C:\\Users\\<你的用户名>\\.agents\\skills\\biliscript\\scripts\\biliscript.mjs",
          "mcp"
        ],
        "env": {
          "BILISCRIPT_BRIDGE_PORT": "19000"
        }
      }
    }
  }
  ```

- **长耗时工具调用超时配置（Codex 等支持超时项的 MCP 客户端）**

  多数 MCP 客户端默认的单次工具调用超时仅为 60 秒，不足以覆盖多时间点截帧（Bridge 默认超时 **95 秒**）或无字幕视频触发扩展 **Offscreen ASR** 语音转写（例如 60 分钟视频约需 68–170 秒）。建议将单次工具调用超时调高至 **≥ 180 秒**（常处理超长无字幕视频时可设为 `300` 秒）。以 Codex（`~/.codex/config.toml`）为例：

  ```toml
  [mcp_servers.biliscript]
  command = "node"
  args = ["/Users/<你的用户名>/.agents/skills/biliscript/scripts/biliscript.mjs", "mcp"]
  startup_timeout_sec = 30
  tool_timeout_sec = 180
  ```

  > [!NOTE]
  > **区分启动超时与单次工具调用超时**：
  > - `startup_timeout_sec`（启动超时，一般 15–30 秒即可）：仅限制拉起 `biliscript.mjs mcp` 子进程并完成 MCP `initialize` 握手的等待时间；**调大此项不会延长工具执行时限**。
  > - `tool_timeout_sec`（单次工具调用超时，建议 **`≥ 180` 秒**）：限制单次 `tools/call`（如 `biliscript_frame`、`biliscript_fetch`、`biliscript_subtitles`）等待返回的时长。Windows 下使用自定义端口时可追加 `env = { BILISCRIPT_BRIDGE_PORT = "19000" }`；Cherry Studio、ChatWise 等其他客户端若提供单服务超时选项，同样调整「工具调用超时」而非启动超时。

MCP Server 注册 9 个工具：7 个只读工具（`biliscript_status`、`biliscript_tabs`、`biliscript_fetch`、`biliscript_subtitles`、`biliscript_comments`、`biliscript_frame`、`biliscript_collections`）、1 个按需语音转写工具（`biliscript_transcribe`）与 1 个受控视频打开工具（`biliscript_open`）。其中 `biliscript_collections` 声明 `readOnlyHint: true, destructiveHint: false, openWorldHint: true`；`biliscript_open` 声明 `readOnlyHint: false, destructiveHint: false, openWorldHint: false`。保存配置并重启客户端即可开始对话。

## 使用方式与连接特性

安装接通后，直接让 DSH、编程 Agent 或桌面客户端分析当前打开的 B 站或 YouTube 视频，或向其提供 BV 号 / 裸 `av<aid>` / 番剧（`bangumi:ep|ss<id>` 或 `/bangumi/play/*`）/ 课堂（`cheese:ep|ss<id>` 或 `/cheese/play/*`）/ 含单集 `bvid`/`oid` 的 `/medialist/play/*` / 视频链接即可（裸 `ep`/`ss` 因番剧与课堂编号空间独立须带 `bangumi:`/`cheese:` 前缀或完整链接消歧；不含单集参数的纯 `/medialist/play/watchlater` 仅允许 `open` 打开，单视频检索请改用 `collections`；YouTube 需在浏览器标签页中打开目标视频）：

- **单趟全量采集与智能分段字幕**：单趟即可拉取视频元信息、分 P、章节、字幕与最多 20 条热门评论（仅需补拉热评时可单独调用 `comments` / `biliscript_comments`）。CLI 路径下字幕 JSON 超过 12 KiB 自动落盘供本地文件工具精读；DSH 插件与 MCP 路径下全程纯内存返回——未传区间且 ≤ 24 KiB 直出全文，超长视频自动切换导览模式（返回章节或 300 秒时间桶目录及开头 180 秒预览），再按目标区间调用 `biliscript_subtitles(from, to)` 分段读取（单区间上限 48 KiB，超限时在完整字幕行边界截断并返回 `nextFrom` 续读游标）。
- **双站多时间点精确截帧**：B 站（含未打开标签页后台直拉）与**已打开标签页的 YouTube** 均支持指定历史时间点截帧，省略时间参数时截取当前播放帧。CLI（`--times` / `--time`，单次上限 12 帧落盘 JPEG）与 DSH / MCP（`biliscript_frame` 的 `times` / `time`，默认单次上限 6 帧原生图片返回）统一默认每点精确采样 **1 帧**（`spanSeconds = 0`），仅在需要核对切屏前后画面时显式附加可选 `--span` / `spanSeconds`（1–8 秒）邻域展开。
- **无字幕自动与按需转写**：B 站目标视频无原生字幕且扩展开启自动转写时，`fetch` / `subtitles` 自动复用扩展配置的语音识别（ASR）平台转写；如需绕过自动开关按需转写（支持 B 站后台直拉与已打开标签页的 YouTube），可直接调用 `biliscript_transcribe`（CLI 为 `transcribe`，默认优先复用本地有效 ASR 缓存，传入 `force: true` / `--force` 强制重转写）。
- **B 站个人片单只读检索与受控视频打开闭环**：支持通过 `biliscript_collections`（CLI：`collections [--source watchlater|folders|folder|all] [--folder <id|title|url>] [--keyword <text>] [--order mtime|pubtime|view] [--page <n>] [--page-size <1..50>] [--include-invalid]`）委托已登录 B 站的扩展实例只读查询稍后再看、自建/订阅收藏夹与合集（零本机凭据落盘），筛出目标后先后台精读，再按需通过 `biliscript_open`（CLI：`open <video> [--page <n>] [--time <sec|mm:ss>] [--background]`）跨实例复用已开同视频标签页（同分 P 无刷新跳播）或新建标准播放页。
- **按需连接、5 分钟空闲自退与多实例路由**：外部 Bridge Daemon 空闲 5 分钟后自动退出；DSH 插件在激活期间优先进程内常驻监听（端口已被外部 Daemon 占用时自动降级为短连复用），MCP 进程空闲期间同样按需短连复用（多客户端窗口并发零端口冲突）。DSH 插件、CLI、MCP 与扩展均支持 35 秒冷启动宽限等待与断线指数退避重连，支持多个浏览器实例同时在线并按标签页匹配、B 站账号登录态优选（无匹配标签页时自动优先派发给已登录 B 站的扩展实例）、BV/av/番剧/课堂或 YouTube 视频 ID 自动路由。

## 常见问题与排障

### 无字幕视频语音转写（ASR）如何配置？填了 API Key 仍转写失败怎么办？

语音转写由浏览器扩展执行，**ASR API Key 必须配置在浏览器扩展内，而不是写在 DSH 凭据或 AI 对话模型平台里**：

1. **在正确入口配置并测试**：打开任意视频页右侧文摘面板，进入 **「设置 → 语音识别」**（注意区分「AI 模型平台」），添加并选中语音识别平台（如阿里云百炼、Groq［需国外网络］或腾讯云 ASR），填入凭据后点击 **「测试」** 并 **「保存」**——点击测试/保存会同时触发浏览器域名访问权限弹窗，请务必点击「允许」。
2. **用 `status` / `biliscript_status` 自检**：在 DSH、MCP 客户端或 CLI 中执行 `biliscript_status`（CLI 为 `status`），扩展在线时会返回脱敏的 `asr` 诊断字段（不含明文 Key），可直接定位是 `no-provider`（未添加或未选中激活平台）、`missing-key`（已选中平台但未保存 Key）、`permission-denied`（未授予浏览器域名权限）还是 `auto-fallback-disabled`（未开启自动转写，可直接调用 `biliscript_transcribe` 或在扩展内打开开关）。
3. **检查代理与站点前提**：
   - 若本机开启了代理软件且报错提示音轨下载/解码失败，按 [配置与排障指南](guide.md#开启代理软件时语音转写提示音轨下载或解码失败怎么办) 为直连流媒体放行系统 DNS；
   - YouTube 视频转写需保持目标视频在浏览器标签页中处于打开状态。

### MCP 调用截帧或无字幕视频时客户端报超时（Timeout）

Bridge 侧对多时间点截帧（`biliscript_frame`）默认超时为 **95 秒**（`DEFAULT_FRAME_TIMEOUT_MS = 95000`），对 `fetch` / `subtitles` 触发的无字幕 **Offscreen ASR** 转写则不设短超时上限；若客户端在约 60 秒时提前中断并报 `request timed out` / `tool call timed out`，通常是 MCP 客户端自身超时过低所致：

1. **优先调大单次工具调用超时**：在客户端配置中将单次工具调用超时（如 Codex 的 `tool_timeout_sec`）设为 **≥ 180 秒**（处理 1 小时以上无字幕视频时建议设为 `300` 秒），保存后重启客户端。
2. **确认没有误改启动超时**：`startup_timeout_sec` 仅作用于子进程拉起与 MCP 握手，无法解决工具执行过程中的超时；两项需分开配置。
3. **按链路缩短单次耗时**：
   - 多时间点截帧超时时，减少单次 `times` 时间点数量，并避免非必要时附加 `spanSeconds` 邻域展开（DSH 插件用户也可在 `cordis.patch.yml` 调高 `frameTimeoutMs`）。
   - 无字幕转写耗时过长时，检查扩展「设置 → 语音识别」是否已选用合适的免费额度平台（如阿里云百炼、Groq［需国外网络］或腾讯云 ASR）与正常网络环境（详见 [配置与排障指南](guide.md)）。

## 卸载与清理

1. 在扩展「设置 → 本地 Agent 连接」中断开并关闭开关；如使用 DSH 原生插件，在 DSH 插件列表中卸载或禁用 `@edmund724/dsh-biliscript`（自动释放端口，可按需移除 DSH 凭据 `BILISCRIPT_AGENT_TOKEN` 与 `~/.biliscript/agent-token`）；如曾配置 MCP 客户端，从客户端 MCP 配置中移除 `biliscript` 条目。
2. 若安装了 Skill + CLI / MCP 脚本，停止后台进程并清理本机文件（以下以默认安装目录与默认端口 `18492` 为例）：

- **Windows（PowerShell）**

  ```powershell
  $cli = "$HOME\.agents\skills\biliscript\scripts\biliscript.mjs"
  $status = node $cli status | ConvertFrom-Json
  Stop-Process -Id $status.daemonPid -Force
  Remove-Item "$HOME\.agents\skills\biliscript" -Recurse -Force
  Remove-Item "$env:TEMP\biliscript-bridge-18492.token" -Force -ErrorAction SilentlyContinue
  ```

- **macOS / Linux（POSIX Shell）**

  ```bash
  CLI="$HOME/.agents/skills/biliscript/scripts/biliscript.mjs"
  PID=$(node -e 'const s = JSON.parse(require("node:child_process").execFileSync("node", [process.argv[1], "status"], { encoding: "utf8" })); process.stdout.write(String(s.daemonPid || ""));' "$CLI")
  [ -n "$PID" ] && kill "$PID"
  rm -rf "$HOME/.agents/skills/biliscript" "${TMPDIR:-/tmp}/biliscript-bridge-18492.token"
  ```

若自定义过安装目录或桥接端口，请将上述路径与 `.token` 文件名中的端口号替换为实际值。
