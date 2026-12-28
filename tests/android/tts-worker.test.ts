import { afterEach, describe, expect, it, vi } from "vitest";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { TTS_PRESETS, type TtsProvider } from "@biliscript/core/shared/tts";
import { createHttpPort } from "../../packages/mobile-core/src/core-worker/http";
import { ANDROID_CONFIG_STORAGE_KEY, createStoragePort } from "../../packages/mobile-core/src/core-worker/storage";
import { prepareSpeech, previewSpeechDraft, speechSettings, synthesizeSpeech } from "../../packages/mobile-core/src/core-worker/tts";

const wav = new TextEncoder().encode("RIFF0000WAVEfmt ");
const geminiReply = JSON.stringify({
  steps: [{ type: "model_output", content: [{ type: "audio", data: bytesToBase64(wav) }] }]
});

afterEach(() => vi.unstubAllGlobals());

function worker() {
  const scopes = new Map<string, Map<string, string>>();
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const sambertRequests: string[] = [];
  const audioCalls: Uint8Array[] = [];
  const replies = new Map<string, Uint8Array[]>();
  let nextId = 0;

  function table(scope: string) {
    let map = scopes.get(scope);
    if (!map) {
      map = new Map<string, string>();
      scopes.set(scope, map);
    }
    return map;
  }

  vi.stubGlobal("__bsStorage", {
    lockCache() {}, unlockCache() {}, acquireClip() {}, releaseClip() {},
    activeClips: () => "[]", metadata: () => "[]", totalBytes: () => 0, touch() {},
    keys: (scope: string) => JSON.stringify([...table(scope).keys()].sort()),
    read: (scope: string, key: string) => table(scope).get(key) ?? null,
    write(scope: string, json: string) {
      const rows: { key: string; json: string }[] = JSON.parse(json);
      for (const row of rows) table(scope).set(row.key, row.json);
    },
    remove(scope: string, keysJson: string) {
      const keys: string[] = JSON.parse(keysJson);
      for (const key of keys) table(scope).delete(key);
    }
  });
  vi.stubGlobal("__httpReserve", () => String(++nextId));
  vi.stubGlobal("__httpOpen", async (id: string, options: string) => {
    const request = JSON.parse(options);
    requests.push(request);
    replies.set(id, [new TextEncoder().encode(geminiReply)]);
    return JSON.stringify({ status: 200, url: request.url, headers: {} });
  });
  vi.stubGlobal("__httpRead", async (id: string) => replies.get(id)?.shift() ?? null);
  vi.stubGlobal("__httpCancel", (id: string) => replies.delete(id));
  vi.stubGlobal("__sambert", async (request: string) => {
    sambertRequests.push(request);
    return new Uint8Array([1, 2, 3]);
  });
  vi.stubGlobal("__speechAudio", (bytes: Uint8Array) => audioCalls.push(bytes));

  const storage = createStoragePort();
  return { storage, http: createHttpPort(), requests, sambertRequests, audioCalls };
}

function speechState(result: Awaited<ReturnType<typeof speechSettings>>) {
  if ("error" in result) throw new Error(result.error);
  return result;
}

async function addSpeech(storage: ReturnType<typeof createStoragePort>, provider: TtsProvider, apiKey = "") {
  const state = speechState(await speechSettings(storage, { provider, apiKey }));
  const row = state.providers[0]!;
  await speechSettings(storage, { activeId: row.id });
  return row;
}

function seedConfig(storage: ReturnType<typeof createStoragePort>, ai: unknown[], asr: unknown[] = []) {
  return storage.set("local", ANDROID_CONFIG_STORAGE_KEY, { ai, asr });
}

describe("Android 朗读凭据来源", () => {
  it("严格复用同源官方 Gemini 密钥，hasKey 反映可用链接且不回显密钥", async () => {
    const app = worker();
    await seedConfig(app.storage, [
      { id: "custom", presetId: "custom", baseUrl: "https://generativelanguage.googleapis.com", enabled: true, apiKey: "custom-key" },
      { id: "off", presetId: "gemini", baseUrl: "https://generativelanguage.googleapis.com", enabled: false, apiKey: "disabled-key" },
      { id: "proxy", presetId: "gemini", baseUrl: "https://generativelanguage.googleapis.com.example.com", enabled: true, apiKey: "proxy-key" },
      { id: "port", presetId: "gemini", baseUrl: "https://generativelanguage.googleapis.com:444", enabled: true, apiKey: "port-key" },
      { id: "valid", presetId: "gemini", baseUrl: "https://generativelanguage.googleapis.com", enabled: true, apiKey: "official-key" }
    ]);
    const gemini = { ...TTS_PRESETS.find(p => p.kind === "gemini")!, id: "" };
    const row = await addSpeech(app.storage, gemini);
    expect(row).toMatchObject({ kind: "gemini", hasKey: true });
    expect(JSON.stringify(speechState(await speechSettings(app.storage, {})))).not.toContain("official-key");
    expect(await app.storage.get("local", "androidSpeech")).toMatchObject({ keys: {} });
    expect(await synthesizeSpeech(app.storage, app.http, row.id, "测试朗读")).toBe("");
    expect(app.requests[0]).toMatchObject({
      url: "https://generativelanguage.googleapis.com/v1beta/interactions",
      headers: { "x-goog-api-key": "official-key" }
    });
    expect(app.audioCalls).toEqual([wav]);
  });

  it("显式保存密钥优先于官方链接密钥", async () => {
    const app = worker();
    await seedConfig(app.storage, [
      { id: "valid", presetId: "gemini", baseUrl: "https://generativelanguage.googleapis.com", enabled: true, apiKey: "official-key" }
    ]);
    const gemini = { ...TTS_PRESETS.find(p => p.kind === "gemini")!, id: "" };
    const row = await addSpeech(app.storage, gemini, "direct-key");
    expect(row).toMatchObject({ hasKey: true });
    expect(await synthesizeSpeech(app.storage, app.http, row.id, "测试朗读")).toBe("");
    expect(app.requests[0]).toMatchObject({ headers: { "x-goog-api-key": "direct-key" } });
  });

  it("Sambert 优先复用百炼官方 ASR 密钥，改址后失效", async () => {
    const app = worker();
    await seedConfig(
      app.storage,
      [{ id: "qwen", presetId: "qwen", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", enabled: true, apiKey: "qwen-key" }],
      [
        { id: "custom", presetId: "custom", baseUrl: "https://dashscope.aliyuncs.com", enabled: true, apiKey: "custom-key" },
        { id: "bailian", presetId: "bailian-paraformer", baseUrl: "https://dashscope.aliyuncs.com", enabled: true, apiKey: "bailian-key" }
      ]
    );
    const sambert = { ...TTS_PRESETS.find(p => p.kind === "sambert")!, id: "", baseUrl: "", name: "Sambert" };
    const row = await addSpeech(app.storage, sambert);
    expect(row).toMatchObject({ kind: "sambert", hasKey: true });
    expect(await synthesizeSpeech(app.storage, app.http, row.id, "测试朗读")).toBe("");
    expect(JSON.parse(app.sambertRequests[0]!).headers).toMatchObject({ Authorization: "Bearer bailian-key" });
    await seedConfig(app.storage, [], [
      { id: "bailian", presetId: "bailian-paraformer", baseUrl: "https://dashscope.aliyuncs.com.proxy.test", enabled: true, apiKey: "bailian-key" }
    ]);
    expect(speechState(await speechSettings(app.storage, {})).providers[0]).toMatchObject({ id: row.id, hasKey: false });
    expect(await synthesizeSpeech(app.storage, app.http, row.id, "测试朗读")).toBe("请在语音合成设置中填写 API Key。");
    expect(app.sambertRequests).toHaveLength(1);
  });

  it("试听草稿时使用临时密钥且不写入配置", async () => {
    const app = worker();
    const gemini = { ...TTS_PRESETS.find(p => p.kind === "gemini")!, id: "", name: "Gemini 试听" };
    expect(await previewSpeechDraft(app.storage, app.http, { provider: gemini, apiKey: "draft-key" }, "试听")).toBe("");
    expect(app.requests[0]).toMatchObject({ headers: { "x-goog-api-key": "draft-key" } });
    expect(app.audioCalls).toEqual([wav]);
    expect(await app.storage.get("local", "androidSpeech")).toBeUndefined();
    expect(speechState(await speechSettings(app.storage, {})).providers).toEqual([]);
  });

  it("试听草稿缺少凭据时拒绝请求", async () => {
    const app = worker();
    const gemini = { ...TTS_PRESETS.find(p => p.kind === "gemini")!, id: "", name: "Gemini 试听" };
    expect(await previewSpeechDraft(app.storage, app.http, { provider: gemini, apiKey: "" }, "试听"))
      .toBe("当前语音平台没有可用的 API Key，请在语音合成设置中填写后重试。");
    expect(app.requests).toHaveLength(0);
  });

  it("自定义预设即使命中官方域名也不链接，保存返回缺凭据错误", async () => {
    const app = worker();
    await seedConfig(app.storage, [
      { id: "custom", presetId: "custom", baseUrl: "https://generativelanguage.googleapis.com", enabled: true, apiKey: "custom-key" }
    ]);
    const gemini = { ...TTS_PRESETS.find(p => p.kind === "gemini")!, id: "" };
    expect(await speechSettings(app.storage, { provider: gemini, apiKey: "" }))
      .toEqual({ error: "缺少可用凭据，请填写朗读平台的 API Key。" });
  });

  it("prepareSpeech 默认仅执行结构清洗，开启 normalizeNumbers 后执行数字口语化", async () => {
    const app = worker();
    const gemini = { ...TTS_PRESETS.find(p => p.kind === "gemini")!, id: "" };
    const row = await addSpeech(app.storage, gemini, "direct-key");
    const sample = "## **2026年** 12.5% 01:23 https://example.com [laughter]";
    const offResult = await prepareSpeech(app.storage, sample);
    expect(offResult.chunks).toEqual(["2026年 12.5% [laughter]"]);

    const enabled = { ...gemini, id: row.id, normalizeNumbers: true };
    const updated = speechState(await speechSettings(app.storage, { provider: enabled }));
    expect(updated.providers[0]?.normalizeNumbers).toBe(true);
    const onResult = await prepareSpeech(app.storage, sample);
    expect(onResult.chunks).toEqual(["二零二六年 百分之十二点五 [laughter]"]);
  });
});
