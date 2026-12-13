import { afterEach, expect, it, vi } from "vitest";
import { SILICONFLOW_BILLING_CUTOFF_MS } from "@biliscript/core/asr/siliconflow-billing-guard";
import { runAndroidAsr } from "../../apps/android/src/core-worker/asr";
import { createHttpPort } from "../../apps/android/src/core-worker/http";
import { createSettings, generationConfig, translationConfig } from "../../apps/android/src/core-worker/settings";
import { createStoragePort } from "../../apps/android/src/core-worker/storage";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function worker(...replies: string[]) {
  const rows = new Map<string, string>();
  const requests: { url: string; headers: Record<string, string> }[] = [];
  vi.stubGlobal("__bsStorage", {
    totalBytes: () => 0,
    read: (scope: string, key: string) => rows.get(scope + key),
    write(scope: string, json: string) {
      const entries: { key: string; json: string }[] = JSON.parse(json);
      entries.forEach(item => rows.set(scope + item.key, item.json));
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
  return { settings, storage, requests, generationConfig };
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

it("桌面备份按标识合并，保留相同地址的密钥并校正删除后的默认选择", async () => {
  const app = worker();
  const { settings } = app;
  await settings.saveProviders("ai", [ai]);
  await settings.importSettings(JSON.stringify({
    app: "biliscript", schemaVersion: 1, includesSecrets: false,
    providers: { ai: [{ ...ai, apiKey: "" }] },
    settings: { defaultModel: "one", defaultAiModel: "b", aiThinkingLevel: "high",
      subtitleTranslateProviderId: "one", subtitleTranslateModel: "a", apiKey: "discard" }
  }));
  await expect(settings.importSettings('{"app":"wrong"}')).rejects.toThrow();
  expect(await settings.getSettings()).not.toHaveProperty("apiKey");
  expect(await app.generationConfig(task)).toMatchObject({
    provider: { model: "b", apiKey: "fixture" }, settings: { aiThinkingLevel: "high" }
  });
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
  expect(await app.generationConfig(task)).toMatchObject({ searchProviders: [{ apiKey: "search-fixture" }] });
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

it("Android 默认 asrAutoFallback 为 on-demand，保存与 .json 导入按 true→always、false→on-demand 迁移", async () => {
  const { settings } = worker();
  expect((await settings.getSettings()).asrAutoFallback).toBe("on-demand");

  await settings.importSettings(JSON.stringify({
    app: "biliscript",
    schemaVersion: 1,
    includesSecrets: false,
    settings: { asrAutoFallback: true }
  }));
  expect((await settings.getSettings()).asrAutoFallback).toBe("always");

  await settings.importSettings(JSON.stringify({
    app: "biliscript",
    schemaVersion: 1,
    includesSecrets: false,
    settings: { asrAutoFallback: false }
  }));
  expect((await settings.getSettings()).asrAutoFallback).toBe("on-demand");

  await settings.saveSettings({ asrAutoFallback: "manual" });
  expect((await settings.getSettings()).asrAutoFallback).toBe("manual");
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
