import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mountPlayerChain, showReaderTab } from "../helpers/reader-skeleton.js";
import { callbackStyleSendMessage } from "../helpers/chrome-runtime-host.js";
import { createMemoryStorageArea, type ChromeHostStorageArea } from "../helpers/memory-storage-area.js";
import type { TestState } from "./reader-test-env.js";

const { gatewayMock, gatewayCoreMock } = vi.hoisted(() => ({
  gatewayMock: {
    getCurrentAid: vi.fn(() => 0),
    fetchHotComments: vi.fn(async () => [])
  },
  gatewayCoreMock: {
    bgFetchJson: vi.fn(),
    isBiliUrl: vi.fn(() => true)
  }
}));

vi.mock("../../apps/extension/src/bilibili/gateway.js", () => ({
  getCurrentAid: gatewayMock.getCurrentAid,
  fetchHotComments: gatewayMock.fetchHotComments
}));
vi.mock("../../apps/extension/src/bilibili/bg-transport.js", () => ({
  bgFetchJson: gatewayCoreMock.bgFetchJson,
  isBiliUrl: gatewayCoreMock.isBiliUrl
}));

const HINT_LOW_FALLBACK = "当前模型不支持关闭思考，已使用最低档位";

const HINT_CLAMP_HIGH_TO_MEDIUM = "当前模型不支持「高」，已使用「中」";

const GLM_BASE_URL = "https://open.bigmodel.cn/api/paas/v4";
const DEEPSEEK_BASE_URL = "https://api.deepseek.com/v1";
const QWEN_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1";
const SENSENOVA_BASE_URL = "https://token.sensenova.cn/v1";

interface StubProvider {
  id: string;
  name: string;
  model: string;
  baseUrl: string;
  enabled: boolean;
  presetId?: string;
}

function provider(overrides: Partial<StubProvider> & { id: string; model: string }): StubProvider {
  return { name: overrides.model, baseUrl: "", enabled: true, ...overrides };
}

let providersPayload: StubProvider[] = [];
let settingsPayload: Record<string, unknown> = {};

type SendStub = ReturnType<typeof vi.fn>;
function stubChromeByType(): void {
  const chromeStub = window.chrome as unknown as {
    runtime: { sendMessage: SendStub; connect: SendStub };
    storage: {
      local: ChromeHostStorageArea;
      sync: { set: SendStub };
      onChanged: { addListener: SendStub; removeListener: SendStub };
    };
  };
  chromeStub.runtime.sendMessage = callbackStyleSendMessage({
    "ai-providers-list": () => ({ ok: true, providers: providersPayload }),
    "get-settings": () => ({ ok: true, settings: settingsPayload }),
    "save-settings": (message: unknown) => {
      settingsPayload = { ...settingsPayload, ...(message as { settings: Record<string, unknown> }).settings };
      return { ok: true };
    },
    "subtitle-cache": () => ({ handled: false })
  });
  chromeStub.runtime.connect = vi.fn(() => ({
    name: "offscreen-chat",
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage: { addListener: (_fn: (msg: unknown) => void) => {} },
    onDisconnect: { addListener: (_fn: () => void) => {} }
  }));
  chromeStub.storage.local = createMemoryStorageArea();
  chromeStub.storage.sync.set = vi.fn(async () => {});
}

let state: TestState;
let ids: typeof import("@biliscript/reader/shared/dom-ids").ids;
let lazyChat: typeof import("../../apps/extension/src/reader/chat/lazy-tab.js");
let statusBus: typeof import("@biliscript/core/shared/subtitle-status-bus");
let modelOptionValue: typeof import("../../apps/extension/src/reader/chat/model-panel.js").buildModelOptionValue;
let chatSessionState: typeof import("@biliscript/reader/chat/chat-state").chatSessionState;

async function loadShell() {
  setLocationUrl(READER_MODE_URL);
  state = (await import("@biliscript/reader/state/page-state")).state as TestState;
  ids = (await import("@biliscript/reader/shared/dom-ids")).ids;
  statusBus = await import("@biliscript/core/shared/subtitle-status-bus");
  const modelPanelMod = await import("../../apps/extension/src/reader/chat/model-panel.js");
  modelOptionValue = modelPanelMod.buildModelOptionValue;
  chatSessionState = (await import("@biliscript/reader/chat/chat-state")).chatSessionState;
  const uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
  lazyChat = await import("../../apps/extension/src/reader/chat/lazy-tab.js");
  uiRenderer.ensureUiReady({ forceRecreate: true });
  showReaderTab(ids, "chat");
  mountPlayerChain();
}

function seedReadyContext(): void {
  state.clip.title = "测试视频";
  state.clip.bvid = "BV1test000000";
  state.clip.cid = "101";
  state.clip.aid = "7100";
  state.clip.subtitleFetchState = "ready";
  state.clip.subtitleBody = [{ from: 0, to: 10, content: "大家好" }];
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-biliscript-reader-mode");
  document.body.removeAttribute("data-biliscript-reader-mode");
  providersPayload = [];
  settingsPayload = {};
  await loadShell();
  stubChromeByType();
  seedReadyContext();
  statusBus.publishSubtitleStatusPhase("idle");
});

async function activateChatTab() {
  const chat = await lazyChat.ensureReaderChatTab();
  await chat.ensureChatTabActivated();
  return chat;
}

function getHint(): HTMLElement {
  return document.getElementById(ids.readingChatThinkingHint) as HTMLElement;
}

function selectModel(providerId: string, model: string): void {
  const panel = document.getElementById(ids.readingChatModelPanel) as HTMLElement;
  if (panel.hidden) {
    click(document.getElementById(ids.readingChatModelChip) as HTMLButtonElement);
  }
  const value = modelOptionValue(providerId, model);
  const option = [...document.querySelectorAll<HTMLButtonElement>(`#${ids.readingChatModelList} .chat-model-option`)].find(
    (btn) => btn.getAttribute("data-value") === value
  );
  expect(option, `模型选项 ${value} 不存在`).toBeTruthy();
  click(option!);
}

function getThinkingBtn(level: string): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>(
    `#${ids.readingChatThinkingToggle} .chat-thinking-btn[data-level="${level}"]`
  );
}

function requireThinkingBtn(level: string): HTMLButtonElement {
  const btn = getThinkingBtn(level);
  expect(btn, `档位条目 ${level} 不存在`).not.toBe(null);
  return btn as HTMLButtonElement;
}

function renderedThinkingLevels(): string[] {
  return [...document.querySelectorAll<HTMLButtonElement>(`#${ids.readingChatThinkingToggle} .chat-thinking-btn`)].map(
    (btn) => btn.dataset.level || ""
  );
}

function renderedThinkingLabels(): string[] {
  return [...document.querySelectorAll<HTMLElement>(`#${ids.readingChatThinkingToggle} .chat-thinking-btn-label`)].map(
    (node) => node.textContent || ""
  );
}

function effectiveThinkingLevels(): string[] {
  return [...document.querySelectorAll<HTMLButtonElement>(`#${ids.readingChatThinkingToggle} .chat-thinking-btn.is-active`)].map(
    (btn) => btn.dataset.level || ""
  );
}

function clickThinking(level: string): void {
  click(requireThinkingBtn(level));
}

function click(node: HTMLElement): void {
  node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function thinkingRow(): HTMLButtonElement {
  return document.getElementById(ids.readingChatThinkingRow) as HTMLButtonElement;
}

function chipLevelText(): string {
  const node = document.querySelector(`#${ids.readingChatModelChip} .chat-model-chip-level`) as HTMLElement | null;
  return node?.textContent || "";
}

function levelRowValueText(): string {
  const node = document.getElementById(ids.readingChatThinkingRowValue) as HTMLElement | null;
  return node?.textContent || "";
}

describe("口径 ③/⑤ 统一：偏好 ≠ 实发档 → 一级行/chip/勾都落在实发档（走查 + 工件）", () => {
  it("clamp 格（qwen3.8-max）与 off 关不掉格（sensenova/glm-5.2）逐行对齐，偏好不迁移", async () => {
    providersPayload = [
      provider({ id: "p1", model: "qwen3.8-max", baseUrl: QWEN_BASE_URL, presetId: "qwen" }),
      provider({ id: "p2", model: "glm-5.2", baseUrl: SENSENOVA_BASE_URL, presetId: "sensenova" })
    ];
    settingsPayload = { chatThinkingLevel: "high" };

    await activateChatTab();

    const steps: string[] = [];
    function snap(label: string): void {
      steps.push(
        [
          label,
          `偏好=${chatSessionState.chatThinkingLevel}`,
          `条目=[${renderedThinkingLevels().join(",")}]`,
          `显示名=[${renderedThinkingLabels().join(",")}]`,
          `勾=[${effectiveThinkingLevels().join(",")}]`,
          `chip=${chipLevelText()}`,
          `一级行=${levelRowValueText()}`,
          `提示=${getHint().hidden ? "-" : getHint().textContent}`
        ].join(" | ")
      );
    }

    expect(renderedThinkingLevels()).toEqual(["default", "off", "low", "medium", "xhigh"]);
    expect(effectiveThinkingLevels()).toEqual(["medium"]);
    expect(chipLevelText()).toBe("中");
    expect(levelRowValueText()).toBe("中");
    expect(getHint().textContent).toBe(HINT_CLAMP_HIGH_TO_MEDIUM);
    snap("1 qwen/qwen3.8-max（偏好 high → 实发 medium）");

    clickThinking("medium");
    expect(chatSessionState.chatThinkingLevel).toBe("medium");
    expect(chipLevelText()).toBe("中");
    expect(getHint().hidden).toBe(true);
    snap("2 qwen/qwen3.8-max（点勾住的 medium → 偏好落盘 medium）");

    clickThinking("off");
    expect(chatSessionState.chatThinkingLevel).toBe("off");
    expect(chipLevelText()).toBe("关闭");
    expect(effectiveThinkingLevels()).toEqual(["off"]);
    expect(getHint().hidden).toBe(true);
    snap("3 qwen/qwen3.8-max（偏好落盘 off）");

    selectModel("p2", "glm-5.2");
    expect(renderedThinkingLevels()).toEqual(["default", "high", "max"]);
    expect(effectiveThinkingLevels()).toEqual(["high"]);
    expect(chipLevelText()).toBe("高");
    expect(levelRowValueText()).toBe("高");
    expect(getHint().textContent).toBe(HINT_LOW_FALLBACK);
    snap("4 sensenova/glm-5.2（偏好 off → 实发 high）");

    selectModel("p1", "qwen3.8-max");
    expect(chatSessionState.chatThinkingLevel).toBe("off");
    expect(chipLevelText()).toBe("关闭");
    expect(getHint().hidden).toBe(true);
    snap("5 qwen/qwen3.8-max（偏好仍 off，未被 ④ 迁移）");

    selectModel("p2", "glm-5.2");
    clickThinking("high");
    expect(chatSessionState.chatThinkingLevel).toBe("high");
    expect(chipLevelText()).toBe("高");
    expect(effectiveThinkingLevels()).toEqual(["high"]);
    expect(getHint().hidden).toBe(true);
    snap("6 sensenova/glm-5.2（点勾住的 high → 偏好落盘 high，提示收起）");

    expect(steps).toHaveLength(6);

    const artifactDir = join(process.cwd(), ".scratch", "tickets", "chat-thinking-submenu", "artifacts");
    mkdirSync(artifactDir, { recursive: true });
    writeFileSync(
      join(artifactDir, "05-showing-effective-level.txt"),
      [
        "# 显示口径统一 + 勾语义走查工件（由 tests/reader/chat-tab-thinking-hint.test.ts 生成）",
        "# 用例：偏好 ≠ 实发档的两格（档位型 clamp / off 关不掉）逐行看 chip、一级行、列表的勾、提示，",
        "#       并各走一遍「点勾」语义（点勾住的实发档 = 把该档写成偏好，提示随之收起）",
        "# 判据：chip 与一级行写实发档（Medium / High）、勾也落在实发档（列 =「勾」）、",
        "#       提示句式同为「当前模型不支持思考强度 X，已使用 Y」、",
        "#       切模型不迁移偏好（换回原模型回落 off）、点勾住的实发档 → 偏好落盘该档 + 提示收起（2026-10-05 裁定 B）",
        "# 每行 = 一步；同命令重跑逐字节一致",
        ...steps,
        ""
      ].join("\n")
    );
  });
});

describe("内联思考强度滑块端到端走查", () => {
  it("命令面板按聊天模型提供选项，仅更新聊天偏好，可恢复跟随全局", async () => {
    providersPayload = [provider({ id: "p1", model: "deepseek-v4-pro", baseUrl: DEEPSEEK_BASE_URL, presetId: "deepseek" })];
    settingsPayload = { chatThinkingLevel: "low" };
    await activateChatTab();
    const { transitionReaderShell } = await import("@biliscript/reader/state/page-state");
    const palette = await import("../../apps/extension/src/reader/command-palette.js");
    transitionReaderShell("open");
    palette.openCommandPalette();
    await vi.waitFor(() => expect(palette.resolveCommandPaletteItems("高强度").some(item => item.id === "thinking-high")).toBe(true));
    expect(palette.resolveCommandPaletteItems("思考").some(item => item.id === "thinking-medium")).toBe(false);
    expect(palette.resolveCommandPaletteItems("跟随全局").some(item => item.id === "thinking-inherit")).toBe(false);
    await palette.resolveCommandPaletteItems("高强度").find(item => item.id === "thinking-high")!.run();
    expect(settingsPayload).toEqual({ chatThinkingLevel: "high" });
    expect(chipLevelText()).toBe("高");
    await palette.resolveCommandPaletteItems("默认").find(item => item.id === "thinking-default")!.run();
    expect(settingsPayload).toEqual({ chatThinkingLevel: "default" });
    expect(chipLevelText()).toBe("默认");
    palette.closeCommandPalette({ immediate: true });
  });

  it("开面板 → 选档落盘 → 换模型保持打开并按新模型重算思考区", async () => {
    providersPayload = [
      provider({ id: "p1", model: "deepseek-v4-pro", baseUrl: DEEPSEEK_BASE_URL, presetId: "deepseek" }),
      provider({ id: "p2", model: "qwen3.8-max", baseUrl: QWEN_BASE_URL, presetId: "qwen" })
    ];

    await activateChatTab();

    const panel = document.getElementById(ids.readingChatModelPanel) as HTMLElement;
    const chip = document.getElementById(ids.readingChatModelChip) as HTMLButtonElement;
    const list = document.getElementById(ids.readingChatModelList) as HTMLElement;
    const row = thinkingRow();
    const hint = getHint();
    const chipLevel = document.querySelector(`#${ids.readingChatModelChip} .chat-model-chip-level`) as HTMLElement;
    const storageSet = (window.chrome as unknown as { storage: { local: { set: SendStub } } }).storage.local.set;

    const steps: string[] = [];
    function snap(label: string): void {
      steps.push(
        [
          label,
          `面板=${panel.hidden ? "关" : "开"}`,
          `模型列表=${list.hidden ? "隐" : "显"}`,
          `思考区=${row.hidden ? "隐" : "显"}`,
          `条目=[${renderedThinkingLevels().join(",")}]`,
          `勾=[${effectiveThinkingLevels().join(",")}]`,
          `chip=${chipLevel.textContent}`,
          `偏好=${chatSessionState.chatThinkingLevel}`,
          `提示=${hint.hidden ? "-" : hint.textContent}`
        ].join(" | ")
      );
    }

    expect(panel.hidden).toBe(true);
    expect(chip.getAttribute("aria-haspopup")).toBe("true");
    expect(chip.getAttribute("aria-controls")).toBe(ids.readingChatModelPanel);
    expect(chip.getAttribute("aria-expanded")).toBe("false");
    snap("0 激活后");

    click(chip);
    expect(panel.hidden).toBe(false);
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    expect(list.hidden).toBe(false);
    expect(row.hidden).toBe(false);
    expect(document.activeElement).toBe(list.querySelector(".chat-model-option.is-selected"));
    snap("1 点 chip 开面板");

    storageSet.mockClear();
    clickThinking("max");
    expect(chatSessionState.chatThinkingLevel).toBe("max");
    expect(storageSet).not.toHaveBeenCalled();
    expect(settingsPayload).toEqual({ chatThinkingLevel: "max" });
    expect(chipLevel.textContent).toBe("最高");
    expect((document.getElementById(ids.readingChatThinkingRowValue) as HTMLElement).textContent).toBe("最高");
    expect(panel.hidden).toBe(false);
    expect(requireThinkingBtn("max").classList.contains("is-active")).toBe(true);
    snap("2 点 Max 选档（面板保持打开）");

    const nextModelOption = list.querySelector<HTMLButtonElement>(
      `.chat-model-option[data-value="${modelOptionValue("p2", "qwen3.8-max")}"]`
    )!;
    click(nextModelOption);
    expect(panel.hidden).toBe(false);
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    expect(chatSessionState.selectedModelValue).toBe(modelOptionValue("p2", "qwen3.8-max"));
    expect(document.activeElement).toBe(nextModelOption);
    expect(list.querySelector(".chat-model-option.is-selected")).toBe(nextModelOption);
    expect(chipLevel.textContent).toBe("极高");
    expect((document.getElementById(ids.readingChatThinkingRowValue) as HTMLElement).textContent).toBe("极高");
    expect(effectiveThinkingLevels()).toEqual(["xhigh"]);
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toBe("当前模型不支持「最高」，已使用「极高」");
    snap("3 换模型（保持打开并 clamp 到 xhigh）");

    expect(steps).toHaveLength(4);
  });
});

describe("D1=A2 本仓补声明端到端走查（glm-5.2 的 Off 由平台形状决定）", () => {
  const OPENROUTER_URL = "https://openrouter.ai/api/v1";
  const OPENCODEGO_URL = "https://opencode.ai/zen/go/v1";
  const SENSENOVA_URL = "https://token.sensenova.cn/v1";

  it("zhipu / qwen 真多出 Off 且能落盘；未登记开关形状的三家逐字节不变；glm-5.2-air 与目录内同出口", async () => {
    providersPayload = [
      provider({ id: "p1", model: "glm-5.2", baseUrl: GLM_BASE_URL, presetId: "zhipu" }),
      provider({ id: "p2", model: "glm-5.2", baseUrl: QWEN_BASE_URL, presetId: "qwen" }),
      provider({ id: "p3", model: "z-ai/glm-5.2", baseUrl: OPENROUTER_URL, presetId: "openrouter" }),
      provider({ id: "p4", model: "glm-5.2", baseUrl: SENSENOVA_URL, presetId: "sensenova" }),
      provider({ id: "p5", model: "glm-5.2", baseUrl: OPENCODEGO_URL, presetId: "opencodego" }),
      provider({ id: "p6", model: "glm-5.2-air", baseUrl: GLM_BASE_URL, presetId: "zhipu" })
    ];
    settingsPayload = { chatThinkingLevel: "off" };

    await activateChatTab();

    const chipLevel = document.querySelector(`#${ids.readingChatModelChip} .chat-model-chip-level`) as HTMLElement;
    const steps: string[] = [];
    function snap(label: string): void {
      steps.push(
        [
          label,
          `条目=[${renderedThinkingLevels().join(",")}]`,
          `显示名=[${renderedThinkingLabels().join(",")}]`,
          `勾=[${effectiveThinkingLevels().join(",")}]`,
          `chip=${chipLevel.textContent}`,
          `提示=${getHint().hidden ? "-" : getHint().textContent}`
        ].join(" | ")
      );
    }

    expect(renderedThinkingLevels()).toEqual(["default", "off", "high", "max"]);
    expect(renderedThinkingLabels()).toEqual(["默认", "关闭", "高", "最高"]);
    expect(effectiveThinkingLevels()).toEqual(["off"]);
    expect(getHint().hidden).toBe(true);
    snap("1 zhipu/glm-5.2（目录内·原生）");

    clickThinking("max");
    expect(effectiveThinkingLevels()).toEqual(["max"]);
    expect(chatSessionState.chatThinkingLevel).toBe("max");
    expect(chipLevel.textContent).toBe("最高");
    clickThinking("off");
    expect(effectiveThinkingLevels()).toEqual(["off"]);
    expect(chatSessionState.chatThinkingLevel).toBe("off");
    expect(chipLevel.textContent).toBe("关闭");

    selectModel("p2", "glm-5.2");
    expect(renderedThinkingLevels()).toEqual(["default", "off", "high", "max"]);
    expect(getHint().hidden).toBe(true);
    snap("2 qwen/glm-5.2（托管·借词）");

    const unregistered: ReadonlyArray<[providerId: string, label: string, model: string]> = [
      ["p3", "openrouter/z-ai/glm-5.2", "z-ai/glm-5.2"],
      ["p4", "sensenova/glm-5.2", "glm-5.2"],
      ["p5", "opencodego/glm-5.2", "glm-5.2"]
    ];
    for (const [index, [providerId, label, model]] of unregistered.entries()) {
      selectModel(providerId, model);
      expect(renderedThinkingLevels(), label).toEqual(["default", "high", "max"]);
      expect(effectiveThinkingLevels(), label).toEqual(["high"]);
      expect(chipLevel.textContent, label).toBe("高");
      expect(getHint().hidden, label).toBe(false);
      expect(getHint().textContent, label).toBe(HINT_LOW_FALLBACK);
      snap(`${3 + index} ${label}（平台形状未登记）`);
    }

    selectModel("p6", "glm-5.2-air");
    expect(renderedThinkingLevels()).toEqual(["default", "off", "low", "high"]);
    expect(getHint().hidden).toBe(true);
    expect(chipLevel.textContent).toBe("关闭");
    snap("6 zhipu/glm-5.2-air（目录外兜底）");

    expect(steps).toHaveLength(6);

    const artifactDir = join(process.cwd(), ".scratch", "tickets", "upstream-glm52-toggle", "artifacts");
    mkdirSync(artifactDir, { recursive: true });
    writeFileSync(
      join(artifactDir, "05-e2e-glm52-off.txt"),
      [
        "# D1=A2 端到端走查工件（由 tests/reader/chat-tab-thinking-hint.test.ts 生成）",
        "# 用例：6 行本地 glm-5.2（5 行目录内 + glm-5.2-air 兜底），偏好 off，逐行看档位条目与提示",
        "# 判据：zhipu / qwen 多出 Off（静默）；openrouter / sensenova / opencodego 的条目与提示不变（长版提示），",
        "#       一级行/chip/勾按口径 ③/⑤（2026-10-05 复审 + 裁定 B）都落在实发档 High——线上发 high，界面不再写 Off",
        "# 每行 = 一步；同命令重跑逐字节一致",
        ...steps,
        ""
      ].join("\n")
    );
  });
});

describe("default（不干预）档端到端走查：出厂默认与零档行", () => {
  const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
  const ZERO_TIER_MODEL = "anthropic/claude-haiku-4.5";

  it("出厂默认 = Default（chip/一级行/打勾），点 Off 落到 off、点回 Default 复位；零档行只剩 Default 也能主动选", async () => {
    providersPayload = [
      provider({ id: "p1", model: "deepseek-v4-pro", baseUrl: DEEPSEEK_BASE_URL, presetId: "deepseek" }),
      provider({ id: "p2", model: ZERO_TIER_MODEL, baseUrl: OPENROUTER_BASE_URL, presetId: "openrouter" })
    ];
    settingsPayload = {};

    await activateChatTab();

    const chipLevel = document.querySelector(`#${ids.readingChatModelChip} .chat-model-chip-level`) as HTMLElement;
    const thinkingRowValue = document.getElementById(ids.readingChatThinkingRowValue) as HTMLElement;
    const steps: string[] = [];
    function snap(label: string): void {
      steps.push(
        [
          label,
          `偏好=${chatSessionState.chatThinkingLevel}`,
          `条目=[${renderedThinkingLevels().join(",")}]`,
          `勾=[${effectiveThinkingLevels().join(",")}]`,
          `chip=${chipLevel.textContent}`,
          `一级行=${thinkingRowValue.textContent}`,
          `提示=${getHint().hidden ? "-" : getHint().textContent}`
        ].join(" | ")
      );
    }

    expect(chatSessionState.chatThinkingLevel).toBeNull();
    expect(renderedThinkingLevels()).toEqual(["default", "off", "low", "high", "max"]);
    expect(effectiveThinkingLevels()).toEqual(["default"]);
    expect(chipLevel.textContent).toBe("默认");
    expect(thinkingRowValue.textContent).toBe("默认");
    expect(getHint().hidden).toBe(true);
    snap("1 deepseek/deepseek-v4-pro（出厂默认 = Default）");

    clickThinking("off");
    expect(chatSessionState.chatThinkingLevel).toBe("off");
    expect(effectiveThinkingLevels()).toEqual(["off"]);
    expect(chipLevel.textContent).toBe("关闭");
    snap("2 点 Off（显式关思考）");

    clickThinking("default");
    expect(chatSessionState.chatThinkingLevel).toBe("default");
    expect(effectiveThinkingLevels()).toEqual(["default"]);
    expect(chipLevel.textContent).toBe("默认");
    snap("3 点回 Default（不干预）");

    selectModel("p2", ZERO_TIER_MODEL);
    expect(renderedThinkingLevels()).toEqual(["default"]);
    expect(effectiveThinkingLevels()).toEqual(["default"]);
    expect(thinkingRow().hidden).toBe(false);
    expect(chipLevel.textContent).toBe("默认");
    expect(getHint().hidden).toBe(true);
    snap(`4 openrouter/${ZERO_TIER_MODEL}（零档行，偏好 default）`);

    selectModel("p1", "deepseek-v4-pro");
    clickThinking("high");
    expect(chatSessionState.chatThinkingLevel).toBe("high");
    selectModel("p2", ZERO_TIER_MODEL);
    expect(chipLevel.textContent).toBe("默认");
    expect(effectiveThinkingLevels()).toEqual(["default"]);
    expect(getHint().hidden).toBe(false);
    expect(getHint().textContent).toBe("当前模型不支持「高」，已使用「默认」");
    snap(`5 openrouter/${ZERO_TIER_MODEL}（零档行，偏好 high）`);

    const artifactDir = join(process.cwd(), ".scratch", "tickets", "thinking-default-level", "artifacts");
    mkdirSync(artifactDir, { recursive: true });
    writeFileSync(
      join(artifactDir, "02-e2e-default-level.txt"),
      [
        "# default（不干预）档端到端走查工件（由 tests/reader/chat-tab-thinking-hint.test.ts 生成）",
        "# 用例：出厂默认（无 chatThinkingLevel 落盘）→ 点 Off → 点回 Default；再切到零档行模型（budget-only 的 openrouter 行）",
        "# 判据：一级行/chip 写实发档（default 时写 Default）；列表的勾 = 实发档（口径 ⑤，2026-10-05 裁定 B：",
        "#       零档行 + 强度档偏好时勾落在 Default）；",
        "#       零档模型仅保留平台默认，思考强度行照常显示。",
        "#       零档行 + 强度档偏好 → 实发 default + 提示「当前模型不支持「高」，已使用「默认」」",
        "# 每行 = 一步；同命令重跑逐字节一致",
        ...steps,
        ""
      ].join("\n")
    );
  });
});
