import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ASR_PROVIDER_PRESETS, PRESETS, SEARCH_PROVIDER_PRESETS } from "@biliscript/core/settings/presets";
import { LIVE_PROVIDER_PRESETS } from "../../apps/extension/src/live/live-provider-store.js";
import type { ProviderRowItem } from "@biliscript/reader/ui/provider-row";

type SentMessage = { type: string } & Record<string, unknown>;

const { testAsrConnection, testLiveConnection } = vi.hoisted(() => ({
  testAsrConnection: vi.fn(async (_params: { baseUrl?: string; model?: string }) => ({ ok: true })),
  testLiveConnection: vi.fn(async (_params: { baseUrl?: string; model?: string }) => ({ ok: true }))
}));

vi.mock("../../apps/extension/src/asr/provider-test.js", () => ({ testAsrConnection }));
vi.mock("../../apps/extension/src/asr/provider-models.js", () => ({
  listAsrModels: vi.fn(async () => ({ ok: false, error: "not used" }))
}));
vi.mock("../../apps/extension/src/live/live-provider-probe.js", () => ({
  testLiveConnection,
  listLiveVoices: vi.fn(async () => ({ ok: false, error: "not used" })),
  listLiveModels: vi.fn(async () => ({ ok: false, error: "not used" }))
}));

import { closeProviderEditor, openProviderEditor } from "../../apps/extension/src/ui/provider-editor.js";
import { resetProviderEditorState, waitForFast } from "../helpers/reset-provider-editor-state.js";

let sent: SentMessage[] = [];
let denyOrigins: string | null = null;

function installBus(): void {
  sent = [];
  const sendMessage = vi.fn((message: SentMessage, callback?: (response?: unknown) => void) => {
    sent.push(message);
    if (message.type === "request-provider-origins") {
      callback?.(denyOrigins ? { ok: false, error: denyOrigins } : { ok: true });
      return undefined;
    }
    callback?.({ ok: true, providers: [] });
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

async function openEditor(options: {
  kind?: "ai" | "asr" | "search" | "live";
  firstSetup?: boolean;
  item?: ProviderRowItem | null;
  presets?: Parameters<typeof openProviderEditor>[0]["presets"];
  onSave?: (kind: string, upsert: ProviderRowItem) => Promise<{ ok: boolean; error?: string; permissionDenied?: boolean }>;
  onDelete?: Parameters<typeof openProviderEditor>[0]["onDelete"];
} = {}): Promise<HTMLElement> {
  const kind = options.kind ?? "ai";
  const presets =
    options.presets ??
    (kind === "asr"
      ? ASR_PROVIDER_PRESETS
      : kind === "live"
        ? LIVE_PROVIDER_PRESETS
        : PRESETS);
  openProviderEditor({
    kind,
    item: options.item ?? null,
    presets,
    onSave: options.onSave ?? (async () => ({ ok: true })),
    ...(options.onDelete !== undefined ? { onDelete: options.onDelete } : {}),
    firstSetup: options.firstSetup === true
  });
  return document.querySelector<HTMLElement>(".provider-editor-dialog")!;
}

function fireClick(node: Element | null): void {
  node!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function setFieldValue(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function fieldError(id: string): HTMLElement {
  return document.getElementById(id)!;
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".provider-editor-dialog");
}

beforeEach(() => {
  resetProviderEditorState();
  mountView();
  installBus();
  denyOrigins = null;
  testAsrConnection.mockReset();
  testAsrConnection.mockResolvedValue({ ok: true });
  testLiveConnection.mockReset();
  testLiveConnection.mockResolvedValue({ ok: true });
});

afterEach(() => {
  closeProviderEditor(true);
});

describe("语义化表单提交", () => {
  it("字段与底部动作同属 form：保存键是 submit、取消是 button，表单 submit 走同一条保存链", async () => {
    const onSave = vi.fn(async () => ({ ok: true }));
    const editor = await openEditor({ onSave });
    const form = editor.querySelector<HTMLFormElement>("form.provider-editor-form")!;
    expect(form).toBeTruthy();
    expect(form.noValidate).toBe(true);
    expect(editor.querySelector<HTMLButtonElement>(".provider-editor-save")!.type).toBe("submit");
    expect(editor.querySelector<HTMLButtonElement>(".provider-editor-cancel")!.type).toBe("button");

    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await waitForFast(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
  });

  it("保存键点击取消原生提交默认动作，不会与 form submit 重复结算", async () => {
    const onSave = vi.fn(async () => ({ ok: true }));
    const editor = await openEditor({ onSave });
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");

    fireClick(editor.querySelector(".provider-editor-save"));

    await waitForFast(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
  });
});

describe("字段级校验与焦点定位", () => {
  it("AI 缺 URL / Key：错误落到具体控件，聚焦首个无效字段；修正只清已解决错误", async () => {
    const onSave = vi.fn(async () => ({ ok: true }));
    const editor = await openEditor({ onSave });
    const baseUrl = editor.querySelector<HTMLInputElement>(".provider-editor-baseurl")!;
    const apiKey = editor.querySelector<HTMLInputElement>(".provider-editor-apikey")!;

    fireClick(editor.querySelector(".provider-editor-save"));

    expect(onSave).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(baseUrl);
    expect(baseUrl.getAttribute("aria-invalid")).toBe("true");
    expect(baseUrl.getAttribute("aria-describedby")).toBe("provider-editor-error-baseurl");
    expect(fieldError("provider-editor-error-baseurl").hidden).toBe(false);
    expect(fieldError("provider-editor-error-baseurl").textContent).toBe("请填写 API 地址");
    expect(fieldError("provider-editor-error-apikey").hidden).toBe(false);
    expect(fieldError("provider-editor-error-apikey").textContent).toContain("需要填写 API Key");
    expect(editor.querySelector<HTMLElement>(".provider-editor-status")!.textContent).toBe("请填写 API 地址");

    setFieldValue(baseUrl, "https://api.example.com/v1");
    expect(baseUrl.getAttribute("aria-invalid")).toBeNull();
    expect(fieldError("provider-editor-error-baseurl").hidden).toBe(true);
    expect(fieldError("provider-editor-error-apikey").hidden).toBe(false);
    expect(editor.querySelector<HTMLElement>(".provider-editor-status")!.textContent).toContain("需要填写 API Key");

    setFieldValue(apiKey, "sk-test");
    expect(fieldError("provider-editor-error-apikey").hidden).toBe(true);
    expect(apiKey.getAttribute("aria-invalid")).toBeNull();
    expect(editor.querySelector<HTMLElement>(".provider-editor-status")!.hidden).toBe(true);
  });

  it("非法 API 地址：同样定位到地址控件", async () => {
    const onSave = vi.fn(async () => ({ ok: true }));
    const editor = await openEditor({ onSave });
    const baseUrl = editor.querySelector<HTMLInputElement>(".provider-editor-baseurl")!;
    setFieldValue(baseUrl, "api.example.com/v1");
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");

    fireClick(editor.querySelector(".provider-editor-save"));

    expect(onSave).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(baseUrl);
    expect(fieldError("provider-editor-error-baseurl").textContent).toContain("http://");
  });

  it("ASR 单模型字段：缺模型名定位到模型输入", async () => {
    const onSave = vi.fn(async () => ({ ok: true }));
    const editor = await openEditor({ kind: "asr", onSave });
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://asr.example.com/v1");
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-model")!, "");

    fireClick(editor.querySelector(".provider-editor-save"));

    expect(onSave).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(editor.querySelector<HTMLInputElement>(".provider-editor-model"));
    expect(fieldError("provider-editor-error-model").hidden).toBe(false);
    expect(fieldError("provider-editor-error-model").textContent).toBe("请填写模型名");
  });

  it("首配缺模型：0 行聚焦「添加模型」，仅空行聚焦首个空模型框，输入非空模型后实时清错", async () => {
    const onSave = vi.fn(async () => ({ ok: true }));
    const editor = await openEditor({ firstSetup: true, onSave });
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");

    fireClick(editor.querySelector(".provider-editor-save"));

    expect(onSave).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(editor.querySelector(".provider-editor-model-add"));
    expect(fieldError("provider-editor-error-models").hidden).toBe(false);
    expect(fieldError("provider-editor-error-models").textContent).toBe("请至少添加一个模型后再保存");
    expect(editor.querySelector<HTMLElement>(".provider-editor-status")!.textContent).toContain("请至少添加一个模型");

    fireClick(editor.querySelector(".provider-editor-model-add"));
    expect(fieldError("provider-editor-error-models").hidden).toBe(false);
    fireClick(editor.querySelector(".provider-editor-save"));
    const modelInput = editor.querySelector<HTMLInputElement>(".provider-editor-model-id")!;
    expect(document.activeElement).toBe(modelInput);
    expect(modelInput.getAttribute("aria-invalid")).toBe("true");

    setFieldValue(modelInput, "gpt-4o-mini");
    expect(fieldError("provider-editor-error-models").hidden).toBe(true);
    expect(modelInput.getAttribute("aria-invalid")).toBeNull();
    expect(editor.querySelector<HTMLElement>(".provider-editor-status")!.hidden).toBe(true);
  });

  it("普通保存失败（非权限）不被字段修正误清", async () => {
    const editor = await openEditor({
      onSave: async () => ({ ok: false, error: "sync 配额不足" })
    });
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");
    fireClick(editor.querySelector(".provider-editor-save"));
    await waitForFast(() => {
      expect(editor.querySelector<HTMLElement>(".provider-editor-status")!.textContent).toBe("sync 配额不足");
    });

    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api2.example.com/v1");
    expect(editor.querySelector<HTMLElement>(".provider-editor-status")!.textContent).toBe("sync 配额不足");
  });
});

describe("重复提交拦截", () => {
  it("合法提交在飞时忽略后一次（保存键双击 + 表单连发只落盘一次）", async () => {
    let resolveSave: ((result: { ok: boolean }) => void) | undefined;
    const onSave = vi.fn(
      () => new Promise<{ ok: boolean }>((resolve) => { resolveSave = resolve; })
    );
    const editor = await openEditor({ onSave });
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");

    fireClick(editor.querySelector(".provider-editor-save"));
    fireClick(editor.querySelector(".provider-editor-save"));
    editor
      .querySelector("form.provider-editor-form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(editor.querySelector<HTMLButtonElement>(".provider-editor-save")!.disabled).toBe(true);

    resolveSave!({ ok: true });
    await waitForFast(() => {
      expect(dialog()).toBeNull();
    });
  });
});

describe("焦点约束与归还", () => {
  it("Tab 在当前层内环绕：末位 Tab 回首位，首位 Shift+Tab 回末位", async () => {
    const editor = await openEditor();
    const first = editor.querySelector<HTMLElement>(".provider-editor-close")!;
    const last = editor.querySelector<HTMLElement>(".provider-editor-save")!;

    last.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(first);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })
    );
    expect(document.activeElement).toBe(last);
  });

  it("取消关闭后焦点归还仍有效的触发控件", async () => {
    const trigger = document.createElement("button");
    trigger.textContent = "编辑";
    document.getElementById("biliscript-reading-view")!.appendChild(trigger);
    trigger.focus();

    await openEditor();
    expect(document.activeElement).toBe(dialog());

    fireClick(document.querySelector(".provider-editor-cancel"));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("触发控件已移除时不归还焦点", async () => {
    const trigger = document.createElement("button");
    document.getElementById("biliscript-reading-view")!.appendChild(trigger);
    trigger.focus();

    await openEditor();
    trigger.remove();
    fireClick(document.querySelector(".provider-editor-cancel"));
    expect(document.activeElement).not.toBe(trigger);
  });

  it("dirty 确认框打开后焦点进入确认层，Esc 只结算确认框；取消后焦点回编辑器", async () => {
    const editor = await openEditor();
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    const confirm = document.querySelector<HTMLElement>(".confirm-dialog")!;
    expect(confirm).toBeTruthy();
    expect(document.activeElement).toBe(confirm.querySelector(".confirm-dialog-cancel"));

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(confirm.contains(document.activeElement)).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.querySelector(".confirm-dialog")).toBeNull();
    expect(dialog()).toBe(editor);
    expect(document.activeElement).toBe(editor);
  });

  it("设置抽屉收起：确认框与编辑器一起收场，不留孤儿弹层", async () => {
    const editor = await openEditor();
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.querySelector(".confirm-dialog")).toBeTruthy();

    document.getElementById("biliscript-reading-settings-panel")!.hidden = true;
    await waitForFast(() => {
      expect(dialog()).toBeNull();
      expect(document.querySelector(".confirm-dialog-host")).toBeNull();
    });
  });
});

describe("权限失败区分与重新授权", () => {
  it("保存权限被拒：状态行标「未保存」，保存键保持可点（再次点击重新授权）", async () => {
    const onSave = vi.fn(async () => ({
      ok: false,
      error: "未授权 https://api.example.com/*，保存已中止",
      permissionDenied: true
    }));
    const editor = await openEditor({ onSave });
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");

    fireClick(editor.querySelector(".provider-editor-save"));
    await waitForFast(() => {
      expect(editor.querySelector<HTMLElement>(".provider-editor-status")!.textContent).toContain("未保存");
    });
    const status = editor.querySelector<HTMLElement>(".provider-editor-status")!;
    expect(status.textContent).toContain("重新授权");
    expect(editor.querySelector<HTMLButtonElement>(".provider-editor-save")!.disabled).toBe(false);

    fireClick(editor.querySelector(".provider-editor-save"));
    await waitForFast(() => {
      expect(onSave).toHaveBeenCalledTimes(2);
    });
  });

  it("测试权限被拒：状态行标「未测试」，不发探针、按钮可再点", async () => {
    denyOrigins = "未授权 https://asr.example.com/*，操作已中止";
    const editor = await openEditor({ kind: "asr" });
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://asr.example.com/v1");
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-model")!, "whisper-1");

    fireClick(editor.querySelector(".provider-editor-test"));

    await waitForFast(() => {
      expect(editor.querySelector<HTMLElement>(".provider-editor-status")!.textContent).toContain("未测试");
    });
    const status = editor.querySelector<HTMLElement>(".provider-editor-status")!;
    expect(status.textContent).toContain("重新授权");
    expect(testAsrConnection).not.toHaveBeenCalled();
    expect(editor.querySelector<HTMLButtonElement>(".provider-editor-test")!.disabled).toBe(false);
  });

  it("拉取模型权限被拒：子视图标「未拉取」并提供原位重试（重新授权）", async () => {
    denyOrigins = "未授权 https://token.sensenova.cn/*，操作已中止";
    const editor = await openEditor();
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://token.sensenova.cn/v1");
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");

    fireClick(editor.querySelector(".provider-editor-fetch"));

    await waitForFast(() => {
      expect(document.querySelector<HTMLElement>(".provider-editor-fetch-error")!.hidden).toBe(false);
    });
    const error = document.querySelector<HTMLElement>(".provider-editor-fetch-error")!;
    expect(error.textContent).toContain("未拉取");
    expect(error.textContent).toContain("重新授权");
    const retry = error.querySelector<HTMLButtonElement>(".provider-editor-fetch-retry")!;
    expect(retry.textContent).toBe("重试");

    fireClick(retry);
    await waitForFast(() => {
      expect(sent.filter((message) => message.type === "request-provider-origins")).toHaveLength(2);
    });
  });

  it("Live 测试：读当前未保存草稿，多 origin 合并为单次权限请求且落在点击同步链上；成功不自动保存", async () => {
    const editor = await openEditor({ kind: "live" });
    const baseUrl = editor.querySelector<HTMLInputElement>(".provider-editor-baseurl")!;
    const model = editor.querySelector<HTMLInputElement>(".provider-editor-model")!;
    setFieldValue(baseUrl, "https://draft.mosi.cn");
    setFieldValue(model, "moss-live-draft");
    setFieldValue(editor.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");

    fireClick(editor.querySelector(".provider-editor-test"));

    const requests = sent.filter((message) => message.type === "request-provider-origins");
    expect(requests).toHaveLength(1);
    expect(requests[0].baseUrls).toEqual([
      "https://draft.mosi.cn",
      "wss://draft.mosi.cn/v1/realtime?model=moss-live-draft"
    ]);
    await waitForFast(() => {
      expect(testLiveConnection).toHaveBeenCalledTimes(1);
    });
    expect(testLiveConnection.mock.calls[0][0]).toMatchObject({
      baseUrl: "https://draft.mosi.cn",
      model: "moss-live-draft"
    });
    expect(sent.some((message) => message.type === "live-providers-save")).toBe(false);
  });
});

describe("C1 跨类型弹窗结构与模型行尾部省略", () => {
  it.each([
    { kind: "ai" as const, presets: undefined, testSelector: ".provider-editor-model-test", baseUrl: "https://api.example.com/v1" },
    { kind: "asr" as const, presets: ASR_PROVIDER_PRESETS, testSelector: ".provider-editor-test", baseUrl: "https://asr.example.com/v1" },
    { kind: "search" as const, presets: SEARCH_PROVIDER_PRESETS, testSelector: ".provider-editor-test", baseUrl: "https://search.example.com/v1" }
  ])("$kind 编辑弹窗统一为顶栏关闭键、底栏删除键与无框测试文字键", async ({ kind, presets, testSelector, baseUrl }) => {
    const editor = await openEditor({
      kind,
      ...(presets ? { presets } : {}),
      onDelete: async () => ({ ok: true }),
      item: {
        id: `${kind}-c1`,
        presetId: kind === "asr" ? ASR_PROVIDER_PRESETS[0]!.id : kind === "search" ? SEARCH_PROVIDER_PRESETS[0]!.id : "custom",
        name: "C1 平台",
        baseUrl,
        apiKey: "",
        models: ["org/DeepSeek-V4.1-Flash-1214"]
      }
    });

    const head = editor.querySelector<HTMLElement>(".provider-editor-head")!;
    expect(head.querySelector(".provider-editor-delete")).toBeNull();
    expect(head.querySelector<HTMLButtonElement>(".provider-editor-close")?.dataset.providerEditorAction).toBe("close");

    const foot = editor.querySelector<HTMLElement>(".provider-editor-foot")!;
    expect(foot.querySelector<HTMLButtonElement>(".provider-editor-delete")?.textContent).toContain("删除平台");
    expect(foot.querySelector(".provider-editor-foot-actions .provider-editor-cancel")).not.toBeNull();
    expect(foot.querySelector(".provider-editor-foot-actions .provider-editor-save")).not.toBeNull();
    expect(["测试", "测试连接"]).toContain(editor.querySelector<HTMLButtonElement>(testSelector)!.textContent);

    fireClick(head.querySelector(".provider-editor-close"));
    await waitForFast(() => expect(dialog()).toBeNull());
  });

  it("AI 模型行仅含盒内模态图标与尾部省略层，聚焦展开完整 ID，失焦恢复保留尾部并更新尾部文本", async () => {
    const editor = await openEditor({
      kind: "ai",
      item: {
        id: "ai-c1-rows",
        presetId: "custom",
        name: "C1 平台",
        baseUrl: "https://api.example.com/v1",
        apiKey: "",
        models: ["org/DeepSeek-V4.1-Flash-1214"]
      }
    });

    const fetchBtn = editor.querySelector<HTMLButtonElement>(".provider-editor-fetch")!;
    expect(fetchBtn.textContent).toBe("获取模型");
    expect(fetchBtn.querySelector("svg")).not.toBeNull();

    const modelRow = editor.querySelector<HTMLElement>(".provider-editor-model-row")!;
    const input = modelRow.querySelector<HTMLInputElement>(".provider-editor-model-id")!;
    const valueBox = modelRow.querySelector<HTMLElement>(".provider-editor-model-value")!;
    const tailBdi = valueBox.querySelector<HTMLElement>(".provider-editor-model-tail bdi")!;
    expect(modelRow.querySelector(".provider-editor-model-status .provider-editor-model-result")).not.toBeNull();
    expect(modelRow.querySelector(".provider-editor-model-badge")).toBeNull();
    expect(input.value).toBe("org/DeepSeek-V4.1-Flash-1214");
    expect(valueBox.dataset.tailCollapsed).toBe("1");
    expect(tailBdi.textContent).toBe("org/DeepSeek-V4.1-Flash-1214");

    input.focus();
    input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(valueBox.dataset.tailCollapsed).toBe("0");

    input.value = "org/V4.1-Flash-1214";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.blur();
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await new Promise<void>((resolve) => queueMicrotask(() => resolve()));
    expect(valueBox.dataset.tailCollapsed).toBe("1");
    expect(tailBdi.textContent).toBe("org/V4.1-Flash-1214");
  });
});
