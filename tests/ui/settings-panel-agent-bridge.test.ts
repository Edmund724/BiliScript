import { beforeEach, describe, expect, it, vi } from "vitest";
import { installSettingsPanelBus, type BusMessage, type BusResponder } from "../helpers/settings-panel-bus.js";
import {
  buildAgentBridgeDshConfig,
  buildAgentBridgeInstallPrompt,
  buildAgentBridgeMcpConfig,
  buildAgentBridgeToolConfigs
} from "../../apps/extension/src/ui/agent-bridge-install-dialog.js";
import { state } from "@biliscript/reader/state/page-state";
import { openAgentSettings, openSettingsSection, renderReaderSettingsPanel } from "../../apps/extension/src/ui/settings-panel.js";
import { resetSettingsPanelState, waitForFast } from "../helpers/reset-settings-panel-state.js";

let clipboardWrite: ReturnType<typeof vi.fn>;

function setHostPlatform(options: { uaDataPlatform?: string; platform?: string; userAgent?: string }): void {
  Object.defineProperty(navigator, "userAgentData", {
    configurable: true,
    value: options.uaDataPlatform !== undefined ? { platform: options.uaDataPlatform } : undefined
  });
  Object.defineProperty(navigator, "platform", {
    configurable: true,
    value: options.platform ?? ""
  });
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: options.userAgent ?? ""
  });
}

beforeEach(() => {
  resetSettingsPanelState();
  setHostPlatform({ uaDataPlatform: "Windows", platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" });
  clipboardWrite = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: clipboardWrite }
  });
});

async function mountPanel(overrides: Record<string, BusResponder> = {}) {
  document.body.innerHTML = `
    <div id="biliscript-reading-view">
      <section id="biliscript-reading-settings-panel">
        <div id="biliscript-reading-settings-host"></div>
      </section>
    </div>`;
  const bus = installSettingsPanelBus<BusMessage>(overrides);
  await renderReaderSettingsPanel();
  await openAgentSettings();
  const host = document.getElementById("biliscript-reading-settings-host")!;
  expect(host.dataset.biliscriptSettingsRendered).toBe("1");
  return { host, sent: bus.sent };
}

describe("本地 Agent 设置", () => {
  it("默认关闭本地 Agent 开关，手动切换开关才保存轮询启停", async () => {
    const { host, sent } = await mountPanel();
    const toggle = host.querySelector<HTMLInputElement>("#enableAgentBridge")!;
    expect(toggle.checked).toBe(false);

    toggle.click();
    await waitForFast(() => {
      expect(sent).toContainEqual({ type: "save-settings", settings: { enableAgentBridge: true } });
    });
    expect(toggle.checked).toBe(true);

    toggle.click();
    await waitForFast(() => {
      expect(sent).toContainEqual({ type: "save-settings", settings: { enableAgentBridge: false } });
    });
    expect(toggle.checked).toBe(false);
  });

  it("连接失败时展示可复制安装 Prompt 且不开启后台轮询", async () => {
    const { host, sent } = await mountPanel({
      "agent-bridge-connect": () => ({ ok: true, connected: false })
    });
    const toggle = host.querySelector<HTMLInputElement>("#enableAgentBridge")!;

    host.querySelector<HTMLButtonElement>("#agentBridgeConnectBtn")!.click();

    const prompt = await waitForFast(() => {
      const element = document.querySelector<HTMLTextAreaElement>(".agent-bridge-install-prompt");
      if (!element) throw new Error("安装 Prompt 弹窗未打开");
      return element;
    });
    expect(prompt.value).toContain("irm https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.ps1 | iex");
    expect(prompt.value).toContain("非沙箱");
    expect(prompt.value).toContain("本机 PowerShell");
    expect(prompt.value).toContain("去连接");
    expect(prompt.value).toContain("完整错误");
    expect(prompt.value.length).toBeLessThan(300);
    expect(sent).toContainEqual({ type: "agent-bridge-connect" });
    expect(sent.some((message) => message.type === "save-settings")).toBe(false);
    expect(toggle.checked).toBe(false);

    const installDialog = document.querySelector<HTMLElement>(".agent-bridge-install-dialog")!;
    const installHead = installDialog.querySelector<HTMLElement>(".agent-bridge-dialog-head")!;
    const installClose = installHead.querySelector<HTMLButtonElement>(".agent-bridge-install-close")!;
    expect(installHead.classList.contains("biliscript-subpage-nav-bar--close-only")).toBe(true);
    expect(installHead.querySelector("h2")?.classList.contains("biliscript-subpage-nav-title")).toBe(true);
    expect(installClose.classList.contains("biliscript-subpage-nav-btn")).toBe(true);
    expect(installDialog.hasAttribute("data-biliscript-scrolled")).toBe(false);
    Object.defineProperty(installDialog, "scrollTop", { configurable: true, writable: true, value: 32 });
    installDialog.dispatchEvent(new Event("scroll"));
    expect(installDialog.getAttribute("data-biliscript-scrolled")).toBe("1");

    const copyButton = document.querySelector<HTMLButtonElement>('[data-agent-install-action="copy"]')!;
    expect(copyButton.closest(".agent-bridge-install-prompt-card")).not.toBeNull();
    expect(document.querySelector(".agent-bridge-install-dialog .confirm-dialog-foot")).toBeNull();
    copyButton.click();
    await waitForFast(() => expect(clipboardWrite).toHaveBeenCalledWith(prompt.value));
    expect(copyButton.textContent).toBe("已复制");
    installClose.click();
    expect(installDialog.hasAttribute("data-biliscript-scrolled")).toBe(false);
  });

  it("连接成功不弹安装引导，同步打开开关并保留断开入口", async () => {
    let bridgeConnected = false;
    const { host, sent } = await mountPanel({
      "agent-bridge-status": () => ({ ok: true, connected: bridgeConnected }),
      "agent-bridge-connect": () => {
        bridgeConnected = true;
        return { ok: true, connected: true };
      },
      "save-settings": (message) => {
        if (message.settings && typeof message.settings === "object" && "enableAgentBridge" in message.settings) {
          bridgeConnected = message.settings.enableAgentBridge === true;
        }
        return { ok: true };
      }
    });
    const button = host.querySelector<HTMLButtonElement>("#agentBridgeConnectBtn")!;
    const toggle = host.querySelector<HTMLInputElement>("#enableAgentBridge")!;

    button.click();
    await waitForFast(() => expect(button.textContent).toBe("断开"));
    expect(toggle.checked).toBe(true);
    expect(sent).toContainEqual({ type: "save-settings", settings: { enableAgentBridge: true } });
    expect(document.querySelector(".agent-bridge-install-prompt")).toBeNull();

    button.click();
    await waitForFast(() => {
      expect(sent).toContainEqual({ type: "save-settings", settings: { enableAgentBridge: false } });
    });
    expect(toggle.checked).toBe(false);
    expect(button.textContent).toBe("去连接");
  });

  it("地址页测试使用当前输入且不落盘，保存只写合法的本机地址", async () => {
    const { host, sent } = await mountPanel({
      "agent-bridge-test": () => ({ ok: true, connected: true })
    });
    expect(host.querySelector<HTMLElement>("#agentBridgeAddressSummary")?.textContent).toBe("ws://127.0.0.1:18492");

    host.querySelector<HTMLButtonElement>("#agentBridgeAddressBtn")!.click();
    const input = host.querySelector<HTMLInputElement>("#agentBridgeUrl")!;
    const view = host.querySelector<HTMLElement>("#agentBridgeAddressView")!;
    const agentView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAgent")!;
    const navBar = host.querySelector<HTMLElement>(".biliscript-settings-nav-bar")!;
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;
    expect(view.hidden).toBe(false);
    expect(agentView.hidden).toBe(true);
    expect(navBar.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("连接地址");
    expect(input.value).toBe("ws://127.0.0.1:18492");

    input.value = "ws://127.0.0.1:19000";
    host.querySelector<HTMLButtonElement>("#agentBridgeTestBtn")!.click();
    await waitForFast(() => expect(host.querySelector("#agentBridgeAddressStatus")?.textContent).toBe("连接成功"));
    expect(sent).toContainEqual({ type: "agent-bridge-test", url: "ws://127.0.0.1:19000" });
    expect(sent.some((message) => message.type === "save-settings")).toBe(false);

    host.querySelector<HTMLButtonElement>("#agentBridgeSaveBtn")!.click();
    await waitForFast(() => {
      expect(sent).toContainEqual({ type: "save-settings", settings: { agentBridgeUrl: "ws://127.0.0.1:19000" } });
    });
    expect(host.querySelector<HTMLElement>("#agentBridgeAddressSummary")?.textContent).toBe("ws://127.0.0.1:19000");

    input.value = "https://example.com/agent";
    host.querySelector<HTMLButtonElement>("#agentBridgeTestBtn")!.click();
    expect(host.querySelector("#agentBridgeAddressStatus")?.textContent).toContain("本机 WebSocket 地址");
    expect(sent.filter((message) => message.type === "agent-bridge-test")).toHaveLength(1);

    host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!.click();
    const cancelBtn = await waitForFast(() => {
      const el = document.querySelector<HTMLButtonElement>(".confirm-dialog-cancel");
      if (!el) throw new Error("未弹出未保存确认弹窗");
      return el;
    });
    expect(view.hidden).toBe(false);
    cancelBtn.click();
    await waitForFast(() => expect(document.querySelector(".confirm-dialog")).toBeNull());
    expect(view.hidden).toBe(false);
    expect(input.value).toBe("https://example.com/agent");

    host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!.click();
    const confirmBtn = await waitForFast(() => {
      const el = document.querySelector<HTMLButtonElement>(".confirm-dialog-confirm-danger");
      if (!el) throw new Error("未弹出未保存确认弹窗");
      return el;
    });
    confirmBtn.click();
    await waitForFast(() => expect(view.hidden).toBe(true));
    expect(agentView.hidden).toBe(false);
    expect(navBar.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("外部连接");
    expect(input.value).toBe("ws://127.0.0.1:19000");
  });

  it("输入 localhost 与 [::1] 测试和保存时归一为 127.0.0.1，并拒绝非法协议、非回环与缺失端口", async () => {
    const { host, sent } = await mountPanel({
      "agent-bridge-test": () => ({ ok: true, connected: true })
    });
    host.querySelector<HTMLButtonElement>("#agentBridgeAddressBtn")!.click();
    const input = host.querySelector<HTMLInputElement>("#agentBridgeUrl")!;
    const status = host.querySelector<HTMLElement>("#agentBridgeAddressStatus")!;

    input.value = "ws://localhost:19000";
    host.querySelector<HTMLButtonElement>("#agentBridgeTestBtn")!.click();
    await waitForFast(() => expect(status.textContent).toBe("连接成功"));
    expect(input.value).toBe("ws://127.0.0.1:19000");
    expect(sent).toContainEqual({ type: "agent-bridge-test", url: "ws://127.0.0.1:19000" });

    input.value = "ws://[::1]:19001";
    host.querySelector<HTMLButtonElement>("#agentBridgeSaveBtn")!.click();
    await waitForFast(() => {
      expect(sent).toContainEqual({ type: "save-settings", settings: { agentBridgeUrl: "ws://127.0.0.1:19001" } });
    });
    expect(input.value).toBe("ws://127.0.0.1:19001");
    expect(status.textContent).toBe("已保存");

    input.value = "wss://localhost:19001";
    host.querySelector<HTMLButtonElement>("#agentBridgeSaveBtn")!.click();
    expect(status.dataset.error).toBe("true");
    expect(status.textContent).toContain("带端口的本机 WebSocket 地址");

    input.value = "ws://192.168.1.5:19001";
    host.querySelector<HTMLButtonElement>("#agentBridgeTestBtn")!.click();
    expect(status.dataset.error).toBe("true");
    expect(status.textContent).toContain("本机 WebSocket 地址");

    input.value = "ws://localhost";
    host.querySelector<HTMLButtonElement>("#agentBridgeSaveBtn")!.click();
    expect(status.dataset.error).toBe("true");
    expect(status.textContent).toContain("带端口");

    expect(sent.filter((message) => message.type === "agent-bridge-test")).toHaveLength(1);
    expect(sent.filter((message) => message.type === "save-settings")).toHaveLength(1);
  });

  it("精简本地 Agent 设置卡片次级说明，保留开关、连接操作与地址入口", async () => {
    const { host } = await mountPanel();
    const card = host.querySelector<HTMLElement>('[data-settings-section="agent"] .biliscript-agent-bridge-card')!;
    expect(card).not.toBeNull();
    expect(card.querySelector("p")).toBeNull();
    expect(card.textContent).not.toContain("远程操控 BiliScript");
    expect(card.querySelector("#enableAgentBridge")).not.toBeNull();
    expect(card.querySelector("#agentBridgeConnectBtn")).not.toBeNull();
    expect(card.querySelector("#agentBridgeAddressBtn")).not.toBeNull();
  });

  it("失败 Prompt 对自定义端口附带 CLI 环境变量", async () => {
    await mountPanel({
      "get-settings": () => ({ ok: true, settings: { agentBridgeUrl: "ws://127.0.0.1:19000" } }),
      "agent-bridge-connect": () => ({ ok: true, connected: false })
    });
    document.querySelector<HTMLButtonElement>("#agentBridgeConnectBtn")!.click();

    const prompt = await waitForFast(() => {
      const element = document.querySelector<HTMLTextAreaElement>(".agent-bridge-install-prompt");
      if (!element) throw new Error("安装 Prompt 弹窗未打开");
      return element;
    });
    expect(prompt.value).toContain("$env:BILISCRIPT_BRIDGE_PORT='19000'; irm ");
    document.querySelector<HTMLButtonElement>(".agent-bridge-install-close")!.click();
  });

  it("复制指令后播报 role=status 并延时复位，重复点击重置计时且不禁用按钮", async () => {
    vi.useFakeTimers();
    await mountPanel({
      "agent-bridge-connect": () => ({ ok: true, connected: false })
    });
    document.querySelector<HTMLButtonElement>("#agentBridgeConnectBtn")!.click();

    await waitForFast(() => {
      expect(document.querySelector(".agent-bridge-install-dialog")).not.toBeNull();
    });

    const copyButton = document.querySelector<HTMLButtonElement>('[data-agent-install-action="copy"]')!;
    const status = document.querySelector<HTMLElement>('.agent-bridge-install-dialog [role="status"]')!;
    const prompt = document.querySelector<HTMLTextAreaElement>(".agent-bridge-install-prompt")!;
    expect(copyButton.textContent).toBe("复制指令");
    expect(status.textContent).toBe("");

    copyButton.click();
    await waitForFast(() => expect(clipboardWrite).toHaveBeenCalledTimes(1));
    expect(clipboardWrite).toHaveBeenLastCalledWith(prompt.value);
    expect(copyButton.textContent).toBe("已复制");
    expect(copyButton.disabled).toBe(false);
    expect(status.textContent).toContain("已复制");

    await vi.advanceTimersByTimeAsync(1500);
    expect(copyButton.textContent).toBe("已复制");

    copyButton.click();
    await waitForFast(() => expect(clipboardWrite).toHaveBeenCalledTimes(2));
    expect(copyButton.disabled).toBe(false);
    expect(copyButton.textContent).toBe("已复制");

    await vi.advanceTimersByTimeAsync(1500);
    expect(copyButton.textContent).toBe("已复制");

    await vi.advanceTimersByTimeAsync(600);
    expect(copyButton.textContent).toBe("复制指令");
    expect(status.textContent).toBe("");
    document.querySelector<HTMLButtonElement>(".agent-bridge-install-close")!.click();
  });

  it("剪贴板写入被拒时选中文本、提示手动复制并向 status 区域播报失败", async () => {
    clipboardWrite.mockRejectedValueOnce(new Error("NotAllowedError"));
    await mountPanel({
      "agent-bridge-connect": () => ({ ok: true, connected: false })
    });
    document.querySelector<HTMLButtonElement>("#agentBridgeConnectBtn")!.click();

    await waitForFast(() => {
      expect(document.querySelector(".agent-bridge-install-dialog")).not.toBeNull();
    });

    const copyButton = document.querySelector<HTMLButtonElement>('[data-agent-install-action="copy"]')!;
    const status = document.querySelector<HTMLElement>('.agent-bridge-install-dialog [role="status"]')!;
    const prompt = document.querySelector<HTMLTextAreaElement>(".agent-bridge-install-prompt")!;

    copyButton.click();
    await waitForFast(() => expect(copyButton.textContent).toBe("请手动复制"));
    expect(copyButton.disabled).toBe(false);
    expect(document.activeElement).toBe(prompt);
    expect(prompt.selectionStart).toBe(0);
    expect(prompt.selectionEnd).toBe(prompt.value.length);
    expect(status.textContent).toContain("复制失败");
    expect(status.textContent).toContain("手动复制");
    document.querySelector<HTMLButtonElement>(".agent-bridge-install-close")!.click();
  });

  it("按宿主系统生成 Windows / macOS / Linux 安装 Prompt（含默认与自定义端口）", async () => {

    setHostPlatform({ uaDataPlatform: "macOS", platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)" });
    const macDefault = buildAgentBridgeInstallPrompt("ws://127.0.0.1:18492");
    const macCustom = buildAgentBridgeInstallPrompt("ws://127.0.0.1:19000");
    expect(macDefault).toContain("macOS 宿主机");
    expect(macDefault).toContain("非沙箱、非容器");
    expect(macDefault).toContain("curl -fsSL https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.sh | sh");
    expect(macDefault).not.toContain("BILISCRIPT_BRIDGE_PORT");
    expect(macDefault.length).toBeLessThan(300);
    expect(macCustom).toContain("curl -fsSL https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.sh | BILISCRIPT_BRIDGE_PORT=19000 sh");
    expect(macCustom.length).toBeLessThan(300);

    setHostPlatform({ uaDataPlatform: "Linux", platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" });
    const linuxDefault = buildAgentBridgeInstallPrompt("ws://127.0.0.1:18492");
    const linuxCustom = buildAgentBridgeInstallPrompt("ws://127.0.0.1:19000");
    expect(linuxDefault).toContain("Linux 宿主机");
    expect(linuxDefault).toContain("非沙箱、非容器");
    expect(linuxDefault).toContain("curl -fsSL https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.sh | sh");
    expect(linuxDefault.length).toBeLessThan(300);
    expect(linuxCustom).toContain("BILISCRIPT_BRIDGE_PORT=19000 sh");
    expect(linuxCustom.length).toBeLessThan(300);

    await mountPanel({
      "get-settings": () => ({ ok: true, settings: { agentBridgeUrl: "ws://127.0.0.1:19000" } }),
      "agent-bridge-connect": () => ({ ok: true, connected: false })
    });
    document.querySelector<HTMLButtonElement>("#agentBridgeConnectBtn")!.click();
    const dialogPrompt = await waitForFast(() => {
      const element = document.querySelector<HTMLTextAreaElement>(".agent-bridge-install-prompt");
      if (!element) throw new Error("安装 Prompt 弹窗未打开");
      return element;
    });
    expect(dialogPrompt.value).toBe(linuxCustom);
    document.querySelector<HTMLButtonElement>(".agent-bridge-install-close")!.click();
  });

  it("按宿主系统生成 MCP 配置与前置安装命令（默认端口无多余 env，自定义端口自动注入）", () => {
    const winDefault = buildAgentBridgeMcpConfig("ws://127.0.0.1:18492", "windows");
    expect(winDefault.installCommand).toBe("irm https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.ps1 | iex");
    const winDefaultParsed = JSON.parse(winDefault.configJson);
    expect(winDefaultParsed).toEqual({
      mcpServers: {
        biliscript: {
          command: "node",
          args: ["C:\\Users\\<你的用户名>\\.agents\\skills\\biliscript\\scripts\\biliscript.mjs", "mcp"]
        }
      }
    });
    expect("env" in winDefaultParsed.mcpServers.biliscript).toBe(false);

    const winCustom = buildAgentBridgeMcpConfig("ws://127.0.0.1:19000", "windows");
    expect(winCustom.installCommand).toBe("$env:BILISCRIPT_BRIDGE_PORT='19000'; irm https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.ps1 | iex");
    expect(JSON.parse(winCustom.configJson).mcpServers.biliscript.env).toEqual({
      BILISCRIPT_BRIDGE_PORT: "19000"
    });

    const macDefault = buildAgentBridgeMcpConfig("ws://127.0.0.1:18492", "macos");
    expect(macDefault.installCommand).toBe("curl -fsSL https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.sh | sh");
    expect(JSON.parse(macDefault.configJson)).toEqual({
      mcpServers: {
        biliscript: {
          command: "node",
          args: ["/Users/<你的用户名>/.agents/skills/biliscript/scripts/biliscript.mjs", "mcp"]
        }
      }
    });

    const linuxCustom = buildAgentBridgeMcpConfig("ws://127.0.0.1:19000", "linux");
    expect(linuxCustom.installCommand).toBe("curl -fsSL https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.sh | BILISCRIPT_BRIDGE_PORT=19000 sh");
    expect(JSON.parse(linuxCustom.configJson)).toEqual({
      mcpServers: {
        biliscript: {
          command: "node",
          args: ["/home/<你的用户名>/.agents/skills/biliscript/scripts/biliscript.mjs", "mcp"],
          env: {
            BILISCRIPT_BRIDGE_PORT: "19000"
          }
        }
      }
    });
  });

  it("引导弹窗默认选中 Skill 标签，支持点击与键盘方向键/Home/End 切换至 MCP 并正确复制与播报", async () => {
    await mountPanel({
      "get-settings": () => ({ ok: true, settings: { agentBridgeUrl: "ws://127.0.0.1:19000" } }),
      "agent-bridge-connect": () => ({ ok: true, connected: false })
    });
    document.querySelector<HTMLButtonElement>("#agentBridgeConnectBtn")!.click();

    await waitForFast(() => {
      expect(document.querySelector(".agent-bridge-install-dialog")).not.toBeNull();
    });

    const tablist = document.querySelector<HTMLElement>('.agent-bridge-install-dialog [role="tablist"]')!;
    const skillTab = document.querySelector<HTMLButtonElement>('[data-agent-install-tab="skill"]')!;
    const mcpTab = document.querySelector<HTMLButtonElement>('[data-agent-install-tab="mcp"]')!;
    const dshTab = document.querySelector<HTMLButtonElement>('[data-agent-install-tab="dsh"]')!;
    const skillPanel = document.querySelector<HTMLElement>('[data-agent-install-panel="skill"]')!;
    const mcpPanel = document.querySelector<HTMLElement>('[data-agent-install-panel="mcp"]')!;
    const dshPanel = document.querySelector<HTMLElement>('[data-agent-install-panel="dsh"]')!;
    const note = document.querySelector<HTMLElement>(".agent-bridge-install-note")!;
    const status = document.querySelector<HTMLElement>('.agent-bridge-install-dialog [role="status"]')!;

    expect(tablist).not.toBeNull();
    expect(skillTab.getAttribute("aria-selected")).toBe("true");
    expect(skillTab.tabIndex).toBe(0);
    expect(mcpTab.getAttribute("aria-selected")).toBe("false");
    expect(mcpTab.tabIndex).toBe(-1);
    expect(dshTab.getAttribute("aria-selected")).toBe("false");
    expect(dshTab.tabIndex).toBe(-1);
    expect(skillPanel.hidden).toBe(false);
    expect(mcpPanel.hidden).toBe(true);
    expect(dshPanel.hidden).toBe(true);
    expect(note.textContent).toContain("仅需启用 DSH 插件、Skill 或 MCP 其一");
    expect(document.querySelector(".agent-bridge-install-dialog .confirm-dialog-foot")).toBeNull();

    skillTab.focus();
    tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(mcpTab.getAttribute("aria-selected")).toBe("true");
    expect(mcpTab.tabIndex).toBe(0);
    expect(skillTab.getAttribute("aria-selected")).toBe("false");
    expect(skillTab.tabIndex).toBe(-1);
    expect(skillPanel.hidden).toBe(true);
    expect(mcpPanel.hidden).toBe(false);
    expect(dshPanel.hidden).toBe(true);
    expect(document.activeElement).toBe(mcpTab);

    const mcpTextarea = document.querySelector<HTMLTextAreaElement>(".agent-bridge-install-mcp-config")!;
    const parsedMcp = JSON.parse(mcpTextarea.value);
    expect(parsedMcp.mcpServers.biliscript.command).toBe("node");
    expect(parsedMcp.mcpServers.biliscript.args.at(-1)).toBe("mcp");
    expect(parsedMcp.mcpServers.biliscript.env).toEqual({ BILISCRIPT_BRIDGE_PORT: "19000" });

    const timeoutHint = mcpPanel.querySelector<HTMLElement>(".agent-bridge-install-timeout-hint")!;
    expect(timeoutHint).not.toBeNull();
    expect(timeoutHint.textContent).toContain("tool_timeout_sec");
    expect(timeoutHint.textContent).toContain("startup_timeout_sec");
    expect(timeoutHint.textContent).toContain("180s");
    expect(timeoutHint.textContent).toContain("95s");

    const copyMcpBtn = document.querySelector<HTMLButtonElement>('[data-agent-install-action="copy-mcp"]')!;
    copyMcpBtn.click();
    await waitForFast(() => expect(clipboardWrite).toHaveBeenCalledWith(mcpTextarea.value));
    expect(copyMcpBtn.textContent).toBe("已复制");
    expect(status.textContent).toContain("已复制 MCP 配置");

    tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    expect(skillTab.getAttribute("aria-selected")).toBe("true");
    expect(skillPanel.hidden).toBe(false);
    expect(mcpPanel.hidden).toBe(true);
    expect(dshPanel.hidden).toBe(true);
    expect(document.activeElement).toBe(skillTab);

    tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    expect(dshTab.getAttribute("aria-selected")).toBe("true");
    expect(dshPanel.hidden).toBe(false);
    expect(document.activeElement).toBe(dshTab);

    const dshPkgInput = document.querySelector<HTMLInputElement>(".agent-bridge-install-dsh-pkg")!;
    const dshPromptTextarea = document.querySelector<HTMLTextAreaElement>(".agent-bridge-install-dsh-prompt")!;
    expect(dshPkgInput.classList.contains("agent-bridge-install-cmd")).toBe(true);
    expect(dshPromptTextarea.classList.contains("agent-bridge-install-prompt")).toBe(true);
    expect(dshPkgInput.value).toBe("github:Edmund724/BiliScript#path:/packages/dsh-plugin");
    expect(dshPromptTextarea.value).toContain("github:Edmund724/BiliScript#path:/packages/dsh-plugin");
    expect(dshPromptTextarea.value).toContain("19000");

    const copyDshPkgBtn = document.querySelector<HTMLButtonElement>('[data-agent-install-action="copy-dsh-pkg"]')!;
    copyDshPkgBtn.click();
    await waitForFast(() => expect(clipboardWrite).toHaveBeenLastCalledWith("github:Edmund724/BiliScript#path:/packages/dsh-plugin"));
    expect(status.textContent).toContain("已复制 DSH 插件安装地址");

    const copyDshPromptBtn = document.querySelector<HTMLButtonElement>('[data-agent-install-action="copy-dsh-prompt"]')!;
    copyDshPromptBtn.click();
    await waitForFast(() => expect(clipboardWrite).toHaveBeenLastCalledWith(dshPromptTextarea.value));
    expect(status.textContent).toContain("已复制 DSH 安装指令");

    tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    expect(mcpTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(mcpTab);

    tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    expect(skillTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(skillTab);

    mcpTab.click();
    expect(mcpTab.getAttribute("aria-selected")).toBe("true");
    expect(mcpPanel.hidden).toBe(false);

    const cmdInput = document.querySelector<HTMLInputElement>(".agent-bridge-install-cmd")!;
    const copyCmdBtn = document.querySelector<HTMLButtonElement>('[data-agent-install-action="copy-mcp-command"]')!;
    copyCmdBtn.click();
    await waitForFast(() => expect(clipboardWrite).toHaveBeenLastCalledWith(cmdInput.value));
    expect(copyCmdBtn.textContent).toBe("已复制");
    expect(status.textContent).toContain("已复制前置安装命令");

    clipboardWrite.mockRejectedValueOnce(new Error("NotAllowedError"));
    copyMcpBtn.click();
    await waitForFast(() => expect(copyMcpBtn.textContent).toBe("请手动复制"));
    expect(document.activeElement).toBe(mcpTextarea);
    expect(mcpTextarea.selectionStart).toBe(0);
    expect(mcpTextarea.selectionEnd).toBe(mcpTextarea.value.length);
    expect(status.textContent).toContain("复制失败");

    const dshDefault = buildAgentBridgeDshConfig("ws://127.0.0.1:18492");
    expect(dshDefault.installSource).toBe("github:Edmund724/BiliScript#path:/packages/dsh-plugin");
    expect(dshDefault.installPrompt).not.toContain("port 设为");

    document.querySelector<HTMLButtonElement>(".agent-bridge-install-close")!.click();
  });

  it("切换标签或关闭弹窗时清理 copyTimer 并复位复制反馈状态", async () => {
    vi.useFakeTimers();
    await mountPanel({
      "agent-bridge-connect": () => ({ ok: true, connected: false })
    });
    document.querySelector<HTMLButtonElement>("#agentBridgeConnectBtn")!.click();

    await waitForFast(() => {
      expect(document.querySelector(".agent-bridge-install-dialog")).not.toBeNull();
    });

    const mcpTab = document.querySelector<HTMLButtonElement>('[data-agent-install-tab="mcp"]')!;
    const copyPromptBtn = document.querySelector<HTMLButtonElement>('[data-agent-install-action="copy"]')!;
    const copyMcpBtn = document.querySelector<HTMLButtonElement>('[data-agent-install-action="copy-mcp"]')!;
    const status = document.querySelector<HTMLElement>('.agent-bridge-install-dialog [role="status"]')!;

    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");

    copyPromptBtn.click();
    await waitForFast(() => expect(copyPromptBtn.textContent).toBe("已复制"));
    const skillCopyTimerId = setTimeoutSpy.mock.results.at(-1)?.value;
    expect(skillCopyTimerId).toBeDefined();

    mcpTab.click();
    expect(clearTimeoutSpy).toHaveBeenCalledWith(skillCopyTimerId);
    expect(copyPromptBtn.textContent).toBe("复制指令");
    expect(status.textContent).toBe("");

    const mcpTextarea = document.querySelector<HTMLTextAreaElement>(".agent-bridge-install-mcp-config")!;
    expect("env" in JSON.parse(mcpTextarea.value).mcpServers.biliscript).toBe(false);

    copyMcpBtn.click();
    await waitForFast(() => expect(copyMcpBtn.textContent).toBe("已复制"));
    const mcpCopyTimerId = setTimeoutSpy.mock.results.at(-1)?.value;
    expect(mcpCopyTimerId).toBeDefined();

    document.querySelector<HTMLButtonElement>(".agent-bridge-install-close")!.click();
    expect(clearTimeoutSpy).toHaveBeenCalledWith(mcpCopyTimerId);

    await vi.advanceTimersByTimeAsync(5000);
    expect(document.querySelector(".agent-bridge-install-dialog")).toBeNull();
  });

  it("开启本地 Agent 开关时申请 ws://127.0.0.1/* 权限，被拒时回退开关与内存态且不落盘", async () => {
    const { host, sent } = await mountPanel({
      "request-provider-origins": () => ({ ok: false, error: "用户拒绝授权" })
    });
    const toggle = host.querySelector<HTMLInputElement>("#enableAgentBridge")!;
    const status = host.querySelector<HTMLElement>("#biliscriptSettingsStatus")!;
    expect(toggle.checked).toBe(false);
    expect(state.settings.enableAgentBridge).toBe(false);

    toggle.click();
    await waitForFast(() => {
      expect(sent).toContainEqual({
        type: "request-provider-origins",
        baseUrls: ["ws://127.0.0.1/*"]
      });
    });
    await waitForFast(() => expect(toggle.checked).toBe(false));
    expect(state.settings.enableAgentBridge).toBe(false);
    expect(status.textContent).toBe("用户拒绝授权");
    expect(status.dataset.error).toBe("true");
    expect(sent.some((message) => message.type === "save-settings")).toBe(false);
  });

  it("不展示握手令牌输入框；检测到未配对时弹出 4 位配对码弹窗并完成配对", async () => {
    let attempts = 0;
    const { host, sent } = await mountPanel({
      "agent-bridge-connect": () => ({
        ok: true,
        connected: false,
        needsPairing: true,
        pairingWindowOpen: true
      }),
      "agent-bridge-pair": (message) => {
        attempts += 1;
        if (message.code !== "4829") {
          return { ok: true, connected: false, reason: "invalid-code", attemptsLeft: 2, error: "配对码不正确，还剩 2 次机会" };
        }
        return { ok: true, connected: true };
      },
      "agent-bridge-test": () => ({
        ok: true,
        connected: false,
        needsPairing: true,
        pairingWindowOpen: false
      })
    });

    expect(host.querySelector("#agentBridgeToken")).toBeNull();

    const connectBtn = host.querySelector<HTMLButtonElement>("#agentBridgeConnectBtn")!;
    const toggle = host.querySelector<HTMLInputElement>("#enableAgentBridge")!;
    connectBtn.click();

    await waitForFast(() => {
      expect(document.querySelector(".agent-bridge-pair-dialog")).not.toBeNull();
    });
    const pairHead = document.querySelector<HTMLElement>(".agent-bridge-pair-dialog .agent-bridge-pair-head")!;
    expect(pairHead.classList.contains("biliscript-subpage-nav-bar--close-only")).toBe(true);
    expect(pairHead.querySelector("h2")?.classList.contains("biliscript-subpage-nav-title")).toBe(true);
    expect(pairHead.querySelector(".agent-bridge-install-close")?.classList.contains("biliscript-subpage-nav-btn")).toBe(true);
    const input = document.querySelector<HTMLInputElement>(".agent-bridge-pair-input")!;
    const form = document.querySelector<HTMLFormElement>(".agent-bridge-pair-form")!;
    const status = document.querySelector<HTMLElement>(".agent-bridge-pair-status")!;

    input.value = "12a34";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(input.value).toBe("1234");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await waitForFast(() => expect(status.textContent).toBe("配对码不正确，还剩 2 次机会"));
    expect(document.querySelector(".agent-bridge-pair-dialog")).not.toBeNull();

    input.value = "4829";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await waitForFast(() => {
      expect(document.querySelector(".agent-bridge-pair-dialog")).toBeNull();
      expect(toggle.checked).toBe(true);
      expect(connectBtn.textContent).toBe("断开");
    });
    expect(attempts).toBe(2);
    expect(sent).toContainEqual({ type: "agent-bridge-pair", code: "4829" });
    expect(sent).toContainEqual({ type: "save-settings", settings: { enableAgentBridge: true } });

    host.querySelector<HTMLButtonElement>("#agentBridgeAddressBtn")!.click();
    host.querySelector<HTMLButtonElement>("#agentBridgeTestBtn")!.click();
    await waitForFast(() => {
      expect(host.querySelector<HTMLElement>("#agentBridgeAddressStatus")!.textContent).toContain("4 位配对码");
    });
  });

  it("连上旧版 Bridge 或 DSH 插件时直接提示重启或更新，不弹安装引导", async () => {
    const { host } = await mountPanel({
      "agent-bridge-connect": () => ({ ok: true, connected: false, bridgeOutdated: true }),
      "agent-bridge-test": () => ({ ok: true, connected: false, bridgeOutdated: true })
    });

    host.querySelector<HTMLButtonElement>("#agentBridgeConnectBtn")!.click();
    await waitForFast(() => {
      expect(host.querySelector<HTMLElement>("#biliscriptSettingsStatus")!.textContent).toContain("旧版 Bridge");
    });
    expect(document.querySelector(".agent-bridge-install-dialog")).toBeNull();
    expect(document.querySelector(".agent-bridge-pair-dialog")).toBeNull();

    host.querySelector<HTMLButtonElement>("#agentBridgeAddressBtn")!.click();
    host.querySelector<HTMLButtonElement>("#agentBridgeTestBtn")!.click();
    await waitForFast(() => {
      expect(host.querySelector<HTMLElement>("#agentBridgeAddressStatus")!.textContent).toContain("旧版 Bridge");
    });
  });

  it("连上带版本号的旧版 Bridge 时展示具体版本与协议及自动替换提示", async () => {
    const { host } = await mountPanel({
      "agent-bridge-connect": () => ({
        ok: true,
        connected: false,
        bridgeOutdated: true,
        bridgeVersion: "3.1.0",
        protocolVersion: 0
      }),
      "agent-bridge-test": () => ({
        ok: true,
        connected: false,
        bridgeOutdated: true,
        bridgeVersion: "3.1.0",
        protocolVersion: 0
      })
    });

    host.querySelector<HTMLButtonElement>("#agentBridgeConnectBtn")!.click();
    await waitForFast(() => {
      const text = host.querySelector<HTMLElement>("#biliscriptSettingsStatus")!.textContent!;
      expect(text).toContain("v3.1.0");
      expect(text).toContain("协议 v0");
      expect(text).toContain("自动替换");
    });
    expect(document.querySelector(".agent-bridge-install-dialog")).toBeNull();
  });

  it("语音转写设置页展示 B 站直播间权限状态并支持按需授权与撤销", async () => {
    let granted = false;
    const { host, sent } = await mountPanel({
      "check-provider-origin": ({ origin }) => ({ granted: granted && origin === "https://live.bilibili.com/*" }),
      "request-provider-origins": () => {
        granted = true;
        return { ok: true };
      },
      "revoke-provider-origin": () => {
        granted = false;
        return { origins: ["https://live.bilibili.com/*"], revoked: true };
      }
    });

    await openSettingsSection("asr");
    const statusEl = host.querySelector<HTMLElement>("#liveRoomPermissionStatus")!;
    const btn = host.querySelector<HTMLButtonElement>("#liveRoomPermissionBtn")!;
    await waitForFast(() => expect(statusEl.textContent).toBe("未授权"));
    expect(btn.textContent).toBe("授权直播间");

    btn.click();
    await waitForFast(() => expect(statusEl.textContent).toBe("已授权"));
    expect(btn.textContent).toBe("取消授权");
    expect(sent).toContainEqual({
      type: "request-provider-origins",
      baseUrls: ["https://live.bilibili.com/*"]
    });

    btn.click();
    await waitForFast(() => expect(statusEl.textContent).toBe("未授权"));
    expect(btn.textContent).toBe("授权直播间");
    expect(sent).toContainEqual({
      type: "revoke-provider-origin",
      origin: "https://live.bilibili.com/*"
    });
  });

  it("诊断状态卡复用诊断语义展示异常排障建议、脱敏文本并支持重新诊断", async () => {
    let statusCalls = 0;
    const { host } = await mountPanel({
      "agent-bridge-status": () => {
        statusCalls += 1;
        return {
          ok: true,
          connected: false,
          diagnostics: [
            {
              id: "port",
              group: "连接与进程",
              label: "端口状态",
              status: "error",
              summary: "端口 18492 冲突 Authorization: Bearer secretTokenValue999",
              repairHint: "请更换端口，示例 sk-proj-shouldNotLeak12345678"
            },
            {
              id: "daemon",
              group: "连接与进程",
              label: "Daemon 与版本",
              status: "skip",
              summary: "因端口冲突跳过"
            },
            {
              id: "asr",
              group: "能力与外部服务",
              label: "语音识别 (ASR)",
              status: "ok",
              summary: "已就绪"
            }
          ]
        };
      }
    });

    await waitForFast(() => {
      expect(host.querySelectorAll(".biliscript-agent-diag-row")).toHaveLength(3);
    });
    const section = host.querySelector<HTMLElement>("#agentBridgeDiagSection")!;
    const summary = host.querySelector<HTMLElement>("#agentBridgeDiagSummary")!;
    const listText = host.querySelector<HTMLElement>("#agentBridgeDiagList")!.textContent!;
    expect(summary.textContent).toBe("1 项异常");
    expect(summary.dataset.state).toBe("error");
    expect(section.querySelector(".biliscript-agent-diag-dot")?.classList.contains("provider-row-dot")).toBe(true);
    expect(listText).toContain("端口 18492 冲突");
    expect(listText).toContain("请更换端口");
    expect(listText).not.toContain("secretTokenValue999");
    expect(listText).not.toContain("sk-proj-shouldNotLeak12345678");
    expect(listText).toContain("[redacted]");

    const beforeRefresh = statusCalls;
    host.querySelector<HTMLButtonElement>("#agentBridgeDiagRefreshBtn")!.click();
    await waitForFast(() => expect(statusCalls).toBe(beforeRefresh + 1));
  });

  it("安装弹窗提供 7 款 AI 编程工具分组配置、反映自定义端口并支持复制 doctor 命令", async () => {
    const configs = buildAgentBridgeToolConfigs("ws://127.0.0.1:19000", "linux");
    expect(configs.map((item) => item.id)).toEqual([
      "dsh",
      "pi",
      "antigravity",
      "codex",
      "opencode",
      "kimi-code",
      "minimax-code"
    ]);
    const byId = Object.fromEntries(configs.map((item) => [item.id, item]));
    expect(byId.dsh.recommendedMode).toBe("dsh");
    expect(byId.pi.recommendedMode).toBe("cli");
    expect(byId.antigravity.recommendedMode).toBe("mcp");
    for (const dual of ["codex", "opencode", "kimi-code", "minimax-code"]) {
      expect(byId[dual].modes).toEqual(["cli", "mcp"]);
    }
    expect(byId.codex.snippets.mcp).toContain("19000");
    expect(byId.antigravity.doctorCommand).toBe("npx -y biliscript doctor --port 19000");

    await mountPanel({
      "get-settings": () => ({ ok: true, settings: { agentBridgeUrl: "ws://127.0.0.1:19000" } }),
      "agent-bridge-connect": () => ({ ok: true, connected: false })
    });
    document.querySelector<HTMLButtonElement>("#agentBridgeConnectBtn")!.click();
    await waitForFast(() => {
      expect(document.querySelector(".agent-bridge-install-dialog")).not.toBeNull();
    });

    const select = document.querySelector<HTMLSelectElement>("#agentBridgeToolSelect")!;
    expect(select.dataset.customSelectInitialized).toBe("1");
    expect(select.closest(".custom-select-wrapper")).not.toBeNull();
    expect(Array.from(select.options).map((o) => o.value)).toEqual([
      "dsh",
      "pi",
      "antigravity",
      "codex",
      "opencode",
      "kimi-code",
      "minimax-code"
    ]);
    select.value = "codex";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    const snippet = document.querySelector<HTMLTextAreaElement>(".agent-bridge-install-tool-snippet")!;
    expect(snippet.value).toContain("npx -y biliscript");
    expect(snippet.value).toContain("19000");

    const copyDoctorBtn = document.querySelector<HTMLButtonElement>('[data-agent-install-action="copy-doctor"]')!;
    copyDoctorBtn.click();
    await waitForFast(() => {
      expect(clipboardWrite).toHaveBeenCalledWith("npx -y biliscript doctor --port 19000");
    });
    document.querySelector<HTMLButtonElement>(".agent-bridge-install-close")!.click();
  });
});
