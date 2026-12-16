import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { fnv1a32 } from "@biliscript/core/shared/text-primitives";
import { TRANSLATION_ALGORITHM_VERSION } from "@biliscript/core/subtitle/source-key";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import type { SubtitleBodyItem } from "@biliscript/core/ai/types";
import type { TranslateSubtitleTrackResult } from "../../apps/extension/src/ai/subtitle-translate.js";
import type { SubtitleIdbStore } from "../../apps/extension/src/subtitle/cache.js";
import type {
  TranslateSessionChunkInput,
  TranslatedTrackTranslateInput
} from "../../apps/extension/src/subtitle/translated-track-session.js";

function asTrackResult(
  translations: SubtitleBodyItem[],
  items: SubtitleBodyItem[] = translations
): TranslateSubtitleTrackResult {
  return { mode: "boundary-v3", items, translations };
}

let idbStore: SubtitleIdbStore;
let state: (typeof import("../../packages/reader/src/core/state.js"))["state"];
let clipState: (typeof import("../../packages/reader/src/core/state.js"))["clipState"];
let buildTranslationSignature: (typeof import("../../apps/extension/src/subtitle/cache.js"))["buildTranslationSignature"];
let configureSubtitleCacheStoreForTests: (typeof import("../../apps/extension/src/subtitle/cache.js"))["configureSubtitleCacheStoreForTests"];
let loadTranslatedSubtitleTrack: (typeof import("../../apps/extension/src/subtitle/cache.js"))["loadTranslatedSubtitleTrack"];
let createTranslatedTrackSession: (typeof import("../../apps/extension/src/subtitle/translated-track-session.js"))["createTranslatedTrackSession"];
let isUsableSubtitleItem: (typeof import("../../apps/extension/src/subtitle/translated-track-session.js"))["isUsableSubtitleItem"];
let resolveTranslatedTrackSource: (typeof import("../../apps/extension/src/subtitle/translated-track-session.js"))["resolveTranslatedTrackSource"];

beforeEach(async () => {
  resetModuleState();
  vi.useFakeTimers();
  const stateMod = await import("../../packages/reader/src/core/state.js");
  const cacheMod = await import("../../apps/extension/src/subtitle/cache.js");
  const idbStoreMod = await import("../../apps/extension/src/subtitle/idb-store.js");
  const sessionMod = await import("../../apps/extension/src/subtitle/translated-track-session.js");
  state = stateMod.state;
  clipState = stateMod.clipState;
  buildTranslationSignature = cacheMod.buildTranslationSignature;
  configureSubtitleCacheStoreForTests = cacheMod.configureSubtitleCacheStoreForTests;
  loadTranslatedSubtitleTrack = cacheMod.loadTranslatedSubtitleTrack;
  createTranslatedTrackSession = sessionMod.createTranslatedTrackSession;
  isUsableSubtitleItem = sessionMod.isUsableSubtitleItem;
  resolveTranslatedTrackSource = sessionMod.resolveTranslatedTrackSource;

  idbStore = idbStoreMod.createSubtitleIdbStore({ indexedDB: null });
  configureSubtitleCacheStoreForTests(idbStore);
  state.setSettings({ ...DEFAULT_SETTINGS, subtitleTranslateModel: "Index-Translate-35B-A3B" });
  clipState.setBvid("BV1session01");
  clipState.setCid("100");
  clipState.setFetchRunId(1);
});

afterEach(() => {
  configureSubtitleCacheStoreForTests(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("TranslatedTrackSession deepened interface", () => {
  it("resolveTranslatedTrackSource 统一归一 ASR 伪轨与原生 CC 源轨的槽位、缓存键与协议", () => {
    const asrSession = createTranslatedTrackSession({
      bvid: "BV1session01",
      cid: "100",
      source: resolveTranslatedTrackSource({ isAsrSource: true }, "en")
    });
    expect(asrSession.slotId).toBe("translate-en");
    expect(asrSession.sourceKey).toBe("asr");
    expect(asrSession.canonicalTargetLang).toBe("en-US");
    expect(asrSession.legacyCacheKey).toBe(
      "biliscript_subtitle_cache_BV1session01_100_id_translate-en"
    );
    expect(asrSession.protocolMode).toBe("boundary-v3");

    const ccSession = createTranslatedTrackSession({
      bvid: "BV1session01",
      cid: "100",
      primaryItems: [{ from: 0, to: 3, content: "Hello world." }],
      source: resolveTranslatedTrackSource(
        {
          selectedSubtitleId: "cc-en",
          selectedSubtitleUrl: "https://sub.test/cc-en.json",
          selectedSubtitleLang: "English",
          tracks: [
            {
              id: "cc-en",
              lan: "en-US",
              lanDoc: "English",
              subtitleUrl: "https://sub.test/cc-en.json"
            }
          ]
        },
        "zh"
      )
    });
    expect(ccSession.slotId).toBe("id_cc-en_translate-zh-CN");
    expect(ccSession.sourceKey).toBe("id_cc-en");
    expect(ccSession.canonicalTargetLang).toBe("zh-CN");
    expect(ccSession.legacyCacheKey).toBe(
      "biliscript_subtitle_cache_BV1session01_100_id_cc-en_translate-zh-CN"
    );
    expect(ccSession.protocolMode).toBe("cc-json");
  });

  it("hydrate 缓存全命中时零加载翻译器、写入副轨槽并支持 querySecondaryLine 查询", async () => {
    const primary: SubtitleBodyItem[] = [
      { from: 0, to: 4, content: "Hello world." },
      { from: 5, to: 9, content: "Second line." }
    ];
    const source = resolveTranslatedTrackSource(
      {
        selectedSubtitleId: "cc-en",
        selectedSubtitleUrl: "https://sub.test/cc-en.json",
        tracks: [{ id: "cc-en", lan: "en-US", subtitleUrl: "https://sub.test/cc-en.json" }]
      },
      "zh"
    );
    const expectedSig = buildTranslationSignature({
      model: "Index-Translate-35B-A3B",
      protocolVersion: "cc-json",
      targetLang: "zh-CN",
      sourceText: primary.map((item) => item.content).join("\n")
    });
    await idbStore.upsertTranslatedTrack({
      bvid: "BV1session01",
      cid: "100",
      sourceTrackKey: "id_cc-en",
      targetLang: "zh-CN",
      translationSig: expectedSig,
      mode: "cc-json",
      items: [
        { from: 0, to: 4, content: "你好世界。" },
        { from: 5.5, to: 9, content: "第二句。" }
      ]
    });

    const loadTranslator = vi.fn();
    const session = createTranslatedTrackSession({
      bvid: "BV1session01",
      cid: "100",
      primaryItems: primary,
      source
    });

    const hydrated = await session.hydrate({
      mode: "translate",
      loadTranslator,
      acceptOnHit: true
    });

    expect(hydrated.status).toBe("ready");
    expect(hydrated.pendingChunks).toEqual([]);
    expect(loadTranslator).not.toHaveBeenCalled();
    expect(clipState.secondarySubtitle.state).toBe("ready");
    expect(session.querySecondaryLine(2)).toBe("你好世界。");
    expect(session.querySecondaryLine(5.1, { from: 5, to: 9 })).toBe("第二句。");
  });

  it("hydrate 在签名变化时自动重查缓存并直接就绪，无需重复翻译", async () => {
    const primary: SubtitleBodyItem[] = [{ from: 0, to: 4, content: "Line one." }];
    const expectedSig = buildTranslationSignature({
      model: "gpt-4o-mini",
      protocolVersion: "boundary-v3",
      targetLang: "zh-CN",
      sourceText: "Line one."
    });
    await idbStore.upsertTranslatedTrack({
      bvid: "BV1session01",
      cid: "100",
      sourceTrackKey: "id_cc-en",
      targetLang: "zh-CN",
      translationSig: expectedSig,
      mode: "boundary-v3",
      items: [{ from: 0, to: 4, content: "第一句精翻" }]
    });

    const session = createTranslatedTrackSession({
      bvid: "BV1session01",
      cid: "100",
      primaryItems: primary,
      source: resolveTranslatedTrackSource(
        {
          selectedSubtitleId: "cc-en",
          tracks: [{ id: "cc-en", lan: "en-US", subtitleUrl: "https://sub.test/cc-en.json" }]
        },
        "zh"
      )
    });

    const cacheOnlyRes = await session.hydrate({ mode: "cache-only" });
    expect(cacheOnlyRes.status).toBe("pending");
    expect(clipState.secondarySubtitle.state).toBe("idle");

    const hydrated = await session.hydrate({
      mode: "translate",
      acceptOnHit: true,
      loadTranslator: async () => ({
        model: "gpt-4o-mini",
        resolveProtocolMode: () => "boundary-v3"
      })
    });

    expect(hydrated.status).toBe("ready");
    expect(hydrated.sigChanged).toBe(true);
    expect(session.protocolMode).toBe("boundary-v3");
    expect(session.translationSig).toBe(expectedSig);
    expect(session.querySecondaryLine(1)).toBe("第一句精翻");
    expect(clipState.secondarySubtitle.body).toEqual([{ from: 0, to: 4, content: "第一句精翻" }]);
  });

  it("youtube-auto 无标点碎轨经 resolveTranslatedTrackSource + hydrate + translateChunk 保持 boundary-v3 与元数据透传", async () => {
    const { resolveSubtitleTranslateProtocolMode } = await import(
      "../../apps/extension/src/ai/subtitle-translate.js"
    );
    const primary: SubtitleBodyItem[] = [
      { from: 0, to: 1.5, content: "Hello everyone" },
      { from: 1.5, to: 3.0, content: "how are you today" }
    ];
    const capturedProtocolInputs: Array<{
      selectedSubtitleId?: string;
      origin?: string;
      kind?: string;
      source?: string;
    }> = [];
    const capturedTranslateInputs: TranslatedTrackTranslateInput[] = [];

    const session = createTranslatedTrackSession({
      bvid: "ytAutoId01",
      cid: "yt",
      primaryItems: primary,
      source: resolveTranslatedTrackSource(
        {
          track: {
            id: "custom-yt-track",
            subtitleUrl: "https://www.youtube.com/api/timedtext?v=ytAutoId01",
            lan: "en",
            lanDoc: "English",
            origin: "youtube",
            kind: "asr",
            source: "youtube-auto"
          }
        },
        "zh"
      )
    });

    expect(session.protocolMode).toBe("boundary-v3");
    const sigBefore = session.translationSig;

    const hydrated = await session.hydrate({
      mode: "translate",
      protocolItems: primary,
      loadTranslator: async () => ({
        resolveProtocolMode: (input) => {
          capturedProtocolInputs.push({
            ...(input.selectedSubtitleId !== undefined ? { selectedSubtitleId: input.selectedSubtitleId } : {}),
            ...(input.origin !== undefined ? { origin: input.origin } : {}),
            ...(input.kind !== undefined ? { kind: input.kind } : {}),
            ...(input.source !== undefined ? { source: input.source } : {})
          });
          return resolveSubtitleTranslateProtocolMode(input);
        },
        translateTrack: async (input) => {
          capturedTranslateInputs.push(input);
          return asTrackResult(
            input.items.map((item) => ({ ...item, content: `译:${item.content}` })),
            input.items
          );
        }
      })
    });

    expect(hydrated.status).toBe("pending");
    expect(hydrated.sigChanged).toBe(false);
    expect(session.protocolMode).toBe("boundary-v3");
    expect(session.translationSig).toBe(sigBefore);
    expect(capturedProtocolInputs).toEqual([
      {
        selectedSubtitleId: "custom-yt-track",
        origin: "youtube",
        kind: "asr",
        source: "youtube-auto"
      }
    ]);

    await session.translateChunk({
      chunkIndex: 0,
      chunkFromSec: 0,
      chunkToSec: 60
    });
    expect(capturedTranslateInputs).toHaveLength(1);
    expect(capturedTranslateInputs[0]).toMatchObject({
      selectedSubtitleId: "custom-yt-track",
      origin: "youtube",
      kind: "asr",
      source: "youtube-auto"
    });
    expect(session.querySecondaryLine(1)).toBe("译:Hello everyone");
  });

  it("相邻前一片（chunkIndex - 1）缺失时，previousLines 回溯取更早已完成分块的双语前情", async () => {
    const chunk0: SubtitleBodyItem[] = [
      { from: 2, to: 5, content: "First sentence" },
      { from: 10, to: 14, content: "Second sentence" },
      { from: 20, to: 25, content: "Third sentence" }
    ];
    const chunk2: SubtitleBodyItem[] = [{ from: 125, to: 130, content: "Later sentence" }];

    const capturedInputs: TranslatedTrackTranslateInput[] = [];
    const session = createTranslatedTrackSession(
      {
        bvid: "BV1session01",
        cid: "100",
        primaryItems: [...chunk0, ...chunk2],
        source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
      },
      {
        translateTrack: async (input) => {
          capturedInputs.push(input);
          return asTrackResult(
            input.items.map((item) => ({
              ...item,
              content: `译:${item.content}`
            })),
            input.items
          );
        }
      }
    );

    await session.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 });
    await session.translateChunk({ chunkIndex: 2, chunkFromSec: 120, chunkToSec: 180 });

    expect(capturedInputs).toHaveLength(2);
    expect(capturedInputs[0].previousLines).toBeUndefined();
    expect(capturedInputs[1].previousLines).toEqual([
      { original: "Second sentence", translation: "译:Second sentence" },
      { original: "Third sentence", translation: "译:Third sentence" }
    ]);
  });

  it("流式 onCueReady 即时更新 querySecondaryLine 与防抖缓冲，flush() 立即落入 IndexedDB", async () => {
    const streamingUpdates: Array<{ count: number; cueText: string }> = [];
    let emitCue!: NonNullable<TranslatedTrackTranslateInput["onCueReady"]>;
    let resolveTranslate!: (result: TranslateSubtitleTrackResult) => void;

    const session = createTranslatedTrackSession(
      {
        bvid: "BV1session01",
        cid: "100",
        primaryItems: [{ from: 0, to: 5, content: "Hello" }],
        source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
      },
      {
        translateTrack: async (input) => {
          emitCue = input.onCueReady!;
          return new Promise<TranslateSubtitleTrackResult>((resolve) => {
            resolveTranslate = resolve;
          });
        },
        onStreamingUpdate: ({ items, cue }) => {
          streamingUpdates.push({ count: items.length, cueText: cue.content });
        }
      }
    );

    const pending = session.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 });

    await vi.advanceTimersByTimeAsync(10);
    emitCue({
      startIndex: 0,
      endIndex: 0,
      from: 0,
      to: 5,
      text: "Hello",
      translation: "你好"
    });
    await vi.advanceTimersByTimeAsync(100);

    expect(streamingUpdates).toEqual([{ count: 1, cueText: "你好" }]);
    expect(session.querySecondaryLine(2)).toBe("你好");
    expect(clipState.secondarySubtitle.body).toEqual([{ from: 0, to: 5, content: "你好" }]);

    const pageBeforeFlush = await idbStore.getPageRecord("BV1session01", "100");
    expect(pageBeforeFlush?.translatedTracks ?? {}).toEqual({});

    await session.flush();
    expect(
      await loadTranslatedSubtitleTrack({
        bvid: "BV1session01",
        cid: "100",
        sourceTrackKey: "asr",
        targetLang: "zh-CN",
        translationSig: session.translationSig
      })
    ).toEqual([{ from: 0, to: 5, content: "你好" }]);

    resolveTranslate(asTrackResult([{ from: 0, to: 5, content: "你好" }]));
    await pending;
  });

  it("慢提交期间乱序到达的译文即时可查，只提交最新预览且终态覆盖预览", async () => {
    let emit!: NonNullable<TranslatedTrackTranslateInput["onCueReady"]>;
    let finish!: (result: TranslateSubtitleTrackResult) => void;
    let release!: () => void;
    let entered!: () => void;
    const firstAccept = new Promise<void>((resolve) => { entered = resolve; });
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const accepted: string[][] = [];
    const session = createTranslatedTrackSession(
      {
        bvid: "BV1session01",
        cid: "100",
        primaryItems: [{ from: 0, to: 4, content: "hello" }, { from: 60, to: 64, content: "world" }],
        source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
      },
      {
        loadCustomCache: async () => [{ from: 60, to: 64, content: "后片" }],
        translateTrack: async (input) => {
          emit = input.onCueReady!;
          return new Promise<TranslateSubtitleTrackResult>((resolve) => { finish = resolve; });
        },
        acceptSecondary: async ({ body }) => {
          accepted.push(body.map((item) => item.content));
          entered();
          await blocked;
        }
      }
    );
    await session.hydrate({ mode: "cache-only", acceptOnHit: false });
    const pending = session.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 });
    const preview = (from: number, translation: string) => emit({
      startIndex: from, endIndex: from, from, to: from + 1, text: "word", translation
    });
    preview(3, "三");
    await firstAccept;
    preview(0, "零");
    preview(3, "新三");
    expect(session.querySecondaryLine(3.5)).toBe("新三");
    release();
    await session.flush();
    expect(accepted).toEqual([["三", "后片"], ["零", "新三", "后片"]]);
    finish(asTrackResult([{ from: 0, to: 4, content: "终态" }]));
    await pending;
    expect(accepted.at(-1)).toEqual(["终态", "后片"]);
  });

  it("invalidateChunk 与 setPrimaryChunk 递增修订版，拦截旧版流式与完成写入", async () => {
    let emitCue!: NonNullable<TranslatedTrackTranslateInput["onCueReady"]>;
    let resolveFirst!: (result: TranslateSubtitleTrackResult) => void;

    const session = createTranslatedTrackSession(
      {
        bvid: "BV1session01",
        cid: "100",
        source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
      },
      {
        translateTrack: async (input) => {
          emitCue = input.onCueReady!;
          return new Promise<TranslateSubtitleTrackResult>((resolve) => {
            resolveFirst = resolve;
          });
        }
      }
    );

    session.setPrimaryChunk(0, [{ from: 0, to: 4, content: "Draft ASR" }]);
    const firstRun = session.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 });

    await vi.advanceTimersByTimeAsync(10);
    session.invalidateChunk(0);
    session.setPrimaryChunk(0, [{ from: 0, to: 4, content: "Smoothed ASR" }]);

    emitCue({
      startIndex: 0,
      endIndex: 0,
      from: 0,
      to: 4,
      text: "Draft ASR",
      translation: "旧修订版流式译文"
    });
    expect(session.querySecondaryLine(2)).toBe("");

    resolveFirst(asTrackResult([{ from: 0, to: 4, content: "旧修订版终态" }]));
    const firstResult = await firstRun;
    expect(firstResult).toEqual({ status: "stale-revision", items: [] });
    expect(session.isChunkDone(0)).toBe(false);
    expect(session.getSecondaryItems()).toEqual([]);
    expect(clipState.secondarySubtitle.body).toEqual([]);
    await expect(
      loadTranslatedSubtitleTrack({
        bvid: "BV1session01",
        cid: "100",
        sourceTrackKey: "asr",
        targetLang: "zh-CN",
        translationSig: session.translationSig
      })
    ).resolves.toBeNull();
  });

  it("分块失败时回滚当前分块流式缓冲并保持 querySecondaryLine 与已完成分块一致；isStale 拦截过期写入", async () => {
    let stale = false;
    let callCount = 0;

    const session = createTranslatedTrackSession(
      {
        bvid: "BV1session01",
        cid: "100",
        primaryItems: [
          { from: 0, to: 4, content: "Chunk 0" },
          { from: 60, to: 64, content: "Chunk 1" },
          { from: 120, to: 124, content: "Chunk 2" }
        ],
        source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh"),
        isStale: () => stale
      },
      {
        translateTrack: async (input) => {
          callCount += 1;
          if (callCount === 1) {
            return asTrackResult([{ from: 0, to: 4, content: "第零块" }]);
          }
          if (callCount === 2) {
            input.onCueReady?.({
              startIndex: 0,
              endIndex: 0,
              from: 60,
              to: 64,
              text: "Chunk 1",
              translation: "半成品流式"
            });
            throw new Error("429 rate limit");
          }
          stale = true;
          input.onCueReady?.({
            startIndex: 0,
            endIndex: 0,
            from: 120,
            to: 124,
            text: "Chunk 2",
            translation: "过期不应写入"
          });
          return asTrackResult([{ from: 120, to: 124, content: "过期不应写入" }]);
        }
      }
    );

    const run = (chunk: TranslateSessionChunkInput) => session.translateChunk(chunk);

    await run({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 });
    await expect(
      run({ chunkIndex: 1, chunkFromSec: 60, chunkToSec: 120 })
    ).rejects.toThrow("429 rate limit");

    expect(session.isChunkDone(0)).toBe(true);
    expect(session.isChunkDone(1)).toBe(false);
    expect(session.querySecondaryLine(2)).toBe("第零块");
    expect(session.querySecondaryLine(62, { from: 60, to: 64 })).toBe("");

    const staleRes = await run({ chunkIndex: 2, chunkFromSec: 120, chunkToSec: 180 });
    expect(staleRes.status).toBe("aborted");
    expect(session.getSecondaryItems()).toEqual([{ from: 0, to: 4, content: "第零块" }]);
    expect(clipState.secondarySubtitle.body).toEqual([{ from: 0, to: 4, content: "第零块" }]);
  });

  it("首分块流式输出后失败时，副轨槽、缓存与 querySecondaryLine 均回滚为空", async () => {
    const session = createTranslatedTrackSession(
      {
        bvid: "BV1session01",
        cid: "100",
        primaryItems: [{ from: 0, to: 4, content: "Chunk 0" }],
        source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
      },
      {
        translateTrack: async (input) => {
          input.onCueReady?.({
            startIndex: 0,
            endIndex: 0,
            from: 0,
            to: 4,
            text: "Chunk 0",
            translation: "首块半成品"
          });
          throw new Error("500 upstream error");
        }
      }
    );

    await expect(
      session.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 })
    ).rejects.toThrow("500 upstream error");

    expect(session.querySecondaryLine(2)).toBe("");
    expect(clipState.secondarySubtitle.body).toEqual([]);
    await session.flush();
    await expect(
      loadTranslatedSubtitleTrack({
        bvid: "BV1session01",
        cid: "100",
        sourceTrackKey: "asr",
        targetLang: "zh-CN",
        translationSig: session.translationSig
      })
    ).resolves.toBeNull();
  });

  it("流式 acceptSecondarySubtitle 与回滚持久化：STALE_RUN 静默忽略，非 STALE_RUN 错误记 logWarn", async () => {
    const logging = await import("@biliscript/core/shared/logging");
    logging.registerDebugGate(() => true);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      let emitCue!: NonNullable<TranslatedTrackTranslateInput["onCueReady"]>;
      let resolveTranslate!: (result: TranslateSubtitleTrackResult) => void;

      const staleStreamSession = createTranslatedTrackSession(
        {
          bvid: "BV1session01",
          cid: "100",
          runId: 1,
          primaryItems: [{ from: 0, to: 5, content: "Hello" }],
          source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
        },
        {
          translateTrack: async (input) => {
            emitCue = input.onCueReady!;
            return new Promise<TranslateSubtitleTrackResult>((resolve) => {
              resolveTranslate = resolve;
            });
          }
        }
      );

      const p1 = staleStreamSession.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 });
      await vi.advanceTimersByTimeAsync(10);
      clipState.setFetchRunId(2);
      emitCue({
        startIndex: 0,
        endIndex: 0,
        from: 0,
        to: 5,
        text: "Hello",
        translation: "你好"
      });
      await vi.advanceTimersByTimeAsync(10);
      expect(warnSpy).not.toHaveBeenCalled();

      clipState.setFetchRunId(1);
      const staleRollbackSession = createTranslatedTrackSession(
        {
          bvid: "BV1session01",
          cid: "100",
          runId: 1,
          primaryItems: [{ from: 0, to: 5, content: "Hello" }],
          source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
        },
        {
          translateTrack: async (input) => {
            input.onCueReady?.({
              startIndex: 0,
              endIndex: 0,
              from: 0,
              to: 5,
              text: "Hello",
              translation: "半成品"
            });
            clipState.setFetchRunId(2);
            throw new Error("translate failed after run switched");
          }
        }
      );

      await expect(
        staleRollbackSession.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 })
      ).rejects.toThrow("translate failed after run switched");
      expect(warnSpy).not.toHaveBeenCalled();

      resolveTranslate(asTrackResult([]));
      await p1.catch(() => {});

      vi.resetModules();
      vi.doMock("../../apps/extension/src/subtitle/commit.js", async (importOriginal) => {
        const actual = await importOriginal<typeof import("../../apps/extension/src/subtitle/commit.js")>();
        return {
          ...actual,
          acceptSecondarySubtitle: vi
            .fn()
            .mockRejectedValueOnce(new Error("streaming slot write failed"))
            .mockRejectedValueOnce(new Error("rollback slot write failed"))
        };
      });
      const freshStateMod = await import("../../packages/reader/src/core/state.js");
      const freshCacheMod = await import("../../apps/extension/src/subtitle/cache.js");
      const freshSessionMod = await import("../../apps/extension/src/subtitle/translated-track-session.js");
      const freshLogging = await import("@biliscript/core/shared/logging");
      freshLogging.registerDebugGate(() => true);

      freshCacheMod.configureSubtitleCacheStoreForTests(idbStore);
      freshStateMod.state.setSettings({ ...DEFAULT_SETTINGS, subtitleTranslateModel: "Index-Translate-35B-A3B" });
      freshStateMod.clipState.setBvid("BV1session01");
      freshStateMod.clipState.setCid("100");
      freshStateMod.clipState.setFetchRunId(1);

      const errSession = freshSessionMod.createTranslatedTrackSession(
        {
          bvid: "BV1session01",
          cid: "100",
          runId: 1,
          primaryItems: [{ from: 0, to: 5, content: "Hello" }],
          source: freshSessionMod.resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
        },
        {
          translateTrack: async (input) => {
            input.onCueReady?.({
              startIndex: 0,
              endIndex: 0,
              from: 0,
              to: 5,
              text: "Hello",
              translation: "半成品"
            });
            await vi.advanceTimersByTimeAsync(10);
            throw new Error("500 upstream error");
          }
        }
      );

      await expect(
        errSession.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 })
      ).rejects.toThrow("500 upstream error");

      expect(warnSpy).toHaveBeenCalledTimes(2);
      expect(warnSpy).toHaveBeenNthCalledWith(
        1,
        "[BILISCRIPT] failed to accept streaming secondary subtitle",
        expect.objectContaining({
          bvid: "BV1session01",
          cid: "100",
          chunkIndex: 0,
          error: expect.objectContaining({ message: "streaming slot write failed" })
        })
      );
      expect(warnSpy).toHaveBeenNthCalledWith(
        2,
        "[BILISCRIPT] failed to rollback translated subtitle chunk",
        expect.objectContaining({
          bvid: "BV1session01",
          cid: "100",
          chunkIndex: 0,
          error: expect.objectContaining({ message: "rollback slot write failed" })
        })
      );

      warnSpy.mockClear();
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const upsertSpy = vi
        .spyOn(idbStore, "upsertTranslatedTrack")
        .mockRejectedValueOnce(new Error("idb rollback disk full"));
      try {
        await expect(
          errSession.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 })
        ).rejects.toThrow("500 upstream error");

        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledWith(
          "[BILISCRIPT] failed to rollback translated subtitle cache",
          expect.objectContaining({
            bvid: "BV1session01",
            cid: "100",
            chunkIndex: 0,
            error: expect.objectContaining({ message: "idb rollback disk full" })
          })
        );
      } finally {
        upsertSpy.mockRestore();
        errorSpy.mockRestore();
      }
    } finally {
      vi.doUnmock("../../apps/extension/src/subtitle/commit.js");
      warnSpy.mockRestore();
      logging.registerDebugGate(() => false);
    }
  });

  it("isUsableSubtitleItem 严格校验 SubtitleBodyItem 字段类型并拒绝畸形缓存条目", () => {
    expect(isUsableSubtitleItem({ from: 0, to: 3, content: "你好" })).toBe(true);
    expect(
      isUsableSubtitleItem({
        from: 1,
        to: 4,
        content: "带词项",
        words: [{ word: "hi", start: 1, end: 2 }]
      })
    ).toBe(true);

    expect(isUsableSubtitleItem(null)).toBe(false);
    expect(isUsableSubtitleItem("primitive")).toBe(false);
    expect(isUsableSubtitleItem([{ from: 0, to: 3, content: "array" }])).toBe(false);
    expect(isUsableSubtitleItem({ from: "0", to: "3", content: "字符串时间" })).toBe(false);
    expect(isUsableSubtitleItem({ from: 0, to: 3, content: 123 })).toBe(false);
    expect(isUsableSubtitleItem({ from: 0, to: 3, content: "   " })).toBe(false);
    expect(isUsableSubtitleItem({ from: 3, to: 3, content: "零时长" })).toBe(false);
    expect(isUsableSubtitleItem({ from: Number.NaN, to: 3, content: "NaN" })).toBe(false);
    expect(
      isUsableSubtitleItem({
        from: 0,
        to: 3,
        content: "坏 words",
        words: [null]
      })
    ).toBe(false);
  });

  it("缓存仅覆盖分片内部分语音条目时，hydrate 不得将该分片标为 done，且重译后应覆盖旧半成品", async () => {
    const primary: SubtitleBodyItem[] = [
      { from: 120, to: 124, content: "First line in chunk 2." },
      { from: 150, to: 154, content: "Second line in chunk 2." },
      { from: 165, to: 170, content: "Third line in chunk 2." }
    ];
    const source = resolveTranslatedTrackSource({ isAsrSource: true }, "zh");
    const probe = createTranslatedTrackSession({
      bvid: "BV1session01",
      cid: "100",
      primaryItems: primary,
      source
    });

    await idbStore.upsertTranslatedTrack({
      bvid: "BV1session01",
      cid: "100",
      sourceTrackKey: "asr",
      targetLang: "zh-CN",
      translationSig: probe.translationSig,
      mode: "boundary-v3",
      items: [{ from: 120, to: 124, content: "仅第一句半成品" }]
    });

    const session = createTranslatedTrackSession({
      bvid: "BV1session01",
      cid: "100",
      primaryItems: primary,
      source
    });

    const hydrated = await session.hydrate({ mode: "cache-only" });
    expect(hydrated.status).toBe("pending");
    expect(hydrated.doneChunks).toBe(0);
    expect(hydrated.pendingChunks.map((c) => c.index)).toEqual([2]);
    expect(session.isChunkDone(2)).toBe(false);
  });

  it("后续分块流式输出触发防抖落盘后再失败时，回滚必须清除该分块已落盘的半成品缓存", async () => {
    const primary: SubtitleBodyItem[] = [
      { from: 0, to: 4, content: "Chunk 0 line" },
      { from: 60, to: 64, content: "Chunk 1 line A" },
      { from: 70, to: 74, content: "Chunk 1 line B" }
    ];
    let callCount = 0;
    const session = createTranslatedTrackSession(
      {
        bvid: "BV1session01",
        cid: "100",
        primaryItems: primary,
        source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
      },
      {
        translateTrack: async (input) => {
          callCount += 1;
          if (callCount === 1) {
            return asTrackResult([{ from: 0, to: 4, content: "第零块完成" }]);
          }
          input.onCueReady?.({
            startIndex: 0,
            endIndex: 0,
            from: 60,
            to: 64,
            text: "Chunk 1 line A",
            translation: "第一块防抖半成品"
          });
          await vi.advanceTimersByTimeAsync(2000);
          throw new Error("502 upstream gateway error");
        }
      }
    );

    await session.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 });
    await expect(
      session.translateChunk({ chunkIndex: 1, chunkFromSec: 60, chunkToSec: 120 })
    ).rejects.toThrow("502 upstream gateway error");

    await session.flush();
    const cached = await loadTranslatedSubtitleTrack({
      bvid: "BV1session01",
      cid: "100",
      sourceTrackKey: "asr",
      targetLang: "zh-CN",
      translationSig: session.translationSig
    });
    expect(cached).toEqual([{ from: 0, to: 4, content: "第零块完成" }]);
  });

  it("流式分块被 signal 中止后，不得把半成品残留到 IDB 缓存中", async () => {
    const primary: SubtitleBodyItem[] = [
      { from: 0, to: 4, content: "Chunk 0 line" },
      { from: 60, to: 64, content: "Chunk 1 line A" },
      { from: 70, to: 74, content: "Chunk 1 line B" }
    ];
    const abortController = new AbortController();
    let callCount = 0;
    const session = createTranslatedTrackSession(
      {
        bvid: "BV1session01",
        cid: "100",
        primaryItems: primary,
        source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
      },
      {
        translateTrack: async (input) => {
          callCount += 1;
          if (callCount === 1) {
            return asTrackResult([{ from: 0, to: 4, content: "第零块完成" }]);
          }
          input.onCueReady?.({
            startIndex: 0,
            endIndex: 0,
            from: 60,
            to: 64,
            text: "Chunk 1 line A",
            translation: "中止前流式半成品"
          });
          await vi.advanceTimersByTimeAsync(2000);
          abortController.abort();
          throw new DOMException("Aborted", "AbortError");
        }
      }
    );

    await session.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 });
    await expect(
      session.translateChunk({
        chunkIndex: 1,
        chunkFromSec: 60,
        chunkToSec: 120,
        signal: abortController.signal
      })
    ).rejects.toThrow();

    await session.flush();
    const cached = await loadTranslatedSubtitleTrack({
      bvid: "BV1session01",
      cid: "100",
      sourceTrackKey: "asr",
      targetLang: "zh-CN",
      translationSig: session.translationSig
    });
    expect(cached).toEqual([{ from: 0, to: 4, content: "第零块完成" }]);
  });

  it("含语音分块返回零译文时应抛错且不标 done；仅部分覆盖时不标 done 并返回 incomplete", async () => {
    const primary: SubtitleBodyItem[] = [
      { from: 0, to: 4, content: "Line A" },
      { from: 10, to: 14, content: "Line B" },
      { from: 20, to: 24, content: "Line C" }
    ];
    const emptySession = createTranslatedTrackSession(
      {
        bvid: "BV1session01",
        cid: "100",
        primaryItems: primary,
        source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
      },
      {
        translateTrack: async () => asTrackResult([])
      }
    );

    await expect(
      emptySession.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 })
    ).rejects.toThrow(/未返回有效译文/);
    expect(emptySession.isChunkDone(0)).toBe(false);

    const partialSession = createTranslatedTrackSession(
      {
        bvid: "BV1session01",
        cid: "100",
        primaryItems: primary,
        source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
      },
      {
        translateTrack: async () =>
          asTrackResult([{ from: 0, to: 4, content: "仅第一句译文" }])
      }
    );

    const res = await partialSession.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 });
    expect(res.status).toBe("incomplete");
    expect(partialSession.isChunkDone(0)).toBe(false);
    expect(partialSession.getSecondaryItems()).toEqual([{ from: 0, to: 4, content: "仅第一句译文" }]);
  });

  it("关闭断句策略或源轨具备完备句界时会话自动路由至 cc-json 并透传 segmentationStrategy", async () => {
    const fragmentedAsr: SubtitleBodyItem[] = [
      { from: 0, to: 1.5, content: "Hello everyone" },
      { from: 1.5, to: 3.0, content: "welcome back" }
    ];
    state.setSettings({
      ...DEFAULT_SETTINGS,
      subtitleTranslateModel: "Index-Translate-35B-A3B",
      subtitleSegmentationStrategy: "off"
    });
    const captured: TranslatedTrackTranslateInput[] = [];
    const offSession = createTranslatedTrackSession(
      {
        bvid: "BV1sessionOff",
        cid: "200",
        primaryItems: fragmentedAsr,
        source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
      },
      {
        translateTrack: async (input) => {
          captured.push(input);
          return {
            mode: "cc-json",
            items: input.items,
            translations: input.items.map((item) => ({ ...item, content: `译:${item.content}` }))
          };
        }
      }
    );

    expect(offSession.protocolMode).toBe("cc-json");
    await offSession.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 });
    expect(captured[0]?.segmentationStrategy).toBe("off");

    state.setSettings({
      ...DEFAULT_SETTINGS,
      subtitleTranslateModel: "Index-Translate-35B-A3B",
      subtitleSegmentationStrategy: "auto"
    });
    const calibratedAsr: SubtitleBodyItem[] = [
      { from: 0, to: 3.2, content: "First calibrated sentence." },
      { from: 3.4, to: 6.8, content: "Second calibrated sentence!" }
    ];
    const calibratedSession = createTranslatedTrackSession({
      bvid: "BV1sessionCal",
      cid: "201",
      primaryItems: calibratedAsr,
      source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
    });
    expect(calibratedSession.protocolMode).toBe("cc-json");
  });

  it("流式 onCueReady 收到同区间多 subIndex 拆分子句时不互相覆盖，且旧版 tr-v1 超长合并缓存按新签名自动失效", async () => {
    const primary: SubtitleBodyItem[] = [
      { from: 0, to: 4, content: "unpunctuated first half" },
      { from: 4, to: 8, content: "unpunctuated second half" }
    ];
    const emptyHash = fnv1a32("").toString(36);
    const legacyV1Sig = `tr_${fnv1a32(["tr-v1", "index-translate-35b-a3b", "boundary-v3", "zh-CN", emptyHash, emptyHash].join("|")).toString(36)}`;
    await idbStore.upsertTranslatedTrack({
      bvid: "BV1guard01",
      cid: "301",
      sourceTrackKey: "asr",
      targetLang: "zh-CN",
      translationSig: legacyV1Sig,
      mode: "boundary-v3",
      items: [{ from: 0, to: 8, content: "历史旧版整段糊屏超长合并译文。" }]
    });

    const session = createTranslatedTrackSession(
      {
        bvid: "BV1guard01",
        cid: "301",
        primaryItems: primary,
        source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
      },
      {
        translateTrack: async (input) => {
          input.onCueReady?.({
            startIndex: 0,
            endIndex: 1,
            subIndex: 0,
            from: 0,
            to: 4,
            text: "unpunctuated first half",
            translation: "拆分后的第一句。"
          });
          input.onCueReady?.({
            startIndex: 0,
            endIndex: 1,
            subIndex: 1,
            from: 4,
            to: 8,
            text: "unpunctuated second half",
            translation: "拆分后的第二句。"
          });
          return asTrackResult([
            { from: 0, to: 4, content: "拆分后的第一句。" },
            { from: 4, to: 8, content: "拆分后的第二句。" }
          ]);
        }
      }
    );

    expect(TRANSLATION_ALGORITHM_VERSION).toBe("tr-v2");
    expect(session.translationSig).not.toBe(legacyV1Sig);
    const hydrated = await session.hydrate({ mode: "cache-only" });
    expect(hydrated.status).toBe("pending");
    expect(hydrated.secondaryItems).toEqual([]);

    await session.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 });
    expect(session.querySecondaryLine(1.5)).toBe("拆分后的第一句。");
    expect(session.querySecondaryLine(5.5)).toBe("拆分后的第二句。");
  });

  it("冷启动 ASR 首片到达后按真实主轨校准协议签名，英文 ASR 缺省 asr-auto 不误判中文且重开可命中缓存", async () => {
    const calibratedEnglishChunk: SubtitleBodyItem[] = [
      {
        from: 0,
        to: 4.2,
        content: "Today we explain how modern browsers schedule rendering tasks."
      },
      {
        from: 4.5,
        to: 8.6,
        content: "Every single frame stays responsive under heavy workloads."
      }
    ];
    const capturedInputs: TranslatedTrackTranslateInput[] = [];

    const coldSession = createTranslatedTrackSession(
      {
        bvid: "BV1coldAsr1",
        cid: "401",
        protocolProbeItems: [{ from: 0, to: 1, content: "probe" }],
        source: resolveTranslatedTrackSource({ isAsrSource: true }, "zh")
      },
      {
        translateTrack: async (input) => {
          capturedInputs.push(input);
          return {
            mode: "cc-json",
            items: input.items,
            translations: [
              { from: 0, to: 4.2, content: "今天我们解释现代浏览器如何调度渲染任务。" },
              { from: 4.5, to: 8.6, content: "重负载下每一帧都保持流畅响应。" }
            ]
          };
        }
      }
    );

    expect(coldSession.protocolMode).toBe("boundary-v3");
    coldSession.setSourceTrackLan("asr-en");
    coldSession.setPrimaryChunk(0, calibratedEnglishChunk);
    expect(coldSession.protocolMode).toBe("cc-json");

    await coldSession.translateChunk({ chunkIndex: 0, chunkFromSec: 0, chunkToSec: 60 });
    expect(capturedInputs[0]?.trackLan).toBe("asr-en");

    const reopenedSession = createTranslatedTrackSession({
      bvid: "BV1coldAsr1",
      cid: "401",
      primaryItems: calibratedEnglishChunk,
      source: resolveTranslatedTrackSource({ isAsrSource: true, trackLan: "asr-en" }, "zh")
    });
    expect(reopenedSession.protocolMode).toBe("cc-json");
    expect(reopenedSession.translationSig).toBe(coldSession.translationSig);

    const hydrated = await reopenedSession.hydrate({ mode: "cache-only" });
    expect(hydrated.status).toBe("ready");
    expect(hydrated.secondaryItems).toEqual([
      { from: 0, to: 4.2, content: "今天我们解释现代浏览器如何调度渲染任务。" },
      { from: 4.5, to: 8.6, content: "重负载下每一帧都保持流畅响应。" }
    ]);
  });

  it("tr-v2 路径不回退未迁移的 chrome.storage.local 遗留翻译缓存", async () => {
    const primary: SubtitleBodyItem[] = [{ from: 0, to: 4, content: "Legacy fallback check." }];
    const session = createTranslatedTrackSession({
      bvid: "BV1legacyTr",
      cid: "501",
      primaryItems: primary,
      source: resolveTranslatedTrackSource({ isAsrSource: true, trackLan: "asr-en" }, "zh")
    });
    await chrome.storage.local.set({
      [session.legacyCacheKey]: {
        body: [{ from: 0, to: 4, content: "极早期旧版超长缓存" }],
        updatedAt: Date.now()
      }
    });

    const hydrated = await session.hydrate({ mode: "cache-only" });
    expect(hydrated.status).toBe("pending");
    expect(hydrated.secondaryItems).toEqual([]);
  });

  it("冷启动首片仅含非语音标记时不提前锁定协议，待首个含完整标点的语音分片到达后校准为 cc-json", async () => {
    const session = createTranslatedTrackSession({
      bvid: "BV1music01",
      cid: "601",
      protocolProbeItems: [{ from: 0, to: 1, content: "probe" }],
      source: resolveTranslatedTrackSource({ isAsrSource: true, trackLan: "asr-en" }, "zh")
    });

    expect(session.protocolMode).toBe("boundary-v3");
    session.setPrimaryChunk(0, [{ from: 0, to: 3, content: "[Music]" }]);
    expect(session.protocolMode).toBe("boundary-v3");

    session.setPrimaryChunk(1, [
      { from: 60, to: 64, content: "Welcome back to the channel." },
      { from: 64.5, to: 68.2, content: "Let us dive into the architecture!" }
    ]);
    expect(session.protocolMode).toBe("cc-json");
  });
});
