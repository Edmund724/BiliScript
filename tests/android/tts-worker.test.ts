import { afterEach, describe, expect, it, vi } from "vitest";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { TTS_PRESETS, type TtsProvider } from "@biliscript/core/shared/tts";
import { createHttpPort } from "../../packages/mobile-core/src/core-worker/http";
import { installWorkerStorage } from "../helpers/android-cache-storage";
import { listSpeechVoices, prepareSpeech, previewSpeechDraft, speechSettings, synthesizeSpeech } from "../../packages/mobile-core/src/core-worker/tts";

const wav = new TextEncoder().encode("RIFF0000WAVEfmt ");
const geminiReply = JSON.stringify({
  steps: [{ type: "model_output", content: [{ type: "audio", data: bytesToBase64(wav) }] }]
});

afterEach(() => vi.unstubAllGlobals());

function worker(replyBody?: Uint8Array) {
  const { config, speech } = installWorkerStorage();
  const requests: { url: string; headers: Record<string, string>; body?: string }[] = [];
  const sambertRequests: string[] = [];
  const audioCalls: Uint8Array[] = [];
  const metaCalls: Array<{ speedApplied: boolean }> = [];
  const replies = new Map<string, Uint8Array[]>();
  let nextId = 0;

  vi.stubGlobal("__httpReserve", () => String(++nextId));
  vi.stubGlobal("__httpOpen", async (id: string, options: string, body: Uint8Array | null) => {
    const request = JSON.parse(options);
    requests.push({ ...request, ...(body ? { body: new TextDecoder().decode(body) } : {}) });
    replies.set(id, [replyBody ?? new TextEncoder().encode(geminiReply)]);
    return JSON.stringify({ status: 200, url: request.url, headers: {} });
  });
  vi.stubGlobal("__httpRead", async (id: string) => replies.get(id)?.shift() ?? null);
  vi.stubGlobal("__httpCancel", (id: string) => replies.delete(id));
  vi.stubGlobal("__sambert", async (request: string) => {
    sambertRequests.push(request);
    return new Uint8Array([1, 2, 3]);
  });
  vi.stubGlobal("__speechAudio", (bytes: Uint8Array) => audioCalls.push(bytes));
  vi.stubGlobal("__speechMeta", (meta: string) => metaCalls.push(JSON.parse(meta)));

  return { config, speech, http: createHttpPort(), requests, sambertRequests, audioCalls, metaCalls };
}

function speechState(result: Awaited<ReturnType<typeof speechSettings>>) {
  if ("error" in result) throw new Error(result.error);
  return result;
}

async function addSpeech(provider: TtsProvider, apiKey = "") {
  const state = speechState(await speechSettings({ provider, apiKey }));
  const row = state.providers[0]!;
  await speechSettings({ activeId: row.id });
  return row;
}

function seedConfig(app: ReturnType<typeof worker>, ai: unknown[], asr: unknown[] = []) {
  app.config.seed({ ai, asr });
}

describe("Android 朗读凭据来源", () => {
  it("严格复用同源官方 Gemini 密钥，hasKey 反映可用链接且不回显密钥", async () => {
    const app = worker();
    seedConfig(app, [
      { id: "custom", presetId: "custom", baseUrl: "https://generativelanguage.googleapis.com", enabled: true, apiKey: "custom-key" },
      { id: "off", presetId: "gemini", baseUrl: "https://generativelanguage.googleapis.com", enabled: false, apiKey: "disabled-key" },
      { id: "proxy", presetId: "gemini", baseUrl: "https://generativelanguage.googleapis.com.example.com", enabled: true, apiKey: "proxy-key" },
      { id: "port", presetId: "gemini", baseUrl: "https://generativelanguage.googleapis.com:444", enabled: true, apiKey: "port-key" },
      { id: "valid", presetId: "gemini", baseUrl: "https://generativelanguage.googleapis.com", enabled: true, apiKey: "official-key" }
    ]);
    const gemini = { ...TTS_PRESETS.find(p => p.kind === "gemini")!, id: "" };
    const row = await addSpeech(gemini);
    expect(row).toMatchObject({ kind: "gemini", hasKey: true });
    expect(JSON.stringify(speechState(await speechSettings({})))).not.toContain("official-key");
    expect(app.speech.read()).toMatchObject({ keys: {} });
    expect(await synthesizeSpeech(app.http, row.id, "测试朗读")).toBe("");
    expect(app.requests[0]).toMatchObject({
      url: "https://generativelanguage.googleapis.com/v1beta/interactions",
      headers: { "x-goog-api-key": "official-key" }
    });
    expect(app.audioCalls).toEqual([wav]);
  });

  it("显式保存密钥优先于官方链接密钥", async () => {
    const app = worker();
    seedConfig(app, [
      { id: "valid", presetId: "gemini", baseUrl: "https://generativelanguage.googleapis.com", enabled: true, apiKey: "official-key" }
    ]);
    const gemini = { ...TTS_PRESETS.find(p => p.kind === "gemini")!, id: "" };
    const row = await addSpeech(gemini, "direct-key");
    expect(row).toMatchObject({ hasKey: true });
    expect(await synthesizeSpeech(app.http, row.id, "测试朗读")).toBe("");
    expect(app.requests[0]).toMatchObject({ headers: { "x-goog-api-key": "direct-key" } });
  });

  it("Sambert 优先复用百炼官方 ASR 密钥，改址后失效", async () => {
    const app = worker();
    seedConfig(
      app,
      [{ id: "qwen", presetId: "qwen", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", enabled: true, apiKey: "qwen-key" }],
      [
        { id: "custom", presetId: "custom", baseUrl: "https://dashscope.aliyuncs.com", enabled: true, apiKey: "custom-key" },
        { id: "bailian", presetId: "bailian-paraformer", baseUrl: "https://dashscope.aliyuncs.com", enabled: true, apiKey: "bailian-key" }
      ]
    );
    const sambert = { ...TTS_PRESETS.find(p => p.kind === "sambert")!, id: "", baseUrl: "", name: "Sambert" };
    const row = await addSpeech(sambert);
    expect(row).toMatchObject({ kind: "sambert", hasKey: true });
    expect(await synthesizeSpeech(app.http, row.id, "测试朗读")).toBe("");
    expect(JSON.parse(app.sambertRequests[0]!).headers).toMatchObject({ Authorization: "Bearer bailian-key" });
    seedConfig(app, [], [
      { id: "bailian", presetId: "bailian-paraformer", baseUrl: "https://dashscope.aliyuncs.com.proxy.test", enabled: true, apiKey: "bailian-key" }
    ]);
    expect(speechState(await speechSettings({})).providers[0]).toMatchObject({ id: row.id, hasKey: false });
    expect(await synthesizeSpeech(app.http, row.id, "测试朗读")).toBe("请在语音合成设置中填写 API Key。");
    expect(app.sambertRequests).toHaveLength(1);
  });

  it("试听草稿时使用临时密钥且不写入配置", async () => {
    const app = worker();
    const gemini = { ...TTS_PRESETS.find(p => p.kind === "gemini")!, id: "", name: "Gemini 试听" };
    expect(await previewSpeechDraft(app.http, { provider: gemini, apiKey: "draft-key" }, "试听")).toBe("");
    expect(app.requests[0]).toMatchObject({ headers: { "x-goog-api-key": "draft-key" } });
    expect(app.audioCalls).toEqual([wav]);
    expect(app.speech.read()).toBeUndefined();
    expect(speechState(await speechSettings({})).providers).toEqual([]);
  });

  it("试听草稿缺少凭据时拒绝请求", async () => {
    const app = worker();
    const gemini = { ...TTS_PRESETS.find(p => p.kind === "gemini")!, id: "", name: "Gemini 试听" };
    expect(await previewSpeechDraft(app.http, { provider: gemini, apiKey: "" }, "试听"))
      .toBe("当前语音平台没有可用的 API Key，请在语音合成设置中填写后重试。");
    expect(app.requests).toHaveLength(0);
  });

  it("自定义预设即使命中官方域名也不链接，保存返回缺凭据错误", async () => {
    const app = worker();
    seedConfig(app, [
      { id: "custom", presetId: "custom", baseUrl: "https://generativelanguage.googleapis.com", enabled: true, apiKey: "custom-key" }
    ]);
    const gemini = { ...TTS_PRESETS.find(p => p.kind === "gemini")!, id: "" };
    expect(await speechSettings({ provider: gemini, apiKey: "" }))
      .toEqual({ error: "缺少可用凭据，请填写朗读平台的 API Key。" });
  });

  it("prepareSpeech 默认仅执行结构清洗，开启 normalizeNumbers 后执行数字口语化", async () => {
    worker();
    const gemini = { ...TTS_PRESETS.find(p => p.kind === "gemini")!, id: "" };
    const row = await addSpeech(gemini, "direct-key");
    const sample = "## **2026年** 12.5% 01:23 https://example.com [laughter]";
    const offResult = await prepareSpeech(sample);
    expect(offResult.chunks).toEqual(["2026年 12.5% [laughter]"]);

    const enabled = { ...gemini, id: row.id, normalizeNumbers: true };
    const updated = speechState(await speechSettings({ provider: enabled }));
    expect(updated.providers[0]?.normalizeNumbers).toBe(true);
    const onResult = await prepareSpeech(sample);
    expect(onResult.chunks).toEqual(["二零二六年 百分之十二点五 [laughter]"]);
  });

  it("openai 透传 speed 并上报 speedApplied=true，非 openai 上报 false 且不带 speed", async () => {
    const mp3 = new Uint8Array([73, 68, 51, 3, 0, 0, 0, 0, 0, 0, 0, 0]);
    const openaiApp = worker(mp3);
    const openai = {
      ...TTS_PRESETS.find(p => p.kind === "openai")!, id: "",
      baseUrl: "https://voice.example.com/v1/audio/speech", model: "custom-tts"
    };
    const row = await addSpeech(openai);
    await speechSettings({ rate: 1.4 });

    expect(await synthesizeSpeech(openaiApp.http, row.id, "默认倍速")).toBe("");
    expect(JSON.parse(openaiApp.requests[0]!.body!).speed).toBe(1.4);
    expect(openaiApp.metaCalls[0]).toEqual({ speedApplied: true });

    expect(await synthesizeSpeech(openaiApp.http, row.id, "显式倍速", 1.8)).toBe("");
    expect(JSON.parse(openaiApp.requests[1]!.body!).speed).toBe(1.8);
    expect(openaiApp.metaCalls[1]).toEqual({ speedApplied: true });

    expect(await previewSpeechDraft(openaiApp.http, { provider: openai }, "草稿试听", 0.1)).toBe("");
    expect(JSON.parse(openaiApp.requests[2]!.body!).speed).toBe(0.25);
    expect(openaiApp.metaCalls[2]).toEqual({ speedApplied: true });

    const geminiApp = worker();
    const gemini = { ...TTS_PRESETS.find(p => p.kind === "gemini")!, id: "" };
    const geminiRow = await addSpeech(gemini, "direct-key");
    expect(await synthesizeSpeech(geminiApp.http, geminiRow.id, "测试", 1.6)).toBe("");
    expect(geminiApp.requests[0]!.body).not.toContain('"speed"');
    expect(geminiApp.metaCalls[0]).toEqual({ speedApplied: false });
  });

  it("预设列表过滤 desktopOnly 项，拒绝保存或试听本地回环及非回环 HTTP 地址", async () => {
    const app = worker();
    const state = speechState(await speechSettings({}));
    expect(state.presets.some(p => p.desktopOnly)).toBe(false);
    expect(state.presets.some(p => p.name.includes("OmniVoice"))).toBe(false);
    expect(state.presets.find(p => p.kind === "openai")).toMatchObject({ baseUrl: "", model: "", voice: "" });

    const omni = TTS_PRESETS.find(p => p.id === "openai-omnivoice")!;
    const draft: TtsProvider = { ...omni, id: "" };
    expect(await speechSettings({ provider: draft })).toEqual({ error: "此配置仅桌面扩展可用" });
    expect(await previewSpeechDraft(app.http, { provider: draft }, "试听")).toBe("此配置仅桌面扩展可用");

    const lan: TtsProvider = { ...draft, baseUrl: "http://192.168.1.10:8000/v1/audio/speech" };
    const pub: TtsProvider = { ...draft, baseUrl: "http://example.com/v1/audio/speech" };
    expect(await speechSettings({ provider: lan })).toHaveProperty("error");
    expect(await speechSettings({ provider: pub })).toHaveProperty("error");
    expect(app.requests).toHaveLength(0);
  });

  it("导入包含本地回环 TTS 的配置时不崩溃，标记 desktopOnly、阻止启用和合成，其余平台正常", async () => {
    const app = worker();
    const omni = TTS_PRESETS.find(p => p.id === "openai-omnivoice")!;
    const gemini = TTS_PRESETS.find(p => p.kind === "gemini")!;
    app.speech.seed({
      providers: [
        {
          id: "local-1", kind: "openai", name: omni.name, baseUrl: omni.baseUrl,
          model: omni.model, voice: omni.voice, normalizeNumbers: true
        },
        {
          id: "gemini-1", kind: "gemini", name: gemini.name, baseUrl: gemini.baseUrl,
          model: gemini.model, voice: gemini.voice
        }
      ],
      activeId: "local-1",
      rate: 1,
      volume: 1,
      keys: { "gemini-1": "direct-key" }
    });

    const state = speechState(await speechSettings({}));
    expect(state.activeId).toBe("");
    expect(state.providers).toHaveLength(2);
    expect(state.providers[0]).toMatchObject({ id: "local-1", desktopOnly: true });
    expect(state.providers[1]).toMatchObject({ id: "gemini-1", hasKey: true });
    expect(state.providers[1]).not.toHaveProperty("desktopOnly");

    expect(await prepareSpeech("测试")).toMatchObject({ id: "", chunks: [] });
    expect(await speechSettings({ activeId: "local-1" })).toEqual({ error: "此配置仅桌面扩展可用" });
    expect(await synthesizeSpeech(app.http, "local-1", "测试")).toBe("此配置仅桌面扩展可用");
    expect(app.requests).toHaveLength(0);

    await speechSettings({ activeId: "gemini-1" });
    expect(await synthesizeSpeech(app.http, "gemini-1", "测试")).toBe("");
    expect(app.requests).toHaveLength(1);

    const removed = speechState(await speechSettings({ remove: "local-1" }));
    expect(removed.providers.map(p => p.id)).toEqual(["gemini-1"]);
  });

  it("openai 允许空音色并往返保留 instructions，旧版配置读取不受影响", async () => {
    const mp3 = new Uint8Array([73, 68, 51, 3, 0, 0, 0, 0, 0, 0, 0, 0]);
    const app = worker(mp3);
    const openaiBase = {
      ...TTS_PRESETS.find(p => p.kind === "openai")!,
      id: "",
      baseUrl: "https://voice.example.com/v1/audio/speech",
      model: "custom-tts",
      voice: ""
    };

    const row = await addSpeech({ ...openaiBase, instructions: "  female, low pitch, 四川话  " });
    expect(row.voice).toBe("");
    expect(row.instructions).toBe("female, low pitch, 四川话");
    const reread = speechState(await speechSettings({}));
    expect(reread.providers[0]?.instructions).toBe("female, low pitch, 四川话");

    expect(await synthesizeSpeech(app.http, row.id, "音色描述合成")).toBe("");
    const synthBody = JSON.parse(app.requests[0]!.body!) as Record<string, unknown>;
    expect(synthBody).not.toHaveProperty("voice");
    expect(synthBody.instructions).toBe("female, low pitch, 四川话");

    expect(await previewSpeechDraft(app.http, {
      provider: { ...openaiBase, instructions: "  warm, calm  " }
    }, "草稿试听")).toBe("");
    const previewBody = JSON.parse(app.requests[1]!.body!) as Record<string, unknown>;
    expect(previewBody).not.toHaveProperty("voice");
    expect(previewBody.instructions).toBe("warm, calm");

    const cleared = speechState(await speechSettings({
      provider: { ...openaiBase, id: row.id, instructions: "   " }
    }));
    expect(cleared.providers[0]).not.toHaveProperty("instructions");
    expect(await synthesizeSpeech(app.http, row.id, "自动音色")).toBe("");
    const clearedBody = JSON.parse(app.requests[2]!.body!) as Record<string, unknown>;
    expect(clearedBody).not.toHaveProperty("voice");
    expect(clearedBody).not.toHaveProperty("instructions");

    app.speech.seed({
      providers: [{
        id: "legacy-1",
        kind: "openai",
        name: "Legacy",
        baseUrl: "https://api.openai.com/v1/audio/speech",
        model: "tts-1",
        voice: "alloy"
      }],
      activeId: "legacy-1",
      rate: 1,
      volume: 1,
      keys: {}
    });
    const legacy = speechState(await speechSettings({}));
    expect(legacy.providers[0]).not.toHaveProperty("instructions");
    expect(legacy.providers[0]).toMatchObject({
      baseUrl: "https://api.openai.com/v1/audio/speech", model: "tts-1", voice: "alloy"
    });
    expect(await synthesizeSpeech(app.http, "legacy-1", "旧配置朗读")).toBe("");
    const legacyBody = JSON.parse(app.requests[3]!.body!) as Record<string, unknown>;
    expect(legacyBody).toMatchObject({ model: "tts-1", voice: "alloy" });
    expect(legacyBody).not.toHaveProperty("instructions");

    const gemini = { ...TTS_PRESETS.find(p => p.kind === "gemini")!, id: "" };
    expect(await speechSettings({ provider: { ...gemini, voice: "" }, apiKey: "k" }))
      .toEqual({ error: "请选择或填写朗读音色。" });
    const geminiApp = worker();
    const geminiRow = await addSpeech({ ...gemini, instructions: "female, low pitch" }, "direct-key");
    expect(await synthesizeSpeech(geminiApp.http, geminiRow.id, "忽略描述")).toBe("");
    expect(geminiApp.requests[0]!.body).not.toContain("instructions");
  });

  it("未绑定 __speechMeta 的宿主降级为后端 1.0x 避免双倍速，且 speechSettings 对 baseUrl 先 trim", async () => {
    const app = worker(wav);
    vi.stubGlobal("__speechMeta", undefined);
    const trimmed = await addSpeech({
      id: "",
      kind: "openai",
      name: "Trimmed OpenAI",
      baseUrl: "  https://voice.example.com/v1/audio/speech  ",
      model: "tts-1",
      voice: "alloy"
    });
    expect(trimmed.baseUrl).toBe("https://voice.example.com/v1/audio/speech");
    expect(await synthesizeSpeech(app.http, trimmed.id, "防双倍速", 1.5)).toBe("");
    const body = JSON.parse(app.requests[0]!.body!) as Record<string, unknown>;
    expect(body.speed).toBe(1);
    expect(app.metaCalls).toEqual([]);
  });

  it("MOSS 拉取公开与私有音色列表并去重，无 Key 或鉴权失败时报错", async () => {
    installWorkerStorage();
    const requests: Array<{ url: string; headers: Record<string, string> }> = [];
    const replies = new Map<string, Uint8Array[]>();
    let nextId = 0;
    let status = 200;

    vi.stubGlobal("__httpReserve", () => String(++nextId));
    vi.stubGlobal("__httpOpen", async (id: string, options: string) => {
      const request = JSON.parse(options) as { url: string; headers: Record<string, string> };
      requests.push({ url: request.url, headers: request.headers });
      const body = request.url.includes("/voices/private")
        ? JSON.stringify({ data: [{ id: "priv-1", name: "克隆音色" }], next_cursor: "" })
        : JSON.stringify({ data: [{ id: "priv-1", name: "重复" }, { id: "pub-1", name: "暖暖" }], next_cursor: "" });
      replies.set(id, [new TextEncoder().encode(body)]);
      return JSON.stringify({ status, url: request.url, headers: {} });
    });
    vi.stubGlobal("__httpRead", async (id: string) => replies.get(id)?.shift() ?? null);
    vi.stubGlobal("__httpCancel", (id: string) => replies.delete(id));

    const http = createHttpPort();
    const moss = { ...TTS_PRESETS.find(p => p.kind === "moss")!, id: "" };
    expect(await listSpeechVoices(http, { provider: moss, apiKey: "" }))
      .toEqual({ error: "请先填写 MOSS API Key 后再拉取音色。" });

    const ok = await listSpeechVoices(http, { provider: moss, apiKey: "mobile-moss-key" });
    expect(ok).toEqual({
      voices: [
        { id: "priv-1", name: "克隆音色", scope: "private" },
        { id: "pub-1", name: "暖暖", scope: "public" }
      ]
    });
    expect(requests.map(r => r.url).sort()).toEqual([
      "https://api.mosi.cn/v1/audio/voices/private?limit=150",
      "https://api.mosi.cn/v1/audio/voices/public?limit=150"
    ]);
    expect(requests.every(r => r.headers.Authorization === "Bearer mobile-moss-key")).toBe(true);

    status = 401;
    const denied = await listSpeechVoices(http, { provider: moss, apiKey: "bad-key" });
    expect(denied.error).toContain("拒绝");
  });
});
