import { afterEach, describe, expect, it, vi } from "vitest";
import { TTS_PRESETS, type TtsProvider } from "@biliscript/core/shared/tts";
import { BAILIAN_ASR_PRESET_ID } from "@biliscript/core/settings/presets";
import { attachTtsPort, interruptCloudSpeech } from "../../apps/extension/src/tts/background.js";
import { getTtsPlayback, speakCloud } from "../../apps/extension/src/tts/playback.js";
import { isTtsCommand, playbackId, TTS_PORT, TTS_SETTINGS, type TtsReply } from "../../apps/extension/src/tts/protocol.js";
import { resolveTtsKey, updateTtsSettings } from "../../apps/extension/src/tts/store.js";
import { invalidate } from "../../apps/extension/src/core/settings-snapshot.js";
import { installChromeHost } from "../helpers/chrome-host.js";

const provider: TtsProvider = {
  ...TTS_PRESETS.find(p => p.kind === "openai")!,
  baseUrl: "https://voice.example.com/v1/audio/speech", model: "custom-tts", id: "voice"
};
const save = {
  action: "save", draft: { provider, apiKey: "tts-example" }
} as const;
const activate = {
  action: "settings", activeId: provider.id, rate: 1.2
} as const;

function setup() {
  const host = installChromeHost();
  vi.stubGlobal("chrome", { ...chrome, permissions: { contains: async () => true } });
  return host;
}

afterEach(() => {
  interruptCloudSpeech();
  invalidate(["aiProviders", "aiProviderKeys", "asrProviders", "asrProviderKeys", "liveProviders", "liveProviderKeys"]);
  vi.unstubAllGlobals();
});

describe("语音平台授权边界", () => {
  it("保存平台不自动启用，同步只传设置，其他设备必须主动选用云端", async () => {
    const source = setup();
    const saved = await updateTtsSettings(save);
    expect(saved.settings.activeId).toBe("");
    expect(await getTtsPlayback()).toMatchObject({ cloud: false });
    const result = await updateTtsSettings(activate);
    expect(result.settings.activeId).toBe(provider.id);
    expect(JSON.stringify(result)).not.toContain(save.draft.apiKey);
    expect(JSON.stringify(Object.fromEntries(source.syncMap))).not.toContain(save.draft.apiKey);
    expect(await getTtsPlayback()).toMatchObject({ cloud: true, rate: 1.2 });
    const other = setup();
    other.syncMap.set(TTS_SETTINGS, source.syncMap.get(TTS_SETTINGS));
    expect(await getTtsPlayback()).toMatchObject({ cloud: false, rate: 1.2 });
  });

  it("编辑正在使用的平台保存后保持启用并使用新配置", async () => {
    setup();
    await updateTtsSettings(save);
    await updateTtsSettings(activate);
    const before = await getTtsPlayback();
    const edited = { ...provider, name: "改名后的平台", voice: "nova" };
    const result = await updateTtsSettings({ action: "save", draft: { provider: edited, apiKey: "" } });
    expect(result.settings.activeId).toBe(provider.id);
    expect(result.settings.providers[0]).toMatchObject({ name: "改名后的平台", voice: "nova" });
    const after = await getTtsPlayback();
    expect(after).toMatchObject({ cloud: true });
    expect(after.providerId).not.toBe(before.providerId);
    expect(await resolveTtsKey({ provider: edited, apiKey: "" })).toBe(save.draft.apiKey);
  });

  it("编辑地址不能复用原密钥，同步篡改地址时也停用云端", async () => {
    const host = setup();
    await updateTtsSettings(save);
    const state = await updateTtsSettings(activate);
    const changed = { ...provider, baseUrl: "https://other.example.com/v1/audio/speech" };
    host.syncMap.set(TTS_SETTINGS, { ...state.settings, providers: [changed] });
    expect(await getTtsPlayback()).toMatchObject({ cloud: false });
    expect(await resolveTtsKey({ provider: changed, apiKey: "" })).toBe("");
  });

  it("配置写入失败后保留旧密钥和本机选择", async () => {
    const host = setup();
    await updateTtsSettings(save);
    await updateTtsSettings(activate);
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
    await updateTtsSettings(activate);
    expect(await getTtsPlayback()).toMatchObject({ cloud: true });
    await updateTtsSettings({ action: "delete", id: provider.id });
    expect(await resolveTtsKey({ provider, apiKey: "" })).toBe("");
    expect(await getTtsPlayback()).toMatchObject({ cloud: false });
  });

  it("系统语音抢占时中断正在请求的音频并取消后续片段", async () => {
    setup();
    await updateTtsSettings(save);
    await updateTtsSettings(activate);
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

  it("切换 normalizeNumbers 会变更 playbackId 并按开关执行第二层口语化", async () => {
    setup();
    await updateTtsSettings(save);
    await updateTtsSettings(activate);
    const before = await getTtsPlayback();

    const enabledProvider: TtsProvider = { ...provider, normalizeNumbers: true };
    const updated = await updateTtsSettings({ action: "save", draft: { provider: enabledProvider, apiKey: "" } });
    expect(updated.settings.providers[0]?.normalizeNumbers).toBe(true);
    const after = await getTtsPlayback();
    expect(after.cloud).toBe(true);
    expect(after.providerId).not.toBe(before.providerId);

    const mp3 = new Uint8Array([73, 68, 51, 3, 0, 0, 0, 0, 0, 0, 0, 0]);
    const bodies: Array<{ input: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options: RequestInit) => {
      bodies.push(JSON.parse(String(options.body)));
      return new Response(mp3, { status: 200 });
    }));
    const sendSpeak = async (text: string, providerId: string) => {
      let receive!: (raw: unknown) => void;
      const done = new Promise<void>((resolve, reject) => {
        attachTtsPort({
          name: TTS_PORT,
          postMessage: (msg: TtsReply) => {
            if (msg.type === "audio") receive({ action: "next" });
            else if (msg.type === "end") resolve();
            else if (msg.type === "error") reject(new Error(msg.error));
          },
          onMessage: { addListener(listener) { receive = listener; }, removeListener() {} },
          onDisconnect: { addListener() {}, removeListener() {} }, disconnect() {}
        });
      });
      receive({ action: "speak", text, providerId });
      await done;
    };

    await sendSpeak("**2026年** 12.5% https://example.com [laughter]", after.providerId);
    expect(bodies[0]?.input).toBe("二零二六年 百分之十二点五 [laughter]");

    const disabledProvider: TtsProvider = { ...provider, normalizeNumbers: false };
    await updateTtsSettings({ action: "save", draft: { provider: disabledProvider, apiKey: "" } });
    const reset = await getTtsPlayback();
    expect(reset.providerId).toBe(before.providerId);
    await sendSpeak("**2026年** 12.5% https://example.com [laughter]", reset.providerId);
    expect(bodies[1]?.input).toBe("2026年 12.5% [laughter]");
  });

  it("openai 播放锁定 1.0x，非后端变速平台保持 playbackRate 为 rate，且新片段会停止旧节点", async () => {
    const sources: Array<{
      playbackRate: { value: number };
      onended: (() => void) | null;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      connect: ReturnType<typeof vi.fn>;
    }> = [];
    class FakeAudioContext {
      state = "running";
      destination = {};
      async resume() {}
      async close() { this.state = "closed"; }
      async decodeAudioData() { return {}; }
      createGain() { return { gain: { value: 1 }, connect: () => ({ connect: () => {} }) }; }
      createBufferSource() {
        const node = {
          buffer: null,
          playbackRate: { value: 1 },
          onended: null as (() => void) | null,
          start: vi.fn(),
          stop: vi.fn(() => { node.onended?.(); }),
          connect: vi.fn(() => ({ connect: () => {} }))
        };
        sources.push(node);
        return node;
      }
    }
    vi.stubGlobal("AudioContext", FakeAudioContext);

    const posted: unknown[] = [];
    let emitReply!: (msg: TtsReply) => void;
    vi.stubGlobal("chrome", {
      runtime: {
        connect: () => ({
          postMessage: (msg: unknown) => posted.push(msg),
          disconnect: vi.fn(),
          onMessage: { addListener(fn: (msg: TtsReply) => void) { emitReply = fn; }, removeListener() {} },
          onDisconnect: { addListener() {}, removeListener() {} }
        })
      }
    });

    const controller = new AbortController();
    const done = speakCloud("第一段。第二段。", { providerId: "p", signal: controller.signal, onStart: () => {} });

    emitReply({ type: "audio", data: "SUQz", rate: 1.5, speedApplied: true, seq: 1 });
    await vi.waitFor(() => expect(sources).toHaveLength(1));
    expect(sources[0]!.playbackRate.value).toBe(1);

    emitReply({ type: "audio", data: "SUQz", rate: 1.8, speedApplied: false, seq: 2 });
    await vi.waitFor(() => expect(sources).toHaveLength(2));
    expect(sources[0]!.stop).toHaveBeenCalledOnce();
    expect(sources[1]!.playbackRate.value).toBe(1.8);
    expect(posted.filter(m => typeof m === "object" && m !== null && "action" in m && m.action === "next")).toEqual([]);

    sources[1]!.onended?.();
    await vi.waitFor(() => expect(posted).toContainEqual({ action: "next", seq: 2 }));
    emitReply({ type: "end" });
    await done;
  });

  it("openai 朗读中途仅改倍速时取消旧请求并从当前分片按新倍速重合成，切平台仍中止", async () => {
    const listeners = new Set<(changes: Record<string, chrome.storage.StorageChange>, area: chrome.storage.AreaName) => void>();
    const host = installChromeHost();
    const emitChanges = (area: chrome.storage.AreaName, keys: Record<string, { oldValue: unknown; newValue: unknown }>) => {
      for (const listener of [...listeners]) listener(keys, area);
    };
    const wrapSet = (area: chrome.storage.AreaName, map: Map<string, unknown>, original: typeof host.local.set) =>
      vi.fn(async (items: Record<string, unknown>) => {
        const changes: Record<string, { oldValue: unknown; newValue: unknown }> = {};
        for (const [k, v] of Object.entries(items)) changes[k] = { oldValue: map.get(k), newValue: v };
        await original(items);
        emitChanges(area, changes);
      });
    vi.stubGlobal("chrome", {
      ...chrome,
      permissions: { contains: async () => true },
      storage: {
        local: { ...host.local, set: wrapSet("local", host.map, host.local.set) },
        sync: { ...host.sync, set: wrapSet("sync", host.syncMap, host.sync.set) },
        onChanged: {
          addListener: (fn: (c: Record<string, chrome.storage.StorageChange>, a: chrome.storage.AreaName) => void) => listeners.add(fn),
          removeListener: (fn: (c: Record<string, chrome.storage.StorageChange>, a: chrome.storage.AreaName) => void) => listeners.delete(fn)
        }
      }
    });

    await updateTtsSettings(save);
    await updateTtsSettings({ action: "settings", activeId: provider.id, rate: 1 });
    const { providerId } = await getTtsPlayback();

    const mp3 = new Uint8Array([73, 68, 51, 3, 0, 0, 0, 0, 0, 0, 0, 0]);
    const calls: Array<{ input: string; speed: number; signal: AbortSignal }> = [];
    let holdFirst = true;
    const fetcher = vi.fn((_url: string, options: RequestInit) => {
      const body = JSON.parse(String(options.body)) as { input: string; speed: number };
      const signal = options.signal!;
      calls.push({ input: body.input, speed: body.speed, signal });
      if (holdFirst) {
        holdFirst = false;
        return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
      }
      return Promise.resolve(new Response(mp3, { status: 200 }));
    });
    vi.stubGlobal("fetch", fetcher);

    const replies: TtsReply[] = [];
    let receive!: (raw: unknown) => void;
    const audioSeqs: Array<number | undefined> = [];
    attachTtsPort({
      name: TTS_PORT,
      postMessage: (msg: TtsReply) => {
        replies.push(msg);
        if (msg.type === "audio") audioSeqs.push(msg.seq);
      },
      onMessage: { addListener(listener) { receive = listener; }, removeListener() {} },
      onDisconnect: { addListener() {}, removeListener() {} }, disconnect() {}
    });

    const sendSettings = async (patch: { activeId?: string; rate?: number; voice?: string }) => {
      let onSettings!: (raw: unknown) => void;
      await new Promise<void>((resolve, reject) => {
        attachTtsPort({
          name: TTS_PORT,
          postMessage: (msg: TtsReply) => msg.type === "state" ? resolve() : reject(new Error(JSON.stringify(msg))),
          onMessage: { addListener(l) { onSettings = l; }, removeListener() {} },
          onDisconnect: { addListener() {}, removeListener() {} }, disconnect() {}
        });
        onSettings({ action: "settings", ...patch });
      });
    };

    const chunk1 = "第一段。".repeat(90);
    const chunk2 = "第二段。".repeat(20);
    receive({ action: "speak", text: chunk1 + chunk2, providerId });

    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.speed).toBe(1);

    await sendSettings({ rate: 1.5 });
    await vi.waitFor(() => expect(audioSeqs).toHaveLength(1));
    expect(calls).toHaveLength(2);
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(calls[1]!.input).toBe(calls[0]!.input);
    expect(calls[1]!.speed).toBe(1.5);
    expect(replies.find(r => r.type === "audio")).toMatchObject({ type: "audio", rate: 1.5, speedApplied: true });

    await sendSettings({ rate: 2 });
    await vi.waitFor(() => expect(audioSeqs).toHaveLength(2));
    expect(calls).toHaveLength(3);
    expect(calls[2]!.input).toBe(calls[1]!.input);
    expect(calls[2]!.speed).toBe(2);

    receive({ action: "next", seq: audioSeqs[0] });
    await Promise.resolve();
    expect(calls).toHaveLength(3);

    receive({ action: "next", seq: audioSeqs[1] });
    await vi.waitFor(() => expect(audioSeqs).toHaveLength(3));
    expect(calls).toHaveLength(4);
    expect(calls[3]!.speed).toBe(2);
    expect(calls[3]!.input).not.toBe(calls[2]!.input);

    receive({ action: "next", seq: audioSeqs[2] });
    await vi.waitFor(() => expect(replies.some(r => r.type === "end")).toBe(true));
    expect(replies.some(r => r.type === "cancel")).toBe(false);

    const replies2: TtsReply[] = [];
    let receive2!: (raw: unknown) => void;
    attachTtsPort({
      name: TTS_PORT,
      postMessage: (msg: TtsReply) => { replies2.push(msg); },
      onMessage: { addListener(l) { receive2 = l; }, removeListener() {} },
      onDisconnect: { addListener() {}, removeListener() {} }, disconnect() {}
    });
    receive2({ action: "speak", text: chunk1, providerId });
    await vi.waitFor(() => expect(replies2.some(r => r.type === "audio")).toBe(true));
    await sendSettings({ voice: "other-system-voice" });
    await vi.waitFor(() => expect(replies2).toContainEqual({ type: "cancel" }));
  });

  it("桌面扩展支持 OmniVoice 本地回环预设免密朗读并默认规范数字，拒绝非回环 HTTP", async () => {
    setup();
    const omniPreset = TTS_PRESETS.find(p => p.id === "openai-omnivoice")!;
    expect(omniPreset.normalizeNumbers).toBe(true);
    const omni: TtsProvider = {
      id: "local-omni",
      kind: omniPreset.kind,
      name: omniPreset.name,
      baseUrl: omniPreset.baseUrl,
      model: omniPreset.model,
      voice: omniPreset.voice,
      normalizeNumbers: true
    };
    await expect(updateTtsSettings({
      action: "save",
      draft: { provider: { ...omni, baseUrl: "http://192.168.1.10:8000/v1/audio/speech" }, apiKey: "" }
    })).rejects.toThrow("HTTPS");

    await updateTtsSettings({ action: "save", draft: { provider: omni, apiKey: "" } });
    await updateTtsSettings({ action: "settings", activeId: omni.id, rate: 1 });
    const playback = await getTtsPlayback();
    expect(playback).toMatchObject({ cloud: true });
    expect(await resolveTtsKey({ provider: omni, apiKey: "" })).toBe("");

    const mp3 = new Uint8Array([73, 68, 51, 3, 0, 0, 0, 0, 0, 0, 0, 0]);
    const calls: Array<{ url: string; headers: Record<string, string>; body: { input: string } }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit) => {
      calls.push({
        url,
        headers: options.headers as Record<string, string>,
        body: JSON.parse(String(options.body))
      });
      return new Response(mp3, { status: 200 });
    }));

    let receive!: (raw: unknown) => void;
    const done = new Promise<void>((resolve, reject) => {
      attachTtsPort({
        name: TTS_PORT,
        postMessage: (msg: TtsReply) => {
          if (msg.type === "audio") receive({ action: "next" });
          else if (msg.type === "end") resolve();
          else if (msg.type === "error") reject(new Error(msg.error));
        },
        onMessage: { addListener(listener) { receive = listener; }, removeListener() {} },
        onDisconnect: { addListener() {}, removeListener() {} }, disconnect() {}
      });
    });
    receive({ action: "speak", text: "2026年 12.5%", providerId: playback.providerId });
    await done;

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(omni.baseUrl);
    expect(calls[0]!.headers).not.toHaveProperty("Authorization");
    expect(calls[0]!.body).not.toHaveProperty("voice");
    expect(calls[0]!.body).not.toHaveProperty("instructions");
    expect(calls[0]!.body.input).toBe("二零二六年 百分之十二点五");
  });

  it("openai 留空音色并填写 instructions 可保存朗读，变更 instructions 会刷新 playbackId", async () => {
    setup();
    const omniPreset = TTS_PRESETS.find(p => p.id === "openai-omnivoice")!;
    const baseOmni: TtsProvider = {
      id: "local-omni",
      kind: omniPreset.kind,
      name: omniPreset.name,
      baseUrl: omniPreset.baseUrl,
      model: omniPreset.model,
      voice: ""
    };
    expect(playbackId(baseOmni)).toBe(JSON.stringify([baseOmni.id, baseOmni.kind, baseOmni.baseUrl, baseOmni.model, baseOmni.voice]));
    expect(playbackId({ ...baseOmni, instructions: "  " })).toBe(playbackId(baseOmni));
    expect(isTtsCommand({ action: "save", draft: { provider: { ...baseOmni, instructions: "female, 四川话" }, apiKey: "" } })).toBe(true);
    expect(isTtsCommand({ action: "save", draft: { provider: { ...baseOmni, instructions: 123 }, apiKey: "" } })).toBe(false);

    await updateTtsSettings({ action: "save", draft: { provider: baseOmni, apiKey: "" } });
    await updateTtsSettings({ action: "settings", activeId: baseOmni.id, rate: 1 });
    const before = await getTtsPlayback();

    const designed: TtsProvider = { ...baseOmni, instructions: "  female, low pitch, 四川话  " };
    const saved = await updateTtsSettings({ action: "save", draft: { provider: designed, apiKey: "" } });
    expect(saved.settings.providers[0]?.instructions).toBe("female, low pitch, 四川话");
    const after = await getTtsPlayback();
    expect(after.cloud).toBe(true);
    expect(after.providerId).not.toBe(before.providerId);

    const mp3 = new Uint8Array([73, 68, 51, 3, 0, 0, 0, 0, 0, 0, 0, 0]);
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options: RequestInit) => {
      bodies.push(JSON.parse(String(options.body)) as Record<string, unknown>);
      return new Response(mp3, { status: 200 });
    }));

    const speakOnce = async (providerId: string) => {
      let receive!: (raw: unknown) => void;
      const done = new Promise<void>((resolve, reject) => {
        attachTtsPort({
          name: TTS_PORT,
          postMessage: (msg: TtsReply) => {
            if (msg.type === "audio") receive({ action: "next" });
            else if (msg.type === "end") resolve();
            else if (msg.type === "error") reject(new Error(msg.error));
          },
          onMessage: { addListener(listener) { receive = listener; }, removeListener() {} },
          onDisconnect: { addListener() {}, removeListener() {} }, disconnect() {}
        });
      });
      receive({ action: "speak", text: "你好", providerId });
      await done;
    };

    await speakOnce(after.providerId);
    expect(bodies[0]).not.toHaveProperty("voice");
    expect(bodies[0]?.instructions).toBe("female, low pitch, 四川话");

    const cleared = await updateTtsSettings({ action: "save", draft: { provider: { ...baseOmni, instructions: "   " }, apiKey: "" } });
    expect(cleared.settings.providers[0]).not.toHaveProperty("instructions");
    const reset = await getTtsPlayback();
    expect(reset.providerId).toBe(before.providerId);
    await speakOnce(reset.providerId);
    expect(bodies[1]).not.toHaveProperty("voice");
    expect(bodies[1]).not.toHaveProperty("instructions");
  });

  it("MOSS 复用伴看官方 moss-live 密钥并并行拉取私有与公开音色列表", async () => {
    const host = setup();
    const mossPreset = TTS_PRESETS.find(p => p.kind === "moss")!;
    const moss: TtsProvider = { ...mossPreset, id: "moss-tts", voice: "" };
    host.syncMap.set("liveProviders", [
      { id: "off", presetId: "moss-live", type: "moss-live", name: "off", baseUrl: "https://api.moss.cn", model: "moss-live-1.0", enabled: false },
      { id: "proxy", presetId: "moss-live", type: "moss-live", name: "proxy", baseUrl: "https://proxy.example.com", model: "moss-live-1.0", enabled: true },
      { id: "live-moss", presetId: "moss-live", type: "moss-live", name: "MOSS Live", baseUrl: "https://api.moss.cn", model: "moss-live-1.0", enabled: true }
    ]);
    host.map.set("liveProviderKeys", { off: "off-key", proxy: "proxy-key", "live-moss": "live-key" });
    invalidate(["liveProviders", "liveProviderKeys"]);

    expect(isTtsCommand({ action: "voices", draft: { provider: moss, apiKey: "" } })).toBe(true);
    expect(await resolveTtsKey({ provider: moss, apiKey: "" }, undefined, { requireVoice: false })).toBe("live-key");

    host.syncMap.set("liveProviders", [
      { id: "legacy-moss", presetId: "moss-live", type: "moss-live", name: "MOSS Legacy", baseUrl: "https://api.mosi.cn", model: "moss-live-1.0", enabled: true }
    ]);
    host.map.set("liveProviderKeys", { "legacy-moss": "legacy-key" });
    invalidate(["liveProviders", "liveProviderKeys"]);
    expect(await resolveTtsKey({ provider: moss, apiKey: "" }, undefined, { requireVoice: false })).toBe("legacy-key");

    host.syncMap.set("liveProviders", [
      { id: "live-moss", presetId: "moss-live", type: "moss-live", name: "MOSS Live", baseUrl: "https://api.moss.cn", model: "moss-live-1.0", enabled: true }
    ]);
    host.map.set("liveProviderKeys", { "live-moss": "live-key" });
    invalidate(["liveProviders", "liveProviderKeys"]);

    const requested: Array<{ url: string; auth: string | null }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit) => {
      const headers = new Headers(options.headers);
      requested.push({ url, auth: headers.get("Authorization") });
      if (url.includes("/voices/private")) {
        return new Response(JSON.stringify({ data: [{ id: "priv-1", name: "专属音色" }], next_cursor: "" }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [{ id: "priv-1", name: "重复" }, { id: "pub-1", name: "暖暖" }], next_cursor: "" }), { status: 200 });
    }));

    const voices = await new Promise<Array<{ id: string; name: string; scope?: string }>>((resolve, reject) => {
      let receive!: (raw: unknown) => void;
      attachTtsPort({
        name: TTS_PORT,
        postMessage: (msg: TtsReply) => {
          if (msg.type === "voices") resolve(msg.voices);
          else if (msg.type === "error") reject(new Error(msg.error));
        },
        onMessage: { addListener(listener) { receive = listener; }, removeListener() {} },
        onDisconnect: { addListener() {}, removeListener() {} }, disconnect() {}
      });
      receive({ action: "voices", draft: { provider: moss, apiKey: "" } });
    });

    expect(requested.map(r => r.url).sort()).toEqual([
      "https://api.moss.cn/v1/audio/voices/private?limit=150",
      "https://api.moss.cn/v1/audio/voices/public?limit=150"
    ]);
    expect(requested.every(r => r.auth === "Bearer live-key")).toBe(true);
    expect(voices).toEqual([
      { id: "priv-1", name: "专属音色", scope: "private" },
      { id: "pub-1", name: "暖暖", scope: "public" }
    ]);
  });
});
