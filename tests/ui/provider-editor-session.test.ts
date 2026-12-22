import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderRowPreset } from "@biliscript/reader/ui/provider-row";

vi.mock("../../apps/extension/src/ai/provider-test.js", () => ({
  testAiProviderConnection: vi.fn(async () => ({ ok: true }))
}));

vi.mock("../../apps/extension/src/asr/provider-test.js", () => ({
  testAsrConnection: vi.fn(async () => ({ ok: true }))
}));

vi.mock("../../apps/extension/src/asr/provider-models.js", () => ({
  listAsrModels: vi.fn(async () => ({ ok: false, error: "not used" }))
}));

vi.mock("../../apps/extension/src/ai/provider-models.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../apps/extension/src/ai/provider-models.js")>();
  return {
    ...actual,
    fetchProviderModels: vi.fn(async () => ({ ok: true, models: [] }))
  };
});

import { fetchProviderModels } from "../../apps/extension/src/ai/provider-models.js";
import { testAiProviderConnection } from "../../apps/extension/src/ai/provider-test.js";
import { listAsrModels } from "../../apps/extension/src/asr/provider-models.js";
import { testAsrConnection } from "../../apps/extension/src/asr/provider-test.js";
import { closeProviderEditor } from "../../apps/extension/src/ui/provider-editor.js";
import { flushMicrotasks, resetProviderEditorState } from "../helpers/reset-provider-editor-state.js";

const PRESETS: ProviderRowPreset[] = [
  { id: "custom", name: "自定义", baseUrl: "", requiresKey: true }
];

type SentMessage = { type: string } & Record<string, unknown>;

let sent: SentMessage[] = [];
let pendingPermission: ((response?: unknown) => void) | null = null;
let deferPermission = false;

function installBus(responders: Record<string, (message: SentMessage) => unknown> = {}) {
  sent = [];
  pendingPermission = null;
  deferPermission = false;
  const sendMessage = vi.fn((message: SentMessage, callback?: (response?: unknown) => void) => {
    sent.push(message);
    if (deferPermission && message.type === "request-provider-origins") {
      pendingPermission = callback ?? null;
      return undefined;
    }
    const respond = responders[message.type];
    callback?.(respond ? respond(message) : { ok: true });
    return undefined;
  });
  (chrome as unknown as { runtime: { sendMessage: unknown } }).runtime.sendMessage = sendMessage;
}

function mountView(): void {
  document.body.innerHTML = `
    <div id="biliscript-reading-view">
      <section id="biliscript-reading-settings-panel"></section>
    </div>`;
}

function fireClick(node: Element | null) {
  node!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function setFieldValue(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function dialogNode(): HTMLElement {
  return document.querySelector<HTMLElement>(".provider-editor-dialog")!;
}

function statusNode(dialog: HTMLElement): HTMLElement {
  return dialog.querySelector<HTMLElement>(".provider-editor-status")!;
}

beforeEach(() => {
  resetProviderEditorState();
  vi.mocked(testAiProviderConnection).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(testAsrConnection).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(listAsrModels).mockReset().mockResolvedValue({ ok: false, error: "not used" });
  vi.mocked(fetchProviderModels).mockReset().mockResolvedValue({ ok: true, models: [] });
  installBus();
  mountView();
});

afterEach(() => {
  closeProviderEditor(true);
});

describe("过期回执纪律（owner 2：captureSession / runIfCurrent）", () => {
  it("S1 保存中途关 Modal：回执落定时不写状态行、不重开", async () => {
    const editor = await import("../../apps/extension/src/ui/provider-editor.js");
    let resolveSave: ((result: { ok: boolean; error?: string }) => void) | undefined;
    const onSave = vi.fn(
      () => new Promise<{ ok: boolean; error?: string }>((resolve) => { resolveSave = resolve; })
    );
    editor.openProviderEditor({ kind: "ai", presets: PRESETS, onSave });

    const dialog = dialogNode();
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");
    fireClick(dialog.querySelector(".provider-editor-save"));
    await flushMicrotasks();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(statusNode(dialog).textContent).toBe("正在保存...");

    editor.closeProviderEditor(true);
    expect(document.querySelector(".provider-editor-dialog")).toBeNull();

    resolveSave!({ ok: false, error: "boom" });
    await flushMicrotasks();
    expect(document.querySelector(".provider-editor-dialog")).toBeNull();
    expect(document.querySelector(".confirm-dialog-host")).toBeNull();
  });

  it("S2 关旧开新：旧会话的过期保存回执不覆盖新会话状态行", async () => {
    const editor = await import("../../apps/extension/src/ui/provider-editor.js");
    let resolveSave: ((result: { ok: boolean; error?: string }) => void) | undefined;
    const onSaveA = vi.fn(
      () => new Promise<{ ok: boolean; error?: string }>((resolve) => { resolveSave = resolve; })
    );
    editor.openProviderEditor({ kind: "ai", presets: PRESETS, onSave: onSaveA });
    const dialogA = dialogNode();
    setFieldValue(dialogA.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");
    setFieldValue(dialogA.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");
    fireClick(dialogA.querySelector(".provider-editor-save"));
    await flushMicrotasks();
    expect(onSaveA).toHaveBeenCalledTimes(1);

    editor.closeProviderEditor(true);
    editor.openProviderEditor({ kind: "ai", presets: PRESETS, onSave: async () => ({ ok: true }) });
    const dialogB = dialogNode();
    expect(dialogB).not.toBe(dialogA);

    resolveSave!({ ok: false, error: "旧会话错误" });
    await flushMicrotasks();

    expect(document.querySelector(".provider-editor-dialog")).toBe(dialogB);
    expect(statusNode(dialogB).hidden, "新会话状态行被过期回执写脏").toBe(true);
    expect(statusNode(dialogB).textContent).toBe("");
  });

  it("S3 探针在飞时关旧开新：ASR 探针回执不写新会话状态行", async () => {
    const editor = await import("../../apps/extension/src/ui/provider-editor.js");
    const { testAsrConnection } = await import("../../apps/extension/src/asr/provider-test.js");
    let resolveProbe: ((result: Awaited<ReturnType<typeof testAsrConnection>>) => void) | undefined;
    vi.mocked(testAsrConnection).mockImplementationOnce(
      () => new Promise((resolve) => { resolveProbe = resolve; })
    );

    editor.openProviderEditor({ kind: "asr", presets: PRESETS, onSave: async () => ({ ok: true }) });
    const dialogA = dialogNode();
    setFieldValue(dialogA.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://asr.example.com/v1");
    setFieldValue(dialogA.querySelector<HTMLInputElement>(".provider-editor-model")!, "whisper-1");
    fireClick(dialogA.querySelector(".provider-editor-test"));
    await flushMicrotasks();
    expect(testAsrConnection).toHaveBeenCalledTimes(1);

    editor.closeProviderEditor(true);
    editor.openProviderEditor({ kind: "asr", presets: PRESETS, onSave: async () => ({ ok: true }) });
    const dialogB = dialogNode();

    resolveProbe!({ ok: true });
    await flushMicrotasks();

    expect(statusNode(dialogB).hidden, "新会话状态行被过期探针回执写脏").toBe(true);
    expect(statusNode(dialogB).textContent).toBe("");
  });

  it("S4 行级测试在飞时删行：过期回执不写已删行（存活判据）", async () => {
    const editor = await import("../../apps/extension/src/ui/provider-editor.js");
    const { testAiProviderConnection } = await import("../../apps/extension/src/ai/provider-test.js");
    let resolveProbe: ((result: { ok: true } | { ok: false; error: string }) => void) | undefined;
    vi.mocked(testAiProviderConnection).mockImplementationOnce(
      () => new Promise((resolve) => { resolveProbe = resolve; })
    );

    editor.openProviderEditor({ kind: "ai", presets: PRESETS, onSave: async () => ({ ok: true }) });
    const dialog = dialogNode();
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");
    fireClick(dialog.querySelector(".provider-editor-model-add"));
    const row = dialog.querySelector<HTMLElement>(".provider-editor-model-row")!;
    setFieldValue(row.querySelector<HTMLInputElement>(".provider-editor-model-id")!, "gpt-4o-mini");

    fireClick(row.querySelector(".provider-editor-model-test"));
    expect(row.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("loading");
    await flushMicrotasks();
    expect(testAiProviderConnection, "探针应已在飞").toHaveBeenCalledTimes(1);

    fireClick(row.querySelector(".provider-editor-model-remove"));
    expect(dialog.querySelectorAll(".provider-editor-model-row")).toHaveLength(0);

    resolveProbe!({ ok: true });
    await flushMicrotasks();

    expect(row.isConnected).toBe(false);
    expect(
      row.querySelector<HTMLButtonElement>(".provider-editor-model-test")!.disabled,
      "过期回执写了已删行（存活判据失效）"
    ).toBe(true);
    expect(row.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("loading");
  });

  it("S5 「获取可用模型」权限在飞时关 Modal：回执不触发注定过期的模型请求", async () => {
    const editor = await import("../../apps/extension/src/ui/provider-editor.js");
    deferPermission = true;
    editor.openProviderEditor({ kind: "ai", presets: PRESETS, onSave: async () => ({ ok: true }) });

    const dialog = dialogNode();
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");
    fireClick(dialog.querySelector(".provider-editor-fetch"));

    expect(document.querySelector(".provider-editor-fetch-dialog")).toBeTruthy();
    expect(pendingPermission, "权限代申请应已在点击同步链上发出").toBeTruthy();

    editor.closeProviderEditor(true);
    pendingPermission!({ ok: true });
    await flushMicrotasks();

    expect(sent.filter((message) => message.type === "ai-providers-models")).toEqual([]);
    const { fetchProviderModels } = await import("../../apps/extension/src/ai/provider-models.js");
    expect(vi.mocked(fetchProviderModels)).not.toHaveBeenCalled();
    expect(document.querySelector(".provider-editor-fetch-dialog")).toBeNull();
  });

  it("S6 平台测试权限在飞时关 Modal：同步触发权限申请，关闭后丢弃权限成功回执与后续探针", async () => {
    const editor = await import("../../apps/extension/src/ui/provider-editor.js");
    deferPermission = true;
    editor.openProviderEditor({ kind: "asr", presets: PRESETS, onSave: async () => ({ ok: true }) });

    const dialog = dialogNode();
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://asr.example.com/v1");
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-model")!, "whisper-1");
    fireClick(dialog.querySelector(".provider-editor-test"));

    expect(pendingPermission, "权限代申请必须同步触发").toBeTruthy();
    expect(sent.find((message) => message.type === "request-provider-origins")?.baseUrls).toEqual([
      "https://asr.example.com/v1",
      "https://*.oss-cn-beijing.aliyuncs.com/*",
      "https://*.oss-cn-wulanchabu.aliyuncs.com/*",
      "https://dashscope.aliyuncs.com/*",
      "wss://dashscope.aliyuncs.com/*"
    ]);
    expect(testAsrConnection).not.toHaveBeenCalled();

    editor.closeProviderEditor(true);
    pendingPermission!({ ok: true });
    await flushMicrotasks();

    expect(testAsrConnection, "会话关闭后不得触发探针").not.toHaveBeenCalled();
    expect(document.querySelector(".provider-editor-dialog")).toBeNull();
  });

  it("S7 平台测试权限被拒且会话当前时展示拒绝错误且不触发探针", async () => {
    const editor = await import("../../apps/extension/src/ui/provider-editor.js");
    installBus({
      "request-provider-origins": () => ({ ok: false, error: "用户取消授权" })
    });
    editor.openProviderEditor({ kind: "asr", presets: PRESETS, onSave: async () => ({ ok: true }) });

    const dialog = dialogNode();
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://asr.example.com/v1");
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-model")!, "whisper-1");
    fireClick(dialog.querySelector(".provider-editor-test"));
    await flushMicrotasks();

    expect(statusNode(dialog).hidden).toBe(false);
    expect(statusNode(dialog).dataset.error).toBe("true");
    expect(statusNode(dialog).textContent).toContain("用户取消授权");
    expect(testAsrConnection).not.toHaveBeenCalled();
  });

  it("S8 「获取可用模型」拉取在飞时关子视图重开：旧回执不覆盖新子视图（票 09 代次令牌）", async () => {
    const editor = await import("../../apps/extension/src/ui/provider-editor.js");
    const { fetchProviderModels } = await import("../../apps/extension/src/ai/provider-models.js");
    let resolveA: ((result: { ok: true; models: string[] } | { ok: false; error: string }) => void) | undefined;
    let resolveB: ((result: { ok: true; models: string[] } | { ok: false; error: string }) => void) | undefined;
    vi.mocked(fetchProviderModels)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveA = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveB = resolve; }));

    editor.openProviderEditor({ kind: "ai", presets: PRESETS, onSave: async () => ({ ok: true }) });
    const dialog = dialogNode();
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");

    fireClick(dialog.querySelector(".provider-editor-fetch"));
    await flushMicrotasks();
    expect(document.querySelector(".provider-editor-fetch-dialog")).toBeTruthy();
    fireClick(document.querySelector(".provider-editor-fetch-cancel"));
    expect(document.querySelector(".provider-editor-fetch-dialog")).toBeNull();

    fireClick(dialog.querySelector(".provider-editor-fetch"));
    await flushMicrotasks();
    expect(document.querySelector(".provider-editor-fetch-dialog")).toBeTruthy();
    expect(vi.mocked(fetchProviderModels), "重开的子视图应发起新拉取").toHaveBeenCalledTimes(2);

    resolveA!({ ok: true, models: ["stale-model"] });
    await flushMicrotasks();
    expect(document.querySelector('.provider-editor-fetch-check[value="stale-model"]')).toBeNull();

    resolveB!({ ok: true, models: ["fresh-model"] });
    await flushMicrotasks();
    expect(document.querySelector('.provider-editor-fetch-check[value="fresh-model"]')).toBeTruthy();
  });
});

describe("provider-editor 对外窄接口（initialFocusField / LinkedCredentialAction seam）", () => {
  it("initialFocusField 支持打开后直聚焦 apiKey 或 models 控件", async () => {
    const editor = await import("../../apps/extension/src/ui/provider-editor.js");

    editor.openProviderEditor({
      kind: "ai",
      presets: PRESETS,
      onSave: async () => ({ ok: true }),
      initialFocusField: "apiKey"
    });
    expect(document.activeElement).toBe(document.querySelector(".provider-editor-apikey"));

    editor.openProviderEditor({
      kind: "ai",
      presets: PRESETS,
      onSave: async () => ({ ok: true }),
      initialFocusField: "models"
    });
    expect(document.activeElement).toBe(document.querySelector('[data-provider-editor-action="add-model"]'));

    editor.openProviderEditor({
      kind: "asr",
      presets: PRESETS,
      onSave: async () => ({ ok: true }),
      initialFocusField: "models"
    });
    expect(document.activeElement).toBe(document.querySelector(".provider-editor-model"));
  });

  it("点击凭据动作按钮走上下文 seam：自动防重入禁用、ctx.stashDraft 返回深拷贝草稿、ctx.refreshLinkedCredential 刷新栏位与提示", async () => {
    const editor = await import("../../apps/extension/src/ui/provider-editor.js");
    let linkedState: "unconfigured" | "configured" = "unconfigured";
    let resolveAction!: () => void;
    let capturedCtx: import("../../apps/extension/src/ui/provider-editor.js").LinkedCredentialActionContext | null = null;
    const onAction = vi.fn((ctx: import("../../apps/extension/src/ui/provider-editor.js").LinkedCredentialActionContext) => {
      capturedCtx = ctx;
      return new Promise<void>((resolve) => {
        resolveAction = resolve;
      });
    });

    editor.openProviderEditor({
      kind: "search",
      item: {
        id: "s_1",
        presetId: "tavily",
        name: "Tavily",
        type: "tavily",
        baseUrl: "https://api.tavily.com",
        hasSavedKey: false
      },
      presets: [
        { id: "tavily", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com", requiresKey: false }
      ],
      onSave: async () => ({ ok: true }),
      resolveLinkedCredential: () =>
        linkedState === "unconfigured"
          ? {
              statusText: "未配置官方 Key",
              actionLabel: "配置官方 Key",
              onAction
            }
          : {
              statusText: "已配置官方 Key",
              actionLabel: "重新检查",
              onAction
            }
    });

    const dialog = dialogNode();
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-name")!, "自定义搜索");

    const actionBtn = dialog.querySelector<HTMLButtonElement>(".provider-editor-linked-credential-btn")!;
    expect(actionBtn.disabled).toBe(false);

    fireClick(actionBtn);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(actionBtn.disabled).toBe(true);

    fireClick(actionBtn);
    expect(onAction).toHaveBeenCalledTimes(1);

    const stash = capturedCtx!.stashDraft()!;
    expect(stash).toMatchObject({
      editingId: "s_1",
      draft: { name: "自定义搜索" },
      baseline: { name: "Tavily" }
    });
    stash.draft.name = "外部篡改";
    expect(capturedCtx!.stashDraft()?.draft.name).toBe("自定义搜索");

    linkedState = "configured";
    capturedCtx!.refreshLinkedCredential({ message: "凭据状态已更新", isError: false });
    expect(dialog.querySelector(".provider-editor-linked-credential-text")!.textContent).toBe("已配置官方 Key");
    expect(statusNode(dialog).textContent).toBe("凭据状态已更新");
    expect(dialog.querySelector<HTMLButtonElement>(".provider-editor-linked-credential-btn")!.disabled).toBe(true);

    resolveAction();
    await flushMicrotasks();
    expect(dialog.querySelector<HTMLButtonElement>(".provider-editor-linked-credential-btn")!.disabled).toBe(false);

    editor.closeProviderEditor(true);
    expect(capturedCtx!.stashDraft()).toBeNull();
  });

  it("关联凭据动作与保存并发且前者先结束时，清除关联按钮 aria-busy 且保存结束后不泄漏繁忙态", async () => {
    const editor = await import("../../apps/extension/src/ui/provider-editor.js");
    let resolveAction!: () => void;
    let resolveSave!: (result: { ok: boolean; error?: string }) => void;

    editor.openProviderEditor({
      kind: "search",
      item: {
        id: "s_overlap",
        presetId: "tavily",
        name: "Tavily",
        type: "tavily",
        baseUrl: "https://api.tavily.com",
        hasSavedKey: false
      },
      presets: [
        { id: "tavily", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com", requiresKey: false }
      ],
      onSave: vi.fn(() => new Promise<{ ok: boolean; error?: string }>((resolve) => {
        resolveSave = resolve;
      })),
      resolveLinkedCredential: () => ({
        statusText: "未配置官方 Key",
        actionLabel: "配置官方 Key",
        onAction: () => new Promise<void>((resolve) => {
          resolveAction = resolve;
        })
      })
    });

    const dialog = dialogNode();
    const actionBtn = dialog.querySelector<HTMLButtonElement>(".provider-editor-linked-credential-btn")!;
    const saveBtn = dialog.querySelector<HTMLButtonElement>(".provider-editor-save")!;

    fireClick(actionBtn);
    expect(actionBtn.disabled).toBe(true);
    expect(actionBtn.getAttribute("aria-busy")).toBe("true");

    fireClick(saveBtn);
    await flushMicrotasks();
    expect(saveBtn.disabled).toBe(true);
    expect(saveBtn.getAttribute("aria-busy")).toBe("true");

    resolveAction();
    await flushMicrotasks();
    expect(actionBtn.disabled).toBe(true);
    expect(actionBtn.getAttribute("aria-busy")).toBeNull();

    resolveSave({ ok: false, error: "保存失败" });
    await flushMicrotasks();
    expect(saveBtn.disabled).toBe(false);
    expect(saveBtn.getAttribute("aria-busy")).toBeNull();
    expect(actionBtn.disabled).toBe(false);
    expect(actionBtn.getAttribute("aria-busy")).toBeNull();
  });
});
