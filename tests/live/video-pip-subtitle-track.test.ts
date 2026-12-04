// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { DEFAULT_SETTINGS } from "../../extension/core/defaults.js";
import type { SubtitleBodyItem } from "../../extension/core/state.js";

const mockTranslate = vi.hoisted(() => ({
  translateSubtitleTrack: vi.fn(
    async (input: {
      items: SubtitleBodyItem[];
      targetLang: string;
      onCueReady?: (cue: {
        startIndex: number;
        endIndex: number;
        from: number;
        to: number;
        text: string;
        translation: string;
      }) => void;
    }) => ({
      mode: "cc-json" as const,
      items: input.items,
      translations: input.items.map((item) => ({
        from: item.from,
        to: item.to,
        content: `[${input.targetLang}] ${item.content}`
      }))
    })
  )
}));

vi.mock("../../extension/ai/subtitle-translate.js", async () => {
  const actual = await vi.importActual<typeof import("../../extension/ai/subtitle-translate.js")>(
    "../../extension/ai/subtitle-translate.js"
  );
  return {
    ...actual,
    translateSubtitleTrack: mockTranslate.translateSubtitleTrack
  };
});

class MockVTTCue {
  startTime: number;
  endTime: number;
  text: string;

  constructor(startTime: number, endTime: number, text: string) {
    this.startTime = startTime;
    this.endTime = endTime;
    this.text = text;
  }
}

interface MockTextTrack {
  kind: TextTrackKind;
  label: string;
  language: string;
  mode: TextTrackMode;
  cues: TextTrackCueList;
  addCue(cue: TextTrackCue): void;
  removeCue(cue: TextTrackCue): void;
  addCueCalls: number;
  removeCueCalls: number;
  getCueSnapshot(): MockVTTCue[];
}

function createMockTextTrack(
  kind: TextTrackKind,
  label = "",
  language = "",
  initialMode: TextTrackMode = "hidden"
): MockTextTrack {
  const items: MockVTTCue[] = [];
  const cueListProxy = new Proxy(items, {
    get(target, prop) {
      if (prop === "length") return target.length;
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        return target[Number(prop)];
      }
      if (prop === Symbol.iterator) {
        return target[Symbol.iterator].bind(target);
      }
      return Reflect.get(target, prop);
    }
  }) as unknown as TextTrackCueList;

  const track: MockTextTrack = {
    kind,
    label,
    language,
    mode: initialMode,
    addCueCalls: 0,
    removeCueCalls: 0,
    get cues() {
      return (track.mode === "disabled" ? null : cueListProxy) as TextTrackCueList;
    },
    addCue(cue: TextTrackCue) {
      track.addCueCalls += 1;
      items.push(cue as unknown as MockVTTCue);
    },
    removeCue(cue: TextTrackCue) {
      track.removeCueCalls += 1;
      const idx = items.indexOf(cue as unknown as MockVTTCue);
      if (idx !== -1) {
        items.splice(idx, 1);
      }
    },
    getCueSnapshot() {
      return items.slice();
    }
  };
  return track;
}

function createPipMockVideo(initialHostTracks: MockTextTrack[] = []) {
  const video = document.createElement("video");
  const tracks: MockTextTrack[] = [...initialHostTracks];
  const trackListProxy = new Proxy(tracks, {
    get(target, prop) {
      if (prop === "length") return target.length;
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        return target[Number(prop)];
      }
      if (prop === Symbol.iterator) {
        return target[Symbol.iterator].bind(target);
      }
      return Reflect.get(target, prop);
    }
  });
  const addTextTrackSpy = vi.fn((kind: TextTrackKind, label = "", language = "") => {
    const created = createMockTextTrack(kind, label, language, "hidden");
    tracks.push(created);
    return created as unknown as TextTrack;
  });

  Object.defineProperty(video, "textTracks", {
    value: trackListProxy,
    configurable: true
  });
  Object.defineProperty(video, "addTextTrack", {
    value: addTextTrackSpy,
    configurable: true
  });
  Object.defineProperty(video, "currentTime", {
    value: 0,
    writable: true,
    configurable: true
  });
  document.body.appendChild(video);

  return { video, tracks, addTextTrackSpy };
}

function setDocumentPipState(enabled: boolean, pipElement: Element | null = null): void {
  Object.defineProperty(document, "pictureInPictureEnabled", {
    value: enabled,
    configurable: true
  });
  Object.defineProperty(document, "pictureInPictureElement", {
    value: pipElement,
    configurable: true
  });
}

describe("Chromium 原生视频画中画（Video PiP）双语字幕动态轨道跟随", () => {
  const originalVttCue = (globalThis as Record<string, unknown>).VTTCue;

  beforeEach(() => {
    resetModuleState();
    document.body.innerHTML = "";
    setDocumentPipState(true, null);
    (globalThis as Record<string, unknown>).VTTCue = MockVTTCue;
    mockTranslate.translateSubtitleTrack.mockReset();
    mockTranslate.translateSubtitleTrack.mockImplementation(async (input) => ({
      mode: "cc-json" as const,
      items: input.items,
      translations: input.items.map((item) => ({
        from: item.from,
        to: item.to,
        content: `[${input.targetLang}] ${item.content}`
      }))
    }));
  });

  afterEach(async () => {
    const { disposePlayerInterpret } = await import("../../extension/live/player-interpret.js");
    disposePlayerInterpret();
    document.body.innerHTML = "";
    setDocumentPipState(true, null);
    if (originalVttCue === undefined) {
      delete (globalThis as Record<string, unknown>).VTTCue;
    } else {
      (globalThis as Record<string, unknown>).VTTCue = originalVttCue;
    }
    vi.restoreAllMocks();
  });

  it("主叠层关闭时进画中画零挂载；画中画期间开关主叠层即时启停，退出时清空并禁用", async () => {
    const { createVideoPipSubtitleTrackController } = await import(
      "../../extension/live/video-pip-subtitle-track.js"
    );

    const hostTrack = createMockTextTrack("captions", "YouTube CC", "en", "showing");
    const disabledHostTrack = createMockTextTrack("subtitles", "JP", "ja", "disabled");
    const { video, tracks, addTextTrackSpy } = createPipMockVideo([hostTrack, disabledHostTrack]);

    let overlayActive = false;
    const primaryItems: SubtitleBodyItem[] = [
      { from: 0, to: 3, content: "Hello world" },
      { from: 3.5, to: 6, content: "Second line" }
    ];
    const secondaryItems: SubtitleBodyItem[] = [
      { from: 0, to: 3, content: "你好世界" },
      { from: 3.5, to: 6, content: "第二句" }
    ];

    const controller = createVideoPipSubtitleTrackController({
      getVideoElement: () => video,
      getCueSource: () => ({
        overlayActive,
        sessionKind: "cc-translate",
        primaryItems,
        secondaryItems,
        targetLang: "zh",
        displayMode: "bilingual",
        displayOrder: "original-first"
      })
    });

    setDocumentPipState(true, video);
    video.dispatchEvent(new Event("enterpictureinpicture"));

    expect(addTextTrackSpy).not.toHaveBeenCalled();
    expect(tracks.length).toBe(2);
    expect(hostTrack.mode).toBe("showing");
    expect(disabledHostTrack.mode).toBe("disabled");

    overlayActive = true;
    controller.sync();

    expect(addTextTrackSpy).toHaveBeenCalledTimes(1);
    expect(tracks.length).toBe(3);
    const managed = tracks[2]!;
    expect(managed.mode).toBe("showing");
    expect(hostTrack.mode).toBe("hidden");
    expect(disabledHostTrack.mode).toBe("disabled");
    expect(managed.getCueSnapshot().map((c) => [c.startTime, c.endTime, c.text])).toEqual([
      [0, 3, "Hello world\n你好世界"],
      [3.5, 6, "Second line\n第二句"]
    ]);

    overlayActive = false;
    controller.sync();

    expect(managed.mode).toBe("disabled");
    expect(managed.getCueSnapshot()).toHaveLength(0);
    expect(hostTrack.mode).toBe("showing");
    expect(disabledHostTrack.mode).toBe("disabled");

    overlayActive = true;
    controller.sync();
    expect(addTextTrackSpy).toHaveBeenCalledTimes(1);
    expect(tracks.length).toBe(3);
    expect(managed.mode).toBe("showing");
    expect(hostTrack.mode).toBe("hidden");

    setDocumentPipState(true, null);
    video.dispatchEvent(new Event("leavepictureinpicture"));

    expect(managed.mode).toBe("disabled");
    expect(managed.getCueSnapshot()).toHaveLength(0);
    expect(hostTrack.mode).toBe("showing");

    setDocumentPipState(true, video);
    video.dispatchEvent(new Event("enterpictureinpicture"));
    expect(addTextTrackSpy).toHaveBeenCalledTimes(1);
    expect(tracks.length).toBe(3);
    expect(managed.mode).toBe("showing");
    expect(managed.getCueSnapshot()).toHaveLength(2);

    controller.dispose();
    expect(managed.mode).toBe("disabled");
    expect(managed.getCueSnapshot()).toHaveLength(0);
    expect(hostTrack.mode).toBe("showing");
  });

  it("遵循双语 bilingualDisplayOrder 上下行序、单语译文模式与原生单语模式输出", async () => {
    const { createVideoPipSubtitleTrackController } = await import(
      "../../extension/live/video-pip-subtitle-track.js"
    );

    const { video, tracks } = createPipMockVideo();
    let displayOrder: "original-first" | "translation-first" = "original-first";
    let displayMode: "bilingual" | "translation" = "bilingual";
    let sessionKind: "cc-translate" | "native-single" = "cc-translate";

    const primaryItems: SubtitleBodyItem[] = [
      { from: 1, to: 4, content: "Good morning" },
      { from: 5, to: 8, content: "Untranslated yet" }
    ];
    const secondaryItems: SubtitleBodyItem[] = [
      { from: 1, to: 4, content: "早上好" }
    ];

    const controller = createVideoPipSubtitleTrackController({
      getVideoElement: () => video,
      getCueSource: () => ({
        overlayActive: true,
        sessionKind,
        primaryItems,
        secondaryItems,
        targetLang: "zh",
        displayMode,
        displayOrder
      })
    });

    setDocumentPipState(true, video);
    video.dispatchEvent(new Event("enterpictureinpicture"));

    const managed = tracks[0]!;
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
      "Good morning\n早上好",
      "Untranslated yet"
    ]);

    displayOrder = "translation-first";
    controller.sync();
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
      "早上好\nGood morning",
      "Untranslated yet"
    ]);

    displayMode = "translation";
    controller.sync();
    expect(managed.getCueSnapshot().map((c) => [c.startTime, c.endTime, c.text])).toEqual([
      [1, 4, "早上好"]
    ]);

    sessionKind = "native-single";
    controller.sync();
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
      "Good morning",
      "Untranslated yet"
    ]);

    controller.dispose();
  });

  it("控制器初始化时视频已处于 pictureInPictureElement 立即接管并挂载轨道", async () => {
    const { createVideoPipSubtitleTrackController } = await import(
      "../../extension/live/video-pip-subtitle-track.js"
    );

    const hostTrack = createMockTextTrack("captions", "Host", "en", "showing");
    const { video, tracks } = createPipMockVideo([hostTrack]);
    setDocumentPipState(true, video);

    const controller = createVideoPipSubtitleTrackController({
      getVideoElement: () => video,
      getCueSource: () => ({
        overlayActive: true,
        sessionKind: "native-pair",
        primaryItems: [{ from: 0, to: 2, content: "Already in PiP" }],
        secondaryItems: [{ from: 0, to: 2, content: "已在画中画中" }],
        targetLang: "zh",
        displayMode: "bilingual",
        displayOrder: "original-first"
      })
    });

    expect(controller.isInPictureInPicture()).toBe(true);
    expect(tracks.length).toBe(2);
    expect(hostTrack.mode).toBe("hidden");
    expect(tracks[1]!.mode).toBe("showing");
    expect(tracks[1]!.getCueSnapshot().map((c) => c.text)).toEqual(["Already in PiP\n已在画中画中"]);

    controller.dispose();
  });

  it("Firefox 目标与不支持 PiP/VTTCue 的环境静默跳过且不触碰 video.textTracks", async () => {
    const { createVideoPipSubtitleTrackController, isVideoPipSubtitleSupported } = await import(
      "../../extension/live/video-pip-subtitle-track.js"
    );

    const hostTrack = createMockTextTrack("captions", "Host", "en", "showing");
    const { video, tracks, addTextTrackSpy } = createPipMockVideo([hostTrack]);
    setDocumentPipState(true, video);

    expect(isVideoPipSubtitleSupported({ targetPlatform: "firefox" })).toBe(false);

    const firefoxController = createVideoPipSubtitleTrackController({
      targetPlatform: "firefox",
      getVideoElement: () => video,
      getCueSource: () => ({
        overlayActive: true,
        sessionKind: "cc-translate",
        primaryItems: [{ from: 0, to: 2, content: "Firefox skip" }],
        secondaryItems: [{ from: 0, to: 2, content: "火狐跳过" }],
        targetLang: "zh",
        displayMode: "bilingual",
        displayOrder: "original-first"
      })
    });

    video.dispatchEvent(new Event("enterpictureinpicture"));
    firefoxController.sync();

    expect(firefoxController.isInPictureInPicture()).toBe(false);
    expect(addTextTrackSpy).not.toHaveBeenCalled();
    expect(tracks).toHaveLength(1);
    expect(hostTrack.mode).toBe("showing");

    setDocumentPipState(false, null);
    expect(isVideoPipSubtitleSupported({ targetPlatform: "chromium" })).toBe(false);

    setDocumentPipState(true, null);
    expect(isVideoPipSubtitleSupported({ targetPlatform: "chromium", vttCueCtor: null })).toBe(false);

    firefoxController.dispose();
  });

  it("结合真实播放器字幕会话开启原生双语并进出画中画时同步挂载与清空", async () => {
    const { state, clipState } = await import("../../extension/core/state.js");
    const { acceptSubtitle, acceptSecondarySubtitle } = await import("../../extension/subtitle/commit.js");
    const { applyInterpretMenuChoice } = await import("../../extension/live/player-interpret.js");

    const hostTrack = createMockTextTrack("captions", "Native CC", "en", "showing");
    const { video, tracks } = createPipMockVideo([hostTrack]);
    const wrap = document.createElement("div");
    wrap.className = "bpx-player-container";
    const videoWrap = document.createElement("div");
    videoWrap.className = "bpx-player-video-wrap";
    videoWrap.appendChild(video);
    wrap.appendChild(videoWrap);
    document.body.appendChild(wrap);
    Object.defineProperty(video, "getBoundingClientRect", {
      value: () => ({ width: 800, height: 450, top: 0, left: 0, right: 800, bottom: 450 })
    });

    state.setSettings({
      ...DEFAULT_SETTINGS,
      liveInterpretDisplayMode: "bilingual",
      bilingualDisplayOrder: "original-first",
      secondarySubtitleLang: "zh-CN"
    });
    clipState.setSite("bilibili");
    clipState.setBvid("BV1pip89test");
    clipState.setCid("8901");
    clipState.setSubtitles([
      { id: "en", lan: "en-US", lanDoc: "English", subtitleUrl: "https://sub.test/en.json", source: "player" },
      { id: "zh", lan: "zh-CN", lanDoc: "中文", subtitleUrl: "https://sub.test/zh.json", source: "player" }
    ]);
    await acceptSubtitle({
      body: [{ from: 0, to: 4, content: "Welcome to BiliScript" }],
      selectedSubtitleId: "en",
      selectedSubtitleUrl: "https://sub.test/en.json",
      selectedSubtitleLang: "English",
      skipHotComments: true
    });
    await acceptSecondarySubtitle({
      body: [{ from: 0, to: 4, content: "欢迎使用 BiliScript" }],
      subtitleId: "zh",
      subtitleUrl: "https://sub.test/zh.json"
    });

    await applyInterpretMenuChoice({ kind: "native-bilingual", primaryTrackId: "en", secondaryTrackId: "zh" });

    setDocumentPipState(true, video);
    video.dispatchEvent(new Event("enterpictureinpicture"));

    expect(tracks.length).toBe(2);
    expect(hostTrack.mode).toBe("hidden");
    expect(tracks[1]!.mode).toBe("showing");
    expect(tracks[1]!.getCueSnapshot().map((c) => c.text)).toEqual([
      "Welcome to BiliScript\n欢迎使用 BiliScript"
    ]);

    setDocumentPipState(true, null);
    video.dispatchEvent(new Event("leavepictureinpicture"));
    expect(tracks[1]!.mode).toBe("disabled");
    expect(tracks[1]!.getCueSnapshot()).toHaveLength(0);
    expect(hostTrack.mode).toBe("showing");
  });

  describe("流式增量热更新、跨面板切换与换片/节点重建自愈", () => {
    function mountBiliPlayerWithVideo(
      initialHostTracks: MockTextTrack[] = [],
      getModel: () => string = () => "m1"
    ) {
      vi.spyOn(chrome.runtime, "sendMessage").mockImplementation(
        (rawMessage: unknown, callback?: (response: unknown) => void) => {
          const message = rawMessage as { type?: string } | null;
          if (message?.type === "resolve-subtitle-translate-provider") {
            const activeModel = getModel();
            callback?.({
              ok: true,
              provider: {
                id: "mock-ai",
                name: "Mock AI",
                baseUrl: "https://api.mock",
                models: [activeModel],
                enabled: true
              },
              apiKey: "sk-mock",
              model: activeModel,
              isFallback: false
            });
            return undefined;
          }
          callback?.({ ok: true });
          return undefined;
        }
      );
      const { video, tracks, addTextTrackSpy } = createPipMockVideo(initialHostTracks);
      const wrap = document.createElement("div");
      wrap.className = "bpx-player-container";
      const videoWrap = document.createElement("div");
      videoWrap.className = "bpx-player-video-wrap";
      videoWrap.appendChild(video);
      wrap.appendChild(videoWrap);
      document.body.appendChild(wrap);
      Object.defineProperty(video, "getBoundingClientRect", {
        value: () => ({ width: 800, height: 450, top: 0, left: 0, right: 800, bottom: 450 })
      });
      return { wrap, videoWrap, video, tracks, addTextTrackSpy };
    }

    it("流式翻译分批到达时未译句先原文占位，新批次原地热更新既有 VTTCue.text 且零整轨重建闪烁", async () => {
      const { state, clipState } = await import("../../extension/core/state.js");
      const { acceptSubtitle } = await import("../../extension/subtitle/commit.js");
      const { applyInterpretMenuChoice } = await import("../../extension/live/player-interpret.js");

      const { video, tracks } = mountBiliPlayerWithVideo();
      state.setSettings({
        ...DEFAULT_SETTINGS,
        liveInterpretDisplayMode: "bilingual",
        liveInterpretTargetLang: "zh",
        bilingualDisplayOrder: "original-first"
      });
      clipState.setSite("bilibili");
      clipState.setBvid("BV1pipStream95");
      clipState.setCid("9501");
      clipState.setSubtitles([
        { id: "en", lan: "en-US", lanDoc: "English", subtitleUrl: "https://sub.test/en.json", source: "player" }
      ]);
      const primaryBody: SubtitleBodyItem[] = [
        { from: 0, to: 4, content: "First sentence" },
        { from: 5, to: 9, content: "Second sentence" },
        { from: 10, to: 14, content: "Third sentence" }
      ];
      await acceptSubtitle({
        body: primaryBody,
        selectedSubtitleId: "en",
        selectedSubtitleUrl: "https://sub.test/en.json",
        selectedSubtitleLang: "English",
        skipHotComments: true
      });

      let emitCue:
        | ((cue: {
            startIndex: number;
            endIndex: number;
            from: number;
            to: number;
            text: string;
            translation: string;
          }) => void)
        | undefined;
      let finishChunk!: () => void;
      const chunkDonePromise = new Promise<void>((resolve) => {
        finishChunk = resolve;
      });

      mockTranslate.translateSubtitleTrack.mockImplementationOnce(async (input) => {
        emitCue = input.onCueReady;
        input.onCueReady?.({
          startIndex: 0,
          endIndex: 0,
          from: 0,
          to: 4,
          text: "First sentence",
          translation: "第一句"
        });
        await chunkDonePromise;
        return {
          mode: "cc-json" as const,
          items: input.items,
          translations: [
            { from: 0, to: 4, content: "第一句" },
            { from: 5, to: 9, content: "第二句" },
            { from: 10, to: 14, content: "第三句" }
          ]
        };
      });

      await applyInterpretMenuChoice({ kind: "bilingual", targetLang: "zh" });
      await vi.waitFor(() => expect(emitCue).toBeDefined());

      setDocumentPipState(true, video);
      video.dispatchEvent(new Event("enterpictureinpicture"));

      expect(tracks).toHaveLength(1);
      const managed = tracks[0]!;
      expect(managed.mode).toBe("showing");
      const initialCues = managed.getCueSnapshot();
      expect(initialCues.map((c) => c.text)).toEqual([
        "First sentence\n第一句",
        "Second sentence",
        "Third sentence"
      ]);

      const addCallsBeforeStream = managed.addCueCalls;
      const removeCallsBeforeStream = managed.removeCueCalls;

      emitCue?.({
        startIndex: 1,
        endIndex: 1,
        from: 5,
        to: 9,
        text: "Second sentence",
        translation: "第二句"
      });

      expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
        "First sentence\n第一句",
        "Second sentence\n第二句",
        "Third sentence"
      ]);
      expect(managed.getCueSnapshot()[0]).toBe(initialCues[0]);
      expect(managed.getCueSnapshot()[1]).toBe(initialCues[1]);
      expect(managed.getCueSnapshot()[2]).toBe(initialCues[2]);
      expect(managed.addCueCalls).toBe(addCallsBeforeStream);
      expect(managed.removeCueCalls).toBe(removeCallsBeforeStream);

      finishChunk();
      await vi.waitFor(() =>
        expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
          "First sentence\n第一句",
          "Second sentence\n第二句",
          "Third sentence\n第三句"
        ])
      );
      expect(managed.getCueSnapshot()[0]).toBe(initialCues[0]);
      expect(managed.getCueSnapshot()[1]).toBe(initialCues[1]);
      expect(managed.getCueSnapshot()[2]).toBe(initialCues[2]);
      expect(managed.removeCueCalls).toBe(removeCallsBeforeStream);
    });

    it("画中画期间在文摘面板切换目标语言、修改双语语序与关闭播放器叠层实时同步生效", async () => {
      const { state, clipState, triggerSubtitleSessionBoundary } = await import(
        "../../extension/core/state.js"
      );
      const { acceptSubtitle, acceptSecondarySubtitle } = await import("../../extension/subtitle/commit.js");
      const { notifyReaderPresenter } = await import("../../extension/reader/reader-bus.js");
      const { applyInterpretMenuChoice } = await import("../../extension/live/player-interpret.js");

      const hostTrack = createMockTextTrack("captions", "Host CC", "en", "showing");
      const { video, tracks } = mountBiliPlayerWithVideo([hostTrack]);
      state.setSettings({
        ...DEFAULT_SETTINGS,
        bilingualSubtitles: true,
        liveInterpretDisplayMode: "bilingual",
        liveInterpretTargetLang: "zh",
        bilingualDisplayOrder: "original-first"
      });
      clipState.setSite("bilibili");
      clipState.setBvid("BV1pipPanel95");
      clipState.setCid("9502");
      clipState.setSubtitles([
        { id: "en", lan: "en-US", lanDoc: "English", subtitleUrl: "https://sub.test/en.json", source: "player" }
      ]);
      await acceptSubtitle({
        body: [
          { from: 0, to: 4, content: "Hello PiP" },
          { from: 5, to: 9, content: "Panel switch" }
        ],
        selectedSubtitleId: "en",
        selectedSubtitleUrl: "https://sub.test/en.json",
        selectedSubtitleLang: "English",
        skipHotComments: true
      });

      await applyInterpretMenuChoice({ kind: "bilingual", targetLang: "zh" });
      await vi.waitFor(() => expect(mockTranslate.translateSubtitleTrack).toHaveBeenCalledTimes(1));

      setDocumentPipState(true, video);
      video.dispatchEvent(new Event("enterpictureinpicture"));

      const managed = tracks[1]!;
      await vi.waitFor(() =>
        expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
          "Hello PiP\n[zh] Hello PiP",
          "Panel switch\n[zh] Panel switch"
        ])
      );

      state.patchSettings({ bilingualDisplayOrder: "translation-first" });
      notifyReaderPresenter({ kind: "rerender" });
      expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
        "[zh] Hello PiP\nHello PiP",
        "[zh] Panel switch\nPanel switch"
      ]);

      state.patchSettings({ liveInterpretTargetLang: "ja" });
      await triggerSubtitleSessionBoundary("processing-switch");
      clipState.clearSecondarySubtitle();
      notifyReaderPresenter({ kind: "rerender" });

      expect(managed.mode).toBe("showing");
      expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
        "Hello PiP",
        "Panel switch"
      ]);

      await acceptSecondarySubtitle({
        body: [
          { from: 0, to: 4, content: "こんにちは PiP" },
          { from: 5, to: 9, content: "パネル切替" }
        ],
        subtitleId: "translated:en:ja",
        subtitleUrl: ""
      });

      expect(managed.mode).toBe("showing");
      expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
        "こんにちは PiP\nHello PiP",
        "パネル切替\nPanel switch"
      ]);

      await applyInterpretMenuChoice({ kind: "off" });
      expect(managed.mode).toBe("disabled");
      expect(managed.getCueSnapshot()).toHaveLength(0);
      expect(hostTrack.mode).toBe("showing");
    });

    it("画中画状态下切分 P / 播单连播换片后立即清空旧字幕并自动续接加载新视频双语字幕", async () => {
      const { state, clipState } = await import("../../extension/core/state.js");
      const { acceptSubtitle } = await import("../../extension/subtitle/commit.js");
      const { contentEventBus } = await import("../../extension/shared/content-event-bus.js");
      const { applyInterpretMenuChoice } = await import("../../extension/live/player-interpret.js");

      const { video, tracks } = mountBiliPlayerWithVideo();
      state.setSettings({
        ...DEFAULT_SETTINGS,
        liveInterpretDisplayMode: "bilingual",
        liveInterpretTargetLang: "zh",
        bilingualDisplayOrder: "original-first"
      });
      clipState.setSite("bilibili");
      clipState.setBvid("BV1pipPartList");
      clipState.setCid("1001");
      clipState.setSubtitles([
        { id: "p1-en", lan: "en-US", lanDoc: "English", subtitleUrl: "https://sub.test/p1.json", source: "player" }
      ]);
      await acceptSubtitle({
        body: [{ from: 0, to: 4, content: "Part 1 line" }],
        selectedSubtitleId: "p1-en",
        selectedSubtitleUrl: "https://sub.test/p1.json",
        selectedSubtitleLang: "English",
        skipHotComments: true
      });

      await applyInterpretMenuChoice({ kind: "bilingual", targetLang: "zh" });
      setDocumentPipState(true, video);
      video.dispatchEvent(new Event("enterpictureinpicture"));

      const managed = tracks[0]!;
      await vi.waitFor(() =>
        expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
          "Part 1 line\n[zh] Part 1 line"
        ])
      );

      clipState.setCid("1002");
      clipState.setSubtitleBody([]);
      clipState.clearSecondarySubtitle();
      clipState.setSubtitleFetchState("loading");
      contentEventBus.emit("clip:switch-start", {
        url: "https://www.bilibili.com/video/BV1pipPartList?p=2",
        signature: "BV1pipPartList:1002",
        runId: 2
      });
      contentEventBus.emit("host:url-change", {
        url: "https://www.bilibili.com/video/BV1pipPartList?p=2"
      });

      expect(managed.getCueSnapshot()).toHaveLength(0);

      clipState.setSubtitles([
        { id: "p2-en", lan: "en-US", lanDoc: "English", subtitleUrl: "https://sub.test/p2.json", source: "player" }
      ]);
      await acceptSubtitle({
        body: [{ from: 0, to: 5, content: "Part 2 line" }],
        selectedSubtitleId: "p2-en",
        selectedSubtitleUrl: "https://sub.test/p2.json",
        selectedSubtitleLang: "English",
        skipHotComments: true
      });

      await vi.waitFor(() =>
        expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
          "Part 2 line\n[zh] Part 2 line"
        ])
      );
      expect(managed.mode).toBe("showing");
    });

    it("底层 video 节点被播放器重建替换时自动解绑旧节点恢复旧宿主轨并无残留重绑新节点", async () => {
      const { createVideoPipSubtitleTrackController } = await import(
        "../../extension/live/video-pip-subtitle-track.js"
      );

      const oldHostTrack = createMockTextTrack("captions", "Old CC", "en", "showing");
      const { videoWrap, video: oldVideo, tracks: oldTracks } = mountBiliPlayerWithVideo([oldHostTrack]);

      let activeVideo: HTMLVideoElement = oldVideo;
      const controller = createVideoPipSubtitleTrackController({
        getVideoElement: () => activeVideo,
        getCueSource: () => ({
          overlayActive: true,
          sessionKind: "cc-translate",
          primaryItems: [{ from: 0, to: 3, content: "Rebound line" }],
          secondaryItems: [{ from: 0, to: 3, content: "重绑句子" }],
          targetLang: "zh",
          displayMode: "bilingual",
          displayOrder: "original-first"
        })
      });

      setDocumentPipState(true, oldVideo);
      oldVideo.dispatchEvent(new Event("enterpictureinpicture"));

      expect(oldTracks).toHaveLength(2);
      expect(oldHostTrack.mode).toBe("hidden");
      expect(oldTracks[1]!.mode).toBe("showing");
      expect(oldTracks[1]!.getCueSnapshot().map((c) => c.text)).toEqual(["Rebound line\n重绑句子"]);

      const newHostTrack = createMockTextTrack("captions", "New CC", "en", "showing");
      const { video: newVideo, tracks: newTracks } = createPipMockVideo([newHostTrack]);
      activeVideo = newVideo;
      setDocumentPipState(true, newVideo);

      oldVideo.remove();
      videoWrap.appendChild(newVideo);

      await vi.waitFor(() => expect(controller.getBoundVideo()).toBe(newVideo));
      expect(oldTracks[1]!.mode).toBe("disabled");
      expect(oldTracks[1]!.getCueSnapshot()).toHaveLength(0);
      expect(oldHostTrack.mode).toBe("showing");

      expect(newTracks).toHaveLength(2);
      expect(newHostTrack.mode).toBe("hidden");
      expect(newTracks[1]!.mode).toBe("showing");
      expect(newTracks[1]!.getCueSnapshot().map((c) => c.text)).toEqual(["Rebound line\n重绑句子"]);

      oldVideo.dispatchEvent(new Event("enterpictureinpicture"));
      expect(oldTracks[1]!.mode).toBe("disabled");
      expect(oldHostTrack.mode).toBe("showing");

      controller.dispose();
      expect(newTracks[1]!.mode).toBe("disabled");
      expect(newHostTrack.mode).toBe("showing");
    });

    it("通过 storage 同步切换目标语言、单双语模式与翻译引擎即时重译并防关闭竞态复活", async () => {
      const { state, clipState } = await import("../../extension/core/state.js");
      const { acceptSubtitle } = await import("../../extension/subtitle/commit.js");
      const { applyInterpretMenuChoice } = await import("../../extension/live/player-interpret.js");

      const storageListeners: Array<
        (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void
      > = [];
      vi.spyOn(chrome.storage.onChanged, "addListener").mockImplementation((fn) => {
        storageListeners.push(
          fn as (
            changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
            area: string
          ) => void
        );
      });
      const emitSyncStorageChange = (
        changes: Record<string, { oldValue?: unknown; newValue?: unknown }>
      ) => {
        for (const listener of storageListeners) {
          listener(changes, "sync");
        }
      };

      const { video, tracks } = mountBiliPlayerWithVideo(
        [],
        () => state.settings?.subtitleTranslateModel || "m1"
      );
      state.setSettings({
        ...DEFAULT_SETTINGS,
        liveInterpretDisplayMode: "bilingual",
        liveInterpretTargetLang: "zh",
        bilingualDisplayOrder: "original-first"
      });
      clipState.setSite("bilibili");
      clipState.setBvid("BV1pipStorage95");
      clipState.setCid("9505");
      clipState.setSubtitles([
        { id: "en", lan: "en-US", lanDoc: "English", subtitleUrl: "https://sub.test/en.json", source: "player" }
      ]);
      await acceptSubtitle({
        body: [{ from: 0, to: 4, content: "Settings sync line" }],
        selectedSubtitleId: "en",
        selectedSubtitleUrl: "https://sub.test/en.json",
        selectedSubtitleLang: "English",
        skipHotComments: true
      });

      await applyInterpretMenuChoice({ kind: "bilingual", targetLang: "zh" });
      setDocumentPipState(true, video);
      video.dispatchEvent(new Event("enterpictureinpicture"));

      const managed = tracks[0]!;
      await vi.waitFor(() =>
        expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
          "Settings sync line\n[zh] Settings sync line"
        ])
      );
      expect(mockTranslate.translateSubtitleTrack).toHaveBeenCalledTimes(1);

      emitSyncStorageChange({ liveInterpretTargetLang: { oldValue: "zh", newValue: "ja" } });
      await vi.waitFor(() => expect(mockTranslate.translateSubtitleTrack).toHaveBeenCalledTimes(2));
      await vi.waitFor(() =>
        expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
          "Settings sync line\n[ja] Settings sync line"
        ])
      );

      emitSyncStorageChange({
        liveInterpretDisplayMode: { oldValue: "bilingual", newValue: "translation" }
      });
      expect(managed.getCueSnapshot().map((c) => c.text)).toEqual(["[ja] Settings sync line"]);

      emitSyncStorageChange({
        liveInterpretDisplayMode: { oldValue: "translation", newValue: "bilingual" }
      });
      expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
        "Settings sync line\n[ja] Settings sync line"
      ]);

      emitSyncStorageChange({ subtitleTranslateModel: { oldValue: "m1", newValue: "m2" } });
      await vi.waitFor(() => expect(mockTranslate.translateSubtitleTrack).toHaveBeenCalledTimes(3));

      emitSyncStorageChange({ subtitleTranslateModel: { oldValue: "m2", newValue: "m3" } });
      await applyInterpretMenuChoice({ kind: "off" });
      await Promise.resolve();
      await Promise.resolve();
      expect(managed.mode).toBe("disabled");
      expect(managed.getCueSnapshot()).toHaveLength(0);
    });

    it("画中画期间切换主轨清空旧字幕并按新主轨续接而不回弹旧主轨", async () => {
      const { state, clipState, triggerSubtitleSessionBoundary } = await import(
        "../../extension/core/state.js"
      );
      const { acceptSubtitle } = await import("../../extension/subtitle/commit.js");
      const { applyInterpretMenuChoice } = await import("../../extension/live/player-interpret.js");

      const { video, tracks } = mountBiliPlayerWithVideo();
      state.setSettings({
        ...DEFAULT_SETTINGS,
        bilingualSubtitles: false,
        liveInterpretDisplayMode: "bilingual",
        liveInterpretTargetLang: "zh",
        bilingualDisplayOrder: "original-first"
      });
      clipState.setSite("bilibili");
      clipState.setBvid("BV1pipTrackSwitch");
      clipState.setCid("9506");
      clipState.setSubtitles([
        { id: "en", lan: "en-US", lanDoc: "English", subtitleUrl: "https://sub.test/en.json", source: "player" },
        { id: "ja", lan: "ja-JP", lanDoc: "日本語", subtitleUrl: "https://sub.test/ja.json", source: "player" }
      ]);
      await acceptSubtitle({
        body: [{ from: 0, to: 4, content: "English primary" }],
        selectedSubtitleId: "en",
        selectedSubtitleUrl: "https://sub.test/en.json",
        selectedSubtitleLang: "English",
        skipHotComments: true
      });

      await applyInterpretMenuChoice({ kind: "bilingual", targetLang: "zh", sourceTrackId: "en" });
      setDocumentPipState(true, video);
      video.dispatchEvent(new Event("enterpictureinpicture"));

      const managed = tracks[0]!;
      await vi.waitFor(() =>
        expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
          "English primary\n[zh] English primary"
        ])
      );

      await triggerSubtitleSessionBoundary("source-track-switch");
      clipState.setSubtitleBody([]);
      clipState.clearSecondarySubtitle();
      expect(managed.getCueSnapshot()).toHaveLength(0);

      await acceptSubtitle({
        body: [{ from: 0, to: 4, content: "新しい主字幕" }],
        selectedSubtitleId: "ja",
        selectedSubtitleUrl: "https://sub.test/ja.json",
        selectedSubtitleLang: "日本語",
        skipHotComments: true
      });

      await vi.waitFor(() =>
        expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
          "新しい主字幕\n[zh] 新しい主字幕"
        ])
      );
      expect(state.clip.selectedSubtitleId).toBe("ja");
    });

    it("PiP 事件在 document 捕获与 video 目标上幂等去重不重复触发回调", async () => {
      const { createVideoPipSubtitleTrackController } = await import(
        "../../extension/live/video-pip-subtitle-track.js"
      );

      const { video, tracks } = mountBiliPlayerWithVideo();
      const onPipChange = vi.fn();
      const getCueSource = vi.fn(() => ({
        overlayActive: true,
        sessionKind: "cc-translate" as const,
        primaryItems: [{ from: 0, to: 3, content: "Idempotent line" }],
        secondaryItems: [{ from: 0, to: 3, content: "幂等句子" }],
        targetLang: "zh" as const,
        displayMode: "bilingual" as const,
        displayOrder: "original-first" as const
      }));

      const controller = createVideoPipSubtitleTrackController({
        getVideoElement: () => video,
        getCueSource,
        onPictureInPictureChange: onPipChange
      });

      setDocumentPipState(true, video);
      video.dispatchEvent(new Event("enterpictureinpicture"));
      expect(onPipChange).toHaveBeenCalledTimes(1);
      expect(getCueSource).toHaveBeenCalledTimes(1);
      expect(tracks[0]!.getCueSnapshot()).toHaveLength(1);

      setDocumentPipState(true, null);
      video.dispatchEvent(new Event("leavepictureinpicture"));
      expect(onPipChange).toHaveBeenCalledTimes(2);
      expect(tracks[0]!.mode).toBe("disabled");

      controller.dispose();
    });
  });
});
