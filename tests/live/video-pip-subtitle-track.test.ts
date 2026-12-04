// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { DEFAULT_SETTINGS } from "../../extension/core/defaults.js";
import type { SubtitleBodyItem } from "../../extension/core/state.js";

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
    get cues() {
      return (track.mode === "disabled" ? null : cueListProxy) as TextTrackCueList;
    },
    addCue(cue: TextTrackCue) {
      items.push(cue as unknown as MockVTTCue);
    },
    removeCue(cue: TextTrackCue) {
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
});
