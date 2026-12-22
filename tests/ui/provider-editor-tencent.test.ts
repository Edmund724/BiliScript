import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ASR_PROVIDER_PRESETS,
  PRESETS,
  TENCENT_API_KEY_URL,
  TENCENT_ASR_BASE_URL,
  TENCENT_ASR_PRESET_ID,
  TENCENT_ASR_UI_ENGINES
} from "@biliscript/core/settings/presets";
import { normalizeTencentFreeEngine } from "../../apps/extension/src/ui/provider-preset-policy.js";
import {
  decodeTencentCredentials,
  encodeTencentCredentials
} from "@biliscript/core/asr/tencent-credentials";
import type { ProviderRowItem } from "@biliscript/reader/ui/provider-row";
import type { ProviderEditorSave } from "../../apps/extension/src/ui/provider-editor.js";

const mocks = vi.hoisted(() => ({
  testAsrConnection: vi.fn(async () => ({ ok: true }))
}));

vi.mock("../../apps/extension/src/asr/provider-test.js", () => ({
  testAsrConnection: mocks.testAsrConnection
}));

vi.mock("../../apps/extension/src/asr/provider-models.js", () => ({
  listAsrModels: vi.fn(async () => ({ ok: true, models: [] }))
}));

import { closeConfirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import { closeProviderEditor, openProviderEditor } from "../../apps/extension/src/ui/provider-editor.js";
import { asrProviderStore } from "../../apps/extension/src/asr/asr-provider-store.js";
import { flushMicrotasks, resetProviderEditorState } from "../helpers/reset-provider-editor-state.js";

function installBus(): void {
  (chrome as unknown as { runtime: { sendMessage: unknown } }).runtime.sendMessage = vi.fn(
    (_message: unknown, callback?: (response?: unknown) => void) => {
      callback?.({ ok: true });
      return undefined;
    }
  );
}

function mountView(): void {
  document.body.innerHTML = `
    <div id="biliscript-reading-view">
      <section id="biliscript-reading-settings-panel"></section>
    </div>`;
}

function fireClick(node: Element | null): void {
  node!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function setFieldValue(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function switchSelect(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event("change"));
}

beforeEach(() => {
  resetProviderEditorState();
  installBus();
  mountView();
  mocks.testAsrConnection.mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  closeConfirmDialog();
  closeProviderEditor(true);
});

describe("腾讯云 ASR 双凭证表单与受限免费引擎选择", () => {
  it("选择腾讯云预设时展示 SecretId / SecretKey 双输入框与含 auto 默认项的 7 引擎下拉，隐藏单 Key 与自由模型输入", () => {
    openProviderEditor({
      kind: "asr",
      presetId: TENCENT_ASR_PRESET_ID,
      presets: ASR_PROVIDER_PRESETS,
      onSave: async () => ({ ok: true })
    });

    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    const apiKeyField = dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!.closest<HTMLElement>(".provider-editor-field")!;
    const modelField = dialog.querySelector<HTMLInputElement>(".provider-editor-model")!.closest<HTMLElement>(".provider-editor-field")!;
    const secretIdInput = dialog.querySelector<HTMLInputElement>(".provider-editor-tencent-secret-id")!;
    const secretKeyInput = dialog.querySelector<HTMLInputElement>(".provider-editor-tencent-secret-key")!;
    const appIdInput = dialog.querySelector<HTMLInputElement>(".provider-editor-tencent-app-id");
    const secretIdField = secretIdInput.closest<HTMLElement>(".provider-editor-field")!;
    const secretKeyField = secretKeyInput.closest<HTMLElement>(".provider-editor-field")!;
    const appIdField = appIdInput?.closest<HTMLElement>(".provider-editor-field");
    const appIdLabel = appIdField?.querySelector<HTMLLabelElement>("label");
    const keyLink = dialog.querySelector<HTMLAnchorElement>(".provider-editor-tencent-key-link")!;
    const engineSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-tencent-engine")!;
    const engineField = engineSelect.closest<HTMLElement>(".provider-editor-field")!;

    expect(apiKeyField.hidden).toBe(true);
    expect(modelField.hidden).toBe(true);
    expect(secretIdField.hidden).toBe(false);
    expect(secretKeyField.hidden).toBe(false);
    expect(appIdField?.hidden).toBe(false);
    expect(secretIdInput.type).toBe("text");
    expect(secretKeyInput.type).toBe("password");
    expect(appIdInput?.type).toBe("text");
    expect(secretIdInput.required).toBe(true);
    expect(secretKeyInput.required).toBe(true);
    expect(appIdInput?.required).toBe(false);
    expect(appIdLabel?.textContent).toContain("可选");
    expect(appIdLabel?.textContent).toContain("极速版 5h/月");
    expect(appIdInput?.placeholder).toContain("APPID");
    expect(appIdInput?.placeholder).toContain("UIN");
    expect(appIdInput?.placeholder).not.toContain("125");
    expect(keyLink.hidden).toBe(false);
    expect(keyLink.getAttribute("href")).toBe(TENCENT_API_KEY_URL);
    expect(engineField.hidden).toBe(false);
    expect(Array.from(engineSelect.options).map((opt) => opt.value)).toEqual([...TENCENT_ASR_UI_ENGINES]);
    expect(Array.from(engineSelect.options).map((opt) => opt.textContent)).toEqual([
      "auto（自动 · 按视频标题推断 · 默认）",
      "16k_zh（中文普通话）",
      "16k_zh-PY（中英粤混合）",
      "16k_en（英语）",
      "16k_ja（日语）",
      "16k_ko（韩语）",
      "16k_yue（粤语）"
    ]);
    expect(engineSelect.value).toBe("auto");
  });

  it("白名单内非精选引擎在归一化与编辑弹窗中保持兼容不误拒，非免费引擎与空值回退至默认 auto", async () => {
    expect(normalizeTencentFreeEngine("auto")).toBe("auto");
    expect(normalizeTencentFreeEngine("")).toBe("auto");
    expect(normalizeTencentFreeEngine("16k_zh")).toBe("16k_zh");
    expect(normalizeTencentFreeEngine("16k_zh-TW")).toBe("16k_zh-TW");
    expect(normalizeTencentFreeEngine("16k_de")).toBe("16k_de");
    expect(normalizeTencentFreeEngine("16k_zh_en_2.0")).toBe("auto");
    expect(normalizeTencentFreeEngine("8k_zh")).toBe("auto");

    const saved: ProviderRowItem[] = [];
    const onSave = vi.fn<ProviderEditorSave>(async (_kind, upsert) => {
      saved.push(upsert);
      return { ok: true };
    });

    openProviderEditor({
      kind: "asr",
      item: {
        id: "asr_tx_de",
        presetId: TENCENT_ASR_PRESET_ID,
        name: "腾讯云 ASR",
        type: "tencent-asr",
        baseUrl: TENCENT_ASR_BASE_URL,
        model: "16k_de",
        hasSavedKey: true
      },
      presets: ASR_PROVIDER_PRESETS,
      onSave
    });

    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog");
    const engineSelect = dialog?.querySelector<HTMLSelectElement>(".provider-editor-tencent-engine");
    expect(engineSelect?.value).toBe("16k_de");
    expect(Array.from(engineSelect?.options ?? []).map((opt) => opt.value)).toContain("16k_de");

    fireClick(dialog?.querySelector(".provider-editor-save") ?? null);
    await flushMicrotasks();
    expect(saved).toHaveLength(1);
    expect(saved[0]?.model).toBe("16k_de");
  });

  it("新增腾讯云平台：缺任意凭证阻断保存；填全后编码 JSON 落盘并支持切换免费引擎与连接测试", async () => {
    const saved: ProviderRowItem[] = [];
    const onSave = vi.fn<ProviderEditorSave>(async (_kind, upsert) => {
      saved.push(upsert);
      return { ok: true };
    });

    openProviderEditor({
      kind: "asr",
      presetId: TENCENT_ASR_PRESET_ID,
      presets: ASR_PROVIDER_PRESETS,
      onSave
    });

    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    const secretIdInput = dialog.querySelector<HTMLInputElement>(".provider-editor-tencent-secret-id")!;
    const secretKeyInput = dialog.querySelector<HTMLInputElement>(".provider-editor-tencent-secret-key")!;
    const engineSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-tencent-engine")!;

    fireClick(dialog.querySelector(".provider-editor-save"));
    expect(onSave).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(secretIdInput);
    expect(document.getElementById("provider-editor-error-tencent-secret-id")!.hidden).toBe(false);

    setFieldValue(secretIdInput, "AKID_NEW");
    fireClick(dialog.querySelector(".provider-editor-test"));
    expect(mocks.testAsrConnection).not.toHaveBeenCalled();
    expect(dialog.querySelector<HTMLElement>(".provider-editor-status")!.textContent).toContain("SecretKey");

    fireClick(dialog.querySelector(".provider-editor-save"));
    expect(onSave).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(secretKeyInput);

    setFieldValue(secretKeyInput, "KEY_NEW");
    switchSelect(engineSelect, "16k_en");

    fireClick(dialog.querySelector(".provider-editor-test"));
    await flushMicrotasks();
    expect(mocks.testAsrConnection).toHaveBeenCalledWith({
      id: "",
      presetId: TENCENT_ASR_PRESET_ID,
      name: "腾讯云 ASR（国内直连 · 每月 10h 免费）",
      type: "tencent-asr",
      baseUrl: TENCENT_ASR_BASE_URL,
      model: "16k_en",
      apiKey: encodeTencentCredentials({ secretId: "AKID_NEW", secretKey: "KEY_NEW" }),
      streaming: true,
      streamingUrl: "wss://asr.cloud.tencent.com/asr/v2",
      streamingModel: "16k_zh",
      streamingLanguage: "zh",
      streamingProtocol: "tencent-realtime"
    });

    fireClick(dialog.querySelector(".provider-editor-save"));
    await flushMicrotasks();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      presetId: TENCENT_ASR_PRESET_ID,
      type: "tencent-asr",
      baseUrl: TENCENT_ASR_BASE_URL,
      model: "16k_en",
      apiKey: encodeTencentCredentials({ secretId: "AKID_NEW", secretKey: "KEY_NEW" })
    });
  });

  it("编辑已保存腾讯云平台：留空不暴露明文且保持不变；仅改单个字段经 asrProviderStore 合并保留另一字段", async () => {
    const syncStore: Record<string, unknown> = {};
    const localStore: Record<string, unknown> = {
      asrProviderKeys: {
        asr_tx_1: encodeTencentCredentials({ secretId: "OLD_ID", secretKey: "OLD_KEY" })
      }
    };
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      storage: {
        ...globalThis.chrome.storage,
        sync: {
          ...globalThis.chrome.storage.sync,
          get: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            return Object.fromEntries(list.map((k) => [k, syncStore[k]]));
          }),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(syncStore, obj);
          })
        },
        local: {
          ...globalThis.chrome.storage.local,
          get: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            return Object.fromEntries(list.map((k) => [k, localStore[k]]));
          }),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(localStore, obj);
          })
        }
      }
    });

    const existingItem: ProviderRowItem = {
      id: "asr_tx_1",
      presetId: TENCENT_ASR_PRESET_ID,
      name: "腾讯云 ASR",
      type: "tencent-asr",
      baseUrl: TENCENT_ASR_BASE_URL,
      model: "16k_zh-PY",
      hasSavedKey: true
    };

    const onSave = vi.fn<ProviderEditorSave>(async (_kind, upsert) => {
      await asrProviderStore.saveProviders([upsert]);
      return { ok: true };
    });

    openProviderEditor({
      kind: "asr",
      item: existingItem,
      presets: ASR_PROVIDER_PRESETS,
      onSave
    });

    let dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    let secretIdInput = dialog.querySelector<HTMLInputElement>(".provider-editor-tencent-secret-id")!;
    let secretKeyInput = dialog.querySelector<HTMLInputElement>(".provider-editor-tencent-secret-key")!;
    expect(secretIdInput.value).toBe("");
    expect(secretKeyInput.value).toBe("");
    expect(secretIdInput.placeholder).toBe("已保存（留空保持不变）");
    expect(secretKeyInput.placeholder).toBe("已保存（留空保持不变）");
    expect(secretIdInput.required).toBe(false);
    expect(secretKeyInput.required).toBe(false);

    fireClick(dialog.querySelector(".provider-editor-save"));
    await flushMicrotasks();
    expect(decodeTencentCredentials(await asrProviderStore.getKey("asr_tx_1"))).toEqual({
      secretId: "OLD_ID",
      secretKey: "OLD_KEY"
    });

    openProviderEditor({
      kind: "asr",
      item: existingItem,
      presets: ASR_PROVIDER_PRESETS,
      onSave
    });
    dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    secretIdInput = dialog.querySelector<HTMLInputElement>(".provider-editor-tencent-secret-id")!;
    setFieldValue(secretIdInput, "UPDATED_ID");
    fireClick(dialog.querySelector(".provider-editor-save"));
    await flushMicrotasks();
    expect(decodeTencentCredentials(await asrProviderStore.getKey("asr_tx_1"))).toEqual({
      secretId: "UPDATED_ID",
      secretKey: "OLD_KEY"
    });

    openProviderEditor({
      kind: "asr",
      item: existingItem,
      presets: ASR_PROVIDER_PRESETS,
      onSave
    });
    dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    secretKeyInput = dialog.querySelector<HTMLInputElement>(".provider-editor-tencent-secret-key")!;
    setFieldValue(secretKeyInput, "UPDATED_KEY");
    fireClick(dialog.querySelector(".provider-editor-save"));
    await flushMicrotasks();
    expect(decodeTencentCredentials(await asrProviderStore.getKey("asr_tx_1"))).toEqual({
      secretId: "UPDATED_ID",
      secretKey: "UPDATED_KEY"
    });
  });

  it("可选 AppID 支持新增、仅存本地存储回显、单字段局部更新与显式清空且不进入同步存储", async () => {
    const syncStore: Record<string, unknown> = {};
    const localStore: Record<string, unknown> = {
      asrProviderKeys: {
        asr_tx_2: encodeTencentCredentials({ secretId: "OLD_ID", secretKey: "OLD_KEY" })
      }
    };
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      storage: {
        ...globalThis.chrome.storage,
        sync: {
          ...globalThis.chrome.storage.sync,
          get: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            return Object.fromEntries(list.map((k) => [k, syncStore[k]]));
          }),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(syncStore, obj);
          })
        },
        local: {
          ...globalThis.chrome.storage.local,
          get: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            return Object.fromEntries(list.map((k) => [k, localStore[k]]));
          }),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(localStore, obj);
          })
        }
      }
    });

    const onSave = vi.fn<ProviderEditorSave>(async (_kind, upsert) => {
      await asrProviderStore.saveProviders([upsert]);
      return { ok: true };
    });

    const baseItem: ProviderRowItem = {
      id: "asr_tx_2",
      presetId: TENCENT_ASR_PRESET_ID,
      name: "腾讯云 ASR",
      type: "tencent-asr",
      baseUrl: TENCENT_ASR_BASE_URL,
      model: "auto",
      hasSavedKey: true
    };

    openProviderEditor({
      kind: "asr",
      item: baseItem,
      presets: ASR_PROVIDER_PRESETS,
      onSave
    });

    let dialog = document.querySelector<HTMLElement>(".provider-editor-dialog");
    let appIdInput = dialog?.querySelector<HTMLInputElement>(".provider-editor-tencent-app-id");
    expect(appIdInput?.value).toBe("");
    if (appIdInput) setFieldValue(appIdInput, " 1250000001 ");
    fireClick(dialog?.querySelector(".provider-editor-save") ?? null);
    await flushMicrotasks();

    expect(decodeTencentCredentials(await asrProviderStore.getKey("asr_tx_2"))).toEqual({
      secretId: "OLD_ID",
      secretKey: "OLD_KEY",
      appId: "1250000001"
    });
    expect(JSON.stringify(syncStore.asrProviders)).not.toContain("1250000001");
    const loadedAfterAdd = await asrProviderStore.loadProviders();
    expect(loadedAfterAdd[0]?.tencentAppId).toBe("1250000001");

    openProviderEditor({
      kind: "asr",
      item: loadedAfterAdd[0] ?? baseItem,
      presets: ASR_PROVIDER_PRESETS,
      onSave
    });
    dialog = document.querySelector<HTMLElement>(".provider-editor-dialog");
    appIdInput = dialog?.querySelector<HTMLInputElement>(".provider-editor-tencent-app-id");
    const secretIdInput = dialog?.querySelector<HTMLInputElement>(".provider-editor-tencent-secret-id");
    expect(appIdInput?.value).toBe("1250000001");
    if (secretIdInput) setFieldValue(secretIdInput, "NEW_ID");
    fireClick(dialog?.querySelector(".provider-editor-save") ?? null);
    await flushMicrotasks();

    expect(decodeTencentCredentials(await asrProviderStore.getKey("asr_tx_2"))).toEqual({
      secretId: "NEW_ID",
      secretKey: "OLD_KEY",
      appId: "1250000001"
    });

    const loadedBeforeClear = await asrProviderStore.loadProviders();
    openProviderEditor({
      kind: "asr",
      item: loadedBeforeClear[0] ?? baseItem,
      presets: ASR_PROVIDER_PRESETS,
      onSave
    });
    dialog = document.querySelector<HTMLElement>(".provider-editor-dialog");
    appIdInput = dialog?.querySelector<HTMLInputElement>(".provider-editor-tencent-app-id");
    expect(appIdInput?.value).toBe("1250000001");
    if (appIdInput) setFieldValue(appIdInput, "   ");
    fireClick(dialog?.querySelector(".provider-editor-save") ?? null);
    await flushMicrotasks();

    expect(decodeTencentCredentials(await asrProviderStore.getKey("asr_tx_2"))).toEqual({
      secretId: "NEW_ID",
      secretKey: "OLD_KEY"
    });
    const loadedAfterClear = await asrProviderStore.loadProviders();
    expect(loadedAfterClear[0]?.tencentAppId).toBeUndefined();
  });

  it("已保存腾讯云平台切换地址到不同 origin 时要求重新确认双凭证且禁止复用旧 ID", async () => {
    const onSave = vi.fn<ProviderEditorSave>(async () => ({ ok: true }));
    openProviderEditor({
      kind: "asr",
      item: {
        id: "asr_tx_1",
        presetId: TENCENT_ASR_PRESET_ID,
        name: "腾讯云 ASR",
        type: "tencent-asr",
        baseUrl: TENCENT_ASR_BASE_URL,
        model: "16k_zh",
        hasSavedKey: true
      },
      presets: ASR_PROVIDER_PRESETS,
      onSave
    });

    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    const baseUrlInput = dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!;
    const secretIdInput = dialog.querySelector<HTMLInputElement>(".provider-editor-tencent-secret-id")!;
    const secretKeyInput = dialog.querySelector<HTMLInputElement>(".provider-editor-tencent-secret-key")!;

    setFieldValue(baseUrlInput, "https://evil.example.com");
    expect(secretIdInput.required).toBe(true);
    expect(secretKeyInput.required).toBe(true);

    setFieldValue(secretIdInput, "ONLY_ID");
    fireClick(dialog.querySelector(".provider-editor-test"));
    expect(mocks.testAsrConnection).not.toHaveBeenCalled();

    fireClick(dialog.querySelector(".provider-editor-save"));
    expect(onSave).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(secretKeyInput);

    setFieldValue(secretKeyInput, "BOTH_KEY");
    fireClick(dialog.querySelector(".provider-editor-save"));
    await flushMicrotasks();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]?.[1]?.apiKey).toBe(
      encodeTencentCredentials({ secretId: "ONLY_ID", secretKey: "BOTH_KEY" })
    );
  });

  it("单 Key ASR 与 AI 编辑器行为与 DOM 保持不受影响", () => {
    openProviderEditor({
      kind: "asr",
      presetId: "groq-whisper",
      presets: ASR_PROVIDER_PRESETS,
      onSave: async () => ({ ok: true })
    });

    const asrDialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    expect(asrDialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!.closest<HTMLElement>(".provider-editor-field")!.hidden).toBe(false);
    expect(asrDialog.querySelector<HTMLInputElement>(".provider-editor-model")!.closest<HTMLElement>(".provider-editor-field")!.hidden).toBe(false);
    expect(asrDialog.querySelector<HTMLElement>(".provider-editor-field-tencent-secret-id")!.hidden).toBe(true);
    expect(asrDialog.querySelector<HTMLElement>(".provider-editor-field-tencent-secret-key")!.hidden).toBe(true);
    expect(asrDialog.querySelector<HTMLElement>(".provider-editor-field-tencent-app-id")?.hidden).toBe(true);
    expect(asrDialog.querySelector<HTMLElement>(".provider-editor-field-tencent-engine")!.hidden).toBe(true);

    closeProviderEditor(true);

    openProviderEditor({
      kind: "ai",
      presets: PRESETS,
      onSave: async () => ({ ok: true })
    });
    const aiDialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    expect(aiDialog.querySelector(".provider-editor-tencent-secret-id")).toBeNull();
    expect(aiDialog.querySelector(".provider-editor-tencent-secret-key")).toBeNull();
    expect(aiDialog.querySelector(".provider-editor-tencent-app-id")).toBeNull();
    expect(aiDialog.querySelector(".provider-editor-tencent-engine")).toBeNull();
    expect(aiDialog.querySelector<HTMLInputElement>(".provider-editor-apikey")).toBeTruthy();
  });
});
