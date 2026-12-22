// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import {
  triggerSubtitleSessionBoundary,
  type SubtitleBodyItem
} from "@biliscript/reader/state/page-state";
import { contentEventBus } from "../../apps/extension/src/shared/content-event-bus.js";
import type { InterpretSessionSnapshot } from "../../apps/extension/src/live/interpret-session-controller.js";
import type { InterpretSubtitleMenuChoice } from "../../apps/extension/src/live/player-interpret.js";
import {
  createVideoPipSubtitleCoordinator,
  isVideoPipSubtitleSupported,
  type VideoPipClipSubtitleSnapshot,
  type VideoPipSubtitleCoordinatorPorts,
  type VideoPipSubtitleSettingsSnapshot
} from "../../apps/extension/src/live/video-pip-subtitle-track.js";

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

function createSnapshot(
  overrides: Partial<InterpretSessionSnapshot> = {}
): InterpretSessionSnapshot {
  return {
    state: "idle",
    sessionKind: "idle",
    availability: { ok: true },
    aiRefineMode: "off",
    generation: 1,
    sourceLan: "en-US",
    targetLang: "zh",
    displayMode: "bilingual",
    nativePairAvailable: false,
    foreignRefineAvailable: false,
    hasNativeTracks: true,
    activeNativePrimaryId: "en",
    activeNativeSecondaryId: "",
    nativeTracks: [{ id: "en", lan: "en-US", label: "English", isAuto: false }],
    versions: { acquisitionVersion: 1, processingVersion: 1 },
    ...overrides
  };
}

interface HarnessOptions {
  video?: HTMLVideoElement | null;
  snapshot?: Partial<InterpretSessionSnapshot>;
  activePrimaryItems?: SubtitleBodyItem[] | null;
  activeSecondaryItems?: SubtitleBodyItem[] | null;
  clip?: Partial<VideoPipClipSubtitleSnapshot>;
  settings?: Partial<VideoPipSubtitleSettingsSnapshot>;
  canResumeInterpret?: boolean;
  targetPlatform?: string;
  doc?: Document | null;
  vttCueCtor?: (typeof VTTCue) | null;
}

function createCoordinatorHarness(options: HarnessOptions = {}) {
  let video: HTMLVideoElement | null = options.video ?? createPipMockVideo().video;
  let snapshot: InterpretSessionSnapshot = createSnapshot(options.snapshot);
  let activePrimaryItems: SubtitleBodyItem[] | null = options.activePrimaryItems ?? null;
  let activeSecondaryItems: SubtitleBodyItem[] | null = options.activeSecondaryItems ?? null;
  let clip: VideoPipClipSubtitleSnapshot = {
    subtitleFetchState: "ready",
    selectedSubtitleId: "en",
    subtitleBody: [],
    secondarySubtitleBody: [],
    ...options.clip
  };
  let settings: VideoPipSubtitleSettingsSnapshot = {
    bilingualSubtitles: true,
    liveInterpretTargetLang: "zh",
    liveInterpretDisplayMode: "bilingual",
    bilingualDisplayOrder: "original-first",
    ...options.settings
  };
  let canResume = options.canResumeInterpret ?? true;
  const resumeChoices: InterpretSubtitleMenuChoice[] = [];
  const applyResumeChoice = vi.fn(async (choice: InterpretSubtitleMenuChoice) => {
    resumeChoices.push(choice);
  });

  const ports: VideoPipSubtitleCoordinatorPorts = {
    getVideoElement: () => video,
    getInterpretSnapshot: () => snapshot,
    getActiveTrackItems: () => ({
      primaryItems: activePrimaryItems,
      secondaryItems: activeSecondaryItems
    }),
    getClipSubtitleState: () => clip,
    getSettings: () => settings,
    canResumeInterpret: () => canResume,
    applyResumeChoice,
    ...(options.doc !== undefined ? { doc: options.doc } : {}),
    ...(options.vttCueCtor !== undefined ? { vttCueCtor: options.vttCueCtor } : {}),
    ...(options.targetPlatform !== undefined ? { targetPlatform: options.targetPlatform } : {})
  };

  const coordinator = createVideoPipSubtitleCoordinator(ports);

  return {
    coordinator,
    resumeChoices,
    applyResumeChoice,
    setVideo(next: HTMLVideoElement | null) {
      video = next;
    },
    setSnapshot(patch: Partial<InterpretSessionSnapshot>) {
      snapshot = { ...snapshot, ...patch };
      return snapshot;
    },
    setActiveItems(primary: SubtitleBodyItem[] | null, secondary: SubtitleBodyItem[] | null) {
      activePrimaryItems = primary;
      activeSecondaryItems = secondary;
    },
    setClip(patch: Partial<VideoPipClipSubtitleSnapshot>) {
      clip = { ...clip, ...patch };
    },
    setSettings(patch: Partial<VideoPipSubtitleSettingsSnapshot>) {
      settings = { ...settings, ...patch };
    },
    setCanResume(next: boolean) {
      canResume = next;
    }
  };
}

describe("VideoPipSubtitleCoordinator（原生视频画中画字幕会话协调器）", () => {
  const originalVttCue = (globalThis as Record<string, unknown>).VTTCue;
  const activeCoordinators: Array<{ dispose(): void }> = [];

  function track<T extends { dispose(): void }>(item: T): T {
    activeCoordinators.push(item);
    return item;
  }

  beforeEach(() => {
    resetModuleState();
    document.body.innerHTML = "";
    setDocumentPipState(true, null);
    (globalThis as Record<string, unknown>).VTTCue = MockVTTCue;
  });

  afterEach(() => {
    while (activeCoordinators.length > 0) {
      activeCoordinators.pop()?.dispose();
    }
    document.body.innerHTML = "";
    setDocumentPipState(true, null);
    if (originalVttCue === undefined) {
      delete (globalThis as Record<string, unknown>).VTTCue;
    } else {
      (globalThis as Record<string, unknown>).VTTCue = originalVttCue;
    }
    vi.restoreAllMocks();
  });

  it("主叠层关闭时进画中画零挂载；画中画期间启停即时同步、复用单轨并还原宿主轨", () => {
    const hostTrack = createMockTextTrack("captions", "YouTube CC", "en", "showing");
    const disabledHostTrack = createMockTextTrack("subtitles", "JP", "ja", "disabled");
    const { video, tracks, addTextTrackSpy } = createPipMockVideo([hostTrack, disabledHostTrack]);

    const harness = createCoordinatorHarness({
      video,
      activePrimaryItems: [
        { from: 0, to: 3, content: "Hello world" },
        { from: 3.5, to: 6, content: "Second line" }
      ],
      activeSecondaryItems: [
        { from: 0, to: 3, content: "你好世界" },
        { from: 3.5, to: 6, content: "第二句" }
      ]
    });
    track(harness.coordinator);

    setDocumentPipState(true, video);
    video.dispatchEvent(new Event("enterpictureinpicture"));

    expect(addTextTrackSpy).not.toHaveBeenCalled();
    expect(tracks).toHaveLength(2);
    expect(hostTrack.mode).toBe("showing");
    expect(disabledHostTrack.mode).toBe("disabled");

    const activeSnapshot = harness.setSnapshot({
      state: "connected",
      sessionKind: "cc-translate"
    });
    harness.coordinator.onUserModeApplied({ kind: "bilingual", targetLang: "zh" });
    harness.coordinator.onInterpretStateChange(activeSnapshot);

    expect(addTextTrackSpy).toHaveBeenCalledTimes(1);
    expect(tracks).toHaveLength(3);
    const managed = tracks[2]!;
    expect(managed.mode).toBe("showing");
    expect(hostTrack.mode).toBe("hidden");
    expect(disabledHostTrack.mode).toBe("disabled");
    expect(managed.getCueSnapshot().map((c) => [c.startTime, c.endTime, c.text])).toEqual([
      [0, 3, "Hello world\n你好世界"],
      [3.5, 6, "Second line\n第二句"]
    ]);

    harness.setSnapshot({ state: "idle", sessionKind: "idle" });
    harness.coordinator.onOverlayStopped();

    expect(managed.mode).toBe("disabled");
    expect(managed.getCueSnapshot()).toHaveLength(0);
    expect(hostTrack.mode).toBe("showing");
    expect(disabledHostTrack.mode).toBe("disabled");

    const resumedSnapshot = harness.setSnapshot({
      state: "connected",
      sessionKind: "cc-translate"
    });
    harness.coordinator.onUserModeApplied({ kind: "bilingual", targetLang: "zh" });
    harness.coordinator.onInterpretStateChange(resumedSnapshot);
    expect(addTextTrackSpy).toHaveBeenCalledTimes(1);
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
    expect(managed.mode).toBe("showing");
    expect(managed.getCueSnapshot()).toHaveLength(2);
  });

  it("遵循双语 bilingualDisplayOrder、仅译文模式与原生单语模式输出，且初始化已在 PiP 时立即接管", () => {
    const hostTrack = createMockTextTrack("captions", "Host", "en", "showing");
    const { video, tracks } = createPipMockVideo([hostTrack]);
    setDocumentPipState(true, video);

    const harness = createCoordinatorHarness({
      video,
      snapshot: {
        state: "connected",
        sessionKind: "cc-translate",
        displayMode: "bilingual",
        targetLang: "zh"
      },
      activePrimaryItems: [
        { from: 1, to: 4, content: "Good morning" },
        { from: 5, to: 8, content: "Untranslated yet" }
      ],
      activeSecondaryItems: [{ from: 1, to: 4, content: "早上好" }],
      settings: { bilingualDisplayOrder: "original-first" }
    });
    track(harness.coordinator);

    expect(tracks).toHaveLength(2);
    const managed = tracks[1]!;
    expect(hostTrack.mode).toBe("hidden");
    expect(managed.mode).toBe("showing");
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
      "Good morning\n早上好",
      "Untranslated yet"
    ]);

    harness.setSettings({ bilingualDisplayOrder: "translation-first" });
    harness.coordinator.sync();
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
      "早上好\nGood morning",
      "Untranslated yet"
    ]);

    harness.setSnapshot({ displayMode: "translation" });
    harness.coordinator.sync();
    expect(managed.getCueSnapshot().map((c) => [c.startTime, c.endTime, c.text])).toEqual([
      [1, 4, "早上好"]
    ]);

    harness.setSnapshot({ sessionKind: "native-single" });
    harness.coordinator.sync();
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
      "Good morning",
      "Untranslated yet"
    ]);
  });

  it("自动模式按会话源语言稳定 PiP 原文行，日语假名/汉字交替与前缀增长不翻转", () => {
    const { video, tracks } = createPipMockVideo();
    setDocumentPipState(true, video);
    const harness = createCoordinatorHarness({
      video,
      snapshot: {
        state: "connected",
        sessionKind: "cc-translate",
        sourceLan: "ja-JP",
        targetLang: "zh",
        displayMode: "auto"
      },
      activePrimaryItems: [
        { from: 1, to: 4, content: "こんにちは" },
        { from: 5, to: 8, content: "日本語字幕" }
      ],
      activeSecondaryItems: [
        { from: 1, to: 4, content: "你好" },
        { from: 5, to: 8, content: "日语字幕" }
      ],
      settings: { liveInterpretDisplayMode: "auto" }
    });
    track(harness.coordinator);

    const managed = tracks[0]!;
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
      "こんにちは\n你好",
      "日本語字幕\n日语字幕"
    ]);

    harness.setActiveItems(
      [
        { from: 1, to: 4, content: "こんにちは世界" },
        { from: 5, to: 8, content: "日本語字幕" }
      ],
      [
        { from: 1, to: 4, content: "你好" },
        { from: 5, to: 8, content: "日语字幕" }
      ]
    );
    harness.coordinator.sync();
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
      "こんにちは世界\n你好",
      "日本語字幕\n日语字幕"
    ]);

    harness.setSnapshot({ sourceLan: "" });
    harness.coordinator.sync();
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
      "こんにちは世界\n你好",
      "日本語字幕\n日语字幕"
    ]);
  });

  it("流式翻译分批到达与 ASR 前缀追加时原地热更新 VTTCue.text 且零整轨重建", () => {
    const { video, tracks } = createPipMockVideo();
    const harness = createCoordinatorHarness({
      video,
      snapshot: { state: "connected", sessionKind: "cc-translate", displayMode: "bilingual" },
      activePrimaryItems: [
        { from: 0, to: 4, content: "First sentence" },
        { from: 5, to: 9, content: "Second sentence" }
      ],
      activeSecondaryItems: [{ from: 0, to: 4, content: "第一句" }]
    });
    track(harness.coordinator);

    setDocumentPipState(true, video);
    video.dispatchEvent(new Event("enterpictureinpicture"));

    const managed = tracks[0]!;
    const initialCues = managed.getCueSnapshot();
    expect(initialCues.map((c) => c.text)).toEqual(["First sentence\n第一句", "Second sentence"]);
    const addCallsAfterInit = managed.addCueCalls;
    const removeCallsAfterInit = managed.removeCueCalls;

    harness.setActiveItems(
      [
        { from: 0, to: 4, content: "First sentence" },
        { from: 5, to: 9, content: "Second sentence" }
      ],
      [
        { from: 0, to: 4, content: "第一句" },
        { from: 5, to: 9, content: "第二句" }
      ]
    );
    harness.coordinator.sync();

    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
      "First sentence\n第一句",
      "Second sentence\n第二句"
    ]);
    expect(managed.getCueSnapshot()[0]).toBe(initialCues[0]);
    expect(managed.getCueSnapshot()[1]).toBe(initialCues[1]);
    expect(managed.addCueCalls).toBe(addCallsAfterInit);
    expect(managed.removeCueCalls).toBe(removeCallsAfterInit);

    harness.setActiveItems(
      [
        { from: 0, to: 4, content: "First sentence" },
        { from: 5, to: 9, content: "Second sentence" },
        { from: 10, to: 14, content: "Third sentence" }
      ],
      [
        { from: 0, to: 4, content: "第一句" },
        { from: 5, to: 9, content: "第二句" },
        { from: 10, to: 14, content: "第三句" }
      ]
    );
    harness.coordinator.sync();

    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
      "First sentence\n第一句",
      "Second sentence\n第二句",
      "Third sentence\n第三句"
    ]);
    expect(managed.getCueSnapshot()[0]).toBe(initialCues[0]);
    expect(managed.getCueSnapshot()[1]).toBe(initialCues[1]);
    expect(managed.addCueCalls).toBe(addCallsAfterInit + 1);
    expect(managed.removeCueCalls).toBe(removeCallsAfterInit);
  });

  it.each([
    { change: "修订正文", tail: [{ from: 4, to: 6, content: "Revised" }] },
    { change: "修改起点", tail: [{ from: 3, to: 6, content: "Second" }] },
    { change: "修改终点", tail: [{ from: 4, to: 7, content: "Second" }] },
    { change: "删去末句", tail: [] }
  ])("主轨$change 时复用 TextTrack 并重建所有字幕条目", ({ tail }) => {
    const { video, tracks } = createPipMockVideo();
    setDocumentPipState(true, video);
    const first = { from: 0, to: 2, content: "First" };
    const harness = createCoordinatorHarness({
      video,
      snapshot: { state: "connected", sessionKind: "native-single" },
      activePrimaryItems: [first, { from: 4, to: 6, content: "Second" }]
    });
    track(harness.coordinator);
    const managed = tracks[0]!;
    const initial = managed.getCueSnapshot();
    expect(initial).toHaveLength(2);

    const next = [first, ...tail];
    harness.setActiveItems(next, null);
    harness.coordinator.sync();

    expect(tracks).toHaveLength(1);
    const revised = managed.getCueSnapshot();
    expect(revised[0]).not.toBe(initial[0]);
    expect(revised.map(cue => [cue.startTime, cue.endTime, cue.text]))
      .toEqual(next.map(item => [item.from, item.to, item.content]));
  });

  it("processing-switch 切入 reader-secondary 外部跟随并在面板译文就绪与关闭时实时同步", async () => {
    const hostTrack = createMockTextTrack("captions", "Host CC", "en", "showing");
    const { video, tracks } = createPipMockVideo([hostTrack]);
    const harness = createCoordinatorHarness({
      video,
      snapshot: { state: "connected", sessionKind: "cc-translate" },
      activePrimaryItems: [
        { from: 0, to: 4, content: "Hello PiP" },
        { from: 5, to: 9, content: "Panel switch" }
      ],
      activeSecondaryItems: [
        { from: 0, to: 4, content: "[zh] Hello PiP" },
        { from: 5, to: 9, content: "[zh] Panel switch" }
      ],
      clip: {
        subtitleBody: [
          { from: 0, to: 4, content: "Hello PiP" },
          { from: 5, to: 9, content: "Panel switch" }
        ],
        secondarySubtitleBody: []
      },
      settings: {
        bilingualSubtitles: true,
        liveInterpretTargetLang: "zh",
        liveInterpretDisplayMode: "bilingual",
        bilingualDisplayOrder: "translation-first"
      }
    });
    track(harness.coordinator);

    harness.coordinator.onUserModeApplied({ kind: "bilingual", targetLang: "zh" });
    harness.coordinator.onInterpretStateChange(
      harness.setSnapshot({ state: "connected", sessionKind: "cc-translate" })
    );

    setDocumentPipState(true, video);
    video.dispatchEvent(new Event("enterpictureinpicture"));

    const managed = tracks[1]!;
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
      "[zh] Hello PiP\nHello PiP",
      "[zh] Panel switch\nPanel switch"
    ]);
    expect(harness.coordinator.getExternalFollowState()).toEqual({
      active: false,
      sessionKind: "idle"
    });

    harness.coordinator.onInterpretStateChange(
      harness.setSnapshot({ state: "idle", sessionKind: "idle" })
    );
    await triggerSubtitleSessionBoundary("processing-switch");

    expect(harness.coordinator.getExternalFollowState()).toEqual({
      active: true,
      sessionKind: "cc-translate"
    });
    expect(managed.mode).toBe("showing");
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual(["Hello PiP", "Panel switch"]);

    harness.setClip({
      secondarySubtitleBody: [
        { from: 0, to: 4, content: "こんにちは PiP" },
        { from: 5, to: 9, content: "パネル切替" }
      ]
    });
    harness.coordinator.onPresenterEvent({ kind: "secondary-subtitle-ready" });
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
      "こんにちは PiP\nHello PiP",
      "パネル切替\nPanel switch"
    ]);

    harness.setSettings({ bilingualSubtitles: false });
    harness.coordinator.sync();
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual(["Hello PiP", "Panel switch"]);

    harness.coordinator.onOverlayStopped();
    expect(harness.coordinator.getExternalFollowState()).toEqual({
      active: false,
      sessionKind: "idle"
    });
    expect(managed.mode).toBe("disabled");
    expect(managed.getCueSnapshot()).toHaveLength(0);
    expect(hostTrack.mode).toBe("showing");
  });

  it("换片时立即清空旧字幕并在新视频就绪后自动续接（含原生双轨回落与退出 PiP 取消续接）", async () => {
    const { video, tracks } = createPipMockVideo();
    const harness = createCoordinatorHarness({
      video,
      snapshot: {
        state: "connected",
        sessionKind: "native-pair",
        nativePairAvailable: true,
        nativeTracks: [
          { id: "p1-en", lan: "en-US", label: "English", isAuto: false },
          { id: "p1-zh", lan: "zh-CN", label: "中文", isAuto: false }
        ]
      },
      activePrimaryItems: [{ from: 0, to: 4, content: "Part 1 line" }],
      activeSecondaryItems: [{ from: 0, to: 4, content: "第一P译文" }],
      clip: {
        subtitleFetchState: "ready",
        selectedSubtitleId: "p1-en",
        subtitleBody: [{ from: 0, to: 4, content: "Part 1 line" }],
        secondarySubtitleBody: [{ from: 0, to: 4, content: "第一P译文" }]
      },
      settings: { liveInterpretTargetLang: "zh" }
    });
    track(harness.coordinator);

    harness.coordinator.onUserModeApplied({
      kind: "native-bilingual",
      primaryTrackId: "p1-en",
      secondaryTrackId: "p1-zh"
    });
    harness.coordinator.onInterpretStateChange(
      harness.setSnapshot({ state: "connected", sessionKind: "native-pair" })
    );

    setDocumentPipState(true, video);
    video.dispatchEvent(new Event("enterpictureinpicture"));

    const managed = tracks[0]!;
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual(["Part 1 line\n第一P译文"]);

    harness.setClip({
      subtitleFetchState: "loading",
      selectedSubtitleId: "",
      subtitleBody: [],
      secondarySubtitleBody: []
    });
    harness.coordinator.onInterpretStateChange(
      harness.setSnapshot({
        state: "idle",
        sessionKind: "idle",
        nativePairAvailable: false,
        nativeTracks: [{ id: "p2-en", lan: "en-US", label: "English", isAuto: false }]
      })
    );
    contentEventBus.emit("clip:switch-start", {
      url: "https://www.bilibili.com/video/BV1pipPartList?p=2",
      signature: "BV1pipPartList:1002",
      runId: 2
    });
    expect(managed.getCueSnapshot()).toHaveLength(0);

    harness.setClip({
      subtitleFetchState: "ready",
      selectedSubtitleId: "p2-en",
      subtitleBody: [{ from: 0, to: 5, content: "Part 2 line" }]
    });
    harness.coordinator.onPresenterEvent({ kind: "subtitle-ready" });
    await vi.waitFor(() => expect(harness.applyResumeChoice).toHaveBeenCalledTimes(1));
    expect(harness.resumeChoices[0]).toEqual({
      kind: "bilingual",
      targetLang: "zh",
      sourceTrackId: "p2-en"
    });

    contentEventBus.emit("clip:switch-start", {
      url: "https://www.bilibili.com/video/BV1pipPartList?p=3",
      signature: "BV1pipPartList:1003",
      runId: 3
    });
    setDocumentPipState(true, null);
    video.dispatchEvent(new Event("leavepictureinpicture"));
    contentEventBus.emit("clip:switch-settled", {
      url: "https://www.bilibili.com/video/BV1pipPartList?p=3",
      signature: "BV1pipPartList:1003"
    });
    await Promise.resolve();
    expect(harness.applyResumeChoice).toHaveBeenCalledTimes(1);
  });

  it("source-track-switch 期间清空并抑制旧主轨回弹，新主轨就绪后按新 selectedSubtitleId 续接", async () => {
    const { video, tracks } = createPipMockVideo();
    const harness = createCoordinatorHarness({
      video,
      snapshot: {
        state: "connected",
        sessionKind: "cc-translate",
        targetLang: "zh",
        displayMode: "bilingual"
      },
      activePrimaryItems: [{ from: 0, to: 4, content: "English primary" }],
      activeSecondaryItems: [{ from: 0, to: 4, content: "[zh] English primary" }],
      clip: {
        subtitleFetchState: "ready",
        selectedSubtitleId: "en",
        subtitleBody: [{ from: 0, to: 4, content: "English primary" }],
        secondarySubtitleBody: []
      },
      settings: {
        bilingualSubtitles: false,
        liveInterpretTargetLang: "zh",
        liveInterpretDisplayMode: "bilingual"
      }
    });
    track(harness.coordinator);

    harness.coordinator.onUserModeApplied({
      kind: "bilingual",
      targetLang: "zh",
      sourceTrackId: "en"
    });
    harness.coordinator.onInterpretStateChange(
      harness.setSnapshot({ state: "connected", sessionKind: "cc-translate" })
    );

    setDocumentPipState(true, video);
    video.dispatchEvent(new Event("enterpictureinpicture"));

    const managed = tracks[0]!;
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
      "English primary\n[zh] English primary"
    ]);

    harness.coordinator.onInterpretStateChange(
      harness.setSnapshot({ state: "idle", sessionKind: "idle" })
    );
    await triggerSubtitleSessionBoundary("source-track-switch");
    expect(managed.getCueSnapshot()).toHaveLength(0);

    harness.coordinator.onPresenterEvent({ kind: "rerender" });
    expect(managed.getCueSnapshot()).toHaveLength(0);

    harness.setClip({
      subtitleFetchState: "ready",
      selectedSubtitleId: "ja",
      subtitleBody: [{ from: 0, to: 4, content: "新しい主字幕" }]
    });
    harness.coordinator.onPresenterEvent({ kind: "subtitle-ready" });

    await vi.waitFor(() => expect(harness.applyResumeChoice).toHaveBeenCalledTimes(1));
    expect(harness.resumeChoices[0]).toEqual({
      kind: "bilingual",
      targetLang: "zh",
      sourceTrackId: "ja"
    });
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual(["新しい主字幕"]);
  });

  it("底层 video 节点被播放器重建替换时自动解绑旧节点恢复旧宿主轨并重绑新节点", async () => {
    const oldHostTrack = createMockTextTrack("captions", "Old CC", "en", "showing");
    const { video: oldVideo, tracks: oldTracks } = createPipMockVideo([oldHostTrack]);
    const wrap = document.createElement("div");
    wrap.appendChild(oldVideo);
    document.body.appendChild(wrap);

    const harness = createCoordinatorHarness({
      video: oldVideo,
      snapshot: { state: "connected", sessionKind: "cc-translate" },
      activePrimaryItems: [{ from: 0, to: 3, content: "Rebound line" }],
      activeSecondaryItems: [{ from: 0, to: 3, content: "重绑句子" }]
    });
    track(harness.coordinator);

    setDocumentPipState(true, oldVideo);
    oldVideo.dispatchEvent(new Event("enterpictureinpicture"));

    expect(oldTracks).toHaveLength(2);
    expect(oldHostTrack.mode).toBe("hidden");
    expect(oldTracks[1]!.mode).toBe("showing");

    const newHostTrack = createMockTextTrack("captions", "New CC", "en", "showing");
    const { video: newVideo, tracks: newTracks } = createPipMockVideo([newHostTrack]);
    harness.setVideo(newVideo);
    setDocumentPipState(true, newVideo);

    oldVideo.remove();
    wrap.appendChild(newVideo);

    await vi.waitFor(() => expect(newTracks).toHaveLength(2));
    expect(oldTracks[1]!.mode).toBe("disabled");
    expect(oldTracks[1]!.getCueSnapshot()).toHaveLength(0);
    expect(oldHostTrack.mode).toBe("showing");

    expect(newHostTrack.mode).toBe("hidden");
    expect(newTracks[1]!.mode).toBe("showing");
    expect(newTracks[1]!.getCueSnapshot().map((c) => c.text)).toEqual(["Rebound line\n重绑句子"]);

    oldVideo.dispatchEvent(new Event("enterpictureinpicture"));
    expect(oldTracks[1]!.mode).toBe("disabled");
    expect(oldHostTrack.mode).toBe("showing");
  });

  it("Firefox 在原生画中画选轨前准备双语字幕，返回页面后继续跟随，关闭字幕时释放并恢复网站字幕", () => {
    const hostTrack = createMockTextTrack("captions", "Host", "en", "showing");
    const { video, tracks } = createPipMockVideo([hostTrack]);
    setDocumentPipState(true, null);
    const harness = createCoordinatorHarness({
      video,
      targetPlatform: "firefox",
      snapshot: { state: "connected", sessionKind: "cc-translate", displayMode: "bilingual" },
      activePrimaryItems: [{ from: 0, to: 2, content: "First line" }],
      activeSecondaryItems: [{ from: 0, to: 2, content: "第一行" }]
    });
    const managed = tracks[1]!;
    expect(managed.mode).toBe("showing");
    expect(managed.getCueSnapshot().map(cue => cue.text)).toEqual(["First line\n第一行"]);
    expect(hostTrack.mode).toBe("hidden");
    setDocumentPipState(true, video);
    video.dispatchEvent(new Event("enterpictureinpicture"));
    setDocumentPipState(true, null);
    video.dispatchEvent(new Event("leavepictureinpicture"));
    expect(tracks).toHaveLength(2);
    expect(managed.mode).toBe("showing");
    harness.setSnapshot({ state: "idle", sessionKind: "idle" });
    harness.coordinator.onOverlayStopped();
    expect(managed.getCueSnapshot()).toHaveLength(0);
    expect(managed.mode).toBe("disabled");
    expect(hostTrack.mode).toBe("showing");
    expect(video.hasAttribute("data-biliscript-pip-track")).toBe(false);
    harness.coordinator.dispose();
  });

  it("不支持画中画时跳过，销毁协调器后释放 DOM 与总线订阅", async () => {
    const hostTrack = createMockTextTrack("captions", "Host", "en", "showing");
    const { video, tracks } = createPipMockVideo([hostTrack]);
    setDocumentPipState(false, null);
    expect(isVideoPipSubtitleSupported()).toBe(false);
    setDocumentPipState(true, null);
    expect(isVideoPipSubtitleSupported({ vttCueCtor: null })).toBe(false);

    const listenerCountBefore = contentEventBus.listenerCount("clip:switch-start");
    const liveHarness = createCoordinatorHarness({
      video,
      snapshot: { state: "connected", sessionKind: "cc-translate" },
      activePrimaryItems: [{ from: 0, to: 3, content: "Live line" }],
      activeSecondaryItems: [{ from: 0, to: 3, content: "实时句子" }]
    });
    setDocumentPipState(true, video);
    video.dispatchEvent(new Event("enterpictureinpicture"));
    expect(tracks).toHaveLength(2);
    expect(tracks[1]!.mode).toBe("showing");
    expect(contentEventBus.listenerCount("clip:switch-start")).toBe(listenerCountBefore + 1);

    liveHarness.coordinator.dispose();

    expect(tracks[1]!.mode).toBe("disabled");
    expect(tracks[1]!.getCueSnapshot()).toHaveLength(0);
    expect(hostTrack.mode).toBe("showing");
    expect(contentEventBus.listenerCount("clip:switch-start")).toBe(listenerCountBefore);

    contentEventBus.emit("clip:switch-start", {
      url: "https://www.bilibili.com/video/BV1afterDispose",
      signature: "BV1afterDispose:1",
      runId: 9
    });
    liveHarness.coordinator.onPresenterEvent({ kind: "subtitle-ready" });
    await Promise.resolve();
    expect(liveHarness.applyResumeChoice).not.toHaveBeenCalled();
  });

  it("播放器实时字幕活跃时 PiP 仅消费独立副轨槽位不回退或混入 clip.secondarySubtitleBody，且活跃态忽略 processing-switch", async () => {
    const { video, tracks } = createPipMockVideo();
    const harness = createCoordinatorHarness({
      video,
      snapshot: { state: "connected", sessionKind: "cc-translate", targetLang: "zh", displayMode: "bilingual" },
      activePrimaryItems: [{ from: 0, to: 4, content: "Hello PiP" }],
      activeSecondaryItems: null,
      clip: {
        subtitleFetchState: "ready",
        selectedSubtitleId: "en",
        subtitleBody: [{ from: 0, to: 4, content: "Hello PiP" }],
        secondarySubtitleBody: [{ from: 0, to: 4, content: "文摘面板日文副轨" }]
      },
      settings: {
        bilingualSubtitles: true,
        liveInterpretTargetLang: "zh",
        liveInterpretDisplayMode: "bilingual",
        bilingualDisplayOrder: "original-first"
      }
    });
    track(harness.coordinator);

    harness.coordinator.onUserModeApplied({ kind: "bilingual", targetLang: "zh" });
    harness.coordinator.onInterpretStateChange(
      harness.setSnapshot({ state: "connected", sessionKind: "cc-translate" })
    );

    setDocumentPipState(true, video);
    video.dispatchEvent(new Event("enterpictureinpicture"));

    const managed = tracks[0]!;
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual(["Hello PiP"]);

    harness.setActiveItems(
      [{ from: 0, to: 4, content: "Hello PiP" }],
      [{ from: 0, to: 4, content: "播放器独立中文译文" }]
    );
    harness.coordinator.sync();
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual(["Hello PiP\n播放器独立中文译文"]);

    await triggerSubtitleSessionBoundary("processing-switch");
    harness.setClip({
      secondarySubtitleBody: [{ from: 0, to: 4, content: "文摘面板切换法文副轨" }]
    });
    harness.coordinator.onPresenterEvent({ kind: "secondary-subtitle-ready" });

    expect(harness.coordinator.getExternalFollowState()).toEqual({
      active: false,
      sessionKind: "idle"
    });
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual(["Hello PiP\n播放器独立中文译文"]);
  });

  it("同语种 ASR 短路态在 PiP 仅渲染原文，且无用户显式选择时跨集续播沿用设置中的 liveInterpretTargetLang", async () => {
    const { video, tracks } = createPipMockVideo();
    setDocumentPipState(true, video);

    const harness = createCoordinatorHarness({
      video,
      snapshot: {
        state: "connected",
        sessionKind: "asr",
        sourceLan: "asr-zh",
        targetLang: "en",
        displayMode: "translation",
        translationSkipped: true,
        hasNativeTracks: false,
        nativeTracks: []
      },
      activePrimaryItems: [
        { from: 0, to: 4, content: "中文原文字幕第一句。" },
        { from: 4, to: 8, content: "中文原文字幕第二句。" }
      ],
      activeSecondaryItems: [{ from: 0, to: 4, content: "Residual English" }],
      clip: {
        subtitleFetchState: "ready",
        selectedSubtitleId: "asr",
        subtitleBody: [{ from: 0, to: 4, content: "中文原文字幕第一句。" }],
        secondarySubtitleBody: []
      },
      settings: {
        liveInterpretTargetLang: "zh",
        liveInterpretDisplayMode: "bilingual"
      }
    });
    track(harness.coordinator);
    harness.coordinator.onInterpretStateChange(
      harness.setSnapshot({
        state: "connected",
        sessionKind: "asr",
        translationSkipped: true
      })
    );

    const managed = tracks[0]!;
    expect(managed.mode).toBe("showing");
    expect(managed.getCueSnapshot().map((c) => c.text)).toEqual([
      "中文原文字幕第一句。",
      "中文原文字幕第二句。"
    ]);

    contentEventBus.emit("clip:switch-start", {
      url: "https://www.bilibili.com/video/BV1pipShortCircuit?p=2",
      signature: "BV1pipShortCircuit:2",
      runId: 2
    });
    expect(managed.getCueSnapshot()).toHaveLength(0);

    harness.setSnapshot({
      state: "idle",
      sessionKind: "idle",
      translationSkipped: false,
      hasNativeTracks: true,
      nativeTracks: [{ id: "p2-en", lan: "en-US", label: "English", isAuto: false }]
    });
    harness.setClip({
      subtitleFetchState: "ready",
      selectedSubtitleId: "p2-en",
      subtitleBody: [{ from: 0, to: 5, content: "Next clip English line" }]
    });
    harness.coordinator.onPresenterEvent({ kind: "subtitle-ready" });

    await vi.waitFor(() => expect(harness.applyResumeChoice).toHaveBeenCalledTimes(1));
    expect(harness.resumeChoices[0]).toEqual({
      kind: "translation",
      targetLang: "zh"
    });
  });
});
