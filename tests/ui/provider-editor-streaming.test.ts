import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ASR_PROVIDER_PRESETS,
  BAILIAN_ASR_PRESET_ID,
  CUSTOM_STREAMING_ASR_NAME,
  CUSTOM_STREAMING_ASR_PRESET_ID,
  TENCENT_ASR_PRESET_ID
} from "@biliscript/core/settings/presets";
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
import { flushMicrotasks, resetProviderEditorState } from "../helpers/reset-provider-editor-state.js";

let sentMessages: Array<{ type: string } & Record<string, unknown>> = [];

function installBus(): void {
  sentMessages = [];
  (chrome as unknown as { runtime: { sendMessage: unknown } }).runtime.sendMessage = vi.fn(
    (message: { type: string } & Record<string, unknown>, callback?: (response?: unknown) => void) => {
      sentMessages.push(message);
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

function fieldOf(node: Element | null): HTMLElement {
  return node!.closest<HTMLElement>(".provider-editor-field")!;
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

describe("自定义流式 ASR 编辑器字段", () => {
  it("自定义流式预设隐藏批量地址与模型，展示必填 WebSocket 地址、流式模型、语言与协议，测试按钮为测试连接", () => {
    openProviderEditor({
      kind: "asr",
      presetId: CUSTOM_STREAMING_ASR_PRESET_ID,
      presets: ASR_PROVIDER_PRESETS,
      onSave: async () => ({ ok: true })
    });
    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    const baseUrl = dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!;
    const model = dialog.querySelector<HTMLInputElement>(".provider-editor-model")!;
    const streamingUrl = dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-url")!;
    const streamingModel = dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-model")!;
    const languageSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-language")!;
    const protocolSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-protocol")!;
    const testButton = dialog.querySelector<HTMLButtonElement>(".provider-editor-test")!;

    expect(fieldOf(baseUrl).hidden).toBe(true);
    expect(fieldOf(model).hidden).toBe(true);
    expect(fieldOf(streamingUrl).hidden).toBe(false);
    expect(streamingUrl.readOnly).toBe(false);
    expect(streamingUrl.required).toBe(true);
    expect(fieldOf(streamingModel).hidden).toBe(false);
    expect(streamingModel.required).toBe(true);
    expect(streamingModel.placeholder).toBe("如 gpt-4o-transcribe");
    expect(fieldOf(languageSelect).hidden).toBe(false);
    expect(Array.from(languageSelect.options).map((option) => option.value)).toEqual(["auto", "zh", "en"]);
    expect(languageSelect.value).toBe("zh");
    expect(fieldOf(protocolSelect).hidden).toBe(false);
    expect(Array.from(protocolSelect.options).map((option) => option.value)).toEqual([
      "openai-realtime",
      "pcm-json"
    ]);
    expect(protocolSelect.value).toBe("openai-realtime");
    expect(testButton.textContent).toBe("测试连接");
  });

  it("自定义流式保存校验地址、回环 ws 限制与 OpenAI Realtime 模型必填，PCM+JSON 允许空模型", async () => {
    const saved: ProviderRowItem[] = [];
    const onSave = vi.fn<ProviderEditorSave>(async (_kind, upsert) => {
      saved.push(upsert);
      return { ok: true };
    });
    openProviderEditor({
      kind: "asr",
      presetId: CUSTOM_STREAMING_ASR_PRESET_ID,
      presets: ASR_PROVIDER_PRESETS,
      onSave
    });
    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    const streamingUrl = dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-url")!;
    const streamingModel = dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-model")!;
    const languageSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-language")!;
    const protocolSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-protocol")!;
    const status = dialog.querySelector<HTMLElement>(".provider-editor-status")!;

    fireClick(dialog.querySelector(".provider-editor-save"));
    await flushMicrotasks();
    expect(onSave).not.toHaveBeenCalled();
    expect(status.textContent).toBe("请填写 WebSocket 地址");

    setFieldValue(streamingUrl, "ws://example.com/asr");
    fireClick(dialog.querySelector(".provider-editor-save"));
    await flushMicrotasks();
    expect(onSave).not.toHaveBeenCalled();
    expect(status.textContent).toBe("非回环地址必须使用 wss://");

    setFieldValue(streamingUrl, "wss://example.com/asr/");
    fireClick(dialog.querySelector(".provider-editor-save"));
    await flushMicrotasks();
    expect(onSave).not.toHaveBeenCalled();
    expect(status.textContent).toBe("请填写流式模型名");

    switchSelect(protocolSelect, "pcm-json");
    expect(streamingModel.required).toBe(false);
    setFieldValue(streamingUrl, "ws://localhost:8080/asr/");
    switchSelect(languageSelect, "en");
    fireClick(dialog.querySelector(".provider-editor-save"));
    await flushMicrotasks();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(saved[0]).toMatchObject({
      presetId: CUSTOM_STREAMING_ASR_PRESET_ID,
      type: "custom-streaming",
      baseUrl: "",
      model: "",
      streamingUrl: "ws://localhost:8080/asr",
      streamingModel: "",
      streamingLanguage: "en",
      streamingProtocol: "pcm-json",
      hasSavedKey: false
    });
    expect(saved[0]?.apiKey ?? "").toBe("");
  });

  it("自定义流式测试连接透传流式字段并申请成对 HTTPS/WSS 权限", async () => {
    openProviderEditor({
      kind: "asr",
      presetId: CUSTOM_STREAMING_ASR_PRESET_ID,
      presets: ASR_PROVIDER_PRESETS,
      onSave: async () => ({ ok: true })
    });
    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    setFieldValue(
      dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-url")!,
      "wss://asr.example.com/realtime/"
    );
    setFieldValue(
      dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-model")!,
      "gpt-4o-transcribe"
    );
    switchSelect(dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-language")!, "auto");

    fireClick(dialog.querySelector(".provider-editor-test"));
    await flushMicrotasks();
    const originRequest = sentMessages.find((message) => message.type === "request-provider-origins")!;
    expect(originRequest.baseUrls).toEqual([
      "https://asr.example.com/*",
      "wss://asr.example.com/*"
    ]);
    expect(mocks.testAsrConnection).toHaveBeenCalledWith({
      id: "",
      presetId: CUSTOM_STREAMING_ASR_PRESET_ID,
      name: CUSTOM_STREAMING_ASR_NAME,
      type: "custom-streaming",
      baseUrl: "",
      model: "",
      streaming: true,
      streamingUrl: "wss://asr.example.com/realtime",
      streamingModel: "gpt-4o-transcribe",
      streamingLanguage: "auto",
      streamingProtocol: "openai-realtime"
    });
    expect(dialog.querySelector<HTMLElement>(".provider-editor-status")!.textContent).toBe("连接成功");
  });

  it("自定义流式地址缺少模型时测试连接在本地阻断", async () => {
    openProviderEditor({
      kind: "asr",
      presetId: CUSTOM_STREAMING_ASR_PRESET_ID,
      presets: ASR_PROVIDER_PRESETS,
      onSave: async () => ({ ok: true })
    });
    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    setFieldValue(
      dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-url")!,
      "wss://asr.example.com/realtime"
    );
    fireClick(dialog.querySelector(".provider-editor-test"));
    await flushMicrotasks();
    expect(mocks.testAsrConnection).not.toHaveBeenCalled();
    expect(dialog.querySelector<HTMLElement>(".provider-editor-status")!.textContent).toBe("请填写流式模型名");
  });
});

describe("预设平台流式字段", () => {
  it("腾讯云与百炼的流式地址只读、协议隐藏、流式模型可编辑，语言与批量配置独立", async () => {
    openProviderEditor({
      kind: "asr",
      presetId: BAILIAN_ASR_PRESET_ID,
      presets: ASR_PROVIDER_PRESETS,
      onSave: async () => ({ ok: true })
    });
    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    const streamingUrl = dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-url")!;
    const streamingModel = dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-model")!;
    const languageSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-language")!;
    const protocolSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-protocol")!;

    expect(streamingUrl.readOnly).toBe(true);
    expect(streamingUrl.value).toBe("wss://dashscope.aliyuncs.com/api-ws/v1/inference");
    expect(streamingModel.readOnly).toBe(false);
    expect(streamingModel.value).toBe("paraformer-realtime-v2");
    expect(streamingModel.required).toBe(false);
    expect(fieldOf(languageSelect).hidden).toBe(false);
    expect(fieldOf(protocolSelect).hidden).toBe(true);

    switchSelect(languageSelect, "en");
    setFieldValue(streamingModel, "paraformer-realtime-v1");
    fireClick(dialog.querySelector(".provider-editor-test"));
    await flushMicrotasks();
    expect(mocks.testAsrConnection).toHaveBeenCalledWith({
      id: "",
      presetId: BAILIAN_ASR_PRESET_ID,
      name: expect.stringContaining("阿里云百炼"),
      type: "dashscope-paraformer",
      baseUrl: "https://dashscope.aliyuncs.com",
      model: "paraformer-v2",
      streaming: true,
      streamingUrl: "wss://dashscope.aliyuncs.com/api-ws/v1/inference",
      streamingModel: "paraformer-realtime-v1",
      streamingLanguage: "en",
      streamingProtocol: "bailian-realtime"
    });

    closeProviderEditor(true);
    openProviderEditor({
      kind: "asr",
      presetId: TENCENT_ASR_PRESET_ID,
      presets: ASR_PROVIDER_PRESETS,
      onSave: async () => ({ ok: true })
    });
    const tencentDialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    const tencentStreamingUrl = tencentDialog.querySelector<HTMLInputElement>(".provider-editor-streaming-url")!;
    const tencentStreamingModel = tencentDialog.querySelector<HTMLInputElement>(".provider-editor-streaming-model")!;
    expect(tencentStreamingUrl.readOnly).toBe(true);
    expect(tencentStreamingUrl.value).toBe("wss://asr.cloud.tencent.com/asr/v2");
    expect(tencentStreamingModel.value).toBe("16k_zh");
    expect(fieldOf(tencentDialog.querySelector(".provider-editor-streaming-protocol")).hidden).toBe(true);
  });

  it("切换预设时重置流式字段为预设默认值", () => {
    openProviderEditor({
      kind: "asr",
      presetId: CUSTOM_STREAMING_ASR_PRESET_ID,
      presets: ASR_PROVIDER_PRESETS,
      onSave: async () => ({ ok: true })
    });
    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-url")!, "wss://x.example.com/asr");
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-model")!, "whisper-1");
    switchSelect(dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-language")!, "en");
    switchSelect(dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-protocol")!, "pcm-json");

    switchSelect(dialog.querySelector<HTMLSelectElement>(".provider-editor-preset")!, BAILIAN_ASR_PRESET_ID);
    expect(dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-url")!.value).toBe(
      "wss://dashscope.aliyuncs.com/api-ws/v1/inference"
    );
    expect(dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-model")!.value).toBe(
      "paraformer-realtime-v2"
    );
    expect(dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-language")!.value).toBe("zh");
    expect(fieldOf(dialog.querySelector(".provider-editor-streaming-protocol")).hidden).toBe(true);

    switchSelect(dialog.querySelector<HTMLSelectElement>(".provider-editor-preset")!, CUSTOM_STREAMING_ASR_PRESET_ID);
    expect(dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-url")!.value).toBe("");
    expect(dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-model")!.value).toBe("");
    expect(dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-language")!.value).toBe("zh");
    expect(dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-protocol")!.value).toBe(
      "openai-realtime"
    );
  });

  it("已保存自定义流式平台修改为不同源地址后，旧 Key 不自动复用", async () => {
    const saved: ProviderRowItem[] = [];
    const onSave = vi.fn<ProviderEditorSave>(async (_kind, upsert) => {
      saved.push(upsert);
      return { ok: true };
    });
    openProviderEditor({
      kind: "asr",
      item: {
        id: "asr_cs_1",
        presetId: CUSTOM_STREAMING_ASR_PRESET_ID,
        name: "自建端点",
        type: "custom-streaming",
        baseUrl: "",
        model: "",
        streamingUrl: "wss://old.example.com/realtime",
        streamingModel: "gpt-4o-transcribe",
        streamingLanguage: "zh",
        streamingProtocol: "openai-realtime",
        hasSavedKey: true
      },
      presets: ASR_PROVIDER_PRESETS,
      onSave
    });
    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    setFieldValue(
      dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-url")!,
      "wss://new.example.com/realtime"
    );
    fireClick(dialog.querySelector(".provider-editor-save"));
    await flushMicrotasks();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(saved[0]).toMatchObject({
      id: "asr_cs_1",
      streamingUrl: "wss://new.example.com/realtime",
      hasSavedKey: false
    });
    expect(saved[0]?.apiKey ?? "").toBe("");
  });
});
