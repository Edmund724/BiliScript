import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ASR_PROVIDER_PRESETS, PRESETS } from "../../apps/extension/src/core/presets.js";
import type { AgentBridgeHostClient } from "../../apps/extension/src/agent-bridge/host-client.js";
import type { McpConfigSnapshot } from "../../apps/extension/src/agent-bridge/host-protocol.js";
import { ids } from "../../apps/extension/src/reader/state.js";
import type { StorageArea } from "../../apps/extension/src/shared/storage-area.js";
import { openAgentBridgePairDialog, closeAgentBridgePairDialog } from "../../apps/extension/src/ui/agent-bridge-pair-dialog.js";
import { bindAgentMcpSettings, type AgentMcpSettingsElements } from "../../apps/extension/src/ui/agent-mcp-settings.js";
import {
  FORM_ERROR_SHAKE_DURATION_MS,
  FORM_ERROR_SHAKE_KEYFRAMES,
  cancelFormShake,
  createFormErrorSlot,
  setControlInvalidState,
  shakeFormTarget,
  upgradeFormErrorSlot
} from "../../apps/extension/src/ui/form-error-feedback.js";
import { closeProviderEditor, openProviderEditor } from "../../apps/extension/src/ui/provider-editor.js";
import { bindSlashSkillsSettings } from "../../apps/extension/src/ui/settings/slash-skills-settings.js";
import { mountOnboardingPage } from "../../apps/extension/src/entry/onboarding.js";
import { resetProviderEditorState, waitForFast } from "../helpers/reset-provider-editor-state.js";

const {
  testAsrConnectionMock,
  testAiProviderConnectionMock,
  fetchProviderModelsMock
} = vi.hoisted(() => ({
  testAsrConnectionMock: vi.fn(async () => ({ ok: false, error: "ASR timeout" })),
  testAiProviderConnectionMock: vi.fn(async () => ({ ok: false, error: "AI 401 unauthorized" })),
  fetchProviderModelsMock: vi.fn(async () => ({ ok: false, error: "HTTP 502 bad gateway" }))
}));

vi.mock("../../apps/extension/src/asr/provider-test.js", () => ({
  testAsrConnection: testAsrConnectionMock
}));

vi.mock("../../apps/extension/src/ai/provider-test.js", () => ({
  testAiProviderConnection: testAiProviderConnectionMock
}));

vi.mock("../../apps/extension/src/ai/provider-models.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../apps/extension/src/ai/provider-models.js")>();
  return {
    ...original,
    fetchProviderModels: fetchProviderModelsMock
  };
});

interface MockAnimationRecord {
  target: HTMLElement;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions | number | undefined;
  cancelled: boolean;
  finished: boolean;
  onfinish: ((ev: AnimationPlaybackEvent) => void) | null;
  oncancel: ((ev: AnimationPlaybackEvent) => void) | null;
  cancel: ReturnType<typeof vi.fn>;
  finish: () => void;
}

function installAnimateSpy(): {
  records: MockAnimationRecord[];
  restore: () => void;
} {
  const records: MockAnimationRecord[] = [];
  const proto = HTMLElement.prototype as HTMLElement & { animate?: typeof HTMLElement.prototype.animate };
  const original = proto.animate;
  proto.animate = function mockAnimate(
    this: HTMLElement,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions
  ): Animation {
    const record: MockAnimationRecord = {
      target: this,
      keyframes: Array.isArray(keyframes) ? keyframes : [],
      options,
      cancelled: false,
      finished: false,
      onfinish: null,
      oncancel: null,
      cancel: vi.fn(() => {
        if (record.cancelled) return;
        record.cancelled = true;
        record.oncancel?.({} as AnimationPlaybackEvent);
      }),
      finish: () => {
        if (record.finished || record.cancelled) return;
        record.finished = true;
        record.onfinish?.({} as AnimationPlaybackEvent);
      }
    };
    records.push(record);
    return record as unknown as Animation;
  };
  return {
    records,
    restore: () => {
      if (original) {
        proto.animate = original;
      } else {
        Reflect.deleteProperty(proto, "animate");
      }
    }
  };
}

function setReducedMotion(reduced: boolean): () => void {
  const prevMatchMedia = window.matchMedia;
  window.matchMedia = vi.fn((query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? reduced : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => false)
  })) as unknown as typeof window.matchMedia;
  return () => {
    window.matchMedia = prevMatchMedia;
  };
}

function installChromeMock(): () => void {
  const prevChrome = (globalThis as unknown as { chrome?: unknown }).chrome;
  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      getManifest: () => ({ version: "1.0.0" }),
      sendMessage: vi.fn((message: { type?: string }, callback?: (resp: unknown) => void) => {
        if (message.type === "request-provider-origins") {
          callback?.({ ok: true });
          return undefined;
        }
        if (message.type === "has-host-permission") {
          callback?.({ ok: true, granted: true });
          return undefined;
        }
        if (message.type === "ai-providers-list" || message.type === "asr-providers-list") {
          callback?.({ ok: true, providers: [] });
          return undefined;
        }
        callback?.({ ok: true });
        return undefined;
      })
    },
    storage: {
      sync: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) },
      local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() }
    }
  };
  return () => {
    (globalThis as unknown as { chrome?: unknown }).chrome = prevChrome;
  };
}

function createMemoryStorage(): StorageArea {
  const data: Record<string, unknown> = {};
  return {
    async get(keys) {
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const key of keys) {
          if (key in data) out[key] = data[key];
        }
        return out;
      }
      return { ...data };
    },
    async set(items) {
      Object.assign(data, items);
    }
  };
}

describe("form-error-feedback 原语契约", () => {
  let animateSpy: ReturnType<typeof installAnimateSpy>;
  let restoreMotion: () => void;

  beforeEach(() => {
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    animateSpy = installAnimateSpy();
    restoreMotion = setReducedMotion(false);
  });

  afterEach(() => {
    restoreMotion();
    animateSpy.restore();
  });

  it("仅抖动目标控件（绝不抖动外层容器），遵循衰减关键帧且重复触发平滑取消并重播", () => {
    document.body.innerHTML = `
      <section class="modal-dialog">
        <input class="target-input" type="text" />
      </section>
    `;
    const dialog = document.querySelector<HTMLElement>(".modal-dialog")!;
    const input = document.querySelector<HTMLInputElement>(".target-input")!;

    expect(shakeFormTarget(input)).toBe(true);
    expect(animateSpy.records).toHaveLength(1);
    expect(animateSpy.records[0]!.target).toBe(input);
    expect(animateSpy.records.some((rec) => rec.target === dialog)).toBe(false);
    expect(animateSpy.records[0]!.keyframes).toEqual(FORM_ERROR_SHAKE_KEYFRAMES);
    expect((animateSpy.records[0]!.options as KeyframeAnimationOptions).duration).toBe(
      FORM_ERROR_SHAKE_DURATION_MS
    );
    expect(input.dataset.biliscriptFormShaking).toBe("1");

    expect(shakeFormTarget(input)).toBe(true);
    expect(animateSpy.records[0]!.cancelled).toBe(true);
    expect(animateSpy.records).toHaveLength(2);
    expect(input.dataset.biliscriptFormShaking).toBe("1");

    animateSpy.records[1]!.finish();
    expect(input.dataset.biliscriptFormShaking).toBeUndefined();
    cancelFormShake(input);
  });

  it("reduced-motion 与面板拖拽缩放期间跳过水平抖动，保留无效语义与无闪烁折叠", () => {
    document.body.innerHTML = `
      <div id="biliscript-reading-view">
        <input class="target-input" type="text" />
      </div>
    `;
    const view = document.getElementById("biliscript-reading-view")!;
    const input = document.querySelector<HTMLInputElement>(".target-input")!;
    const slot = createFormErrorSlot(document, { id: "err-1", role: "alert", ariaLive: "assertive" });
    view.appendChild(slot.slot);

    restoreMotion();
    restoreMotion = setReducedMotion(true);
    expect(shakeFormTarget(input)).toBe(false);
    expect(animateSpy.records).toHaveLength(0);

    setControlInvalidState(input, true, { describedById: "err-1" });
    slot.show("字段不能为空", { isError: true });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe("err-1");
    expect(slot.textEl.getAttribute("role")).toBe("alert");
    expect(slot.slot.dataset.errorOpen).toBe("true");

    slot.clear();
    expect(slot.slot.dataset.errorOpen).toBe("false");
    expect(slot.getPhase()).toBe("closed");
    expect(slot.inner.dataset.collapsingText).toBeUndefined();

    restoreMotion();
    restoreMotion = setReducedMotion(false);
    document.documentElement.setAttribute("data-biliscript-panel-resizing", "1");
    expect(shakeFormTarget(input)).toBe(false);
    expect(animateSpy.records).toHaveLength(0);
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    slot.destroy();
  });

  it("内联错误槽已展开时重复报错原地更新文本不折叠，清错进入 collapsing 并在 transitionend 收束", () => {
    const host = document.createElement("div");
    const existing = document.createElement("p");
    existing.id = "inline-err";
    existing.hidden = true;
    const trailing = document.createElement("footer");
    host.append(existing, trailing);
    document.body.appendChild(host);

    const slot = upgradeFormErrorSlot(existing, { role: "alert", ariaLive: "assertive" });
    expect(upgradeFormErrorSlot(existing)).toBe(slot);
    expect(slot.slot).toBe(existing);
    expect(existing.parentNode).toBe(host);
    expect(existing.nextElementSibling).toBe(trailing);
    expect(slot.slot.dataset.errorOpen).toBe("false");
    expect(slot.getPhase()).toBe("closed");

    slot.show("第一条错误", { isError: true });
    expect(slot.isOpen()).toBe(true);
    expect(slot.slot.dataset.errorOpen).toBe("true");
    expect(slot.getPhase()).toBe("open");
    expect(existing.hidden).toBe(false);
    expect(existing.textContent).toBe("第一条错误");

    slot.show("第一条错误", { isError: true });
    expect(slot.slot.dataset.errorOpen).toBe("true");
    expect(slot.getPhase()).toBe("open");

    slot.show("第二条错误", { isError: true });
    expect(slot.slot.dataset.errorOpen).toBe("true");
    expect(existing.textContent).toBe("第二条错误");

    slot.clear();
    expect(existing.hidden).toBe(true);
    expect(existing.textContent).toBe("");
    expect(slot.slot.dataset.errorOpen).toBe("false");
    expect(slot.getPhase()).toBe("collapsing");
    expect(slot.inner.dataset.collapsingText).toBe("第二条错误");

    const ev = new Event("transitionend");
    Object.defineProperty(ev, "propertyName", { value: "grid-template-rows" });
    slot.slot.dispatchEvent(ev);
    expect(slot.getPhase()).toBe("closed");
    expect(slot.inner.dataset.collapsingText).toBeUndefined();
    slot.destroy();
  });
});

describe("五类表单与连通测试本地错误反馈接线", () => {
  let animateSpy: ReturnType<typeof installAnimateSpy>;
  let restoreMotion: () => void;
  let restoreChrome: () => void;

  beforeEach(() => {
    resetProviderEditorState();
    document.body.innerHTML = `<div id="${ids.readingView}"><section id="biliscript-reading-settings-panel"></section></div>`;
    animateSpy = installAnimateSpy();
    restoreMotion = setReducedMotion(false);
    restoreChrome = installChromeMock();
    testAsrConnectionMock.mockReset();
    testAsrConnectionMock.mockResolvedValue({ ok: false, error: "ASR 503 unavailable" });
    testAiProviderConnectionMock.mockReset();
    testAiProviderConnectionMock.mockResolvedValue({ ok: false, error: "HTTP 401 invalid key" });
    fetchProviderModelsMock.mockReset();
    fetchProviderModelsMock.mockResolvedValue({ ok: false, error: "HTTP 502 bad gateway" });
  });

  afterEach(() => {
    closeProviderEditor(true);
    closeAgentBridgePairDialog();
    restoreChrome();
    restoreMotion();
    animateSpy.restore();
  });

  it("Provider Editor：保存校验仅抖动非法控件且聚焦首个；单模型测试、平台测试与拉取失败均局部抖动对应按钮", async () => {
    openProviderEditor({
      kind: "ai",
      presets: PRESETS,
      onSave: async () => ({ ok: true })
    });
    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    const baseUrl = dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!;
    const apiKey = dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!;
    const saveBtn = dialog.querySelector<HTMLButtonElement>(".provider-editor-save")!;
    const baseUrlSlot = document
      .getElementById("provider-editor-error-baseurl")!
      .closest<HTMLElement>(".biliscript-form-error-slot")!;

    animateSpy.records.length = 0;
    saveBtn.click();
    expect(document.activeElement).toBe(baseUrl);
    expect(baseUrlSlot.dataset.errorOpen).toBe("true");
    expect(animateSpy.records.map((r) => r.target)).toEqual([baseUrl, apiKey]);
    expect(animateSpy.records.some((r) => r.target === dialog)).toBe(false);

    saveBtn.click();
    expect(baseUrlSlot.dataset.errorOpen).toBe("true");
    expect(animateSpy.records.filter((r) => r.target === baseUrl)).toHaveLength(2);

    baseUrl.value = "https://api.example.com/v1";
    baseUrl.dispatchEvent(new Event("input", { bubbles: true }));
    expect(baseUrl.getAttribute("aria-invalid")).toBeNull();
    expect(baseUrlSlot.dataset.errorOpen).toBe("false");

    apiKey.value = "sk-test";
    apiKey.dispatchEvent(new Event("input", { bubbles: true }));

    dialog.querySelector<HTMLButtonElement>('[data-provider-editor-action="add-model"]')!.click();
    const row = dialog.querySelector<HTMLElement>(".provider-editor-model-row")!;
    const modelInput = row.querySelector<HTMLInputElement>(".provider-editor-model-id")!;
    const modelTestBtn = row.querySelector<HTMLButtonElement>(".provider-editor-model-test")!;
    modelInput.value = "gpt-4o-mini";
    modelInput.dispatchEvent(new Event("input", { bubbles: true }));

    animateSpy.records.length = 0;
    modelTestBtn.click();
    await waitForFast(() => {
      expect(row.dataset.testState).toBe("error");
    });
    expect(animateSpy.records.some((r) => r.target === modelTestBtn)).toBe(true);
    expect(animateSpy.records.some((r) => r.target === dialog)).toBe(false);
    const catalogSlot = dialog
      .querySelector<HTMLElement>(".provider-editor-catalog-error")!
      .closest<HTMLElement>(".biliscript-form-error-slot")!;
    expect(catalogSlot.dataset.errorOpen).toBe("true");

    modelInput.value = "gpt-4o";
    modelInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(catalogSlot.dataset.errorOpen).toBe("false");

    animateSpy.records.length = 0;
    const fetchBtn = dialog.querySelector<HTMLButtonElement>(".provider-editor-fetch")!;
    fetchBtn.click();
    await waitForFast(() => {
      expect(document.querySelector<HTMLElement>(".provider-editor-fetch-error")!.hidden).toBe(false);
    });
    const retryBtn = document.querySelector<HTMLButtonElement>(".provider-editor-fetch-retry")!;
    expect(
      animateSpy.records.some((r) => r.target === retryBtn || r.target === fetchBtn)
    ).toBe(true);

    closeProviderEditor(true);

    openProviderEditor({
      kind: "asr",
      presets: ASR_PROVIDER_PRESETS,
      onSave: async () => ({ ok: true })
    });
    const asrDialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    const asrBaseUrl = asrDialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!;
    const asrKey = asrDialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!;
    const asrModel = asrDialog.querySelector<HTMLInputElement>(".provider-editor-model")!;
    asrBaseUrl.value = "https://asr.example.com/v1";
    asrBaseUrl.dispatchEvent(new Event("input", { bubbles: true }));
    asrKey.value = "sk-asr";
    asrKey.dispatchEvent(new Event("input", { bubbles: true }));
    asrModel.value = "paraformer-v2";
    asrModel.dispatchEvent(new Event("input", { bubbles: true }));

    animateSpy.records.length = 0;
    const platformTestBtn = asrDialog.querySelector<HTMLButtonElement>(".provider-editor-test")!;
    platformTestBtn.click();
    await waitForFast(() => {
      expect(asrDialog.querySelector<HTMLElement>(".provider-editor-status")!.dataset.error).toBe("true");
    });
    expect(animateSpy.records.some((r) => r.target === platformTestBtn)).toBe(true);
    expect(animateSpy.records.some((r) => r.target === asrDialog)).toBe(false);
  });

  it("Agent Bridge 配对弹窗：校验失败抖动输入框、配对失败抖动提交键，编辑即清错折叠", async () => {
    const onSubmit = vi.fn(async () => ({ ok: false as const, error: "配对码错误" }));
    openAgentBridgePairDialog({ pairingWindowOpen: true, onSubmit });
    const dialog = document.querySelector<HTMLElement>(".agent-bridge-pair-dialog")!;
    const form = dialog.querySelector<HTMLFormElement>(".agent-bridge-pair-form")!;
    const input = dialog.querySelector<HTMLInputElement>(".agent-bridge-pair-input")!;
    const submitBtn = dialog.querySelector<HTMLButtonElement>(".agent-bridge-pair-submit")!;
    const statusSlot = dialog
      .querySelector<HTMLElement>(".agent-bridge-pair-status")!
      .closest<HTMLElement>(".biliscript-form-error-slot")!;

    animateSpy.records.length = 0;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(statusSlot.dataset.errorOpen).toBe("true");
    expect(animateSpy.records.some((r) => r.target === input)).toBe(true);
    expect(animateSpy.records.some((r) => r.target === dialog)).toBe(false);

    input.value = "1234";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(input.getAttribute("aria-invalid")).toBeNull();
    expect(statusSlot.dataset.errorOpen).toBe("false");

    animateSpy.records.length = 0;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await waitForFast(() => {
      expect(statusSlot.dataset.errorOpen).toBe("true");
    });
    expect(animateSpy.records.some((r) => r.target === submitBtn)).toBe(true);
    expect(animateSpy.records.some((r) => r.target === dialog)).toBe(false);
  });

  it("MCP 服务编辑器与行连接检测：空字段抖动输入框并展开错误槽，检测失败抖动检测按钮", async () => {
    document.body.innerHTML = `
      <section id="agentMcpSection">
        <button id="agentMcpRefreshBtn" type="button">刷新</button>
        <button id="agentMcpImportJsonBtn" type="button">JSON</button>
        <button id="agentMcpAddBtn" type="button">添加</button>
        <div id="agentMcpOfflineHint"></div>
        <div id="agentMcpEmpty" hidden></div>
        <div id="agentMcpList"></div>
        <div id="agentMcpEditorHost" hidden></div>
      </section>
    `;
    const els: AgentMcpSettingsElements = {
      agentMcpSection: document.getElementById("agentMcpSection")!,
      agentMcpRefreshBtn: document.getElementById("agentMcpRefreshBtn") as HTMLButtonElement,
      agentMcpImportJsonBtn: document.getElementById("agentMcpImportJsonBtn") as HTMLButtonElement,
      agentMcpAddBtn: document.getElementById("agentMcpAddBtn") as HTMLButtonElement,
      agentMcpOfflineHint: document.getElementById("agentMcpOfflineHint")!,
      agentMcpEmpty: document.getElementById("agentMcpEmpty")!,
      agentMcpList: document.getElementById("agentMcpList")!,
      agentMcpEditorHost: document.getElementById("agentMcpEditorHost")!
    };
    const snapshot: McpConfigSnapshot = {
      path: "/tmp/mcp.json",
      exists: true,
      secretMask: "***",
      servers: [
        {
          name: "obsidian",
          transport: "stdio",
          enabled: true,
          command: "npx",
          args: [],
          maskedEnvKeys: [],
          maskedHeaderKeys: []
        }
      ],
      mcpServers: {},
      statuses: [{ name: "obsidian", transport: "stdio", enabled: true, status: "idle", toolCount: 0 }]
    };
    const hostClient: AgentBridgeHostClient = {
      getCapabilities: vi.fn(),
      getMcpConfig: vi.fn(async () => snapshot),
      importMcpConfig: vi.fn(),
      upsertMcpServer: vi.fn(),
      deleteMcpServer: vi.fn(),
      toggleMcpServer: vi.fn(),
      checkMcpHealth: vi.fn(async () => ({
        servers: [
          {
            name: "obsidian",
            transport: "stdio",
            enabled: true,
            healthy: false,
            status: "error" as const,
            toolCount: 0,
            error: "spawn ENOENT"
          }
        ]
      })),
      listMcpTools: vi.fn(async () => ({ tools: [], servers: [] })),
      callMcpTool: vi.fn(),
      fetchExternalWebPage: vi.fn(),
      fetchPublicVideoSubtitles: vi.fn()
    };

    const controller = bindAgentMcpSettings(els, {
      hostClient,
      localStorage: createMemoryStorage(),
      onStatus: vi.fn()
    });
    controller.setBridgeConnected(true);
    await waitForFast(() => {
      expect(els.agentMcpList.querySelector('[data-mcp-action="inspect"]')).not.toBeNull();
    });

    const inspectBtn = els.agentMcpList.querySelector<HTMLButtonElement>('[data-mcp-action="inspect"]')!;
    inspectBtn.click();
    await waitForFast(() => {
      const rowSlot = els.agentMcpList.querySelector<HTMLElement>(".biliscript-form-error-slot")!;
      expect(rowSlot.dataset.errorOpen).toBe("true");
    });
    expect(animateSpy.records.some((r) => r.target === inspectBtn)).toBe(true);

    els.agentMcpAddBtn.click();
    const nameInput = els.agentMcpEditorHost.querySelector<HTMLInputElement>(".biliscript-agent-mcp-name-input")!;
    const cmdInput = els.agentMcpEditorHost.querySelector<HTMLInputElement>(".biliscript-agent-mcp-cmd-input")!;
    const saveBtn = els.agentMcpEditorHost.querySelector<HTMLButtonElement>('[data-mcp-action="save-server"]')!;
    const editorSlot = els.agentMcpEditorHost.querySelector<HTMLElement>(".biliscript-form-error-slot")!;

    animateSpy.records.length = 0;
    saveBtn.click();
    expect(document.activeElement).toBe(nameInput);
    expect(nameInput.getAttribute("aria-invalid")).toBe("true");
    expect(cmdInput.getAttribute("aria-invalid")).toBe("true");
    expect(editorSlot.dataset.errorOpen).toBe("true");
    expect(animateSpy.records.map((r) => r.target)).toEqual([nameInput, cmdInput]);

    nameInput.value = "demo";
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(nameInput.getAttribute("aria-invalid")).toBeNull();
    expect(editorSlot.dataset.errorOpen).toBe("false");
    controller.dispose();
  });

  it("自定义 Slash 技能编辑器：非法输入抖动控件并聚焦首个，输入修改即清错折叠", async () => {
    document.body.innerHTML = `
      <button id="addSlashSkillBtn" type="button">+ 添加</button>
      <div id="slashSkillsEmpty" hidden></div>
      <div id="slashSkillsList"></div>
    `;
    const addSlashSkillBtn = document.getElementById("addSlashSkillBtn") as HTMLButtonElement;
    const slashSkillsEmpty = document.getElementById("slashSkillsEmpty")!;
    const slashSkillsList = document.getElementById("slashSkillsList")!;

    const controller = bindSlashSkillsSettings(
      { slashSkillsList, slashSkillsEmpty, addSlashSkillBtn },
      { storage: createMemoryStorage(), onStatus: vi.fn() }
    );
    await controller.load();
    addSlashSkillBtn.click();

    const cmdInput = slashSkillsList.querySelector<HTMLInputElement>(".biliscript-slash-skill-cmd-input")!;
    const tplInput = slashSkillsList.querySelector<HTMLTextAreaElement>(".biliscript-slash-skill-tpl-input")!;
    const saveBtn = slashSkillsList.querySelector<HTMLButtonElement>(".biliscript-slash-skill-save-btn")!;
    const editorSlot = slashSkillsList.querySelector<HTMLElement>(".biliscript-form-error-slot")!;

    saveBtn.click();
    expect(document.activeElement).toBe(cmdInput);
    expect(cmdInput.getAttribute("aria-invalid")).toBe("true");
    expect(tplInput.getAttribute("aria-invalid")).toBe("true");
    expect(editorSlot.dataset.errorOpen).toBe("true");
    expect(animateSpy.records.map((r) => r.target)).toEqual([cmdInput, tplInput]);

    saveBtn.click();
    expect(editorSlot.dataset.errorOpen).toBe("true");
    expect(animateSpy.records.filter((r) => r.target === cmdInput)).toHaveLength(2);

    cmdInput.value = "summary";
    cmdInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(cmdInput.getAttribute("aria-invalid")).toBeNull();
    expect(editorSlot.dataset.errorOpen).toBe("false");
    controller.dispose();
  });

  it("Onboarding 首次配置页：字段校验抖动输入框、连接失败抖动提交按钮，编辑即折叠错误槽", async () => {
    const html = readFileSync(join(process.cwd(), "apps/extension/public/onboarding.html"), "utf8");
    const bodyMatch = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
    document.body.innerHTML = bodyMatch ? bodyMatch[1]! : "";

    const controller = await mountOnboardingPage(document);
    try {
      const aiForm = document.getElementById("onboardingAiForm") as HTMLFormElement;
      const aiApiKeyInput = document.getElementById("aiApiKeyInput") as HTMLInputElement;
      const aiSaveBtn = document.getElementById("aiSaveBtn") as HTMLButtonElement;
      const aiApiKeySlot = document
        .getElementById("aiApiKeyError")!
        .closest<HTMLElement>(".biliscript-form-error-slot")!;
      const aiStatusSlot = document
        .getElementById("aiStatus")!
        .closest<HTMLElement>(".biliscript-form-error-slot")!;

      aiForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      expect(aiApiKeyInput.getAttribute("aria-invalid")).toBe("true");
      expect(aiApiKeySlot.dataset.errorOpen).toBe("true");
      expect(animateSpy.records.some((r) => r.target === aiApiKeyInput)).toBe(true);
      expect(animateSpy.records.some((r) => r.target === aiForm)).toBe(false);

      aiApiKeyInput.value = "ms-invalid-token";
      aiApiKeyInput.dispatchEvent(new Event("input", { bubbles: true }));
      expect(aiApiKeyInput.getAttribute("aria-invalid")).toBe("false");
      expect(aiApiKeySlot.dataset.errorOpen).toBe("false");

      animateSpy.records.length = 0;
      aiForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await waitForFast(() => {
        expect(aiStatusSlot.dataset.errorOpen).toBe("true");
        expect(document.getElementById("aiStatus")!.dataset.error).toBe("true");
      });
      expect(animateSpy.records.some((r) => r.target === aiSaveBtn)).toBe(true);
      expect(animateSpy.records.some((r) => r.target === aiForm)).toBe(false);

      aiApiKeyInput.value = "ms-updated";
      aiApiKeyInput.dispatchEvent(new Event("input", { bubbles: true }));
      expect(aiStatusSlot.dataset.errorOpen).toBe("false");
    } finally {
      controller.dispose();
    }
  });
});
