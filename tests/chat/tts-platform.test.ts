import { afterEach, describe, expect, it, vi } from "vitest";
import { TTS_PRESETS, type TtsProvider } from "@biliscript/core/shared/tts";
import { BAILIAN_ASR_PRESET_ID } from "@biliscript/core/settings/presets";
import { attachTtsPort, interruptCloudSpeech } from "../../apps/extension/src/tts/background.js";
import { getTtsPlayback } from "../../apps/extension/src/tts/playback.js";
import { TTS_PORT, TTS_SETTINGS, type TtsReply } from "../../apps/extension/src/tts/protocol.js";
import { resolveTtsKey, updateTtsSettings } from "../../apps/extension/src/tts/store.js";
import { invalidate } from "../../apps/extension/src/core/settings-snapshot.js";
import { installChromeHost } from "../helpers/chrome-host.js";

const provider: TtsProvider = {
  ...TTS_PRESETS.find(p => p.kind === "openai")!,
  baseUrl: "https://voice.example.com/v1/audio/speech", id: "voice"
};
const save = {
  action: "save", draft: { provider, apiKey: "tts-example" }, voice: "", rate: 1.2
} as const;

function setup() {
  const host = installChromeHost();
  vi.stubGlobal("chrome", { ...chrome, permissions: { contains: async () => true } });
  return host;
}

afterEach(() => {
  interruptCloudSpeech();
  invalidate(["aiProviders", "aiProviderKeys", "asrProviders", "asrProviderKeys"]);
  vi.unstubAllGlobals();
});

describe("语音平台授权边界", () => {
  it("同步只传设置，其他设备必须主动选用云端", async () => {
    const source = setup();
    const result = await updateTtsSettings(save);
    expect(JSON.stringify(result)).not.toContain(save.draft.apiKey);
    expect(JSON.stringify(Object.fromEntries(source.syncMap))).not.toContain(save.draft.apiKey);
    expect(await getTtsPlayback()).toMatchObject({ cloud: true, rate: 1.2 });
    const other = setup();
    other.syncMap.set(TTS_SETTINGS, source.syncMap.get(TTS_SETTINGS));
    expect(await getTtsPlayback()).toMatchObject({ cloud: false, rate: 1.2 });
  });

  it("编辑地址不能复用原密钥，同步篡改地址时也停用云端", async () => {
    const host = setup();
    const state = await updateTtsSettings(save);
    const changed = { ...provider, baseUrl: "https://other.example.com/v1/audio/speech" };
    host.syncMap.set(TTS_SETTINGS, { ...state.settings, providers: [changed] });
    expect(await getTtsPlayback()).toMatchObject({ cloud: false });
    expect(await resolveTtsKey({ provider: changed, apiKey: "" })).toBe("");
  });

  it("配置写入失败后保留旧密钥和本机选择", async () => {
    const host = setup();
    await updateTtsSettings(save);
    host.sync.set.mockRejectedValueOnce(new Error("quota"));
    await expect(updateTtsSettings({ ...save, draft: { provider, apiKey: "replacement" } })).rejects.toThrow("保存失败");
    expect(await resolveTtsKey({ provider, apiKey: "" })).toBe(save.draft.apiKey);
    expect(await getTtsPlayback()).toMatchObject({ cloud: true });
  });

  it("复用首个启用且严格同源的官方密钥，不向自定义平台提供凭据", async () => {
    const host = setup();
    const gemini = { ...TTS_PRESETS.find(p => p.kind === "gemini")!, id: "gemini" };
    const ai = { presetId: "gemini", baseUrl: "https://generativelanguage.googleapis.com" };
    host.syncMap.set("aiProviders", [
      { ...ai, id: "off", enabled: false },
      { ...ai, id: "proxy", baseUrl: ai.baseUrl + ".example.com" },
      { ...ai, id: "port", baseUrl: ai.baseUrl + ":444" },
      { ...ai, id: "valid" }
    ]);
    host.map.set("aiProviderKeys", { off: "disabled", proxy: "untrusted", port: "other", valid: "official" });
    invalidate(["aiProviders", "aiProviderKeys"]);
    expect(await resolveTtsKey({ provider: gemini, apiKey: "" })).toBe("official");
    expect(await resolveTtsKey({ provider, apiKey: "" })).toBe("");
  });

  it("Sambert 复用百炼官方 ASR 密钥，忽略自定义预设、未启用与改址记录", async () => {
    const host = setup();
    const sambert = { ...TTS_PRESETS.find(p => p.kind === "sambert")!, id: "sambert" };
    const base = {
      type: "dashscope-paraformer", name: "百炼", baseUrl: "https://dashscope.aliyuncs.com",
      enabled: true, model: "paraformer-v2", supportsTimestamps: true
    };
    host.syncMap.set("asrProviders", [
      { ...base, id: "custom", presetId: "custom" },
      { ...base, id: "off", presetId: BAILIAN_ASR_PRESET_ID, enabled: false },
      { ...base, id: "proxy", presetId: BAILIAN_ASR_PRESET_ID, baseUrl: "https://dashscope.aliyuncs.com.proxy.test" },
      { ...base, id: "valid", presetId: BAILIAN_ASR_PRESET_ID }
    ]);
    host.map.set("asrProviderKeys", { custom: "custom", off: "disabled", proxy: "proxy", valid: "bailian" });
    host.syncMap.set("aiProviders", [{
      id: "qwen", presetId: "qwen", name: "Qwen", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      enabled: true
    }]);
    host.map.set("aiProviderKeys", { qwen: "qwen-key" });
    invalidate(["aiProviders", "aiProviderKeys", "asrProviders", "asrProviderKeys"]);
    expect(await resolveTtsKey({ provider: sambert, apiKey: "" })).toBe("bailian");
    expect(await resolveTtsKey({ provider: sambert, apiKey: "direct" })).toBe("direct");
  });

  it("删除平台清除本机凭据并恢复系统朗读", async () => {
    setup();
    await updateTtsSettings(save);
    await updateTtsSettings({ action: "delete", id: provider.id });
    expect(await resolveTtsKey({ provider, apiKey: "" })).toBe("");
    expect(await getTtsPlayback()).toMatchObject({ cloud: false });
  });

  it("系统语音抢占时中断正在请求的音频并取消后续片段", async () => {
    setup();
    await updateTtsSettings(save);
    const { providerId } = await getTtsPlayback();
    const reply = vi.fn<(message: TtsReply) => void>();
    const fetcher = vi.fn((_url: string, options: RequestInit) => new Promise<Response>((_, reject) => {
      const signal = options.signal!;
      signal.addEventListener("abort", () => reject(signal.reason));
    }));
    vi.stubGlobal("fetch", fetcher);
    let receive!: (raw: unknown) => void;
    attachTtsPort({
      name: TTS_PORT, postMessage: reply,
      onMessage: { addListener(listener) { receive = listener; }, removeListener() {} },
      onDisconnect: { addListener() {}, removeListener() {} }, disconnect() {}
    });
    receive({ action: "speak", text: "测试朗读。".repeat(120), providerId });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    const signal = fetcher.mock.calls[0]![1].signal!;
    interruptCloudSpeech();
    expect(reply).toHaveBeenCalledWith({ type: "cancel" });
    expect(signal.aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
