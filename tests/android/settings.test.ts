import { afterEach, expect, it, vi } from "vitest";
import { SILICONFLOW_BILLING_CUTOFF_MS } from "@biliscript/core/asr/siliconflow-billing-guard";
import { buildAiContextRef } from "@biliscript/core/ai/conversation";
import type { OrdinaryConversation } from "@biliscript/core/ai/conversation-types";
import type { CacheEntryMetadata } from "@biliscript/core/ports/storage";
import { mustConversationId } from "../helpers/brand-fixtures";
import { runAndroidAsr } from "../../packages/mobile-core/src/core-worker/asr";
import { createHistory } from "../../packages/mobile-core/src/core-worker/history";
import { createHttpPort } from "../../packages/mobile-core/src/core-worker/http";
import { asrConfig, createSettings, generationConfig, liveCaptionConfig, translationConfig } from "../../packages/mobile-core/src/core-worker/settings";
import { ANDROID_CONFIG_STORAGE_KEY, createStoragePort } from "../../packages/mobile-core/src/core-worker/storage";
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function worker(...replies: string[]) {
  const scopes = new Map<string, Map<string, string>>();
  const meta = new Map<string, CacheEntryMetadata>();
  const activeClips: string[] = [];
  const requests: { url: string; headers: Record<string, string> }[] = [];

  function table(scope: string) {
    let map = scopes.get(scope);
    if (!map) {
      map = new Map<string, string>();
      scopes.set(scope, map);
    }
    return map;
  }

  vi.stubGlobal("__bsStorage", {
    lockCache() {},
    unlockCache() {},
    acquireClip(clipKey: string) {
      activeClips.push(clipKey);
    },
    releaseClip(clipKey: string) {
      const idx = activeClips.indexOf(clipKey);
      if (idx >= 0) activeClips.splice(idx, 1);
    },
    activeClips: () => JSON.stringify(activeClips),
    totalBytes: () => [...meta.values()].reduce((sum, entry) => sum + entry.bytes, 0),
    metadata: () => JSON.stringify([...meta.values()]),
    touch(key: string, nowMs: number) {
      const entry = meta.get(key);
      if (entry) meta.set(key, { ...entry, lastUsedAtMs: Math.max(entry.lastUsedAtMs, nowMs) });
    },
    keys: (scope: string) => JSON.stringify([...table(scope).keys()].sort()),
    read: (scope: string, key: string) => table(scope).get(key) ?? null,
    write(scope: string, json: string, evictedJson = "[]") {
      const entries: Array<{ key: string; json: string } & Partial<CacheEntryMetadata>> = JSON.parse(json);
      const map = table(scope);
      for (const item of entries) {
        map.set(item.key, item.json);
        if (scope === "cache") {
          meta.set(item.key, {
            key: item.key,
            family: item.family ?? "default",
            clipKey: item.clipKey ?? item.key,
            bytes: item.bytes ?? item.json.length,
            updatedAtMs: item.updatedAtMs ?? 1,
            lastUsedAtMs: item.lastUsedAtMs ?? 1
          });
        }
      }
      const evicted: string[] = JSON.parse(evictedJson);
      for (const key of evicted) {
        table("cache").delete(key);
        meta.delete(key);
      }
    },
    remove(scope: string, keysJson: string) {
      const keys: string[] = JSON.parse(keysJson);
      const map = table(scope);
      for (const key of keys) {
        map.delete(key);
        if (scope === "cache") meta.delete(key);
      }
    }
  });
  vi.stubGlobal("__httpReserve", () => String(requests.length));
  vi.stubGlobal("__httpOpen", async (_: string, options: string) => {
    const request = JSON.parse(options);
    requests.push(request);
    return JSON.stringify({ status: 200, url: request.url, headers: {} });
  });
  const chunks = replies.map(reply => [new TextEncoder().encode(reply)]);
  vi.stubGlobal("__httpRead", async (id: string) => chunks[Number(id)]?.shift() ?? null);
  vi.stubGlobal("__httpCancel", () => {});
  const storage = createStoragePort();
  const settings = createSettings(storage, createHttpPort());
  return { settings, storage, scopes, requests, generationConfig };
}

const task = { kind: "overview" as const, requestId: "request", clipKey: "clip" };
const ai = {
  id: "one", presetId: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1",
  protocol: "openai", models: ["a", "b"], apiKey: "\rfixture\x00\u0085"
};
const speech = {
  id: "voice", name: "DeepSeek", presetId: "deepseek-asr", baseUrl: "https://api.deepseek.com/v1",
  apiKey: "ignored"
};

it("首次读取自动预置免 Key 搜索平台并默认智能调度", async () => {
  const { settings, storage } = worker();
  const rows = await settings.listProviders("search");
  expect(rows.map(item => item.id)).toEqual(["search_tavily", "search_firecrawl"]);
  expect(rows).toMatchObject([
    { presetId: "tavily", type: "tavily", baseUrl: "https://api.tavily.com", enabled: true,
      requiresKey: false, hasSavedKey: false },
    { presetId: "firecrawl", type: "firecrawl", baseUrl: "https://api.firecrawl.dev", enabled: true,
      requiresKey: false, hasSavedKey: false }
  ]);
  expect(await settings.getSettings()).toMatchObject({ activeSearchProviderId: "", webSearchEnabled: true });
  await settings.saveProviders("ai", [ai]);
  expect(await generationConfig.call({ storage }, task)).toMatchObject({
    searchProviders: [
      { id: "search_tavily", presetId: "tavily", type: "tavily", apiKey: "" },
      { id: "search_firecrawl", presetId: "firecrawl", type: "firecrawl", apiKey: "" }
    ]
  });
});

it("自动预置保留已有搜索平台和选择，删除预置平台后不再补回", async () => {
  const { settings, storage } = worker();
  await storage.set("local", ANDROID_CONFIG_STORAGE_KEY, {
    settings: { activeSearchProviderId: "mine" },
    search: [{
      id: "mine", presetId: "custom", name: "自建", type: "exa",
      baseUrl: "https://search.test", apiKey: "fixture", enabled: true, requiresKey: true
    }]
  });
  expect((await settings.listProviders("search")).map(item => item.id)).toEqual([
    "mine", "search_tavily", "search_firecrawl"
  ]);
  expect((await settings.getSettings()).activeSearchProviderId).toBe("mine");
  for (const id of ["mine", "search_tavily", "search_firecrawl"]) {
    await settings.deleteProvider("search", id);
  }
  expect(await settings.listProviders("search")).toEqual([]);
});

it("手机端优先使用 DeepSeek，保留用户选定的平台，内置预设提供密钥入口", async () => {
  const { settings } = worker();
  const presets = await settings.listPresets("ai");
  const [first, second] = presets;
  expect(first).toMatchObject({ id: "deepseek", apiKeyUrl: "https://platform.deepseek.com/api_keys" });
  const all = [...presets, ...await settings.listPresets("asr"), ...await settings.listPresets("search")];
  expect(all.filter(item => !["custom", "custom-streaming", "bcut-asr"].includes(item.id) && !item.apiKeyUrl?.startsWith("https://"))).toEqual([]);
  expect(all.find(item => item.id === "bcut-asr")).toMatchObject({ requiresKey: false, type: "bcut-asr" });
  expect(all.find(item => item.id === "bcut-asr")?.apiKeyUrl).toBeUndefined();
  expect(all.filter(item => item.id === "custom" && item.apiKeyUrl)).toEqual([]);
  await settings.saveProviders("ai", [{ ...second, models: ["other"] }, first]);
  expect((await settings.listProviders("ai")).map(row => row.id)).toEqual([first.id, second.id]);
  expect(await settings.getSettings()).toMatchObject({ defaultModel: first.id, defaultAiModel: "deepseek-flash" });
  await settings.saveSettings({ defaultModel: second.id });
  await settings.saveProviders("ai", [first, { ...second, models: ["other"] }]);
  expect(await settings.getSettings()).toMatchObject({ defaultModel: second.id, defaultAiModel: "other" });
});

it("自定义流式平台不参与批量转写，备份保留平台而不继承上传授权，改址不沿用密钥", async () => {
  const { settings, storage } = worker();
  const endpoint = {
    id: "live", name: "字幕", presetId: "custom-streaming", baseUrl: "", streamingProtocol: "pcm-json",
    streamingLanguage: "en", streamingUrl: "wss://voice.test/stream", apiKey: "fixture-live"
  };
  const [row] = await settings.saveProviders("asr", [endpoint]);
  expect(await settings.getSettings()).toMatchObject({ activeAsrProviderId: "", liveCaptionPlatformId: "" });
  expect((await asrConfig(storage, endpoint.id)).provider).toBeNull();
  await settings.saveSettings({ liveCaptionPlatformId: endpoint.id, liveCaptionCloudConfirmedProviderId: endpoint.id });
  expect((await liveCaptionConfig(storage, endpoint.id, "stream")).apiKey).toBe(endpoint.apiKey);
  const backup = await settings.exportSettings();
  expect(backup).not.toContain(endpoint.apiKey);
  expect(backup).not.toContain("liveCaptionCloudConfirmedProviderId");
  await settings.importSettings(backup);
  await expect(liveCaptionConfig(storage, endpoint.id, "stream")).rejects.toThrow("确认");
  expect((await liveCaptionConfig(storage, endpoint.id, "probe")).provider).toMatchObject({
    streamingProtocol: "pcm-json", streamingLanguage: "en", streamingUrl: endpoint.streamingUrl
  });
  await settings.saveSettings({ liveCaptionCloudConfirmedProviderId: endpoint.id });
  const [changed] = await settings.saveProviders("asr", [{ ...row, streamingUrl: "wss://other.test/stream" }]);
  expect(changed.hasSavedKey).toBe(false);
  await expect(liveCaptionConfig(storage, endpoint.id, "stream")).rejects.toThrow("确认");
});

it("已有腾讯云转写凭据只补 AppID 即可用于实时字幕", async () => {
  const { settings, storage } = worker();
  const pair = { secretId: "fixture-id", secretKey: "fixture-secret" };
  const [row] = await settings.saveProviders("asr", [{
    id: "cloud", name: "腾讯云", presetId: "tencent-asr", baseUrl: "", apiKey: JSON.stringify(pair)
  }]);
  await expect(liveCaptionConfig(storage, row.id, "probe")).rejects.toThrow("AppID");
  await settings.saveProviders("asr", [{ ...row, apiKey: JSON.stringify({ appId: "12345" }) }]);
  expect(JSON.parse((await liveCaptionConfig(storage, row.id, "probe")).apiKey)).toEqual({ ...pair, appId: "12345" });
});

const incomingAi = { ...ai, kind: "ai", enabled: true, requiresKey: true, apiKey: "fixture-ai" };
const incomingVoice = {
  kind: "asr", id: ai.id, presetId: "custom", name: "听写", baseUrl: "https://audio.test", enabled: true,
  type: "openai-transcriptions", model: "whisper", supportsTimestamps: true, apiKey: "fixture-voice"
};
const incomingSearch = {
  kind: "search", id: ai.id, presetId: "exa", name: "搜索", baseUrl: "https://search.test", enabled: true,
  type: "exa", apiKey: "fixture-search"
};
const incomingTranslation = { kind: "translation", apiKey: "fixture-translate" };

it("迁移按类别隔离同名平台，跳过冲突和取消勾选项，确认前不写入且不发请求", async () => {
  const { settings, storage, requests } = worker();
  await settings.saveProviders("ai", [ai]);
  await settings.saveSettings({ readerTheme: "dark", asrSiliconFlowPaidConfirmed: true });
  const before = await storage.get("local", ANDROID_CONFIG_STORAGE_KEY);
  const text = JSON.stringify({ entries: [incomingAi, incomingVoice, incomingSearch, incomingTranslation] });
  const preview = await settings.previewTransfer("a", text, Date.now() + 60_000);
  expect(preview).toMatchObject([
    { index: 0, kind: "ai", status: "conflict" },
    { index: 1, kind: "asr", status: "add" },
    { index: 2, kind: "search", status: "add" },
    { index: 3, kind: "translation", status: "add", baseUrl: "https://api.siliconflow.cn/v1" }
  ]);
  expect(JSON.stringify(preview)).not.toContain("fixture");
  expect(await storage.get("local", ANDROID_CONFIG_STORAGE_KEY)).toEqual(before);
  await settings.confirmTransfer("a", [1, 3], []);
  await expect(settings.confirmTransfer("a", [2], [])).rejects.toThrow();
  const stored = await storage.get("local", ANDROID_CONFIG_STORAGE_KEY) as { search: Array<{ id: string }> };
  expect(stored).toMatchObject({
    ai: [{ id: ai.id, apiKey: "fixture" }, { id: "siliconflow-translate", apiKey: "fixture-translate" }],
    asr: [{ id: ai.id, apiKey: "fixture-voice", model: "whisper" }],
    settings: { readerTheme: "dark", asrSiliconFlowPaidConfirmed: false }
  });
  expect(stored.search.map(item => item.id)).not.toContain(ai.id);
  expect(await settings.exportSettings()).not.toContain("fixture");
  expect(requests).toHaveLength(0);
});

it("异址替换须逐条确认，保留同址同密钥的本机平台", async () => {
  const { settings, storage } = worker();
  await settings.saveProviders("ai", [ai]);
  await settings.saveProviders("asr", [{ ...incomingVoice, name: "保留" }]);
  const replacement = { ...incomingAi, baseUrl: "https://other.test" };
  const text = JSON.stringify({ entries: [replacement, incomingVoice, incomingSearch] });
  const preview = await settings.previewTransfer("a", text, Date.now() + 60_000);
  expect(preview).toMatchObject([
    { status: "conflict", baseUrl: replacement.baseUrl, previousBaseUrl: ai.baseUrl },
    { status: "keep" }, { status: "add" }
  ]);
  await expect(settings.confirmTransfer("a", [0, 2], [])).rejects.toThrow();
  const stored = await storage.get("local", ANDROID_CONFIG_STORAGE_KEY) as { search: Array<{ id: string }> };
  expect(stored).toMatchObject({ ai: [{ baseUrl: ai.baseUrl, apiKey: "fixture" }] });
  expect(stored.search.map(item => item.id)).not.toContain(ai.id);
  await settings.previewTransfer("b", text, Date.now() + 60_000);
  await settings.confirmTransfer("b", [2, 0], [0]);
  const replaced = await storage.get("local", ANDROID_CONFIG_STORAGE_KEY) as {
    search: Array<{ id: string; apiKey: string }>;
  };
  expect(replaced).toMatchObject({
    ai: [{ baseUrl: replacement.baseUrl, apiKey: "fixture-ai" }],
    asr: [{ name: "保留" }]
  });
  expect(replaced.search).toContainEqual(expect.objectContaining({ id: ai.id, apiKey: "fixture-search" }));
});

it("确认时重读本机配置，冲突项仅密钥变化也会中止整次写入", async () => {
  const { settings, storage } = worker();
  await settings.saveProviders("ai", [ai]);
  const text = JSON.stringify({ entries: [incomingAi, incomingVoice] });
  await settings.previewTransfer("a", text, Date.now() + 60_000);
  await settings.saveProviders("ai", [{ ...ai, apiKey: "fixture-changed" }]);
  await expect(settings.confirmTransfer("a", [1, 0], [0])).rejects.toThrow("已变更");
  expect(await storage.get("local", ANDROID_CONFIG_STORAGE_KEY)).toMatchObject({
    ai: [{ apiKey: "fixture-changed" }], asr: []
  });
});

it("取消、错会话及过期均不保存，旧会话不能取消新预览", async () => {
  vi.useFakeTimers();
  const { settings, storage } = worker();
  const text = JSON.stringify({ entries: [incomingAi] });
  await settings.previewTransfer("a", text, Date.now() + 60_000);
  await settings.cancelTransfer("a");
  await expect(settings.confirmTransfer("a", [0], [])).rejects.toThrow();
  await settings.previewTransfer("b", text, Date.now() + 60_000);
  await expect(settings.confirmTransfer("a", [0], [])).rejects.toThrow();
  vi.advanceTimersByTime(60_000);
  await expect(settings.confirmTransfer("b", [0], [])).rejects.toThrow();
  expect(await storage.get("local", ANDROID_CONFIG_STORAGE_KEY)).toBeUndefined();
  await settings.previewTransfer("c", text, Date.now() + 60_000);
  await settings.cancelTransfer("a");
  await settings.confirmTransfer("c", [0], []);
  expect(await settings.listProviders("ai")).toMatchObject([{ id: ai.id, hasSavedKey: true }]);
});

it.each([
  { entries: [] },
  { entries: [incomingAi, incomingAi] },
  { entries: [incomingAi], settings: { readerTheme: "dark" } },
  { entries: [{ ...incomingAi, cookie: "extra" }] },
  { entries: [{ ...incomingAi, name: incomingAi.apiKey }] },
  { entries: [incomingVoice, { ...incomingAi, models: [incomingVoice.apiKey] }] },
  { entries: [{ ...incomingAi, id: "siliconflow-translate" }] },
  { entries: [{ ...incomingAi, protocol: "invalid" }] },
  { entries: [{ ...incomingAi, models: [{}] }] },
  { entries: [{ ...incomingAi, baseUrl: "https://demo.test?query" }] },
  { entries: [{ ...incomingAi, baseUrl: "https://user:password@demo.test" }] },
  { entries: [{ ...incomingVoice, presetId: "deepseek-asr" }] },
  { entries: [{ ...incomingVoice, type: "builtin-offline" }] },
  { entries: [{ ...incomingVoice, type: "tencent-asr", presetId: "tencent-asr" }] },
  { entries: [{ ...incomingTranslation, apiKey: "" }] },
  { entries: [{ ...incomingSearch, type: "other" }] }
])("拒绝非法迁移包 #%#，错误不回显内容", async data => {
  const { settings, storage } = worker();
  await expect(settings.previewTransfer("a", JSON.stringify(data), Date.now() + 60_000))
    .rejects.toThrow(/^凭据包无效，请在电脑上重新选择平台并生成二维码。$/);
  expect(await storage.get("local", ANDROID_CONFIG_STORAGE_KEY)).toBeUndefined();
});

it("混合备份只跳过扩展专属搜索行，保留移动平台、账号标识和本机授权", async () => {
  const { settings, storage, requests } = worker();
  const local = { id: "on-device", name: "手机", type: "exa", baseUrl: "https://local.test/v1", apiKey: "device-fixture" };
  await settings.saveProviders("search", [local]);
  await settings.saveSettings({ webSearchEnabled: false, allowPaidSearchProviders: false, activeSearchProviderId: local.id });
  const portable = { id: "my-search", name: "自选搜索", type: "firecrawl", presetId: "custom", baseUrl: "https://shared.test" };
  const result = await settings.importSettings(JSON.stringify({
    app: "biliscript", schemaVersion: 1, includesSecrets: true,
    settings: {
      readerTheme: "dark", enableCostGuard: true, activeSearchProviderId: "extra-paid",
      webSearchEnabled: true, allowPaidSearchProviders: true
    },
    providers: {
      ai: [ai], asr: [speech], searchOrder: [local.id, "extra-paid", portable.id],
      search: [
        { id: local.id, type: "you", presetId: "you", baseUrl: "https://api.you.com" },
        { id: "ctx", type: "contextdev", presetId: "contextdev", baseUrl: "https://api.context.dev" },
        { id: "keen", type: "keenable", presetId: "keenable", baseUrl: "https://api.keenable.ai" },
        { id: "instance", type: "searxng", presetId: "custom", baseUrl: "https://instance.test" },
        { id: "extra-paid", type: "volcengine", presetId: "volcengine", baseUrl: "https://open.feedcoopapi.com", apiKey: "ignored-fixture" },
        { id: "tool", type: "mcp", presetId: "mcp", baseUrl: "", mcpServerName: "server", mcpToolName: "lookup" },
        null, {}, { id: "bad", type: "you", baseUrl: "http://invalid.test" }, portable
      ]
    }
  }));
  expect(result).toEqual({ skippedSearchProviders: 6 });
  expect(await settings.getSettings()).toMatchObject({
    readerTheme: "dark", enableCostGuard: true, activeSearchProviderId: local.id,
    webSearchEnabled: false, allowPaidSearchProviders: false
  });
  expect((await settings.listProviders("ai")).map(row => row.id)).toEqual([ai.id]);
  expect((await settings.listProviders("asr")).map(row => row.id)).toEqual([speech.id]);
  const retained = await settings.listProviders("search");
  expect(retained).toHaveLength(2);
  expect(retained).toContainEqual(expect.objectContaining(portable));
  expect(retained).toContainEqual(expect.objectContaining({ id: local.id, baseUrl: local.baseUrl, hasSavedKey: true }));
  expect(JSON.stringify(await storage.get("local", ANDROID_CONFIG_STORAGE_KEY))).not.toContain("ignored-fixture");
  expect(requests).toHaveLength(0);
});

it("备份仅包含不兼容搜索平台时不按它的排序调整本机同名账号", async () => {
  const { settings } = worker();
  const initial = await settings.listProviders("search");
  await settings.saveSettings({ activeSearchProviderId: initial[0]!.id });
  const result = await settings.importSettings(JSON.stringify({
    app: "biliscript", schemaVersion: 1,
    settings: { activeSearchProviderId: "", readerPalette: "editorial" },
    providers: {
      search: [{ id: initial[1]!.id, type: "searxng", presetId: "searxng", baseUrl: "https://search.test" }],
      searchOrder: [initial[1]!.id, initial[0]!.id]
    }
  }));
  expect(result).toEqual({ skippedSearchProviders: 1 });
  expect(await settings.listProviders("search")).toEqual(initial);
  expect(await settings.getSettings()).toMatchObject({ activeSearchProviderId: initial[0]!.id, readerPalette: "editorial" });
});

it("混合备份保留可用的指定平台和原有自定义标识，不改用智能搜索", async () => {
  const { settings } = worker();
  const portable = { id: "team-search", type: "tavily", presetId: "custom", baseUrl: "https://search.test" };
  const result = await settings.importSettings(JSON.stringify({
    app: "biliscript", schemaVersion: 1, settings: { activeSearchProviderId: portable.id },
    providers: { search: [portable, { id: "browser", presetId: "you", type: "you", baseUrl: "https://api.you.com" }] }
  }));
  expect(result).toEqual({ skippedSearchProviders: 1 });
  expect((await settings.getSettings()).activeSearchProviderId).toBe(portable.id);
});

it.each([
  ["future", "https://unknown.test"], ["searxng", "https://user@bad.test"],
  ["volcengine", "https://invalid.test?foo=bar"], ["tavily", "https://invalid.test/#fragment"]
])("搜索备份不吞掉未识别协议或无效地址（%s）", async (type, baseUrl) => {
  const { settings, storage } = worker();
  await settings.saveSettings({ readerTheme: "light", webSearchEnabled: false });
  const original = await storage.get("local", ANDROID_CONFIG_STORAGE_KEY);
  await expect(settings.importSettings(JSON.stringify({
    app: "biliscript", schemaVersion: 1, settings: { readerTheme: "dark", webSearchEnabled: true },
    providers: { search: [{ id: "invalid", type, presetId: type, baseUrl }] }
  }))).rejects.toThrow();
  expect(await storage.get("local", ANDROID_CONFIG_STORAGE_KEY)).toEqual(original);
});

it("桌面备份按标识合并，保留相同地址的密钥并校正删除后的默认选择", async () => {
  const app = worker();
  const { settings } = app;
  await settings.saveProviders("ai", [ai]);
  await settings.importSettings(JSON.stringify({
    app: "biliscript", schemaVersion: 1, includesSecrets: false,
    providers: { ai: [{ ...ai, apiKey: "" }] },
    settings: { defaultModel: "one", defaultAiModel: "b", chatThinkingLevel: "low", overviewSummaryMode: "deep",
      aiThinkingLevel: "high",
      subtitleTranslateProviderId: "one", subtitleTranslateModel: "a", apiKey: "discard" }
  }));
  await expect(settings.importSettings('{"app":"wrong"}')).rejects.toThrow();
  const importedSettings = await settings.getSettings();
  expect(importedSettings).not.toHaveProperty("apiKey");
  expect(importedSettings).not.toHaveProperty("aiThinkingLevel");
  expect(importedSettings.overviewSummaryMode).toBe("deep");
  expect(await app.generationConfig(task)).toMatchObject({
    provider: { model: "b", apiKey: "fixture" }, settings: { chatThinkingLevel: "low" }
  });
  expect((await app.generationConfig(task)).settings).not.toHaveProperty("aiThinkingLevel");
  expect(await translationConfig(app.storage)).toMatchObject({ provider: { model: "a", apiKey: "fixture" } });
  await settings.deleteProvider("ai", "one");
  await expect(app.generationConfig(task)).rejects.toThrow("设置");
  expect(await translationConfig(app.storage)).toMatchObject({ provider: { presetId: "bilibili-index-translate", apiKey: "" } });
});

it("DeepSeek 语音只引用官方 AI 密钥，替换地址后不会向其他域名发送已保存密钥", async () => {
  const { settings, requests } = worker('{"text":"ok"}');
  await settings.saveProviders("ai", [ai]);
  const [row] = await settings.saveProviders("asr", [speech]);
  expect(row).toMatchObject({ hasSavedKey: true });
  expect(row).not.toHaveProperty("apiKey");
  expect(await settings.testProvider("asr", speech)).toEqual({ ok: true });
  expect(requests[0]).toMatchObject({
    url: "https://api.deepseek.com/v1/tools/asr", headers: { Authorization: "Bearer fixture" }
  });
  const changed = { ...ai, baseUrl: "https://other.test/v1" };
  await settings.saveProviders("ai", [changed]);
  expect(await settings.testProvider("asr", speech)).toMatchObject({ ok: false });
  expect(await settings.testProvider("ai", { ...ai, apiKey: "", baseUrl: "https://third.test" })).toMatchObject({ ok: false });
  expect(requests).toHaveLength(1);
});

it("搜索、语音和翻译密钥不随平台列表返回，硅基翻译只复用官方语音地址", async () => {
  const app = worker('{"results":[{"title":"result","url":"https://example.test","content":"content"}]}');
  const { settings } = app;
  const search = { id: "web", name: "搜索", type: "tavily", baseUrl: "https://search.test", apiKey: "search-fixture" };
  const voice = { id: "audio", name: "硅基", type: "openai-transcriptions",
    baseUrl: "https://api.siliconflow.cn/v1", apiKey: "audio-fixture" };
  await settings.importSettings(JSON.stringify({
    app: "biliscript", schemaVersion: 1, includesSecrets: true,
    providers: { ai: [ai], search: [search], asr: [voice] },
    settings: { subtitleTranslateProviderId: "siliconflow-translate" }
  }));
  expect(JSON.stringify(await settings.listProviders("ai"))).not.toContain("fixture");
  expect(JSON.stringify(await settings.listProviders("asr"))).not.toContain("fixture");
  expect(JSON.stringify(await settings.listProviders("search"))).not.toContain("fixture");
  expect(await translationConfig(app.storage)).toMatchObject({ provider: { apiKey: "audio-fixture" } });
  const generated = await app.generationConfig(task);
  expect(generated.searchProviders).toContainEqual(expect.objectContaining({ id: "web", apiKey: "search-fixture" }));
  expect(generated.searchProviders).toContainEqual(expect.objectContaining({
    id: "search_tavily", presetId: "tavily", apiKey: ""
  }));
  expect(await settings.testProvider("search", search)).toEqual({ ok: true });
  await settings.saveProviders("asr", [{ ...voice, baseUrl: "https://other.test" }]);
  await expect(translationConfig(app.storage)).rejects.toThrow("硅基");
});

it("导入或切换平台不会沿用硅基流动付费授权，下载前即停止转写", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(SILICONFLOW_BILLING_CUTOFF_MS);
  const { settings, storage, requests } = worker();
  const voice = {
    id: "paid", presetId: "siliconflow-sensevoice", name: "硅基", type: "openai-transcriptions",
    baseUrl: "https://api.siliconflow.cn/v1", model: "XingChenAGI/XingChenASR-V3.2", apiKey: "fixture"
  };
  await settings.importSettings(JSON.stringify({
    app: "biliscript", schemaVersion: 1, includesSecrets: true, providers: { asr: [voice, speech] },
    settings: { activeAsrProviderId: voice.id, asrSiliconFlowPaidConfirmed: true }
  }));
  await expect(runAndroidAsr(task, {}, createHttpPort(), storage)).rejects.toThrow("按量计费");
  await settings.saveSettings({ asrSiliconFlowPaidConfirmed: true });
  expect((await settings.getSettings()).asrSiliconFlowPaidConfirmed).toBe(true);
  await settings.saveSettings({ activeAsrProviderId: speech.id });
  await settings.saveSettings({ activeAsrProviderId: voice.id });
  await expect(runAndroidAsr(task, {}, createHttpPort(), storage)).rejects.toThrow("按量计费");
  expect(requests).toHaveLength(0);
});

it("OpenAI 新建预设使用 Responses，旧配置缺少协议时仍用 Chat Completions", async () => {
  const { settings, requests } = worker(
    '{"status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"pong"}]}]}',
    '{"choices":[{"message":{"role":"assistant","content":"pong"},"finish_reason":"stop"}]}'
  );
  const presets = (await settings.listPresets("ai")).filter(item => item.id === "openai");
  expect(presets).toMatchObject([{ protocol: "openai-responses", apiKeyUrl: "https://platform.openai.com/api-keys" }]);
  const fresh = { ...presets[0], models: ["gpt-5"], apiKey: "fixture" };
  const legacy = { id: "legacy", presetId: "openai", name: "旧平台", baseUrl: fresh.baseUrl, models: fresh.models, apiKey: "fixture" };
  const [created, existing] = await settings.saveProviders("ai", [fresh, legacy]);
  expect(await settings.testProvider("ai", created)).toEqual({ ok: true });
  expect(await settings.testProvider("ai", existing)).toEqual({ ok: true });
  expect(requests.map(item => item.url)).toEqual([
    "https://api.openai.com/v1/responses",
    "https://api.openai.com/v1/chat/completions"
  ]);
});

it("AI 测试通过协议适配器发送净化后的密钥，拒绝改址复用与上游回显", async () => {
  const { settings, requests } = worker(
    '{"choices":[{"message":{"role":"assistant","content":"pong"},"finish_reason":"stop"}]}',
    '{"data":[{"id":"model"},{"id":"Bearer fixture"}]}'
  );
  await settings.saveProviders("ai", [ai]);
  const [saved] = await settings.listProviders("ai");
  expect(await settings.testProvider("ai", saved)).toEqual({ ok: true });
  expect(requests[0].url).toBe("https://api.deepseek.com/v1/chat/completions");
  expect(new Headers(requests[0].headers).get("Authorization")).toBe("Bearer fixture");
  expect(await settings.listModels(saved)).toEqual(["model"]);
  expect(await settings.testProvider("ai", { ...saved, baseUrl: "https://other.test/v1" })).toMatchObject({ ok: false });
  expect(requests).toHaveLength(2);
});

it("Android 默认开启 AI 梗概与章节并移除金句开关", async () => {
  const { settings } = worker();
  const current = await settings.getSettings();
  expect(current).toMatchObject({ overviewAiSummary: true, overviewAiChapters: true });
  expect(current).not.toHaveProperty("overviewAiQuotes");
});

it("Android 导入旧设置仍按需转写，固定生成梗概与章节且不套用旧提示词", async () => {
  const { settings } = worker();
  await settings.importSettings(JSON.stringify({
    app: "biliscript", schemaVersion: 1, includesSecrets: false,
    settings: {
      asrAutoFallback: true, overviewAiSummary: false, overviewAiChapters: false, overviewAiQuotes: true,
      aiSystemPrompt: "旧指令", subtitleTranslateGlossary: "旧术语", subtitleSegmentationStrategy: "off"
    }
  }));
  const current = await settings.getSettings();
  expect(current).toMatchObject({
    asrAutoFallback: "on-demand", overviewAiSummary: true, overviewAiChapters: true,
    aiSystemPrompt: "", subtitleTranslateGlossary: "", subtitleSegmentationStrategy: "auto"
  });
  expect(current).not.toHaveProperty("overviewAiQuotes");
});

it("Android 默认关闭桌面稍后再看移除按钮，导入含该字段的桌面 .json 备份正常兼容", async () => {
  const { settings } = worker();
  expect((await settings.getSettings()).enableWatchLaterRemoveButton).toBe(false);

  await settings.importSettings(JSON.stringify({
    app: "biliscript",
    schemaVersion: 1,
    includesSecrets: false,
    settings: {
      enableWatchLaterRemoveButton: true,
      summaryIncludeComments: true
    }
  }));

  const current = await settings.getSettings();
  expect(current.summaryIncludeComments).toBe(true);
  expect(current.enableWatchLaterRemoveButton).toBe(false);
});

it("统一配置保存在 local:androidConfig，校验外观、字体缩放、导出与缓存设置", async () => {
  const { settings, scopes } = worker();
  const initial = await settings.getSettings();
  expect(initial).toMatchObject({
    onboarded: false,
    readerTheme: "system",
    readerPalette: "flyme",
    readerFontSizeScale: 100,
    defaultSubtitleExportFormat: "srt",
    videoCacheMaxMb: 150,
    chatHistoryMaxCount: 0
  });

  await settings.saveSettings({
    onboarded: true,
    readerTheme: "dark",
    readerPalette: "editorial",
    readerFontSizeScale: 160,
    defaultSubtitleExportFormat: "vtt",
    videoCacheMaxMb: 300,
    chatHistoryMaxCount: 50
  });

  expect(scopes.get("sync")).toBeUndefined();
  expect(scopes.get("local")?.has(ANDROID_CONFIG_STORAGE_KEY)).toBe(true);

  const saved = await settings.getSettings();
  expect(saved).toMatchObject({
    onboarded: true,
    readerTheme: "dark",
    readerPalette: "editorial",
    readerFontSizeScale: 130,
    defaultSubtitleExportFormat: "vtt",
    videoCacheMaxMb: 300,
    chatHistoryMaxCount: 50
  });

  await settings.importSettings(JSON.stringify({
    app: "biliscript",
    schemaVersion: 1,
    includesSecrets: false,
    settings: {
      readerTheme: "bilibili",
      readerPalette: "unknown",
      readerFontSizeScale: 40,
      downloadFormat: "txt-bilingual",
      bilingualSubtitles: true,
      bilingualDisplayOrder: "translation-first",
      readerBilingualTargetLang: "ja"
    }
  }));

  const normalized = await settings.getSettings();
  expect(normalized.readerTheme).toBe("system");
  expect(normalized.readerPalette).toBe("flyme");
  expect(normalized.readerFontSizeScale).toBe(70);
  expect(normalized.defaultSubtitleExportFormat).toBe("txt");
  expect(normalized.readerBilingualTargetLang).toBe("ja");
  expect(normalized).not.toHaveProperty("bilingualSubtitles");
  expect(normalized).not.toHaveProperty("bilingualDisplayOrder");
  const exported = JSON.parse(await settings.exportSettings()).settings;
  expect(exported.readerBilingualTargetLang).toBe("ja");
  expect(exported).not.toHaveProperty("bilingualSubtitles");
  expect(exported).not.toHaveProperty("bilingualDisplayOrder");
});

it("旧版手机的单轨设置可继续使用，随后导入的完整偏好优先", async () => {
  const { settings, storage } = worker();
  await storage.set("local", ANDROID_CONFIG_STORAGE_KEY, { settings: { defaultSubtitleExportFormat: "vtt" } });
  expect((await settings.getSettings()).defaultSubtitleExportFormat).toBe("vtt");
  expect(JSON.parse(await settings.exportSettings()).settings.downloadFormat).toBe("vtt");
  await settings.importSettings(JSON.stringify({
    app: "biliscript", schemaVersion: 1, settings: { downloadFormat: "txt-bilingual" }
  }));
  expect(JSON.parse(await settings.exportSettings()).settings.downloadFormat).toBe("txt-bilingual");
});

it.each([
  ["srt-bilingual", "srt"],
  ["txt-bilingual", "txt"],
  ["vtt-bilingual", "vtt"],
  ["vtt-secondary", "vtt"]
] as const)("导入 %s 后手机仍按单轨导出，只有主动选格式才覆盖原偏好", async (downloadFormat, local) => {
  const { settings } = worker();
  await settings.saveSettings({ defaultSubtitleExportFormat: "txt" });
  await settings.importSettings(JSON.stringify({ app: "biliscript", schemaVersion: 1, settings: { downloadFormat } }));
  expect((await settings.getSettings()).defaultSubtitleExportFormat).toBe(local);
  expect(JSON.parse(await settings.exportSettings()).settings.downloadFormat).toBe(downloadFormat);
  await settings.saveSettings({ includeTimestampInBody: false });
  expect(JSON.parse(await settings.exportSettings()).settings.downloadFormat).toBe(downloadFormat);
  await settings.saveSettings({ defaultSubtitleExportFormat: local });
  expect(JSON.parse(await settings.exportSettings()).settings.downloadFormat).toBe(local);
});

it("旧技能仅随备份合并和导出，不进入手机设置", async () => {
  const { settings } = worker();
  await settings.importSettings(JSON.stringify({
    app: "biliscript", schemaVersion: 1, includesSecrets: false,
    slashSkills: [
      { id: "s1", command: "/Recap", name: "复盘", description: "总结要点", template: "列出三个核心要点", enabled: true },
      { id: "s2", command: "note", name: "覆盖内置", description: "", template: "应被过滤", enabled: true },
      { id: "s3", command: "recap", name: "重复指令", description: "", template: "应被去重", enabled: true }
    ]
  }));
  await settings.saveSettings({ readerTheme: "dark" });
  expect(await settings.getSettings()).not.toHaveProperty("slashSkills");
  expect(JSON.parse(await settings.exportSettings()).slashSkills).toEqual([
    { id: "s1", command: "recap", name: "复盘", description: "总结要点", template: "列出三个核心要点", enabled: true }
  ]);

  await settings.importSettings(JSON.stringify({
    app: "biliscript",
    schemaVersion: 1,
    includesSecrets: false,
    slashSkills: [
      { id: "desktop-1", command: "recap", name: "桌面复盘", description: "更新描述", template: "桌面模板" },
      { id: "desktop-2", trigger: "glossary", name: "术语表", prompt: "提取视频术语", enabled: false }
    ]
  }));

  expect(JSON.parse(await settings.exportSettings()).slashSkills).toEqual([
    { id: "s1", command: "recap", name: "桌面复盘", description: "更新描述", template: "桌面模板", enabled: true },
    { id: "desktop-2", command: "glossary", name: "术语表", description: "", template: "提取视频术语", enabled: false }
  ]);
});

it("exportSettings 严格剥离全部密钥且无明文凭据，导出结果可无损导入恢复非密配置", async () => {
  const source = worker();
  const search = { id: "web-a", name: "搜索 A", type: "tavily", baseUrl: "https://search-a.test", apiKey: "secret-search-key" };
  const searchB = { id: "web-b", name: "搜索 B", type: "tavily", baseUrl: "https://search-b.test", apiKey: "secret-search-b" };
  const voice = {
    id: "audio-sf", name: "硅基", type: "openai-transcriptions",
    baseUrl: "https://api.siliconflow.cn/v1", apiKey: "secret-asr-key"
  };
  await source.settings.saveProviders("ai", [ai]);
  await source.settings.saveProviders("asr", [voice]);
  await source.settings.saveProviders("search", [searchB, search]);
  await source.settings.saveSettings({
    onboarded: true,
    chatThinkingLevel: "low",
    chatFollowUpMode: "steer",
    autoGenerateQuestions: false,
    chatSendOnEnter: false,
    overviewSummaryMode: "deep",
    asrSiliconFlowPaidConfirmed: true,
    readerTheme: "dark",
    readerPalette: "editorial",
    readerFontSizeScale: 115,
    defaultSubtitleExportFormat: "vtt",
    downloadFormat: "txt-bilingual",
    includeTimestampInBody: false,
    includeDateInFilename: false,
    videoCacheMaxMb: 500,
    chatHistoryMaxCount: 100
  });

  const exported = await source.settings.exportSettings();
  expect(exported).not.toContain("fixture");
  expect(exported).not.toContain("secret-search-key");
  expect(exported).not.toContain("secret-search-b");
  expect(exported).not.toContain("secret-asr-key");

  const parsed = JSON.parse(exported);
  expect(parsed).toMatchObject({
    app: "biliscript",
    schemaVersion: 1,
    includesSecrets: false,
    settings: { downloadFormat: "vtt", chatThinkingLevel: "low", overviewSummaryMode: "deep" },
    providers: {
      ai: [{ apiKey: "" }],
      asr: [{ apiKey: "" }],
      search: [{ apiKey: "" }, { apiKey: "" }],
      searchOrder: ["web-b", "web-a"],
      subtitleTranslateSiliconFlowKey: ""
    }
  });
  expect(parsed.settings).not.toHaveProperty("defaultSubtitleExportFormat");
  expect(parsed.settings).not.toHaveProperty("aiThinkingLevel");
  expect(parsed.settings).not.toHaveProperty("onboarded");
  expect(parsed.settings).not.toHaveProperty("asrSiliconFlowPaidConfirmed");

  const target = worker();
  expect(await target.settings.importSettings(exported)).toEqual({ skippedSearchProviders: 0 });
  expect(await target.settings.getSettings()).toMatchObject({
    chatThinkingLevel: "low",
    chatFollowUpMode: "steer",
    autoGenerateQuestions: false,
    chatSendOnEnter: false,
    overviewSummaryMode: "deep",
    readerTheme: "dark",
    readerPalette: "editorial",
    readerFontSizeScale: 115,
    defaultSubtitleExportFormat: "vtt",
    includeDateInFilename: false,
    includeTimestampInBody: false,
    videoCacheMaxMb: 500,
    chatHistoryMaxCount: 100
  });
  expect((await target.settings.listProviders("search")).map(item => item.id)).toEqual([
    "web-b", "web-a", "search_tavily", "search_firecrawl"
  ]);
  expect((await target.settings.listProviders("ai"))[0]).toMatchObject({ id: "one", hasSavedKey: false });
  await expect(target.settings.importSettings("x".repeat(1024 * 1024 + 1))).rejects.toThrow("1 MB");
});

it("修改或导入 videoCacheMaxMb 自动按 LRU 裁剪缓存，保护活动锁并绝不触碰 user-asset", async () => {
  const { settings, storage } = worker();
  const mb = 1024 * 1024;
  await storage.set("user-asset", "androidDraft:clip-a", "重要草稿");
  const lease = storage.acquireActiveClipLock("clip-active");
  await storage.writeCacheEntry("cache-active", "a", { family: "sub", clipKey: "clip-active", nowMs: 1, bytes: 30 * mb });
  await storage.writeCacheEntry("cache-old", "b", { family: "sub", clipKey: "clip-old", nowMs: 2, bytes: 30 * mb });
  await storage.writeCacheEntry("cache-new", "c", { family: "sub", clipKey: "clip-new", nowMs: 3, bytes: 20 * mb });
  expect(await storage.getCacheTotalBytes()).toBe(80 * mb);

  await settings.saveSettings({ videoCacheMaxMb: 50 });
  expect(await storage.listKeys("cache")).toEqual(["cache-active", "cache-new"]);
  expect(await storage.getCacheTotalBytes()).toBe(50 * mb);
  expect(await storage.get("user-asset", "androidDraft:clip-a")).toBe("重要草稿");
  lease.release();

  await settings.saveSettings({ videoCacheMaxMb: 150 });
  await storage.writeCacheEntry("cache-extra", "d", { family: "sub", clipKey: "clip-extra", nowMs: 4, bytes: 40 * mb });
  expect(await storage.getCacheTotalBytes()).toBe(90 * mb);

  await settings.importSettings(JSON.stringify({
    app: "biliscript",
    schemaVersion: 1,
    includesSecrets: false,
    settings: { videoCacheMaxMb: 50 }
  }));
  expect(await storage.getCacheTotalBytes()).toBeLessThanOrEqual(50 * mb);
  expect(await storage.listKeys("cache")).toEqual(["cache-extra"]);
  expect(await storage.get("user-asset", "androidDraft:clip-a")).toBe("重要草稿");
});

it("chatHistoryMaxCount 为 0 时不限制对话数，大于 0 时保存对话自动裁剪最旧记录", async () => {
  const { settings, storage } = worker();
  const history = createHistory(storage);

  function conversation(index: number): OrdinaryConversation {
    const contextUrl = "https://www.bilibili.com/video/BV1abcdefghj/";
    return {
      id: mustConversationId(`conv-${index}`),
      kind: "chat",
      contextKey: "clip-1",
      isVideoContext: true,
      contextRef: buildAiContextRef({ site: "bilibili", title: "测试视频", url: contextUrl }),
      contextTitle: "测试视频",
      contextUrl,
      title: `对话 ${index}`,
      createdAt: index * 10,
      updatedAt: index * 10,
      messages: [{ role: "user", content: `问题 ${index}` }]
    };
  }

  for (let i = 1; i <= 22; i++) {
    await history.saveConversation("clip-1", conversation(i));
  }
  expect(await history.listConversations("clip-1")).toHaveLength(22);

  await settings.saveSettings({ chatHistoryMaxCount: 20 });
  await history.saveConversation("clip-1", conversation(23));
  const remaining = await history.listConversations("clip-1");
  expect(remaining).toHaveLength(20);
  expect(remaining[0]?.id).toBe("conv-23");
  expect(remaining[remaining.length - 1]?.id).toBe("conv-4");
});
