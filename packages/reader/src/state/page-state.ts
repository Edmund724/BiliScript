// BILISCRIPT_DUAL_INSTANCE_STATEFUL
import { DEFAULT_SETTINGS, type DetachedWindowMode, type Settings } from "@biliscript/core/settings/defaults";
import type { AsrChunkRecord, AsrRetryChunk } from "@biliscript/core/asr/protocol";
import { logWarnAlways } from "@biliscript/core/shared/logging";
import { detectActiveSite, type BiliContentKind, type SiteId, type YoutubeBroadcastPhase } from "../shared/site.js";
import type {
  ChapterItem,
  DanmakuDigest,
  DanmakuStatus,
  HotComment,
  HotCommentsStatus,
  NoSubtitleReason,
  SubtitleBodyItem,
  SubtitleFetchState,
  SubtitleOption,
  SubtitleTrack,
  SubtitleTrackOrigin,
  VideoTagsStatus
} from "@biliscript/core/shared/video-dto";

export type { BiliContentKind, SiteId, YoutubeBroadcastPhase } from "../shared/site.js";

export type {
  ChapterItem,
  DanmakuDigest,
  DanmakuStatus,
  HotComment,
  HotCommentsStatus,
  NoSubtitleReason,
  SubtitleBodyItem,
  SubtitleFetchState,
  SubtitleOption,
  SubtitleTrack,
  SubtitleTrackOrigin,
  VideoTagsStatus
} from "@biliscript/core/shared/video-dto";

export type SecondarySubtitleState = "idle" | "loading" | "ready" | "error";

export interface SecondarySubtitle {
  id: string;
  url: string;
  body: SubtitleBodyItem[];
  state: SecondarySubtitleState;
}

export function emptySecondarySubtitle(): SecondarySubtitle {
  return { id: "", url: "", body: [], state: "idle" };
}

export interface AsrRetryData {
  records: AsrChunkRecord[];
  chunks: AsrRetryChunk[];
}

export interface AsrPartialNotice {
  message: string;
  failedChunks: number;
  retryId?: string;
}

export interface AsrPartialResult extends AsrPartialNotice {
  local?: AsrRetryData & { cacheKey: string };
}

export interface ReaderAsrPreviewChunkMeta {
  index: number;
  startSec: number;
  durationSec: number;
  overlapLeadSec?: number;
}

export interface ReaderAsrPreviewIsland {
  startChunkIndex: number;
  endChunkIndex: number;
  startSec: number;
  endSec: number;
  items: SubtitleBodyItem[];
  itemStartOffset: number;
  itemEndOffset: number;
}

export interface ReaderAsrPreviewSession {
  runId: number;
  clipKey: string;
  plan: { firstChunkSeconds: number; chunkSeconds: number };
  knownChunks: Record<number, ReaderAsrPreviewChunkMeta>;
  maxKnownChunkIndex: number;
  slicingCompleted: boolean;
  totalChunks: number | null;
  completedChunkIndices: number[];
  coveredDurationSec: number;
  islands: ReaderAsrPreviewIsland[];
  segmentedPreviewItems: SubtitleBodyItem[];
  detectedTrackLan?: string;
}

export type ReaderShellState = "closed" | "entering" | "open" | "exiting";

type ReaderBusinessState = {
  readonly readingViewOpen: boolean;
  readonly readingDetached: boolean;
  readingDetachedMode: DetachedWindowMode | null;
  readingTheme: string;
  readingThemeMode: string;
  readingPalette: string;
  readingSettingsExpanded: boolean;
  readingActiveSubtitleIndex: number;
  readingActiveChapterIndex: number;
  readingNextScrollBehavior: string;
  readingViewReady: boolean;
};

type ReaderInternalState = {
  readingShellState: ReaderShellState;
  readingVideoEl: HTMLVideoElement | null;
  readingDocumentClickBound: boolean;
};

type ReaderSetters = {
  setDetachedMode(value: DetachedWindowMode | null): void;
  setTheme(value: string): void;
  setThemeMode(value: string): void;
  setPalette(value: string): void;
  setSettingsExpanded(value: boolean): void;
  setActiveSubtitleIndex(value: number): void;
  setActiveChapterIndex(value: number): void;
  setNextScrollBehavior(value: string): void;
  setViewReady(value: boolean): void;
};

export type ReaderState = Readonly<ReaderBusinessState> & ReaderInternalState & ReaderSetters;
type ReaderStateWritable = ReaderBusinessState & ReaderInternalState & ReaderSetters;

type StripPrefix<K extends string, Prefix extends string> =
  Prefix extends ""
    ? K
    : K extends `${Prefix}${infer Rest}`
      ? Rest
      : K;

type SetterName<K extends string, Prefix extends string> =
  StripPrefix<K, Prefix> extends ""
    ? never
    : `set${Capitalize<StripPrefix<K, Prefix>>}`;

type AutoSetters<
  T extends object,
  Skip extends keyof T,
  Prefix extends string = ""
> = {
  [K in Exclude<keyof T & string, Skip> as T[K] extends (...args: never[]) => unknown
    ? never
    : SetterName<K, Prefix>]: (value: T[K]) => void;
};

function bindAutoSetters<
  T extends object,
  const Skip extends readonly (keyof NoInfer<T> & string)[],
  const Prefix extends string = ""
>(
  target: T,
  skip: Skip,
  stripPrefix?: Prefix
): T & AutoSetters<T, Skip[number], Prefix> {
  const skipSet = new Set<string>(skip);
  const prefix = stripPrefix ?? "";
  for (const prop of Object.keys(target)) {
    if (skipSet.has(prop) || typeof Reflect.get(target, prop) === "function") {
      continue;
    }
    const base = prefix && prop.startsWith(prefix) ? prop.slice(prefix.length) : prop;
    const firstChar = base[0];
    if (!firstChar) {
      continue;
    }
    Reflect.set(target, "set" + firstChar.toUpperCase() + base.slice(1), function (this: object, value: unknown) {
      Reflect.set(this, prop, value);
    });
  }
  return target as T & AutoSetters<T, Skip[number], Prefix>;
}

const localReaderState = bindAutoSetters(
  {
    readingShellState: "closed" as ReaderShellState,
    get readingViewOpen() { return this.readingShellState === "open"; },
    get readingDetached() { return this.readingDetachedMode !== null; },
    readingDetachedMode: null as DetachedWindowMode | null,
    readingTheme: "light",
    readingThemeMode: "bilibili",
    readingPalette: "flyme",
    readingSettingsExpanded: false,
    readingActiveSubtitleIndex: -1,
    readingActiveChapterIndex: -1,
    readingNextScrollBehavior: "smooth",
    readingVideoEl: null as HTMLVideoElement | null,
    readingDocumentClickBound: false,
    readingViewReady: false
  },
  ["readingShellState", "readingViewOpen", "readingDetached", "readingVideoEl", "readingDocumentClickBound"],
  "reading"
) satisfies ReaderStateWritable;

type ClipBusinessState = {
  site: SiteId;
  currentUrl: string;
  fetchRunId: number;
  acquisitionVersion: number;
  processingVersion: number;
  bvid: string;
  aid: string;
  cid: string;
  contentKind: BiliContentKind;
  epId: string;
  seasonId: string;
  isPreview: boolean;
  cidSource: string;
  pageIndex: number;
  pageCount: number;
  pageTitle: string;
  videoDuration: number;
  description: string;
  title: string;
  coverUrl: string;
  author: string;
  authorMid: string;
  uploadDate: string;
  tags: string[];
  tagsStatus: VideoTagsStatus;
  youtubeIsLiveNow: boolean;
  youtubeBroadcastPhase: YoutubeBroadcastPhase;
  youtubeIsPrivate: boolean;
  youtubeIsUnlisted: boolean;
  youtubePlayabilityStatus: string;
  youtubePlayabilityReason: string;
  subtitles: SubtitleOption[];
  selectedSubtitleId: string;
  selectedSubtitleUrl: string;
  selectedSubtitleLang: string;
  subtitleTrackIsManual: boolean;
  rawSubtitleBody: SubtitleBodyItem[];
  subtitleBody: SubtitleBodyItem[];
  aiSubtitleBody: SubtitleBodyItem[];
  asrPreviewSession: ReaderAsrPreviewSession | null;
  asrPartial: AsrPartialResult | null;
  subtitleFetchState: SubtitleFetchState;
  noSubtitleReason: NoSubtitleReason;
  noSubtitleDetail: string;
  secondarySubtitle: SecondarySubtitle;
  chapters: ChapterItem[];
  hotComments: HotComment[];
  hotCommentsStatus: HotCommentsStatus;
  hotCommentsNotice: string;
  danmakuDigest: DanmakuDigest | null;
  danmakuStatus: DanmakuStatus;
  danmakuNotice: string;
  markdown: string;
  srt: string;
  txt: string;
  currentClipSignature: string;
};

type ClipSetters = {
  setSite(value: SiteId): void;
  setCurrentUrl(value: string): void;
  setFetchRunId(value: number): void;
  advanceSubtitleVersions(scope?: "both" | "processing"): { acquisitionVersion: number; processingVersion: number };
  setBvid(value: string): void;
  setAid(value: string): void;
  setCid(value: string): void;
  setContentKind(value: BiliContentKind): void;
  setEpId(value: string): void;
  setSeasonId(value: string): void;
  setIsPreview(value: boolean): void;
  setCidSource(value: string): void;
  setPageIndex(value: number): void;
  setPageCount(value: number): void;
  setPageTitle(value: string): void;
  setVideoDuration(value: number): void;
  setDescription(value: string): void;
  setTitle(value: string): void;
  setCoverUrl(value: string): void;
  setAuthor(value: string): void;
  setAuthorMid(value: string): void;
  setUploadDate(value: string): void;
  setTags(value: string[]): void;
  setTagsStatus(value: VideoTagsStatus): void;
  setYoutubeIsLiveNow(value: boolean): void;
  setYoutubeBroadcastPhase(value: YoutubeBroadcastPhase): void;
  setYoutubeIsPrivate(value: boolean): void;
  setYoutubeIsUnlisted(value: boolean): void;
  setYoutubePlayabilityStatus(value: string): void;
  setYoutubePlayabilityReason(value: string): void;
  setSubtitles(value: SubtitleOption[]): void;
  setSelectedSubtitleId(value: string): void;
  setSelectedSubtitleUrl(value: string): void;
  setSelectedSubtitleLang(value: string): void;
  setSubtitleTrackIsManual(value: boolean): void;
  setRawSubtitleBody(value: SubtitleBodyItem[]): void;
  setSubtitleBody(value: SubtitleBodyItem[]): void;
  setAiSubtitleBody(value: SubtitleBodyItem[]): void;
  setAsrPreviewSession(value: ReaderAsrPreviewSession | null): void;
  setAsrPartial(value: AsrPartialResult | null): void;
  setSubtitleFetchState(value: SubtitleFetchState): void;
  setNoSubtitleReason(value: NoSubtitleReason): void;
  setNoSubtitleDetail(value: string): void;
  markSecondarySubtitleLoading(value: { id: string; url: string }): void;
  applySecondarySubtitle(value: { id: string; url: string; body: SubtitleBodyItem[] }): void;
  markSecondarySubtitleError(target?: { id: string; url: string }): void;
  clearSecondarySubtitle(): void;
  setChapters(value: ChapterItem[]): void;
  setHotComments(value: HotComment[]): void;
  setHotCommentsStatus(value: HotCommentsStatus): void;
  setHotCommentsNotice(value: string): void;
  setDanmakuDigest(value: DanmakuDigest | null): void;
  setDanmakuStatus(value: DanmakuStatus): void;
  setDanmakuNotice(value: string): void;
  setMarkdown(value: string): void;
  setSrt(value: string): void;
  setTxt(value: string): void;
  setCurrentClipSignature(value: string): void;
};

export type ClipState = Readonly<ClipBusinessState> & ClipSetters;
type ClipStateWritable = ClipBusinessState & ClipSetters;

const DEFAULT_CONTENT_KIND: BiliContentKind = "ugc";
const DEFAULT_YOUTUBE_BROADCAST_PHASE: YoutubeBroadcastPhase = "vod";
const INITIAL_ASR_PREVIEW_SESSION: ReaderAsrPreviewSession | null = null;
const INITIAL_ASR_PARTIAL: AsrPartialResult | null = null;
const INITIAL_DANMAKU_DIGEST: DanmakuDigest | null = null;
const DEFAULT_DANMAKU_STATUS: DanmakuStatus = "empty";
const emptySubtitleBody = (): SubtitleBodyItem[] => [];

const localClipTarget = {
  site: detectActiveSite(),
  currentUrl: typeof location !== "undefined" ? location.href : "",
  fetchRunId: 0,
  acquisitionVersion: 0,
  processingVersion: 0,
  bvid: "",
  aid: "",
  cid: "",
  contentKind: DEFAULT_CONTENT_KIND,
  epId: "",
  seasonId: "",
  isPreview: false,
  cidSource: "",
  pageIndex: 1,
  pageCount: 0,
  pageTitle: "",
  videoDuration: 0,
  description: "",
  title: "",
  coverUrl: "",
  author: "",
  authorMid: "",
  uploadDate: "",
  tags: [] as string[],
  tagsStatus: (detectActiveSite() === "youtube" ? "unsupported" : "empty") as VideoTagsStatus,
  youtubeIsLiveNow: false,
  youtubeBroadcastPhase: DEFAULT_YOUTUBE_BROADCAST_PHASE,
  youtubeIsPrivate: false,
  youtubeIsUnlisted: false,
  youtubePlayabilityStatus: "",
  youtubePlayabilityReason: "",
  subtitles: [] as SubtitleOption[],
  selectedSubtitleId: "",
  selectedSubtitleUrl: "",
  selectedSubtitleLang: "",
  subtitleTrackIsManual: false,
  rawSubtitleBody: emptySubtitleBody(),
  subtitleBody: [] as SubtitleBodyItem[],
  aiSubtitleBody: emptySubtitleBody(),
  asrPreviewSession: INITIAL_ASR_PREVIEW_SESSION,
  asrPartial: INITIAL_ASR_PARTIAL,
  subtitleFetchState: "idle" as SubtitleFetchState,
  noSubtitleReason: null as NoSubtitleReason,
  noSubtitleDetail: "",
  secondarySubtitle: emptySecondarySubtitle(),
  chapters: [] as ChapterItem[],
  hotComments: [] as HotComment[],
  hotCommentsStatus: "empty" as HotCommentsStatus,
  hotCommentsNotice: "",
  danmakuDigest: INITIAL_DANMAKU_DIGEST,
  danmakuStatus: DEFAULT_DANMAKU_STATUS,
  danmakuNotice: "",
  markdown: "",
  srt: "",
  txt: "",
  currentClipSignature: "",
  advanceSubtitleVersions(scope: "both" | "processing" = "both") {
    if (scope === "both") {
      this.acquisitionVersion += 1;
      this.asrPartial = null;
    }
    this.processingVersion += 1;
    return {
      acquisitionVersion: this.acquisitionVersion,
      processingVersion: this.processingVersion
    };
  },
  markSecondarySubtitleLoading({ id, url }: { id: string; url: string }) {
    this.secondarySubtitle = { id, url, body: [], state: "loading" };
  },
  applySecondarySubtitle({ id, url, body }: { id: string; url: string; body: SubtitleBodyItem[] }) {
    this.secondarySubtitle = { id, url, body, state: "ready" };
  },
  markSecondarySubtitleError(target?: { id: string; url: string }) {
    this.secondarySubtitle = target
      ? { id: target.id, url: target.url, body: [], state: "error" }
      : { ...this.secondarySubtitle, body: [], state: "error" };
  },
  clearSecondarySubtitle() {
    this.secondarySubtitle = emptySecondarySubtitle();
  }
};

const localClipState = bindAutoSetters(
  localClipTarget,
  ["acquisitionVersion", "processingVersion", "secondarySubtitle"]
) satisfies ClipStateWritable;

type UiBusinessState = {
  uiEventsBound: boolean;
  runtimeEventsBound: boolean;
  settingsWatcherBound: boolean;
  normalPageStateGuardBound: boolean;
  urlWatcherStarted: boolean;
  statusText: string;
};

type UiSetters = {
  setEventsBound(value: boolean): void;
  setRuntimeEventsBound(value: boolean): void;
  setSettingsWatcherBound(value: boolean): void;
  setNormalPageStateGuardBound(value: boolean): void;
  setUrlWatcherStarted(value: boolean): void;
  setStatusText(value: string): void;
};

export type UiState = Readonly<UiBusinessState> & UiSetters;
type UiStateWritable = UiBusinessState & UiSetters;

const localUiTarget = {
  uiEventsBound: false,
  runtimeEventsBound: false,
  settingsWatcherBound: false,
  normalPageStateGuardBound: false,
  urlWatcherStarted: false,
  statusText: "准备就绪，点击“刷新抓取”开始。",
  setEventsBound(value: boolean) { this.uiEventsBound = value; }
};

const localUiState = bindAutoSetters(
  localUiTarget,
  ["uiEventsBound"]
) satisfies UiStateWritable;

export interface State {
  settings: Settings;
  reader: ReaderState;
  clip: ClipState;
  ui: UiState;
  setSettings(next: Settings): void;
  patchSettings(patch: Partial<Settings>): void;
}

const localState: State = {
  settings: { ...DEFAULT_SETTINGS },
  reader: localReaderState,
  clip: localClipState,
  ui: localUiState,
  setSettings(next) { this.settings = next; },
  patchSettings(patch) { this.settings = { ...this.settings, ...patch }; }
};

export type SubtitleSessionBoundaryReason = "clip-switch" | "source-track-switch" | "processing-switch";

export interface SubtitleSessionBoundarySnapshot {
  reason: SubtitleSessionBoundaryReason;
  acquisitionVersion: number;
  processingVersion: number;
}

export interface SubtitleSessionBoundaryHook {
  flush?: (reason: SubtitleSessionBoundaryReason) => Promise<void> | void;
  onAbortAndClear?: (snapshot: SubtitleSessionBoundarySnapshot) => void;
}

interface StateBundle {
  readerState: ReaderStateWritable;
  clipState: ClipStateWritable;
  uiState: UiStateWritable;
  state: State;
  sessionBoundaryHooks: Set<SubtitleSessionBoundaryHook>;
}

const STATE_SLOT_KEY = "__BILISCRIPT_STATE__";

declare global {
  var __BILISCRIPT_STATE__: StateBundle | undefined;
}

const stateBundle: StateBundle = (globalThis[STATE_SLOT_KEY] ??= {
  readerState: localReaderState,
  clipState: localClipState,
  uiState: localUiState,
  state: localState,
  sessionBoundaryHooks: new Set<SubtitleSessionBoundaryHook>()
});

export const state: State = stateBundle.state;
export const clipState = stateBundle.clipState;
export const uiState = stateBundle.uiState;

function getSessionBoundaryHooks(): Set<SubtitleSessionBoundaryHook> {
  return (stateBundle.sessionBoundaryHooks ??= new Set<SubtitleSessionBoundaryHook>());
}

export function registerSubtitleSessionBoundaryHooks(hook: SubtitleSessionBoundaryHook): () => void {
  const hooks = getSessionBoundaryHooks();
  hooks.add(hook);
  return () => {
    hooks.delete(hook);
  };
}

export async function triggerSubtitleSessionBoundary(
  reason: SubtitleSessionBoundaryReason
): Promise<{ acquisitionVersion: number; processingVersion: number }> {
  const hooks = [...getSessionBoundaryHooks()];
  const flushTasks: Promise<void>[] = [];
  for (const hook of hooks) {
    if (!hook.flush) continue;
    try {
      flushTasks.push(Promise.resolve(hook.flush(reason)));
    } catch {
    }
  }

  const scope = reason === "processing-switch" ? "processing" : "both";
  const versions = clipState.advanceSubtitleVersions(scope);
  const snapshot: SubtitleSessionBoundarySnapshot = {
    reason,
    acquisitionVersion: versions.acquisitionVersion,
    processingVersion: versions.processingVersion
  };

  for (const hook of hooks) {
    try {
      hook.onAbortAndClear?.(snapshot);
    } catch {
    }
  }

  await Promise.allSettled(flushTasks);
  return versions;
}

const READER_SHELL_TRANSITIONS: Record<ReaderShellState, readonly ReaderShellState[]> = {
  closed: ["entering", "open"],
  entering: ["open", "closed"],
  open: ["exiting", "closed"],
  exiting: ["closed", "open"]
};

export function isReaderViewOpen() {
  return state.reader.readingViewOpen;
}

export function getReaderShellState(): ReaderShellState {
  return state.reader.readingShellState;
}

export function transitionReaderShell(to: ReaderShellState): boolean {
  const from = state.reader.readingShellState;
  if (from === to) {
    return true;
  }
  if (!READER_SHELL_TRANSITIONS[from].includes(to)) {
    logWarnAlways(`[BILISCRIPT] 非法阅读壳状态迁移：${from} → ${to}，已拒绝`);
    return false;
  }
  state.reader.readingShellState = to;
  return true;
}
