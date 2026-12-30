import { activeById } from "@biliscript/reader/shared/active-host";
import { isElementNode, isHtmlButton, resolveNodeWindow, writeActiveClipboardText } from "@biliscript/reader/shared/cross-doc";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { DEFAULT_COPY_FEEDBACK_MS } from "@biliscript/reader/ui/copy-feedback";
import { READING_HEADER_ICONS } from "@biliscript/reader/ui/reading-header-icons";
import { mountPanelModalShell, type PanelModalShell } from "@biliscript/reader/ui/focus-scope";
import { attachSegmentedControl, type SegmentedControlHandle } from "@biliscript/reader/ui/segmented-control";
import { bindSubpageScrollState, type SubpageScrollStateController } from "@biliscript/reader/ui/subpage-scroll-state";
import { initCustomSelect } from "@biliscript/reader/ui/custom-select";

export type HostPlatform = "windows" | "macos" | "linux";
export type AgentBridgeInstallTab = "skill" | "mcp" | "dsh";
export type AgentBridgeAiToolId =
  | "dsh"
  | "pi"
  | "antigravity"
  | "codex"
  | "opencode"
  | "kimi-code"
  | "minimax-code";
export type AgentBridgeToolMode = "dsh" | "cli" | "mcp";

export interface AgentBridgeToolSetupEntry {
  id: AgentBridgeAiToolId;
  label: string;
  recommendedMode: AgentBridgeToolMode;
  modes: readonly AgentBridgeToolMode[];
  summary: string;
  snippets: Partial<Record<AgentBridgeToolMode, string>>;
  doctorCommand: string;
}

export interface AgentBridgeMcpConfig {
  installCommand: string;
  configJson: string;
}

export interface AgentBridgeDshConfig {
  installSource: string;
  installPrompt: string;
}

const DEFAULT_BRIDGE_PORT = "18492";
const DSH_PLUGIN_SOURCE = "github:Edmund724/BiliScript#path:/packages/dsh-plugin";
const INSTALL_BASE_URL = "https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts";
const SKILL_INSTALL_CMD = "pnpm dlx skills add Edmund724/BiliScript --skill biliscript -g -y";
const INITIAL_COPY_LABEL = "复制指令";
const INITIAL_COPY_CMD_LABEL = "复制命令";
const INITIAL_COPY_MCP_LABEL = "复制配置";
const INITIAL_COPY_DSH_SOURCE_LABEL = "复制地址";
const INITIAL_COPY_TOOL_LABEL = "复制工具配置";
const INITIAL_COPY_DOCTOR_LABEL = "复制命令";
const COPIED_LABEL = "已复制";
const COPY_FAILED_LABEL = "请手动复制";
const SKILL_DESCRIPTION = "发给 Agent 安装，完成后回这里点「去连接」。";
const MCP_DESCRIPTION = "本机运行安装命令，粘贴配置到客户端后点「去连接」。";
const MCP_TIMEOUT_HINT_HTML = "截帧（95s）或转写耗时较长，建议将单次工具超时（如 <code>tool_timeout_sec</code>，非 <code>startup_timeout_sec</code>）设为 ≥ 180s。";
const DSH_DESCRIPTION = "在 DSH 从 GitHub 装原生插件（免 CLI），输入 4 位配对码即可。";
const TAB_ORDER: readonly AgentBridgeInstallTab[] = ["skill", "mcp", "dsh"];

function readUserAgentPlatform(nav: Navigator): string {
  if (!("userAgentData" in nav)) return "";
  const data = nav.userAgentData;
  if (typeof data === "object" && data !== null && "platform" in data && typeof data.platform === "string") {
    return data.platform;
  }
  return "";
}

function matchHostPlatform(hint: string): HostPlatform | null {
  const lower = hint.trim().toLowerCase();
  if (!lower) return null;
  if (lower.includes("mac") || lower.includes("darwin")) return "macos";
  if (lower.includes("windows") || /\bwin(?:32|64)?\b/.test(lower)) return "windows";
  if (lower.includes("linux") || lower.includes("x11") || lower.includes("cros")) return "linux";
  return null;
}

export function detectHostPlatform(): HostPlatform {
  if (typeof navigator === "undefined") return "windows";
  return (
    matchHostPlatform(readUserAgentPlatform(navigator)) ??
    matchHostPlatform(navigator.platform ?? "") ??
    matchHostPlatform(navigator.userAgent ?? "") ??
    "windows"
  );
}

function resolveBridgePort(address: string): string {
  try {
    const port = new URL(address).port;
    if (/^\d+$/.test(port)) return port;
  } catch {
  }
  return DEFAULT_BRIDGE_PORT;
}

function buildAgentBridgeInstallCommand(address: string, platform: HostPlatform): string {
  const port = resolveBridgePort(address);
  if (platform === "windows") {
    const portPrefix = port === DEFAULT_BRIDGE_PORT
      ? ""
      : `$env:BILISCRIPT_BRIDGE_PORT='${port}'; `;
    return `${portPrefix}irm ${INSTALL_BASE_URL}/install-agent.ps1 | iex`;
  }
  const portEnv = port === DEFAULT_BRIDGE_PORT
    ? ""
    : `BILISCRIPT_BRIDGE_PORT=${port} `;
  return `curl -fsSL ${INSTALL_BASE_URL}/install-agent.sh | ${portEnv}sh`;
}

function defaultScriptPathForPlatform(platform: HostPlatform): string {
  if (platform === "windows") {
    return "C:\\Users\\<你的用户名>\\.agents\\skills\\biliscript\\scripts\\biliscript.mjs";
  }
  if (platform === "macos") {
    return "/Users/<你的用户名>/.agents/skills/biliscript/scripts/biliscript.mjs";
  }
  return "/home/<你的用户名>/.agents/skills/biliscript/scripts/biliscript.mjs";
}

export function buildAgentBridgeInstallPrompt(
  address: string,
  platform: HostPlatform = detectHostPlatform()
): string {
  const installCommand = buildAgentBridgeInstallCommand(address, platform);
  if (platform === "windows") {
    return `请在运行浏览器的 Windows 宿主机（非沙箱、非容器、非 WSL）执行；无法访问时请让我自行在本机 PowerShell 运行，切勿在其他环境启动 Bridge：
${installCommand}
完成后提醒我点「去连接」；失败请贴完整错误。`;
  }

  const hostLabel = platform === "macos" ? "macOS" : "Linux";
  return `请在运行浏览器的 ${hostLabel} 宿主机（非沙箱、非容器）执行；无法访问时请让我自行在本机终端运行，切勿在其他环境启动 Bridge：
${installCommand}
完成后提醒我点「去连接」；失败请贴完整错误。`;
}

export function buildAgentBridgeMcpConfig(
  address: string,
  platform: HostPlatform = detectHostPlatform()
): AgentBridgeMcpConfig {
  const port = resolveBridgePort(address);
  const server: {
    command: string;
    args: string[];
    env?: { BILISCRIPT_BRIDGE_PORT: string };
  } = {
    command: "node",
    args: [defaultScriptPathForPlatform(platform), "mcp"]
  };
  if (port !== DEFAULT_BRIDGE_PORT) {
    server.env = { BILISCRIPT_BRIDGE_PORT: port };
  }
  return {
    installCommand: buildAgentBridgeInstallCommand(address, platform),
    configJson: JSON.stringify({ mcpServers: { biliscript: server } }, null, 2)
  };
}

export function buildAgentBridgeDshConfig(address: string): AgentBridgeDshConfig {
  const port = resolveBridgePort(address);
  const portHint = port === DEFAULT_BRIDGE_PORT
    ? ""
    : `\n并将插件配置中的 port 设为 ${port}。`;
  return {
    installSource: DSH_PLUGIN_SOURCE,
    installPrompt: `请帮我从 GitHub 安装并启用 BiliScript 的 DeepSeek Harness 原生插件（无需安装外部 CLI）：\n${DSH_PLUGIN_SOURCE}\n若当前环境不支持 #path: 子目录语法，请下载仓库中的 packages/dsh-plugin 目录按本地插件安装。${portHint}\n安装完成后调用一次 biliscript_status 获取 4 位配对码，并提示我回扩展「设置 → 本地 Agent 连接」点击「去连接」输入该配对码完成连接。`
  };
}

function buildDoctorCommandForPort(port: string): string {
  return port === DEFAULT_BRIDGE_PORT
    ? "npx -y biliscript doctor"
    : `npx -y biliscript doctor --port ${port}`;
}

function buildNpxMcpJsonForPort(port: string): string {
  const server: {
    command: string;
    args: string[];
    env?: { BILISCRIPT_BRIDGE_PORT: string };
  } = {
    command: "npx",
    args: ["-y", "biliscript", "mcp"]
  };
  if (port !== DEFAULT_BRIDGE_PORT) {
    server.env = { BILISCRIPT_BRIDGE_PORT: port };
  }
  return JSON.stringify({ mcpServers: { biliscript: server } }, null, 2);
}

function buildCodexMcpTomlForPort(port: string): string {
  const lines = [
    "[mcp_servers.biliscript]",
    'command = "npx"',
    'args = ["-y", "biliscript", "mcp"]',
    "startup_timeout_sec = 30",
    "tool_timeout_sec = 180"
  ];
  if (port !== DEFAULT_BRIDGE_PORT) {
    lines.push(`env = { BILISCRIPT_BRIDGE_PORT = "${port}" }`);
  }
  return lines.join("\n");
}

function buildOpenCodeMcpJsonForPort(port: string): string {
  const entry: {
    type: string;
    command: string[];
    enabled: boolean;
    environment?: { BILISCRIPT_BRIDGE_PORT: string };
  } = {
    type: "local",
    command: ["npx", "-y", "biliscript", "mcp"],
    enabled: true
  };
  if (port !== DEFAULT_BRIDGE_PORT) {
    entry.environment = { BILISCRIPT_BRIDGE_PORT: port };
  }
  return JSON.stringify({ mcp: { biliscript: entry } }, null, 2);
}

function buildCliSnippetForPort(port: string, platform: HostPlatform): string {
  const portFlag = port === DEFAULT_BRIDGE_PORT ? "" : ` --port ${port}`;
  const envPrefix = port === DEFAULT_BRIDGE_PORT
    ? ""
    : platform === "windows"
      ? `$env:BILISCRIPT_BRIDGE_PORT='${port}'; `
      : `BILISCRIPT_BRIDGE_PORT=${port} `;
  return `${envPrefix}npx -y biliscript status${portFlag}\n${SKILL_INSTALL_CMD}`;
}

export function buildAgentBridgeToolConfigs(
  address: string,
  platform: HostPlatform = detectHostPlatform()
): AgentBridgeToolSetupEntry[] {
  const port = resolveBridgePort(address);
  const doctorCommand = buildDoctorCommandForPort(port);
  const cliSnippet = buildCliSnippetForPort(port, platform);
  const standardMcpJson = buildNpxMcpJsonForPort(port);
  const codexMcpToml = buildCodexMcpTomlForPort(port);
  const opencodeMcpJson = buildOpenCodeMcpJsonForPort(port);
  const dshPortHint = port === DEFAULT_BRIDGE_PORT ? "" : `\nconfig.port: ${port}`;

  return [
    {
      id: "dsh",
      label: "dsh",
      recommendedMode: "dsh",
      modes: ["dsh"],
      summary: "推荐专属插件（免 CLI）。",
      snippets: { dsh: `${DSH_PLUGIN_SOURCE}${dshPortHint}` },
      doctorCommand
    },
    {
      id: "pi",
      label: "pi",
      recommendedMode: "cli",
      modes: ["cli"],
      summary: "默认推荐 CLI + Skill。",
      snippets: { cli: cliSnippet },
      doctorCommand
    },
    {
      id: "antigravity",
      label: "antigravity",
      recommendedMode: "mcp",
      modes: ["mcp"],
      summary: "默认推荐 npx MCP。",
      snippets: { mcp: standardMcpJson },
      doctorCommand
    },
    {
      id: "codex",
      label: "Codex",
      recommendedMode: "cli",
      modes: ["cli", "mcp"],
      summary: "CLI + Skill / npx MCP 双轨。",
      snippets: { cli: cliSnippet, mcp: codexMcpToml },
      doctorCommand
    },
    {
      id: "opencode",
      label: "opencode",
      recommendedMode: "cli",
      modes: ["cli", "mcp"],
      summary: "CLI + Skill / npx MCP 双轨。",
      snippets: { cli: cliSnippet, mcp: opencodeMcpJson },
      doctorCommand
    },
    {
      id: "kimi-code",
      label: "kimi code",
      recommendedMode: "cli",
      modes: ["cli", "mcp"],
      summary: "CLI + Skill / npx MCP 双轨。",
      snippets: { cli: cliSnippet, mcp: standardMcpJson },
      doctorCommand
    },
    {
      id: "minimax-code",
      label: "minimax code",
      recommendedMode: "cli",
      modes: ["cli", "mcp"],
      summary: "CLI + Skill / npx MCP 双轨。",
      snippets: { cli: cliSnippet, mcp: standardMcpJson },
      doctorCommand
    }
  ];
}

function formatToolModeLabel(mode: AgentBridgeToolMode): string {
  if (mode === "dsh") return "DSH 插件";
  if (mode === "mcp") return "npx MCP";
  return "CLI + Skill";
}

function formatToolSnippetsText(tool: AgentBridgeToolSetupEntry): string {
  return tool.modes
    .map((mode) => {
      const tag = mode === tool.recommendedMode ? "（推荐）" : "";
      const snippet = tool.snippets[mode] ?? "";
      return tool.modes.length > 1
        ? `# ${formatToolModeLabel(mode)}${tag}\n${snippet}`
        : snippet;
    })
    .join("\n\n");
}

interface DialogState {
  shell: PanelModalShell | null;
  tabsControl: SegmentedControlHandle | null;
  scrollState: SubpageScrollStateController | null;
  generation: number;
  copyTimer: ReturnType<typeof setTimeout> | null;
  copySeq: number;
}

const state: DialogState = {
  shell: null,
  tabsControl: null,
  scrollState: null,
  generation: 0,
  copyTimer: null,
  copySeq: 0
};

function clearCopyTimer(): void {
  if (state.copyTimer !== null) {
    clearTimeout(state.copyTimer);
    state.copyTimer = null;
  }
}

function closeDialog(generation = state.generation): void {
  if (generation !== state.generation || !state.shell) return;
  clearCopyTimer();
  state.copySeq += 1;
  state.tabsControl?.destroy();
  state.tabsControl = null;
  state.scrollState?.destroy();
  state.scrollState = null;
  const shell = state.shell;
  state.shell = null;
  try {
    shell.dispose();
  } catch {
  }
}

export function closeAgentBridgeInstallDialog(): void {
  closeDialog();
}

function fitTextareaHeightFallback(textarea: HTMLTextAreaElement | null): void {
  if (!textarea) return;
  if (typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content")) return;
  textarea.style.height = "auto";
  const measuredHeight = textarea.scrollHeight;
  if (measuredHeight > 0) {
    textarea.style.height = `${measuredHeight}px`;
  }
}

export interface OpenAgentBridgeInstallDialogOptions {
  returnFocus?: HTMLElement | null;
}

export function openAgentBridgeInstallDialog(
  address: string,
  options?: OpenAgentBridgeInstallDialogOptions
): void {
  closeDialog();
  const mountHost = activeById(ids.readingView);
  if (!mountHost) return;
  const platform = detectHostPlatform();
  const prompt = buildAgentBridgeInstallPrompt(address, platform);
  const mcpConfig = buildAgentBridgeMcpConfig(address, platform);
  const dshConfig = buildAgentBridgeDshConfig(address);
  const toolConfigs = buildAgentBridgeToolConfigs(address, platform);
  const initialTool = toolConfigs[0];
  const initialToolText = initialTool ? formatToolSnippetsText(initialTool) : "";
  const doctorCommand = initialTool?.doctorCommand ?? buildDoctorCommandForPort(resolveBridgePort(address));
  const toolOptionsHtml = toolConfigs
    .map((tool) => `<option value="${escapeHtml(tool.id)}">${escapeHtml(tool.label)}</option>`)
    .join("");
  const generation = state.generation + 1;
  state.generation = generation;

  const shell = mountPanelModalShell({
    mountHost,
    hostClassName: "confirm-dialog-host agent-bridge-install-host",
    dialogSelector: ".agent-bridge-install-dialog",
    ...(options?.returnFocus !== undefined ? { returnFocus: options.returnFocus } : {}),
    html: `
    <div class="confirm-dialog-mask" data-agent-install-action="close"></div>
    <section class="confirm-dialog agent-bridge-install-dialog biliscript-subpage-scroll-host" role="dialog" aria-modal="true" aria-labelledby="agentBridgeInstallTitle" aria-describedby="agentBridgeInstallDescription" tabindex="-1">
      <header class="agent-bridge-dialog-head biliscript-subpage-nav-bar biliscript-subpage-nav-bar--close-only">
        <h2 id="agentBridgeInstallTitle" class="biliscript-subpage-nav-title">本地 Agent 未连接</h2>
        <button type="button" class="agent-bridge-install-close biliscript-subpage-nav-btn" data-agent-install-action="close" aria-label="关闭" title="关闭">${READING_HEADER_ICONS.close}</button>
      </header>
      <p id="agentBridgeInstallDescription" class="agent-bridge-install-desc">${SKILL_DESCRIPTION}</p>
      <div class="agent-bridge-install-tabs" role="tablist" aria-label="客户端接入方式" data-segment-count="3" data-active-index="0">
        <button type="button" class="agent-bridge-install-tab is-active" id="agentBridgeTabSkill" role="tab" aria-selected="true" aria-controls="agentBridgePanelSkill" tabindex="0" data-agent-install-tab="skill">Skill（CLI）</button>
        <button type="button" class="agent-bridge-install-tab" id="agentBridgeTabMcp" role="tab" aria-selected="false" aria-controls="agentBridgePanelMcp" tabindex="-1" data-agent-install-tab="mcp">桌面端（MCP）</button>
        <button type="button" class="agent-bridge-install-tab" id="agentBridgeTabDsh" role="tab" aria-selected="false" aria-controls="agentBridgePanelDsh" tabindex="-1" data-agent-install-tab="dsh">DSH 插件</button>
      </div>
      <div class="agent-bridge-install-panel" id="agentBridgePanelSkill" role="tabpanel" aria-labelledby="agentBridgeTabSkill" data-agent-install-panel="skill">
        <div class="agent-bridge-install-prompt-card">
          <textarea class="agent-bridge-install-prompt" readonly aria-label="BiliScript 安装 Prompt">${escapeHtml(prompt)}</textarea>
          <button type="button" class="agent-bridge-install-copy" data-agent-install-action="copy" data-initial-label="${INITIAL_COPY_LABEL}">${INITIAL_COPY_LABEL}</button>
        </div>
      </div>
      <div class="agent-bridge-install-panel" id="agentBridgePanelMcp" role="tabpanel" aria-labelledby="agentBridgeTabMcp" data-agent-install-panel="mcp" hidden>
        <div class="agent-bridge-install-step">
          <p class="agent-bridge-install-step-title">1. 在本机终端安装或更新 Bridge（Node.js 22.20+）</p>
          <div class="agent-bridge-install-cmd-card">
            <input type="text" class="agent-bridge-install-cmd" readonly aria-label="BiliScript 前置安装命令" value="${escapeHtml(mcpConfig.installCommand)}" />
            <button type="button" class="agent-bridge-install-copy agent-bridge-install-copy-inline" data-agent-install-action="copy-mcp-command" data-initial-label="${INITIAL_COPY_CMD_LABEL}">${INITIAL_COPY_CMD_LABEL}</button>
          </div>
        </div>
        <div class="agent-bridge-install-step">
          <p class="agent-bridge-install-step-title">2. 粘贴至客户端 MCP 配置（替换 &lt;你的用户名&gt;）</p>
          <div class="agent-bridge-install-prompt-card">
            <textarea class="agent-bridge-install-mcp-config" readonly aria-label="BiliScript MCP 配置 JSON">${escapeHtml(mcpConfig.configJson)}</textarea>
            <button type="button" class="agent-bridge-install-copy" data-agent-install-action="copy-mcp" data-initial-label="${INITIAL_COPY_MCP_LABEL}">${INITIAL_COPY_MCP_LABEL}</button>
          </div>
          <p class="agent-bridge-install-timeout-hint">${MCP_TIMEOUT_HINT_HTML}</p>
        </div>
      </div>
      <div class="agent-bridge-install-panel" id="agentBridgePanelDsh" role="tabpanel" aria-labelledby="agentBridgeTabDsh" data-agent-install-panel="dsh" hidden>
        <div class="agent-bridge-install-step">
          <p class="agent-bridge-install-step-title">1. 在 DSH「插件 → 添加插件」填入 GitHub 安装地址</p>
          <div class="agent-bridge-install-cmd-card">
            <input type="text" class="agent-bridge-install-cmd agent-bridge-install-dsh-pkg" readonly aria-label="DSH 插件 GitHub 安装地址" value="${escapeHtml(dshConfig.installSource)}" />
            <button type="button" class="agent-bridge-install-copy agent-bridge-install-copy-inline" data-agent-install-action="copy-dsh-pkg" data-initial-label="${INITIAL_COPY_DSH_SOURCE_LABEL}">${INITIAL_COPY_DSH_SOURCE_LABEL}</button>
          </div>
        </div>
        <div class="agent-bridge-install-step">
          <p class="agent-bridge-install-step-title">2. 或直接复制指令发给 DSH 自动安装并配对</p>
          <div class="agent-bridge-install-prompt-card">
            <textarea class="agent-bridge-install-prompt agent-bridge-install-dsh-prompt" readonly aria-label="DSH 插件安装 Prompt">${escapeHtml(dshConfig.installPrompt)}</textarea>
            <button type="button" class="agent-bridge-install-copy" data-agent-install-action="copy-dsh-prompt" data-initial-label="${INITIAL_COPY_LABEL}">${INITIAL_COPY_LABEL}</button>
          </div>
        </div>
      </div>
      <section class="agent-bridge-install-tool-guide" aria-label="按工具一键接入配置">
        <div class="agent-bridge-install-tool-head">
          <label class="agent-bridge-install-step-title" for="agentBridgeToolSelect">按工具配置（7 款 · npm 包 biliscript）</label>
          <select id="agentBridgeToolSelect" class="agent-bridge-install-tool-select" aria-label="选择 AI 编程工具">${toolOptionsHtml}</select>
        </div>
        <p class="agent-bridge-install-tool-summary">${escapeHtml(initialTool?.summary ?? "")}</p>
        <div class="agent-bridge-install-prompt-card">
          <textarea class="agent-bridge-install-mcp-config agent-bridge-install-tool-snippet" readonly aria-label="所选工具接入配置">${escapeHtml(initialToolText)}</textarea>
          <button type="button" class="agent-bridge-install-copy" data-agent-install-action="copy-tool" data-initial-label="${INITIAL_COPY_TOOL_LABEL}">${INITIAL_COPY_TOOL_LABEL}</button>
        </div>
        <div class="agent-bridge-install-cmd-card">
          <input type="text" class="agent-bridge-install-cmd agent-bridge-install-doctor-cmd" readonly aria-label="doctor 连通性验证命令" value="${escapeHtml(doctorCommand)}" />
          <button type="button" class="agent-bridge-install-copy agent-bridge-install-copy-inline" data-agent-install-action="copy-doctor" data-initial-label="${INITIAL_COPY_DOCTOR_LABEL}">${INITIAL_COPY_DOCTOR_LABEL}</button>
        </div>
      </section>
      <div class="biliscript-sr-only agent-bridge-install-status" role="status" aria-live="polite" aria-atomic="true"></div>
      <p class="agent-bridge-install-note">同一客户端仅需启用 DSH 插件、Skill 或 MCP 其一，无需同时开启。</p>
    </section>`,
    isTopLayer: () => state.generation === generation,
    onRequestDismiss: () => closeDialog(generation),
    onForceDismiss: () => closeDialog(generation)
  });
  state.shell = shell;
  const dialogEl = shell.dialog ?? shell.host.querySelector<HTMLElement>(".agent-bridge-install-dialog");
  if (dialogEl) {
    state.scrollState = bindSubpageScrollState(dialogEl);
  }

  fitTextareaHeightFallback(shell.host.querySelector<HTMLTextAreaElement>(".agent-bridge-install-prompt"));

  let activeTab: AgentBridgeInstallTab = "skill";
  let currentToolId: AgentBridgeAiToolId = initialTool?.id ?? "dsh";

  const getCurrentTool = (): AgentBridgeToolSetupEntry | undefined =>
    toolConfigs.find((item) => item.id === currentToolId) ?? toolConfigs[0];

  const toolSelect = shell.host.querySelector<HTMLSelectElement>("#agentBridgeToolSelect");
  if (toolSelect) {
    initCustomSelect(toolSelect, "custom-select-wrapper");
  }
  toolSelect?.addEventListener("change", () => {
    const next = toolConfigs.find((item) => item.id === toolSelect.value);
    if (!next) return;
    currentToolId = next.id;
    const summaryEl = shell.host.querySelector<HTMLElement>(".agent-bridge-install-tool-summary");
    if (summaryEl) {
      summaryEl.textContent = next.summary;
    }
    const snippetEl = shell.host.querySelector<HTMLTextAreaElement>(".agent-bridge-install-tool-snippet");
    if (snippetEl) {
      snippetEl.value = formatToolSnippetsText(next);
      fitTextareaHeightFallback(snippetEl);
    }
    state.scrollState?.sync();
  });

  const resetCopyFeedback = (): void => {
    clearCopyTimer();
    state.copySeq += 1;
    const statusEl = shell.host.querySelector<HTMLElement>(".agent-bridge-install-status");
    if (statusEl) {
      statusEl.textContent = "";
    }
    shell.host.querySelectorAll<HTMLButtonElement>(".agent-bridge-install-copy").forEach((btn) => {
      btn.textContent = btn.dataset.initialLabel ?? INITIAL_COPY_LABEL;
      btn.classList.remove("is-copied");
    });
  };

  const activateTab = (nextTab: AgentBridgeInstallTab, moveFocus: boolean): void => {
    const prevTab = activeTab;
    const prevIndex = TAB_ORDER.indexOf(prevTab);
    const nextIndex = Math.max(0, TAB_ORDER.indexOf(nextTab));
    const dir = prevIndex >= 0 && prevIndex !== nextIndex ? (nextIndex > prevIndex ? "forward" : "backward") : null;
    if (nextTab !== activeTab) {
      resetCopyFeedback();
      activeTab = nextTab;
    }
    const tablistEl = shell.host.querySelector<HTMLElement>(".agent-bridge-install-tabs");
    if (tablistEl) {
      tablistEl.setAttribute("data-segment-count", String(TAB_ORDER.length));
      tablistEl.setAttribute("data-active-index", String(nextIndex));
    }
    shell.host.querySelectorAll<HTMLButtonElement>("[data-agent-install-tab]").forEach((tabBtn) => {
      const isSelected = tabBtn.dataset.agentInstallTab === nextTab;
      tabBtn.setAttribute("aria-selected", isSelected ? "true" : "false");
      tabBtn.tabIndex = isSelected ? 0 : -1;
      tabBtn.classList.toggle("is-active", isSelected);
      if (isSelected && moveFocus) {
        tabBtn.focus();
      }
    });
    shell.host.querySelectorAll<HTMLElement>("[data-agent-install-panel]").forEach((panel) => {
      const isSelected = panel.dataset.agentInstallPanel === nextTab;
      if (isSelected) {
        if (dir) {
          panel.setAttribute("data-tab-dir", dir);
        } else {
          panel.removeAttribute("data-tab-dir");
        }
        panel.hidden = false;
      } else {
        panel.removeAttribute("data-tab-dir");
        panel.hidden = true;
      }
    });
    const descEl = shell.host.querySelector<HTMLElement>("#agentBridgeInstallDescription");
    if (descEl) {
      descEl.textContent = nextTab === "mcp"
        ? MCP_DESCRIPTION
        : nextTab === "dsh"
          ? DSH_DESCRIPTION
          : SKILL_DESCRIPTION;
    }
    if (nextTab === "mcp") {
      fitTextareaHeightFallback(shell.host.querySelector<HTMLTextAreaElement>(".agent-bridge-install-mcp-config"));
    } else if (nextTab === "dsh") {
      fitTextareaHeightFallback(shell.host.querySelector<HTMLTextAreaElement>(".agent-bridge-install-dsh-prompt"));
    }
    state.tabsControl?.sync({ animate: prevIndex >= 0 && prevIndex !== nextIndex });
    state.scrollState?.sync();
  };

  const tablist = shell.host.querySelector<HTMLElement>(".agent-bridge-install-tabs");
  if (tablist) {
    state.tabsControl = attachSegmentedControl({
      tablist,
      glass: false,
      getTabs: () => Array.from(tablist.querySelectorAll<HTMLButtonElement>("[data-agent-install-tab]")),
      getActiveIndex: () => Math.max(0, TAB_ORDER.indexOf(activeTab)),
      onSelect: (index, { moveFocus }) => {
        if (state.generation !== generation) return;
        const nextTab = TAB_ORDER[index];
        if (!nextTab) return;
        activateTab(nextTab, moveFocus);
      }
    });
  }

  shell.host.addEventListener("click", (event) => {
    if (!isElementNode(event.target)) return;
    const target = event.target;
    const tabButton = target.closest<HTMLButtonElement>("[data-agent-install-tab]");
    if (tabButton) {
      const nextTab = tabButton.dataset.agentInstallTab;
      if (nextTab === "skill" || nextTab === "mcp" || nextTab === "dsh") {
        activateTab(nextTab, false);
      }
      return;
    }

    const actionEl = target.closest<HTMLElement>("[data-agent-install-action]");
    const action = actionEl?.dataset.agentInstallAction;
    if (action === "close") {
      closeDialog(generation);
      return;
    }
    if (
      action !== "copy"
      && action !== "copy-mcp"
      && action !== "copy-mcp-command"
      && action !== "copy-dsh-pkg"
      && action !== "copy-dsh-prompt"
      && action !== "copy-tool"
      && action !== "copy-doctor"
    ) return;
    if (!isHtmlButton(actionEl)) return;

    const button = actionEl;
    const statusEl = shell.host.querySelector<HTMLElement>(".agent-bridge-install-status");
    const selectedTool = getCurrentTool();
    const copySpec: {
      text: string;
      field: HTMLTextAreaElement | HTMLInputElement | null;
      initialLabel: string;
      successMessage: string;
      failMessage: string;
    } = action === "copy"
      ? {
          text: prompt,
          field: shell.host.querySelector<HTMLTextAreaElement>(".agent-bridge-install-prompt"),
          initialLabel: INITIAL_COPY_LABEL,
          successMessage: "已复制安装指令",
          failMessage: "复制失败，已选中指令文本，请手动复制"
        }
      : action === "copy-mcp"
        ? {
            text: mcpConfig.configJson,
            field: shell.host.querySelector<HTMLTextAreaElement>(".agent-bridge-install-mcp-config"),
            initialLabel: INITIAL_COPY_MCP_LABEL,
            successMessage: "已复制 MCP 配置",
            failMessage: "复制失败，已选中配置文本，请手动复制"
          }
        : action === "copy-mcp-command"
          ? {
              text: mcpConfig.installCommand,
              field: shell.host.querySelector<HTMLInputElement>(".agent-bridge-install-cmd"),
              initialLabel: INITIAL_COPY_CMD_LABEL,
              successMessage: "已复制前置安装命令",
              failMessage: "复制失败，已选中安装命令，请手动复制"
            }
          : action === "copy-dsh-pkg"
            ? {
                text: dshConfig.installSource,
                field: shell.host.querySelector<HTMLInputElement>(".agent-bridge-install-dsh-pkg"),
                initialLabel: INITIAL_COPY_DSH_SOURCE_LABEL,
                successMessage: "已复制 DSH 插件安装地址",
                failMessage: "复制失败，已选中安装地址，请手动复制"
              }
            : action === "copy-tool"
              ? {
                  text: selectedTool ? formatToolSnippetsText(selectedTool) : "",
                  field: shell.host.querySelector<HTMLTextAreaElement>(".agent-bridge-install-tool-snippet"),
                  initialLabel: INITIAL_COPY_TOOL_LABEL,
                  successMessage: `已复制 ${selectedTool?.label ?? "工具"} 接入配置`,
                  failMessage: "复制失败，已选中配置文本，请手动复制"
                }
              : action === "copy-doctor"
                ? {
                    text: doctorCommand,
                    field: shell.host.querySelector<HTMLInputElement>(".agent-bridge-install-doctor-cmd"),
                    initialLabel: INITIAL_COPY_DOCTOR_LABEL,
                    successMessage: "已复制 doctor 自检命令",
                    failMessage: "复制失败，已选中自检命令，请手动复制"
                  }
                : {
                    text: dshConfig.installPrompt,
                    field: shell.host.querySelector<HTMLTextAreaElement>(".agent-bridge-install-dsh-prompt"),
                    initialLabel: INITIAL_COPY_LABEL,
                    successMessage: "已复制 DSH 安装指令",
                    failMessage: "复制失败，已选中指令文本，请手动复制"
                  };

    shell.host.querySelectorAll<HTMLButtonElement>(".agent-bridge-install-copy").forEach((btn) => {
      if (btn !== button) {
        btn.textContent = btn.dataset.initialLabel ?? INITIAL_COPY_LABEL;
        btn.classList.remove("is-copied");
      }
    });

    const seq = ++state.copySeq;
    clearCopyTimer();

    const announceStatus = (text: string): void => {
      if (!statusEl) return;
      if (statusEl.textContent === text) {
        statusEl.textContent = "";
      }
      statusEl.textContent = text;
    };

    void (async () => {
      try {
        await writeActiveClipboardText(copySpec.text, resolveNodeWindow(shell.host));
        if (state.generation !== generation || state.copySeq !== seq) return;
        button.textContent = COPIED_LABEL;
        button.classList.add("is-copied");
        announceStatus(copySpec.successMessage);
        state.copyTimer = setTimeout(() => {
          state.copyTimer = null;
          if (state.generation !== generation || state.copySeq !== seq) return;
          button.textContent = copySpec.initialLabel;
          button.classList.remove("is-copied");
          if (statusEl) {
            statusEl.textContent = "";
          }
        }, DEFAULT_COPY_FEEDBACK_MS);
      } catch {
        if (state.generation !== generation || state.copySeq !== seq) return;
        copySpec.field?.focus();
        copySpec.field?.select();
        button.textContent = COPY_FAILED_LABEL;
        button.classList.remove("is-copied");
        announceStatus(copySpec.failMessage);
      }
    })();
  });
}
