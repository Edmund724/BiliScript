import { afterEach, describe, expect, it, vi } from "vitest";
import type { BatchItemStage } from "@biliscript/core/ai/batch-summary";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { runLadderChat } from "../../apps/extension/src/ai/ladder.js";
import { findBatchSummaries, runBackgroundItem } from "../../apps/extension/src/entry/offscreen-batch-item.js";
import { createSubtitleBodySlot } from "../../apps/extension/src/entry/offscreen-subtitle-slot.js";
import {
  BACKGROUND_BATCH_ORIGIN, CONVERSATIONS_SYNC_SIGNAL_KEY, type SubtitleCacheMessage, type SubtitleCacheResponse
} from "../../apps/extension/src/shared/messaging-protocol.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import { createSubtitleCacheHandler } from "../../apps/extension/src/subtitle/subtitle-cache-handler.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";

const part = { bvid: "BV1tQCjz9EE8", aid: "999", index: 2, cid: "200", title: "第二讲", pageIndex: 2, duration: 5 };
const lesson = { ...part, bvid: "cheese~852", aid: "802" };

function setup({ manual = false, noSubtitles = false, rejectModel = false, preview = false } = {}) {
  const store = createSubtitleIdbStore({ indexedDB: createFakeIdbEnvironment().factory });
  const route = createSubtitleCacheHandler(store);
  const host = installMinimalChromeHost({
    storage: true,
    replyStyle: "both",
    replies: {
      "subtitle-cache": (msg: SubtitleCacheMessage) => new Promise<SubtitleCacheResponse>(resolve => route(msg, {}, resolve)),
      "get-settings": { ok: true, settings: {
        ...DEFAULT_SETTINGS, asrAutoFallback: manual ? "manual" : "on-demand",
        autoGenerateQuestions: false, summaryIncludeComments: false, summaryIncludeDanmaku: false
      } },
      "check-provider-origin": { ok: true, granted: true, status: "granted" },
      "resolve-ai-provider": { ok: true, provider: {
        id: "p1", presetId: "ollama", name: "测试平台", baseUrl: "https://api.example.com/v1", model: "m1",
        enabled: true, requiresKey: false, hasSavedKey: true
      }, apiKey: "test" },
      "get-ai-fallback-prefs": { ok: false }
    }
  });
  const requests: string[] = [];
  const stages: BatchItemStage[] = [];
  const controller = new AbortController();
  const input: Parameters<typeof runBackgroundItem>[0] = {
    part, providerId: "p1", model: "m1", conversationId: "conv_test", signal: controller.signal,
    config: { prompt: "请总结", existingSummaryPolicy: "skip", skipNoSubtitle: false },
    stage: async stage => { stages.push(stage); },
    approve: async () => true,
    transcribe: async () => { throw new Error("转写平台原始错误"); },
    chat: { subtitleSlot: createSubtitleBodySlot({ maxEntries: 1 }), loadLadder: async () => runLadderChat }
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/pugv/view/web/season?ep_id=852")) return Response.json({ code: 0, data: {
      season_id: 85, title: "进阶课", episodes: [
        { id: 851, cid: 100, aid: 801, title: "第一讲", duration: 30 },
        { id: 852, cid: 200, aid: 802, title: "第二讲", duration: 5, is_preview: preview }
      ]
    } });
    if (url.includes("/x/tag/")) return Response.json({ code: 0, data: [] });
    if (url.includes("/x/web-interface/view")) return Response.json({ code: 0, data: {
      bvid: part.bvid, title: "课程", cid: 100, aid: 999,
      pages: [{ cid: 100, page: 1, duration: 30 }, { cid: 200, page: 2, duration: 5, part: part.title }]
    } });
    if (url.includes("/player/")) {
      const params = new URL(url).searchParams;
      const course = params.get("ep_id") === "852" && params.get("cid") === "200" && params.get("aid") === "802";
      const subtitle_url = "https://aisubtitle.hdslb.com/bfs/" + (course ? "course.json" : "test.json");
      return Response.json({ code: 0, data: { login_mid: 1, subtitle: { subtitles:
        noSubtitles ? [] : [{ id: 1, lan: "zh-CN", subtitle_url }]
      } } });
    }
    if (url.includes("/dm/view")) return Response.json({ code: 0, data: { subtitle: { subtitles: [] } } });
    if (url.startsWith("https://aisubtitle.hdslb.com")) {
      const content = url.endsWith("/course.json") ? "课程专属字幕" : "第二讲正文";
      return Response.json({ body: [{ from: 0, to: 4, content }] });
    }
    if (url.startsWith("https://api.example.com")) {
      requests.push(String(init?.body));
      if (rejectModel) return Response.json({ error: { message: "模型平台原始错误" } }, { status: 400 });
      return new Response('data: {"choices":[{"delta":{"content":"第二讲回答"}}]}\n\ndata: [DONE]\n\n', {
        headers: { "content-type": "text/event-stream" }
      });
    }
    throw new Error("意外网络请求");
  });
  return { store, host, requests, stages, input, controller };
}

function overwrite(input: Parameters<typeof runBackgroundItem>[0], beforeSave: () => Promise<void>) {
  return runBackgroundItem({
    ...input, conversationId: "conv_replacement", config: { ...input.config, existingSummaryPolicy: "overwrite" },
    stage: async stage => { if (stage === "saving") await beforeSave(); }
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("后台批量总结单项", () => {
  it("只发送对应分 P 的字幕，保存真实对话并按分 P 去重", async () => {
    const { input, store, host, requests, stages } = setup();
    const active = { contextKey: "active", context: { subtitleBody: [{ from: 0, to: 10, content: "前台字幕" }] } };
    input.chat.subtitleSlot.settle(active);
    await expect(runBackgroundItem(input)).resolves.toEqual({ outcome: "success", conversationId: input.conversationId });
    expect(stages).toEqual(["summarizing", "saving"]);
    expect(await store.getConversation(input.conversationId)).toMatchObject({
      contextKey: `video:${part.bvid}|200`,
      messages: [{ role: "user", content: "请总结" }, { role: "assistant", content: "第二讲回答" }]
    });
    expect(await host.storage?.get()).toMatchObject({
      [CONVERSATIONS_SYNC_SIGNAL_KEY]: { op: "upsert", originClientId: BACKGROUND_BATCH_ORIGIN, summary: { id: input.conversationId } }
    });
    const summaries = await findBatchSummaries([part, { ...part, pageIndex: 1, cid: "100" }], input.signal);
    expect(summaries).toEqual(new Map([[`${part.bvid}:200`, input.conversationId]]));
    await expect(runBackgroundItem(input)).resolves.toMatchObject({ outcome: "skipped", conversationId: input.conversationId });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain("第二讲正文");
    expect(requests[0]).not.toContain("前台字幕");
    expect(JSON.parse(requests[0] ?? "{}").tools).toMatchObject([{ function: { name: "read_transcript_range" } }]);
    const resumed = { contextKey: "active", context: {} };
    expect(input.chat.subtitleSlot.settle(resumed).ok).toBe(true);
    expect(resumed).toEqual(active);
  });

  it("按课时编号加载课程，同 cid 的普通投稿和课程总结各自保存、覆盖和去重", async () => {
    const { input, store, requests } = setup();
    await runBackgroundItem(input);
    const course = { ...input, part: lesson, conversationId: "conv_course" };
    await expect(runBackgroundItem(course)).resolves.toEqual({ outcome: "success", conversationId: "conv_course" });
    expect(await store.getConversation("conv_course")).toMatchObject({
      contextKey: "video:cheese~852|200", contextUrl: "https://www.bilibili.com/cheese/play/ep852",
      contextTitle: "进阶课 · 第二讲"
    });
    expect(requests[1]).toContain("课程专属字幕");
    await overwrite(course, async () => {});
    expect(await store.getConversation("conv_course")).toBeNull();
    expect(await findBatchSummaries([part, lesson], input.signal)).toEqual(new Map([
      [part.bvid + ":200", input.conversationId], ["cheese~852:200", "conv_replacement"]
    ]));
  });

  it("课时顺序变更后拒绝用同一序号的其他课时", async () => {
    const { input, requests } = setup();
    await expect(runBackgroundItem({ ...input, part: { ...lesson, pageIndex: 1 } }))
      .rejects.toThrow("目录已变更");
    expect(requests).toHaveLength(0);
  });

  it("提交后课时变成试看时跳过，避免转写或总结片段", async () => {
    const { input, stages } = setup({ preview: true, noSubtitles: true });
    await expect(runBackgroundItem({ ...input, part: lesson })).resolves.toEqual({ outcome: "skipped", reason: "视频受限" });
    expect(stages).toEqual([]);
  });

  it("分 P 重排后拒绝使用同序号的新视频", async () => {
    const { input, requests } = setup();
    await expect(runBackgroundItem({ ...input, part: { ...part, cid: "900" } })).rejects.toThrow("目录已变更");
    expect(requests).toHaveLength(0);
  });

  it("无字幕且从不自动时跳过，避免启动转写", async () => {
    const { input, stages } = setup({ noSubtitles: true, manual: true });
    await expect(runBackgroundItem(input)).resolves.toMatchObject({ outcome: "skipped", reason: "手动转写策略，已跳过" });
    expect(stages).toEqual([]);
  });

  it("转写之前记录阶段，转写错误不外传", async () => {
    const { input, stages } = setup({ noSubtitles: true });
    await expect(runBackgroundItem(input)).rejects.toThrow(/^视频没有原生字幕，语音转写未完成。请检查语音识别设置、平台授权和播放权限后重试。$/);
    expect(stages).toEqual(["transcribing"]);
  });

  it("模型平台报错后不保存不完整的回答，也不外传上游文本", async () => {
    const { input, store, stages } = setup({ rejectModel: true });
    await expect(runBackgroundItem(input)).rejects.toThrow(/^模型(?!.*原始错误).*请检查平台配置和用量后重试。$/);
    expect(stages).toEqual(["summarizing"]);
    expect(await store.listConversationMetas()).toEqual([]);
  });

  it("确认覆盖后在写入前取消，保留原总结", async () => {
    const { input, store, controller } = setup();
    await runBackgroundItem(input);
    await expect(overwrite(input, async () => controller.abort())).rejects.toMatchObject({ name: "AbortError" });
    expect(await store.listConversationMetas()).toMatchObject([{ id: input.conversationId }]);
  });

  it("覆盖只替换未修改的总结，生成期间新加追问的对话仍保留", async () => {
    const { input, store } = setup();
    await runBackgroundItem(input);
    await runBackgroundItem({
      ...input, conversationId: "conv_untouched", config: { ...input.config, existingSummaryPolicy: "regenerate" }
    });
    const original = await store.getConversation(input.conversationId);
    expect.assert(original);
    await overwrite(input, async () => {
      await store.upsertConversationAtomic({ conversation: {
        ...original, updatedAt: original.updatedAt + 1, messages: [...(original.messages ?? []), { role: "user", content: "补充说明" }]
      } });
    });
    expect(await store.getConversation("conv_untouched")).toBeNull();
    expect(await store.getConversation("conv_replacement")).toMatchObject({ id: "conv_replacement" });
    expect((await store.getConversation(input.conversationId))?.messages?.at(-1)).toMatchObject({ content: "补充说明" });
  });
});
