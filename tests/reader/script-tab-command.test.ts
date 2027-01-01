import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, resetModuleState, setLocationUrl } from "../setup.js";

const settingsPanelMocks = vi.hoisted(() => ({
  renderReaderSettingsPanel: vi.fn(),
  openLiveSettings: vi.fn(),
  openAppearanceSettings: vi.fn()
}));

vi.mock("../../apps/extension/src/ui/settings-panel.js", () => settingsPanelMocks);

vi.mock("../../apps/extension/src/reader/chat/lazy-tab.js", () => ({
  ensureReaderChatTab: vi.fn(),
  isReaderChatTabLoaded: vi.fn(() => false)
}));
vi.mock("../../apps/extension/src/reader/lazy-reader.js", () => ({
  ensureReaderDomain: vi.fn()
}));
vi.mock("../../apps/extension/src/bilibili/reader-url.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../apps/extension/src/bilibili/reader-url.js")>();
  return { ...actual, replaceReaderModeUrl: vi.fn() };
});

type Modules = {
  requestUiCommand: typeof import("../../apps/extension/src/reader/event-bus.js").requestUiCommand;
  activateScriptTab: typeof import("../../apps/extension/src/reader/script-tab-activation.js").activateScriptTab;
  ensureReaderChatTab: typeof import("../../apps/extension/src/reader/chat/lazy-tab.js").ensureReaderChatTab;
  ensureReaderDomain: typeof import("../../apps/extension/src/reader/lazy-reader.js").ensureReaderDomain;
  isReadingSubtitleBodyVisible: typeof import("@biliscript/reader/state/tab-state").isReadingSubtitleBodyVisible;
  state: typeof import("@biliscript/reader/state/page-state").state;
  transitionReaderShell: typeof import("@biliscript/reader/state/page-state").transitionReaderShell;
  ids: typeof import("@biliscript/reader/shared/dom-ids").ids;
  uiRenderer: typeof import("../../apps/extension/src/ui/ui-renderer.js");
};

let m: Modules;
let chatActivated: ReturnType<typeof vi.fn>;
let ensureOverviewTab: ReturnType<typeof vi.fn>;

function tabButton(name: "Subtitle" | "Overview" | "Chat") {
  return document.getElementById(m.ids[`readingTab${name}`]) as HTMLElement;
}

function tabBody(name: "Subtitle" | "Overview" | "Chat") {
  return document.getElementById(m.ids[`readingTabBody${name}`]) as HTMLElement;
}

function expectTabActive(name: "Subtitle" | "Overview" | "Chat", active: boolean) {
  expect(tabBody(name).classList.contains("is-active"), `${name} body is-active`).toBe(active);
  expect(tabBody(name).hasAttribute("hidden"), `${name} body hidden`).toBe(!active);
  if (name === "Chat") {
    expect(tabButton(name).hidden).toBe(active);
    return;
  }
  expect(tabButton(name).getAttribute("aria-pressed")).toBe(String(active));
}

beforeEach(async () => {
  resetModuleState();
  setLocationUrl(NORMAL_PAGE_URL);
  document.body.innerHTML = "";
  vi.mocked(chrome.storage.local.set).mockReset().mockResolvedValue(undefined);

  const readerBus = await import("../../apps/extension/src/reader/event-bus.js");
  const activation = await import("../../apps/extension/src/reader/script-tab-activation.js");
  const lazyChatTab = await import("../../apps/extension/src/reader/chat/lazy-tab.js");
  const lazyReader = await import("../../apps/extension/src/reader/lazy-reader.js");
  const { ids } = await import("@biliscript/reader/shared/dom-ids");
  const readerState = await import("@biliscript/reader/state/tab-state");
  const coreState = await import("@biliscript/reader/state/page-state");
  const uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");

  m = {
    requestUiCommand: readerBus.requestUiCommand,
    activateScriptTab: activation.activateScriptTab,
    ensureReaderChatTab: lazyChatTab.ensureReaderChatTab,
    ensureReaderDomain: lazyReader.ensureReaderDomain,
    isReadingSubtitleBodyVisible: readerState.isReadingSubtitleBodyVisible,
    state: coreState.state,
    transitionReaderShell: coreState.transitionReaderShell,
    ids,
    uiRenderer
  };

  uiRenderer.ensureUiReady({ forceRecreate: true });

  chatActivated = vi.fn(async () => {});
  (m.ensureReaderChatTab as ReturnType<typeof vi.fn>).mockImplementation(async () => ({
    ensureChatTabActivated: chatActivated,
    runQuickActionPrompt: vi.fn(async () => true),
    closeChatSession: vi.fn()
  }));
  ensureOverviewTab = vi.fn();
  (m.ensureReaderDomain as ReturnType<typeof vi.fn>).mockResolvedValue({
    enterReaderMode: vi.fn(async () => {}),
    closeReadingView: vi.fn(),
    ensureReaderOverviewTab: ensureOverviewTab
  });
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("壳命令 project-tab（纯 DOM 投影）", () => {
  it("投影三通道：概览 tab 激活，其余收起；不做二级激活", () => {
    m.requestUiCommand("project-tab", { tab: "overview" });

    expectTabActive("Overview", true);
    expectTabActive("Subtitle", false);
    expectTabActive("Chat", false);
    expect(ensureOverviewTab).not.toHaveBeenCalled();
    expect(m.ensureReaderChatTab).not.toHaveBeenCalled();
  });

  it("投影是纯 DOM：不写状态位、不落盘（两者都收口在属主）", () => {
    m.transitionReaderShell("open");

    m.requestUiCommand("project-tab", { tab: "overview" });

    expectTabActive("Overview", true);
    expect(m.isReadingSubtitleBodyVisible()).toBe(false);
    expect(vi.mocked(chrome.storage.local.set)).not.toHaveBeenCalled();
  });

  it("非法载荷（未知标签/缺 payload）不动当前投影，也不激活二级链路", () => {
    m.requestUiCommand("project-tab", { tab: "overview" });
    expectTabActive("Overview", true);

    const sendRawUiCommand = m.requestUiCommand as (...args: unknown[]) => void;
    sendRawUiCommand("project-tab", { tab: "ghost" });
    sendRawUiCommand("project-tab", {});
    sendRawUiCommand("project-tab", null);

    expectTabActive("Overview", true);
    expect(m.ensureReaderChatTab).not.toHaveBeenCalled();
    expect(ensureOverviewTab).not.toHaveBeenCalled();
  });

  it("旧命令已退役：set-tab / set-tab:chat 不再动投影，也不激活二级链路", () => {
    const sendRawUiCommand = m.requestUiCommand as (...args: unknown[]) => void;
    sendRawUiCommand("set-tab", { tab: "overview" });
    sendRawUiCommand("set-tab:chat", { consumeIntent: false });

    expectTabActive("Subtitle", false);
    expectTabActive("Overview", false);
    expectTabActive("Chat", true);
    expect(m.ensureReaderChatTab).not.toHaveBeenCalled();
    expect(ensureOverviewTab).not.toHaveBeenCalled();
  });
});

describe("壳命令 open-settings", () => {
  it("展开设置抽屉并转发伴看定位目标", async () => {
    m.requestUiCommand("open-settings", { target: "gemini-key" });

    expect(m.state.reader.readingSettingsExpanded).toBe(true);
    await vi.waitFor(() => expect(settingsPanelMocks.openLiveSettings).toHaveBeenCalledWith("gemini-key"));
  });

  it("更多显示设置深链到外观分区", async () => {
    m.requestUiCommand("open-settings", { target: "appearance" });

    expect(m.state.reader.readingSettingsExpanded).toBe(true);
    await vi.waitFor(() => expect(settingsPanelMocks.openAppearanceSettings).toHaveBeenCalledTimes(1));
  });
});

describe("恢复链（属主 activateScriptTab，lifecycle.enterReaderMode 的持久值回灌）", () => {
  it("恢复概览：投影到概览 tab 并触发概览渲染/生成（二级激活与点击同款）", async () => {
    await m.activateScriptTab("overview", { persist: false });

    expectTabActive("Overview", true);
    expectTabActive("Subtitle", false);
    expect(ensureOverviewTab).toHaveBeenCalledTimes(1);
    expect(chatActivated).not.toHaveBeenCalled();
  });

  it("恢复对话：投影到对话 tab 并激活对话组合根（consumeIntent 默认 true）", async () => {
    await m.activateScriptTab("chat", { persist: false });

    expectTabActive("Chat", true);
    expect(chatActivated).toHaveBeenCalledWith({ consumeIntent: true });
    expect(ensureOverviewTab).not.toHaveBeenCalled();
  });

  it("恢复字幕：只投影，无二级激活", async () => {
    await m.activateScriptTab("subtitle", { persist: false });

    expectTabActive("Subtitle", true);
    expect(m.ensureReaderChatTab).not.toHaveBeenCalled();
    expect(ensureOverviewTab).not.toHaveBeenCalled();
  });

  it("恢复不写穿持久化（persist:false）；用户切换（默认）写穿同键", async () => {
    await m.activateScriptTab("overview", { persist: false });
    expect(vi.mocked(chrome.storage.local.set)).not.toHaveBeenCalled();

    await m.activateScriptTab("overview");
    expect(vi.mocked(chrome.storage.local.set)).toHaveBeenCalledWith({
      readerActiveScriptTab: "overview"
    });
  });
});
