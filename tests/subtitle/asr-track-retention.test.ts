// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { installChromeHost, type ChromeHost } from "../helpers/chrome-host.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import { createSubtitleCacheReply } from "../helpers/subtitle-cache-rpc.js";
import { installConnectPortHost } from "../helpers/fake-chrome-port.js";
import {
  ASR_DECODE_ACTION,
  ASR_DECODE_PORT_NAME,
  ASR_MSG_CHUNK_RESULT,
  ASR_MSG_DONE
} from "../../apps/extension/src/asr/protocol.js";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { buildSubtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { buildSubtitleSignature } from "@biliscript/core/subtitle/signature";
import type { AsrProviderListEntry } from "../../apps/extension/src/asr/asr-setup.js";

interface StubMetaConfig {
  aid: string;
  title: string;
  author: string;
  description: string;
  defaultCid: string;
  defaultDuration: number;
  upowerBlocked?: boolean;
}

interface RawBiliTrack {
  id_str: string;
  lan: string;
  lan_doc: string;
  subtitle_url: string;
}

const ASR_BODY = [
  { from: 0, to: 2, content: "转写第一句" },
  { from: 3, to: 290, content: "转写收尾句" }
];
const NATIVE_BODY = [
  { from: 0, to: 2, content: "原生第一句" },
  { from: 3, to: 290, content: "原生收尾句" }
];

const NATIVE_ZH_OLD = {
  id: "sub-zh",
  lan: "zh-CN",
  lanDoc: "中文",
  subtitleUrl: "https://i0.hdslb.com/zh-old.json",
  source: "player-wbi-v2",
  origin: "bilibili" as const
};
const NATIVE_ZH_FRESH = {
  id: "sub-zh",
  lan: "zh-CN",
  lanDoc: "中文",
  subtitleUrl: "https://i0.hdslb.com/zh-fresh.json?auth=new",
  source: "player-wbi-v2",
  origin: "bilibili" as const
};
const NATIVE_EN = {
  id: "sub-en",
  lan: "en-US",
  lanDoc: "English",
  subtitleUrl: "https://i0.hdslb.com/en.json",
  source: "player-wbi-v2",
  origin: "bilibili" as const
};

function toRawTrack(track: { id: string; lan: string; lanDoc: string; subtitleUrl: string }): RawBiliTrack {
  return {
    id_str: track.id,
    lan: track.lan,
    lan_doc: track.lanDoc,
    subtitle_url: track.subtitleUrl
  };
}

let coreState: typeof import("@biliscript/reader/state/page-state");
let fetcher: typeof import("../../apps/extension/src/subtitle/fetcher.js");
let asrTrigger: typeof import("../../apps/extension/src/asr/asr-trigger.js");
let cache: typeof import("../../apps/extension/src/subtitle/cache.js");
let selection: typeof import("@biliscript/core/subtitle/selection");

let storageHost: ChromeHost;
let metaConfig: StubMetaConfig;
let bundleQueue: (RawBiliTrack[] | null)[];
let bodyResponses: Map<string, { ok: true; body: typeof NATIVE_BODY } | { ok: false; error: string }>;
let configuredProviders: AsrProviderListEntry[];
let bundleFetchCount: number;
let asrDecodeCount: number;

function configureMeta(overrides: Partial<StubMetaConfig> = {}) {
  metaConfig = {
    aid: "100",
    title: "测试标题",
    author: "测试作者",
    description: "",
    defaultCid: "101",
    defaultDuration: 300,
    ...overrides
  };
}

function queueBundleTracks(...responses: (RawBiliTrack[] | null)[]) {
  bundleQueue = [...responses];
}

function buildViewApiPayload(meta: StubMetaConfig) {
  return {
    code: 0,
    data: {
      aid: Number(meta.aid),
      title: meta.title,
      owner: { name: meta.author },
      desc: meta.description,
      pubdate: 1767225600,
      cid: Number(meta.defaultCid),
      duration: meta.defaultDuration,
      pages: [{ cid: Number(meta.defaultCid), page: 1, part: "P1", duration: meta.defaultDuration }],
      ...(meta.upowerBlocked ? { is_upower_exclusive: true, is_upower_play: false } : {})
    }
  };
}

function readMessageUrl(message: unknown): string {
  if (typeof message === "object" && message !== null && "url" in message && typeof message.url === "string") {
    return message.url;
  }
  return "";
}

function readMessageAction(message: unknown): string {
  if (typeof message === "object" && message !== null && "action" in message && typeof message.action === "string") {
    return message.action;
  }
  return "";
}

beforeEach(async () => {
  resetModuleState();
  setLocationUrl(NORMAL_PAGE_URL);

  storageHost = installChromeHost();
  metaConfig = {
    aid: "100",
    title: "测试标题",
    author: "测试作者",
    description: "",
    defaultCid: "101",
    defaultDuration: 300
  };
  bundleQueue = [];
  bodyResponses = new Map();
  configuredProviders = [
    { id: "p1", type: "openai-transcriptions", name: "Whisper", model: "whisper-1", hasSavedKey: true }
  ];
  bundleFetchCount = 0;
  asrDecodeCount = 0;

  installMinimalChromeHost({ preserveExisting: true, replyStyle: "both", replies: {
    "get-settings": () => ({ ok: true, settings: Object.fromEntries(storageHost.syncMap.entries()) }),
    "subtitle-cache": await createSubtitleCacheReply(),
    "asr-providers-list": () => ({ ok: true, providers: configuredProviders }),
    "offload-task": () => ({ ok: true, ruleId: 1 }),
    "ensure-offscreen": () => ({ ok: true, ensured: true }),
    "biliscript-subtitle-status": () => ({ ok: true }),
    "fetch-json": (message: unknown) => {
      const url = readMessageUrl(message);
      if (url.includes("/x/web-interface/view")) {
        return { ok: true, data: buildViewApiPayload(metaConfig) };
      }
      if (url.includes("/x/player/wbi/v2") || url.includes("/x/player/v2")) {
        bundleFetchCount += 1;
        const tracks = bundleQueue.length > 1 ? bundleQueue.shift() : bundleQueue[0];
        const subtitle = tracks === null ? {} : { subtitles: tracks ?? [] };
        return { ok: true, data: { code: 0, data: { subtitle, view_points: [] } } };
      }
      if (url.includes("/x/v2/reply/main")) {
        return { ok: true, data: { code: 0, data: { replies: [] } } };
      }
      if (url.includes("/x/player/playurl")) {
        return {
          ok: true,
          data: {
            code: 0,
            data: {
              dash: {
                audio: [
                  { baseUrl: "https://example.com/audio.m4s", backupUrl: [], bandwidth: 64000 }
                ]
              }
            }
          }
        };
      }
      const bodyReply = bodyResponses.get(url);
      if (bodyReply) {
        return bodyReply.ok ? { ok: true, data: { body: bodyReply.body } } : { ok: false, error: bodyReply.error };
      }
      return { ok: false, error: `Unexpected URL: ${url}` };
    }
  } });

  installConnectPortHost((port, info) => {
    if (info.name !== ASR_DECODE_PORT_NAME) {
      return;
    }
    queueMicrotask(() => port.emitMessage({ __offscreenAck: true }));
    port.postMessage.mockImplementation((msg: unknown) => {
      port.posted.push(msg);
      if (readMessageAction(msg) === ASR_DECODE_ACTION) {
        asrDecodeCount += 1;
        queueMicrotask(() => {
          port.emitMessage({
            type: ASR_MSG_CHUNK_RESULT,
            index: 0,
            startSec: 0,
            durationSec: 300,
            result: {
              text: "转写第一句转写收尾句",
              segments: ASR_BODY.map((item) => ({ start: item.from, end: item.to, text: item.content }))
            }
          });
          port.emitMessage({
            type: ASR_MSG_DONE,
            totalChunks: 1,
            skippedSegments: 0,
            failedChunks: 0
          });
        });
      }
    });
  });

  coreState = await import("@biliscript/reader/state/page-state");
  fetcher = await import("../../apps/extension/src/subtitle/fetcher.js");
  asrTrigger = await import("../../apps/extension/src/asr/asr-trigger.js");
  cache = await import("../../apps/extension/src/subtitle/cache.js");
  selection = await import("@biliscript/core/subtitle/selection");

  cache.setSubtitleCacheWriteInterceptorForTests(null);
  coreState.state.setSettings({
    ...DEFAULT_SETTINGS,
    asrAutoFallback: "always",
    activeAsrProviderId: "p1",
    asrLanguage: "zh"
  });
  await chrome.storage.sync.set({
    asrAutoFallback: "always",
    activeAsrProviderId: "p1",
    asrLanguage: "zh"
  });
});

afterEach(() => {
  cache?.setSubtitleCacheWriteInterceptorForTests(null);
  vi.restoreAllMocks();
});

describe("refreshClip：无字幕视频重抓保留 / 重种 ASR 伪轨", () => {
  it.each([
    { reason: "缺少字幕列表", tracks: null },
    { reason: "轨道缺少地址", tracks: [{ ...toRawTrack(NATIVE_ZH_FRESH), subtitle_url: "" }] }
  ])("$reason 时报告抓取失败，不启动自动转写", async ({ tracks }) => {
    queueBundleTracks(tracks);
    await fetcher.refreshClip();
    expect(asrDecodeCount).toBe(0);
    expect(coreState.clipState.subtitleFetchState).toBe("error");
  });

  it("同视频已有 ASR 伪轨 + 缓存时再次 refreshClip 且 bundle.tracks 为空：保留 ASR 伪轨并从缓存恢复，不洗成空", async () => {
    const { state, clipState } = coreState;
    await cache.persistAsrSubtitleToCache({
      bvid: "BV1test000000",
      cid: "101",
      identity: { kind: "asr", providerId: "p1", model: "whisper-1", lang: "zh" },
      body: ASR_BODY
    });
    clipState.setBvid("BV1test000000");
    clipState.setCid("101");
    clipState.setVideoDuration(300);
    clipState.setSubtitles([{ ...selection.createAsrPseudoTrack("自配平台转写（中文）") }]);
    clipState.setSelectedSubtitleId("asr");
    clipState.setSelectedSubtitleUrl("");
    clipState.setSelectedSubtitleLang("自配平台转写（中文）");
    clipState.setSubtitleBody(ASR_BODY);
    clipState.setSubtitleFetchState("ready");

    queueBundleTracks([]);
    const setSubtitlesSpy = vi.spyOn(clipState, "setSubtitles");

    await fetcher.refreshClip();

    expect(setSubtitlesSpy.mock.calls.every(([list]) => list.length > 0)).toBe(true);
    expect(state.clip.subtitles).toHaveLength(1);
    expect(state.clip.subtitles[0]).toMatchObject({ id: "asr", origin: "asr", source: "asr" });
    expect(state.clip.selectedSubtitleId).toBe("asr");
    expect(state.clip.subtitleFetchState).toBe("ready");
    expect(state.clip.noSubtitleReason).toBeNull();
    expect(state.clip.subtitleBody).toEqual(ASR_BODY);
    expect(asrDecodeCount).toBe(0);
  });

  it("同视频仅内存 ASR 正文（缓存未落盘）且策略为 manual 时重抓空轨：保留 ASR 伪轨与正文", async () => {
    const { state, clipState } = coreState;
    await chrome.storage.sync.set({ asrAutoFallback: "manual" });
    state.setSettings({ ...state.settings, asrAutoFallback: "manual" });
    clipState.setBvid("BV1test000000");
    clipState.setCid("101");
    clipState.setVideoDuration(300);
    clipState.setSubtitles([{ ...selection.createAsrPseudoTrack("自配平台转写（中文）") }]);
    clipState.setSelectedSubtitleId("asr");
    clipState.setSelectedSubtitleUrl("");
    clipState.setSelectedSubtitleLang("自配平台转写（中文）");
    clipState.setSubtitleBody(ASR_BODY);
    clipState.setSubtitleFetchState("ready");

    queueBundleTracks([]);

    await fetcher.refreshClip();

    expect(state.clip.subtitles).toHaveLength(1);
    expect(state.clip.subtitles[0]).toMatchObject({ id: "asr", origin: "asr" });
    expect(state.clip.selectedSubtitleId).toBe("asr");
    expect(state.clip.subtitleFetchState).toBe("ready");
    expect(state.clip.noSubtitleReason).toBeNull();
    expect(state.clip.subtitleBody).toEqual(ASR_BODY);
  });

  it("刷新/回访（内存无轨但 IDB 有有效 ASR 缓存，即使策略为 manual）：bundle.tracks 为空时重种 ASR 伪轨并恢复 ready", async () => {
    const { state } = coreState;
    await chrome.storage.sync.set({ asrAutoFallback: "manual" });
    state.setSettings({ ...state.settings, asrAutoFallback: "manual" });
    await cache.persistAsrSubtitleToCache({
      bvid: "BV1test000000",
      cid: "101",
      identity: { kind: "asr", providerId: "p1", model: "whisper-1", lang: "zh" },
      body: ASR_BODY
    });
    queueBundleTracks([]);

    await fetcher.refreshClip();

    expect(state.clip.subtitles).toHaveLength(1);
    expect(state.clip.subtitles[0]).toMatchObject({
      id: "asr",
      origin: "asr",
      lanDoc: "语音转写（中文）"
    });
    expect(state.clip.selectedSubtitleId).toBe("asr");
    expect(state.clip.subtitleFetchState).toBe("ready");
    expect(state.clip.subtitleBody).toEqual(ASR_BODY);
    expect(asrDecodeCount).toBe(0);
  });

  it("切换到不同视频（不同 bvid/cid）：不串带旧视频的内存 ASR 伪轨", async () => {
    const { state, clipState } = coreState;
    await chrome.storage.sync.set({ asrAutoFallback: "manual" });
    state.setSettings({ ...state.settings, asrAutoFallback: "manual" });
    clipState.setBvid("BV1oldvideo00");
    clipState.setCid("999");
    clipState.setSubtitles([{ ...selection.createAsrPseudoTrack("自配平台转写（中文）") }]);
    clipState.setSelectedSubtitleId("asr");
    clipState.setSubtitleBody(ASR_BODY);
    clipState.setSubtitleFetchState("ready");

    setLocationUrl("https://www.bilibili.com/video/BV1newvideo00/");
    configureMeta({ defaultCid: "202" });
    queueBundleTracks([]);

    await fetcher.refreshClip();

    expect(state.clip.bvid).toBe("BV1newvideo00");
    expect(state.clip.cid).toBe("202");
    expect(state.clip.subtitles).toEqual([]);
    expect(state.clip.subtitleFetchState).toBe("empty");
    expect(state.clip.noSubtitleReason).toBe("asr-disabled");
    expect(state.ui.statusText).toContain("当前视频无字幕");
  });

  it("充电专属或未登录（accessBlocker）时：不保留也不重种 ASR 伪轨", async () => {
    const { state, clipState } = coreState;
    await cache.persistAsrSubtitleToCache({
      bvid: "BV1test000000",
      cid: "101",
      identity: { kind: "asr", providerId: "p1", model: "whisper-1", lang: "zh" },
      body: ASR_BODY
    });
    clipState.setBvid("BV1test000000");
    clipState.setCid("101");
    clipState.setSubtitles([{ ...selection.createAsrPseudoTrack("自配平台转写（中文）") }]);
    clipState.setSelectedSubtitleId("asr");

    configureMeta({ upowerBlocked: true });
    queueBundleTracks([]);

    await fetcher.refreshClip();

    expect(state.clip.subtitles).toEqual([]);
    expect(state.clip.subtitleFetchState).toBe("empty");
    expect(state.clip.noSubtitleReason).toBe("upower-exclusive");
  });
});

describe("B 站本地字幕", () => {
  it("存疑句可直接改字并去掉句内重复，保留其他时间段，刷新后仍有效", async () => {
    const { saveLocalTrack } = await import("../../apps/extension/src/ocr/tracks.js");
    const { reviewLocalLine } = await import("../../apps/extension/src/ocr/controls.js");
    const { buildReadingSubtitleItemHtml } = await import("@biliscript/reader/views/batched-render");
    const { clipState } = coreState;
    queueBundleTracks([toRawTrack(NATIVE_ZH_OLD)]);
    bodyResponses.set(NATIVE_ZH_OLD.subtitleUrl, { ok: true, body: NATIVE_BODY });
    await fetcher.refreshClip();
    const repeated = { from: 31, to: 34, content: "天价卡牌天价卡牌", ocrUncertain: true };
    const next = { from: 34, to: 36, content: "天价卡牌" };
    const last = { from: 280, to: 290, content: "下期再见" };
    await saveLocalTrack({
      origin: "ocr", bvid: clipState.bvid, cid: clipState.cid,
      body: [repeated, next, last], select: true, remember: true
    });
    document.body.innerHTML = '<div id="biliscript-reading-view" class="open"></div>';
    const view = document.querySelector<HTMLElement>("#biliscript-reading-view")!;
    view.innerHTML = buildReadingSubtitleItemHtml({ ...repeated, index: 0 }, false);
    reviewLocalLine(view.querySelector<HTMLElement>(".biliscript-ocr-uncertain")!);
    const input = view.querySelector("textarea")!;
    expect(input.value).toBe(repeated.content);
    input.value = "今天我们一起来揭秘天价卡牌";
    view.querySelector<HTMLButtonElement>(".confirm-dialog-confirm")!.click();
    await vi.waitFor(() => expect(clipState.rawSubtitleBody[0]?.content).toBe(input.value));
    const expected = [{ from: 31, to: 34, content: input.value }, next, last];
    expect(clipState.rawSubtitleBody).toEqual(expected);
    fetcher.resetClipState();
    await fetcher.refreshClip();
    expect(clipState.rawSubtitleBody).toEqual(expected);
    view.remove();
  });

  it("拒绝时间倒置和缺少段间空行的 SRT，避免把第二段当成字幕正文", async () => {
    const { parseSrt } = await import("../../apps/extension/src/subtitle/srt.js");
    const cue = "1\n00:00:31,000 --> 00:00:34,000\n今天我们";
    expect(() => parseSrt(cue.replace("34,000", "30,000"))).toThrow("结束时间");
    expect(() => parseSrt(cue + "\n2\n00:00:34,000 --> 00:00:36,000\n一起来揭秘")).toThrow("段间空行");
  });

  it("导入短 SRT、更新后重载及切回画面字幕，保留原时间轴和多行正文", async () => {
    const { saveLocalTrack, loadLocalTrack } = await import("../../apps/extension/src/ocr/tracks.js");
    const { parseSrt } = await import("../../apps/extension/src/subtitle/srt.js");
    const { buildSrt } = await import("@biliscript/reader/notes/render");
    const { clipState } = coreState;
    queueBundleTracks([toRawTrack(NATIVE_ZH_OLD)]);
    bodyResponses.set(NATIVE_ZH_OLD.subtitleUrl, { ok: true, body: NATIVE_BODY });
    await fetcher.refreshClip();
    const clip = { bvid: clipState.bvid, cid: clipState.cid, select: true, remember: true };
    await saveLocalTrack({ ...clip, origin: "ocr", body: NATIVE_BODY });
    const srt = "1\n00:00:32,001 --> 00:00:34,250\n今天我们\n一起来揭秘\n\n2\n00:00:34,250 --> 00:00:36,000\n天价卡牌";
    await saveLocalTrack({ ...clip, origin: "srt", body: parseSrt(srt.replace("卡牌", "卡排")) });
    await saveLocalTrack({ ...clip, origin: "srt", body: parseSrt("\uFEFF" + srt.replaceAll("\n", "\r\n")) });
    fetcher.resetClipState();
    await fetcher.refreshClip();
    expect(clipState.selectedSubtitleLang).toBe("本地 SRT");
    expect(buildSrt(clipState.subtitleBody)).toBe(srt);
    expect(clipState.subtitles.map(track => track.origin)).toEqual(["bilibili", "ocr", "srt"]);
    await loadLocalTrack(clipState.subtitles[1]!, clipState.fetchRunId);
    expect(clipState.rawSubtitleBody).toEqual(NATIVE_BODY);
    expect(asrDecodeCount).toBe(0);
  });

  it("保留手选轨，重扫同长度错字后更新概览签名并清理原译文，清除分P缓存后恢复站点轨", async () => {
    const { saveLocalTrack } = await import("../../apps/extension/src/ocr/tracks.js");
    const { clipState } = coreState;
    const clip = { bvid: "BV1test000000", cid: "101" };
    const native = [toRawTrack(NATIVE_ZH_OLD)];
    queueBundleTracks(native, native, native);
    bodyResponses.set(NATIVE_ZH_OLD.subtitleUrl, { ok: true, body: NATIVE_BODY });
    await cache.persistAsrSubtitleToCache({
      ...clip,
      identity: { kind: "asr", providerId: "p1", model: "whisper-1", lang: "zh" },
      body: ASR_BODY
    });
    await fetcher.refreshClip();
    const body = [{ from: 280, to: 290, content: "生白快乐", ocrUncertain: true }];
    await saveLocalTrack({ origin: "ocr", ...clip, body, select: true, remember: true });
    fetcher.resetClipState();
    await fetcher.refreshClip();
    expect(clipState.subtitles.map((track) => track.origin)).toEqual(["bilibili", "ocr", "asr"]);
    expect(clipState.subtitleBody).toEqual(body);
    const subtitleId = clipState.selectedSubtitleId;
    const before = buildSubtitleSignature({ subtitleId, body });
    await cache.saveTranslatedSubtitleTrack({
      ...clip,
      sourceTrackKey: buildSubtitleSourceKey(subtitleId, "", "zh"),
      targetLang: "en",
      translationSig: "en",
      items: [{ from: 280, to: 290, content: "Old translation" }]
    });
    const original = await cache.getSubtitlePageCacheRecord(clip.bvid, clip.cid);
    expect(Object.keys(original?.translatedTracks ?? {})).toHaveLength(1);
    const corrected = [{ from: 280, to: 290, content: "生日快乐" }];
    await saveLocalTrack({ origin: "ocr", ...clip, body: corrected, select: true, remember: true });
    expect(buildSubtitleSignature({ subtitleId: clipState.selectedSubtitleId, body: clipState.rawSubtitleBody })).not.toBe(before);
    const page = await cache.getSubtitlePageCacheRecord(clip.bvid, clip.cid);
    expect(page?.translatedTracks).toEqual({});
    expect(clipState.subtitleBody).toEqual(corrected);
    await cache.clearVideoCache(clip.bvid, clip.cid);
    fetcher.resetClipState();
    await fetcher.refreshClip();
    expect(clipState.subtitleBody).toEqual(NATIVE_BODY);
    expect(clipState.subtitles.map((track) => track.origin)).toEqual(["bilibili"]);
    expect(asrDecodeCount).toBe(0);
  });
});

describe("任意轨编辑生成本地校对副本", () => {
  it("编辑原生轨生成副本并保留原轨，重载后选中副本，重复编辑只更新同一副本", async () => {
    const { reviewLocalLine } = await import("../../apps/extension/src/ocr/controls.js");
    const { buildReadingSubtitleItemHtml } = await import("@biliscript/reader/views/batched-render");
    const { clipState } = coreState;
    queueBundleTracks([toRawTrack(NATIVE_ZH_OLD)]);
    bodyResponses.set(NATIVE_ZH_OLD.subtitleUrl, { ok: true, body: NATIVE_BODY });
    await fetcher.refreshClip();
    expect(clipState.selectedSubtitleId).toBe("sub-zh");

    document.body.innerHTML = '<div id="biliscript-reading-view" class="open"></div>';
    const view = document.querySelector<HTMLElement>("#biliscript-reading-view")!;
    view.innerHTML = buildReadingSubtitleItemHtml({ ...clipState.subtitleBody[0]!, index: 0 }, false);
    reviewLocalLine(view.querySelector<HTMLElement>("[data-edit-subtitle]")!);
    const input = view.querySelector("textarea")!;
    expect(input.value).toBe(NATIVE_BODY[0]!.content);
    input.value = "原生第一句已改";
    view.querySelector<HTMLButtonElement>(".confirm-dialog-confirm")!.click();
    await vi.waitFor(() => expect(clipState.rawSubtitleBody[0]?.content).toBe("原生第一句已改"));

    expect(clipState.subtitles.map(track => track.origin)).toEqual(["bilibili", "manual"]);
    expect(clipState.selectedSubtitleId.startsWith("manual-")).toBe(true);
    expect(clipState.rawSubtitleBody).toEqual([{ from: 0, to: 2, content: "原生第一句已改" }, NATIVE_BODY[1]]);

    fetcher.resetClipState();
    await fetcher.refreshClip();
    expect(clipState.selectedSubtitleId.startsWith("manual-")).toBe(true);
    expect(clipState.rawSubtitleBody[0]?.content).toBe("原生第一句已改");

    view.innerHTML = buildReadingSubtitleItemHtml({ ...clipState.subtitleBody[0]!, index: 0 }, false);
    reviewLocalLine(view.querySelector<HTMLElement>("[data-edit-subtitle]")!);
    const second = view.querySelector("textarea")!;
    second.value = "原生第一句二次修改";
    view.querySelector<HTMLButtonElement>(".confirm-dialog-confirm")!.click();
    await vi.waitFor(() => expect(clipState.rawSubtitleBody[0]?.content).toBe("原生第一句二次修改"));

    expect(clipState.subtitles.map(track => track.origin)).toEqual(["bilibili", "manual"]);
    const page = await cache.getSubtitlePageCacheRecord(clipState.bvid, clipState.cid);
    expect(Object.values(page?.rawTracks ?? {}).filter(row => row.kind === "manual")).toHaveLength(1);
    view.remove();
  });

  it("编辑 ASR 轨生成副本并保留 ASR 轨", async () => {
    const { reviewLocalLine } = await import("../../apps/extension/src/ocr/controls.js");
    const { buildReadingSubtitleItemHtml } = await import("@biliscript/reader/views/batched-render");
    const { clipState } = coreState;
    queueBundleTracks([toRawTrack(NATIVE_ZH_OLD)]);
    bodyResponses.set(NATIVE_ZH_OLD.subtitleUrl, { ok: true, body: NATIVE_BODY });
    await fetcher.refreshClip();
    const asrTrack = selection.createAsrPseudoTrack("语音转写（中文）");
    clipState.setSubtitles([...clipState.subtitles.filter(track => track.origin === "bilibili"), asrTrack]);
    clipState.setSelectedSubtitleId(asrTrack.id);
    clipState.setSelectedSubtitleUrl("");
    clipState.setSelectedSubtitleLang(asrTrack.lanDoc || asrTrack.lan);
    clipState.setRawSubtitleBody(ASR_BODY);
    clipState.setSubtitleBody(ASR_BODY);

    document.body.innerHTML = '<div id="biliscript-reading-view" class="open"></div>';
    const view = document.querySelector<HTMLElement>("#biliscript-reading-view")!;
    view.innerHTML = buildReadingSubtitleItemHtml({ ...ASR_BODY[0]!, index: 0 }, false);
    reviewLocalLine(view.querySelector<HTMLElement>("[data-edit-subtitle]")!);
    const input = view.querySelector("textarea")!;
    expect(input.value).toBe(ASR_BODY[0]!.content);
    input.value = "转写第一句已改";
    view.querySelector<HTMLButtonElement>(".confirm-dialog-confirm")!.click();
    await vi.waitFor(() => expect(clipState.rawSubtitleBody[0]?.content).toBe("转写第一句已改"));

    expect(clipState.subtitles.map(track => track.origin)).toEqual(["bilibili", "manual", "asr"]);
    expect(clipState.selectedSubtitleId.startsWith("manual-")).toBe(true);
    expect(clipState.rawSubtitleBody).toEqual([{ from: 0, to: 2, content: "转写第一句已改" }, ASR_BODY[1]]);
    view.remove();
  });

  it("不同来源的本地校对副本互不覆盖", async () => {
    const { saveLocalTrack } = await import("../../apps/extension/src/ocr/tracks.js");
    const { clipState } = coreState;
    queueBundleTracks([toRawTrack(NATIVE_ZH_OLD)]);
    bodyResponses.set(NATIVE_ZH_OLD.subtitleUrl, { ok: true, body: NATIVE_BODY });
    await fetcher.refreshClip();
    const clip = { bvid: clipState.bvid, cid: clipState.cid, select: true, remember: true };
    await saveLocalTrack({ ...clip, origin: "manual", sourceKey: "sub-zh", body: [{ from: 0, to: 2, content: "甲" }, NATIVE_BODY[1]!] });
    await saveLocalTrack({ ...clip, origin: "manual", sourceKey: "sub-en", body: [{ from: 0, to: 2, content: "乙" }, NATIVE_BODY[1]!] });

    const page = await cache.getSubtitlePageCacheRecord(clipState.bvid, clipState.cid);
    expect(Object.values(page?.rawTracks ?? {}).filter(row => row.kind === "manual")).toHaveLength(2);
    fetcher.resetClipState();
    await fetcher.refreshClip();
    expect(clipState.subtitles.filter(track => track.origin === "manual")).toHaveLength(2);
  });
});

describe("refreshClip：B 站原生轨与缓存 ASR 伪轨共存", () => {
  it("首次进入有 B 站原生轨且本地有 ASR 缓存：默认选原生轨（不干扰普通有轨行为），轨列保留 ASR 供切换", async () => {
    const { state } = coreState;
    await cache.persistAsrSubtitleToCache({
      bvid: "BV1test000000",
      cid: "101",
      identity: { kind: "asr", providerId: "p1", model: "whisper-1", lang: "zh" },
      body: ASR_BODY
    });
    queueBundleTracks([toRawTrack(NATIVE_ZH_OLD), toRawTrack(NATIVE_EN)]);
    bodyResponses.set(NATIVE_ZH_OLD.subtitleUrl, { ok: true, body: NATIVE_BODY });

    await fetcher.refreshClip();

    expect(state.clip.selectedSubtitleId).toBe("sub-zh");
    expect(state.clip.subtitleBody).toEqual(NATIVE_BODY);
    expect(state.clip.subtitles.map((t) => t.id)).toEqual(["sub-zh", "sub-en", "asr"]);
  });

  it("混源视频原生轨遇 HTTP 403：仍正常走 retryWithFreshBundle 重试且保留 ASR 伪轨", async () => {
    const { state } = coreState;
    await cache.persistAsrSubtitleToCache({
      bvid: "BV1test000000",
      cid: "101",
      identity: { kind: "asr", providerId: "p1", model: "whisper-1", lang: "zh" },
      body: ASR_BODY
    });
    queueBundleTracks([toRawTrack(NATIVE_ZH_OLD)], [toRawTrack(NATIVE_ZH_FRESH)]);
    bodyResponses.set(NATIVE_ZH_OLD.subtitleUrl, { ok: false, error: "HTTP 403" });
    bodyResponses.set(NATIVE_ZH_FRESH.subtitleUrl, { ok: true, body: NATIVE_BODY });

    await fetcher.refreshClip();

    expect(bundleFetchCount).toBe(2);
    expect(state.clip.selectedSubtitleId).toBe("sub-zh");
    expect(state.clip.selectedSubtitleUrl).toBe(NATIVE_ZH_FRESH.subtitleUrl);
    expect(state.clip.subtitles.map((t) => t.id)).toEqual(["sub-zh", "asr"]);
  });
});

describe("loadAsrSubtitle：显式切回 ASR 伪轨（缓存 / 重建 / 失败不破坏原轨）", () => {
  it("从 B 站轨切到 ASR 伪轨：触发 source-track-switch 边界并优先命中 ASR 缓存", async () => {
    const { state, clipState, registerSubtitleSessionBoundaryHooks } = coreState;
    const cacheKey = cache.getSubtitleCacheKey({
      bvid: "BV1test000000",
      cid: "101",
      identity: { kind: "asr", providerId: "p1", model: "whisper-1", lang: "zh" }
    });
    storageHost.seedCacheEntry(cacheKey, ASR_BODY);

    clipState.setBvid("BV1test000000");
    clipState.setCid("101");
    clipState.setVideoDuration(300);
    clipState.setSubtitles([NATIVE_ZH_OLD, { ...selection.createAsrPseudoTrack("自配平台转写（中文）") }]);
    clipState.setSelectedSubtitleId(NATIVE_ZH_OLD.id);
    clipState.setSelectedSubtitleUrl(NATIVE_ZH_OLD.subtitleUrl);
    clipState.setSelectedSubtitleLang(NATIVE_ZH_OLD.lanDoc);
    clipState.setSubtitleBody(NATIVE_BODY);
    clipState.setSubtitleFetchState("ready");

    const boundaryReasons: string[] = [];
    const unregister = registerSubtitleSessionBoundaryHooks({
      onAbortAndClear: (snapshot) => {
        boundaryReasons.push(snapshot.reason);
      }
    });

    await asrTrigger.loadAsrSubtitle({
      runId: clipState.fetchRunId,
      sourceLabel: "自配平台转写（中文）",
      allowTranscribe: true
    });
    unregister();

    expect(boundaryReasons).toEqual(["source-track-switch"]);
    expect(state.clip.selectedSubtitleId).toBe("asr");
    expect(state.clip.selectedSubtitleUrl).toBe("");
    expect(state.clip.subtitleBody).toEqual(ASR_BODY);
    expect(asrDecodeCount).toBe(0);
  });

  it("缓存缺失但配置了 ASR provider（即使策略为 manual）：切回 ASR 伪轨主动触发转写并落盘", async () => {
    const { state, clipState } = coreState;
    await chrome.storage.sync.set({ asrAutoFallback: "manual" });
    state.setSettings({ ...state.settings, asrAutoFallback: "manual" });

    clipState.setBvid("BV1test000000");
    clipState.setCid("101");
    clipState.setVideoDuration(300);
    clipState.setSubtitles([NATIVE_ZH_OLD, { ...selection.createAsrPseudoTrack("自配平台转写（中文）") }]);
    clipState.setSelectedSubtitleId(NATIVE_ZH_OLD.id);
    clipState.setSelectedSubtitleUrl(NATIVE_ZH_OLD.subtitleUrl);
    clipState.setSubtitleBody(NATIVE_BODY);
    clipState.setSubtitleFetchState("ready");

    await asrTrigger.loadAsrSubtitle({
      runId: clipState.fetchRunId,
      sourceLabel: "自配平台转写（中文）",
      allowTranscribe: true
    });

    const cached = await cache.findCachedAsrSubtitleTrack({
      bvid: "BV1test000000",
      cid: "101"
    });
    expect(asrDecodeCount).toBe(1);
    expect(state.clip.selectedSubtitleId).toBe("asr");
    expect(state.clip.subtitleBody).toEqual(ASR_BODY);
    expect(state.clip.subtitles.map((t) => t.id)).toEqual([NATIVE_ZH_OLD.id, "asr"]);
    expect(cached?.body).toEqual(ASR_BODY);
  });

  it("缓存缺失且无可用 ASR provider：抛错且不调 commitNoSubtitle，保留当前已读 B 站轨", async () => {
    const { state, clipState } = coreState;
    configuredProviders = [];
    clipState.setBvid("BV1test000000");
    clipState.setCid("101");
    clipState.setVideoDuration(300);
    clipState.setSubtitles([NATIVE_ZH_OLD, { ...selection.createAsrPseudoTrack("自配平台转写（中文）") }]);
    clipState.setSelectedSubtitleId(NATIVE_ZH_OLD.id);
    clipState.setSelectedSubtitleUrl(NATIVE_ZH_OLD.subtitleUrl);
    clipState.setSubtitleBody(NATIVE_BODY);
    clipState.setSubtitleFetchState("ready");

    await expect(
      asrTrigger.loadAsrSubtitle({
        runId: clipState.fetchRunId,
        sourceLabel: "自配平台转写（中文）",
        allowTranscribe: true
      })
    ).rejects.toThrow("未配置语音转写服务且无本地缓存");

    expect(state.clip.selectedSubtitleId).toBe(NATIVE_ZH_OLD.id);
    expect(state.clip.subtitleBody).toEqual(NATIVE_BODY);
    expect(state.clip.subtitleFetchState).toBe("ready");
    expect(state.clip.noSubtitleReason).toBeNull();
  });
});
