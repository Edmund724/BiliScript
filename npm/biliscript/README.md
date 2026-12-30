# biliscript

零第三方运行时依赖的 BiliScript Agent Bridge 双轨入口（CLI + MCP Server）。

## 运行要求

- Node.js `>= 22.20.0`
- 公开视频元信息/公开字幕与公开网页支持离线直出；登录后内容、当前标签页、评论、片单、截帧与语音转写需连接 BiliScript 浏览器扩展。

## 双轨用法

- **CLI 模式**：`npx -y biliscript <command>`（例如 `status`、`doctor`、`fetch --video <BV>`、`subtitles --video <BV> --index`、`setup`）
- **MCP Server 模式**：`npx -y biliscript mcp`（通过 stdio 暴露全部 `biliscript_*` 工具）
- **诊断自检**：`npx -y biliscript doctor`（支持 `--json` 与 `--port <n>`）
- **生成工具接入配置**：`npx -y biliscript setup`（支持 `--tool <id>`、`--port <n>`、`--json`）

自定义桥接端口时设置环境变量 `BILISCRIPT_BRIDGE_PORT=<port>`（或 CLI 传 `--port <port>`）。

## 支持的 7 款 AI 编程工具

| 工具 | 推荐方式 | 备选方式 |
| --- | --- | --- |
| dsh | 原生插件 `github:Edmund724/BiliScript#path:/packages/dsh-plugin` | — |
| pi | CLI + Skill（`npx -y biliscript`） | — |
| antigravity | `npx` MCP（`npx -y biliscript mcp`） | — |
| Codex | CLI + Skill | `npx` MCP |
| opencode | CLI + Skill | `npx` MCP |
| kimi code | CLI + Skill | `npx` MCP |
| minimax code | CLI + Skill | `npx` MCP |

详细安装、配对、离线兜底与排障说明见项目文档 `docs/agent-bridge.md`。
