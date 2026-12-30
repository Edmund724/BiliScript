import { configuredPort } from "./auth.mjs";
import { DEFAULT_PORT } from "./constants.mjs";

export const AI_TOOL_IDS = [
  "dsh",
  "pi",
  "antigravity",
  "codex",
  "opencode",
  "kimi-code",
  "minimax-code"
];

const DSH_PLUGIN_SOURCE = "github:Edmund724/BiliScript#path:/packages/dsh-plugin";
const INSTALL_BASE_URL = "https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts";
const SKILL_INSTALL_CMD = "pnpm dlx skills add Edmund724/BiliScript --skill biliscript -g -y";

function normalizePort(rawPort) {
  const numeric = Number(rawPort);
  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= 65535) {
    return numeric;
  }
  return DEFAULT_PORT;
}

function detectPlatform(rawPlatform) {
  if (rawPlatform === "windows" || rawPlatform === "macos" || rawPlatform === "linux") {
    return rawPlatform;
  }
  if (process.platform === "win32") return "windows";
  if (process.platform === "darwin") return "macos";
  return "linux";
}

function buildInstallScriptCommand(port, platform) {
  if (platform === "windows") {
    const prefix = port === DEFAULT_PORT ? "" : `$env:BILISCRIPT_BRIDGE_PORT='${port}'; `;
    return `${prefix}irm ${INSTALL_BASE_URL}/install-agent.ps1 | iex`;
  }
  const envPrefix = port === DEFAULT_PORT ? "" : `BILISCRIPT_BRIDGE_PORT=${port} `;
  return `curl -fsSL ${INSTALL_BASE_URL}/install-agent.sh | ${envPrefix}sh`;
}

function buildNpxMcpJson(port) {
  const entry = {
    command: "npx",
    args: ["-y", "biliscript", "mcp"],
    ...(port !== DEFAULT_PORT ? { env: { BILISCRIPT_BRIDGE_PORT: String(port) } } : {})
  };
  return JSON.stringify({ mcpServers: { biliscript: entry } }, null, 2);
}

function buildCodexMcpToml(port) {
  const lines = [
    "[mcp_servers.biliscript]",
    'command = "npx"',
    'args = ["-y", "biliscript", "mcp"]',
    "startup_timeout_sec = 30",
    "tool_timeout_sec = 180"
  ];
  if (port !== DEFAULT_PORT) {
    lines.push(`env = { BILISCRIPT_BRIDGE_PORT = "${port}" }`);
  }
  return lines.join("\n");
}

function buildOpenCodeMcpJson(port) {
  const entry = {
    type: "local",
    command: ["npx", "-y", "biliscript", "mcp"],
    enabled: true,
    ...(port !== DEFAULT_PORT ? { environment: { BILISCRIPT_BRIDGE_PORT: String(port) } } : {})
  };
  return JSON.stringify({ mcp: { biliscript: entry } }, null, 2);
}

function buildCliSnippet(port, platform) {
  const portFlag = port === DEFAULT_PORT ? "" : ` --port ${port}`;
  const envPrefix = port === DEFAULT_PORT
    ? ""
    : platform === "windows"
      ? `$env:BILISCRIPT_BRIDGE_PORT='${port}'; `
      : `BILISCRIPT_BRIDGE_PORT=${port} `;
  return [
    `${envPrefix}npx -y biliscript status${portFlag}`,
    SKILL_INSTALL_CMD
  ].join("\n");
}

function buildDoctorCommand(port) {
  return port === DEFAULT_PORT
    ? "npx -y biliscript doctor"
    : `npx -y biliscript doctor --port ${port}`;
}

export function buildToolSetupConfigs({ port = configuredPort(), platform } = {}) {
  const resolvedPort = normalizePort(port);
  const resolvedPlatform = detectPlatform(platform);
  const doctorCommand = buildDoctorCommand(resolvedPort);
  const installScriptCommand = buildInstallScriptCommand(resolvedPort, resolvedPlatform);
  const cliSnippet = buildCliSnippet(resolvedPort, resolvedPlatform);
  const standardMcpJson = buildNpxMcpJson(resolvedPort);
  const codexMcpToml = buildCodexMcpToml(resolvedPort);
  const opencodeMcpJson = buildOpenCodeMcpJson(resolvedPort);
  const dshPortHint = resolvedPort === DEFAULT_PORT ? "" : `\nconfig.port: ${resolvedPort}`;

  const tools = [
    {
      id: "dsh",
      label: "dsh",
      recommendedMode: "dsh",
      modes: ["dsh"],
      summary: "推荐原生插件接入（免 CLI）。",
      snippets: {
        dsh: `${DSH_PLUGIN_SOURCE}${dshPortHint}`
      },
      doctorCommand
    },
    {
      id: "pi",
      label: "pi",
      recommendedMode: "cli",
      modes: ["cli"],
      summary: "默认推荐 CLI + Skill 接入。",
      snippets: {
        cli: cliSnippet
      },
      doctorCommand
    },
    {
      id: "antigravity",
      label: "antigravity",
      recommendedMode: "mcp",
      modes: ["mcp"],
      summary: "默认推荐 npx MCP 接入。",
      snippets: {
        mcp: standardMcpJson
      },
      doctorCommand
    },
    {
      id: "codex",
      label: "Codex",
      recommendedMode: "cli",
      modes: ["cli", "mcp"],
      summary: "同时支持 CLI + Skill 与 npx MCP。",
      snippets: {
        cli: cliSnippet,
        mcp: codexMcpToml
      },
      doctorCommand
    },
    {
      id: "opencode",
      label: "opencode",
      recommendedMode: "cli",
      modes: ["cli", "mcp"],
      summary: "同时支持 CLI + Skill 与 npx MCP。",
      snippets: {
        cli: cliSnippet,
        mcp: opencodeMcpJson
      },
      doctorCommand
    },
    {
      id: "kimi-code",
      label: "kimi code",
      recommendedMode: "cli",
      modes: ["cli", "mcp"],
      summary: "同时支持 CLI + Skill 与 npx MCP。",
      snippets: {
        cli: cliSnippet,
        mcp: standardMcpJson
      },
      doctorCommand
    },
    {
      id: "minimax-code",
      label: "minimax code",
      recommendedMode: "cli",
      modes: ["cli", "mcp"],
      summary: "同时支持 CLI + Skill 与 npx MCP。",
      snippets: {
        cli: cliSnippet,
        mcp: standardMcpJson
      },
      doctorCommand
    }
  ];

  return {
    ok: true,
    command: "setup",
    port: resolvedPort,
    platform: resolvedPlatform,
    packageName: "biliscript",
    installScriptCommand,
    doctorCommand,
    tools
  };
}

export function formatToolSetupText(result, { toolId } = {}) {
  const targets = toolId
    ? result.tools.filter((item) => item.id === toolId)
    : result.tools;
  const lines = [
    `BiliScript 接入配置（端口 ${result.port}，平台 ${result.platform}）`,
    `自检命令：${result.doctorCommand}`,
    `安装脚本（并存）：${result.installScriptCommand}`
  ];
  for (const tool of targets) {
    lines.push("");
    lines.push(`[${tool.label}] ${tool.summary}`);
    for (const mode of tool.modes) {
      const modeTitle = mode === "dsh" ? "DSH 插件" : mode === "cli" ? "CLI + Skill" : "npx MCP";
      const suffix = mode === tool.recommendedMode ? "（推荐）" : "";
      lines.push(`- ${modeTitle}${suffix}`);
      lines.push(tool.snippets[mode]);
    }
  }
  return lines.join("\n");
}
