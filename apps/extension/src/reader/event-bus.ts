// BILISCRIPT_DUAL_INSTANCE_STATEFUL
import { logWarn } from "@biliscript/core/shared/logging";
import type { KnownSettings } from "@biliscript/core/settings/defaults";
import type { ReaderScriptTab } from "@biliscript/reader/state/tab-state";
import type { SettingsUiTarget } from "@biliscript/reader/ui/settings/sections";

export type ContentSeamCapabilities = {
  saveSettings(changes: Partial<KnownSettings>): Promise<void>;
};

export type ReaderPresenterEvent =
  | { kind: "reset" }
  | { kind: "rerender" }
  | { kind: "subtitle-ready" }
  | { kind: "secondary-subtitle-ready" }
  | { kind: "segmentation-updated" }
  | { kind: "asr-preview-updated" }
  | { kind: "notice"; text: string | number | null };

export type ReaderPresenterHandler = (event: ReaderPresenterEvent) => void;

export type UiSettingsTarget = SettingsUiTarget;

export type UiCommandArgs =
  | [name: "project-tab", payload: { tab: ReaderScriptTab }]
  | [name: "open-settings", payload?: { target?: UiSettingsTarget }];

export type UiCommandDispatchArgs =
  | [name: "project-tab", payload: { tab: ReaderScriptTab }]
  | [name: "open-settings", payload: { target?: UiSettingsTarget } | undefined];

export type UiCommandName = UiCommandArgs[0];
export type UiCommandHandler = (...args: UiCommandDispatchArgs) => void;

type SubtitleRefreshHandler = (options?: { forceRefresh?: boolean; manualAsr?: boolean }) => unknown;
type TabIntentHandler = (tab: ReaderScriptTab) => void;
type ChatTabOutsideClickHandler = (event: MouseEvent) => void;
type SessionStopHandler = (reason?: "takeover") => void;
type ManualReaderInteractionHandler = (durationMs?: number) => void;
type ReadingViewPlaybackSyncHandler = (forceScroll?: boolean, overrideTime?: number) => void;
type FlushReadingSubtitleHandler = (targetIndex: number) => boolean;

interface ReaderSeamHandlerMap extends ContentSeamCapabilities {
  subtitleRefresh: SubtitleRefreshHandler;
  uiCommand: UiCommandHandler;
  tabIntent: TabIntentHandler;
  chatTabOutsideClick: ChatTabOutsideClickHandler;
  liveCompanionStop: SessionStopHandler;
  noteManualReaderInteraction: ManualReaderInteractionHandler;
  syncReadingViewPlayback: ReadingViewPlaybackSyncHandler;
  flushReadingSubtitleToIndex: FlushReadingSubtitleHandler;
}

type ReaderSeamMethod = keyof ReaderSeamHandlerMap;

interface ReaderSeamDeclaration {
  policy: "throw" | "noop" | "noop-warn";
  owner: string;
}

export const READER_SEAM_METHODS = Object.freeze({
  subtitleRefresh: { policy: "noop", owner: "subtitle/fetcher" },
  saveSettings: { policy: "noop-warn", owner: "entry/content" },
  uiCommand: { policy: "noop-warn", owner: "ui/ui-renderer" },
  tabIntent: { policy: "noop-warn", owner: "reader/script-tab-activation" },
  chatTabOutsideClick: { policy: "noop-warn", owner: "reader/chat/tab" },
  liveCompanionStop: { policy: "noop", owner: "live/live-companion-session" },
  noteManualReaderInteraction: { policy: "throw", owner: "reader/lifecycle" },
  syncReadingViewPlayback: { policy: "throw", owner: "reader/lifecycle" },
  flushReadingSubtitleToIndex: { policy: "throw", owner: "reader/lifecycle" }
} as const satisfies Record<ReaderSeamMethod, ReaderSeamDeclaration>);

const CONTENT_CAPABILITY_METHODS = ["saveSettings"] as const;

export const READER_PORT_METHODS = Object.freeze([
  "noteManualReaderInteraction",
  "syncReadingViewPlayback",
  "flushReadingSubtitleToIndex"
] as const);

export type ReaderPortImpls = {
  noteManualReaderInteraction: ManualReaderInteractionHandler;
  syncReadingViewPlayback: ReadingViewPlaybackSyncHandler;
  flushReadingSubtitleToIndex: FlushReadingSubtitleHandler;
};

interface ReaderBusSlots {
  readers: ReaderPresenterHandler[];
  handlers: Partial<ReaderSeamHandlerMap>;
  warnedMissing: Set<ReaderSeamMethod>;
  autoAsrOnOpenSuppressed?: boolean;
}

const READER_BUS_SLOT_KEY = "__BILISCRIPT_READER_BUS__";

declare global {
  var __BILISCRIPT_READER_BUS__: ReaderBusSlots | undefined;
}

function readerBusSlots(): ReaderBusSlots {
  let slots = globalThis[READER_BUS_SLOT_KEY];
  if (!slots || !Array.isArray(slots.readers)) {
    slots = { readers: [], handlers: {}, warnedMissing: new Set() };
    globalThis[READER_BUS_SLOT_KEY] = slots;
  }
  if (!slots.handlers) {
    slots.handlers = {};
  }
  if (!slots.warnedMissing) {
    slots.warnedMissing = new Set();
  }
  return slots;
}

export function subscribeReaderPresenter(handler: ReaderPresenterHandler) {
  if (typeof handler !== "function") {
    return () => {};
  }
  const { readers } = readerBusSlots();
  if (readers.indexOf(handler) === -1) {
    readers.push(handler);
  }
  return function unsubscribeReaderPresenter() {
    const index = readers.indexOf(handler);
    if (index !== -1) {
      readers.splice(index, 1);
    }
  };
}

export function notifyReaderPresenter(event: ReaderPresenterEvent) {
  for (const handler of readerBusSlots().readers.slice()) {
    try {
      handler(event);
    } catch (error) {
      logWarn("[BILISCRIPT] reader presenter handler failed", { kind: event.kind, error });
    }
  }
}

function setSeamHandler<M extends ReaderSeamMethod>(
  method: M,
  handler: ReaderSeamHandlerMap[M] | null
): void {
  const slots = readerBusSlots();
  if (typeof handler === "function") {
    slots.handlers[method] = handler;
  } else {
    delete slots.handlers[method];
  }
}

function assertExactCoverage(
  kind: string,
  expected: readonly ReaderSeamMethod[],
  impls: Record<string, unknown>
): void {
  const missing = expected.filter((name) => typeof impls[name] !== "function");
  if (missing.length > 0) {
    throw new Error(`[BILISCRIPT] ${kind}缺少方法：${missing.join(", ")}`);
  }
  const expectedSet = new Set<string>(expected);
  const unknown = Object.keys(impls).filter((name) => !expectedSet.has(name));
  if (unknown.length > 0) {
    throw new Error(`[BILISCRIPT] ${kind}含未知方法：${unknown.join(", ")}（方法集见 READER_SEAM_METHODS）`);
  }
}

function assertNotRegistered(kind: string, methods: readonly ReaderSeamMethod[]): void {
  const { handlers } = readerBusSlots();
  const already = methods.filter((name) => typeof handlers[name] === "function");
  if (already.length > 0) {
    throw new Error(`[BILISCRIPT] ${kind}重复注册：${already.join(", ")}`);
  }
}

export function registerContentCapabilities(impls: ContentSeamCapabilities): void {
  if (!impls || typeof impls !== "object") {
    throw new Error("[BILISCRIPT] reader 能力槽注册缺少实现表。");
  }
  assertNotRegistered("reader 能力槽", CONTENT_CAPABILITY_METHODS);
  assertExactCoverage("reader 能力槽注册", CONTENT_CAPABILITY_METHODS, impls);
  for (const method of CONTENT_CAPABILITY_METHODS) {
    setSeamHandler(method, impls[method]);
  }
}

export function registerReaderPorts(impls: ReaderPortImpls): void {
  if (!impls || typeof impls !== "object") {
    throw new Error("[BILISCRIPT] reader 端口注册缺少实现表。");
  }
  assertNotRegistered("reader 端口", READER_PORT_METHODS);
  assertExactCoverage("reader 端口注册", READER_PORT_METHODS, impls);
  setSeamHandler("noteManualReaderInteraction", impls.noteManualReaderInteraction);
  setSeamHandler("syncReadingViewPlayback", impls.syncReadingViewPlayback);
  setSeamHandler("flushReadingSubtitleToIndex", impls.flushReadingSubtitleToIndex);
}

function resolveSeamHandler<M extends ReaderSeamMethod>(
  method: M
): ReaderSeamHandlerMap[M] | null {
  const slots = readerBusSlots();
  const handler: ReaderSeamHandlerMap[M] | undefined = slots.handlers[method];
  if (typeof handler === "function") {
    return handler;
  }
  const { policy, owner } = READER_SEAM_METHODS[method];
  if (policy === "throw") {
    throw new Error(`[BILISCRIPT] reader seam 方法 ${method} 未注册（应由 ${owner} 注册）。`);
  }
  if (policy === "noop-warn" && !slots.warnedMissing.has(method)) {
    slots.warnedMissing.add(method);
    logWarn(`[BILISCRIPT] reader seam 方法 ${method} 未注册（${owner} 尚未注册），按 no-op 处理`);
  }
  return null;
}

function requireSeamHandler<M extends ReaderSeamMethod>(
  method: M
): NonNullable<ReaderSeamHandlerMap[M]> {
  const handler = resolveSeamHandler(method);
  if (!handler) {
    throw new Error(`[BILISCRIPT] reader seam 方法 ${method} 未注册（应由 ${READER_SEAM_METHODS[method].owner} 注册）。`);
  }
  return handler;
}

export function subscribeSubtitleRefresh(handler: SubtitleRefreshHandler) {
  if (typeof handler !== "function") {
    return () => {};
  }
  const slots = readerBusSlots();
  if (typeof slots.handlers.subtitleRefresh !== "function") {
    slots.handlers.subtitleRefresh = handler;
  }
  return function unsubscribeSubtitleRefresh() {
    if (readerBusSlots().handlers.subtitleRefresh === handler) {
      delete readerBusSlots().handlers.subtitleRefresh;
    }
  };
}

export function requestSubtitleRefresh(options?: { forceRefresh?: boolean; manualAsr?: boolean }): Promise<unknown> {
  const handler = resolveSeamHandler("subtitleRefresh");
  if (!handler) {
    return Promise.resolve(undefined);
  }
  try {
    return Promise.resolve(handler(options));
  } catch (error) {
    logWarn("[BILISCRIPT] subtitle refresh handler failed", { error });
    return Promise.resolve(undefined);
  }
}

export async function persistReaderSettingsThroughSeam(patch: Partial<KnownSettings>) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch) || Object.keys(patch).length === 0) {
    return;
  }
  const handler = resolveSeamHandler("saveSettings");
  if (!handler) {
    return;
  }
  try {
    await handler(patch);
  } catch (error) {
    logWarn("[BILISCRIPT] reader settings persist handler failed", { error });
  }
}

export function subscribeUiCommand(handler: UiCommandHandler) {
  setSeamHandler("uiCommand", typeof handler === "function" ? handler : null);
}

export function requestUiCommand(...args: UiCommandArgs) {
  const handler = resolveSeamHandler("uiCommand");
  if (!handler) {
    return;
  }
  try {
    if (args[0] === "project-tab") {
      handler("project-tab", args[1]);
    } else if (args[0] === "open-settings") {
      handler("open-settings", args[1]);
    }
  } catch (error) {
    logWarn("[BILISCRIPT] ui command handler failed", { name: args[0], error });
  }
}

export function subscribeTabIntent(handler: TabIntentHandler) {
  setSeamHandler("tabIntent", typeof handler === "function" ? handler : null);
}

export function reportTabIntent(tab: ReaderScriptTab) {
  const handler = resolveSeamHandler("tabIntent");
  if (!handler) {
    return;
  }
  try {
    handler(tab);
  } catch (error) {
    logWarn("[BILISCRIPT] tab intent handler failed", { tab, error });
  }
}

export function setChatTabOutsideClickHandler(handler: ChatTabOutsideClickHandler | null): void {
  setSeamHandler("chatTabOutsideClick", typeof handler === "function" ? handler : null);
}

export function dispatchChatTabOutsideClick(event: MouseEvent): void {
  const handler = resolveSeamHandler("chatTabOutsideClick");
  if (!handler) {
    return;
  }
  try {
    handler(event);
  } catch (error) {
    logWarn("[BILISCRIPT] chat tab outside-click handler failed", { error });
  }
}

export function setLiveCompanionStopHandler(handler: SessionStopHandler | null): void {
  setSeamHandler("liveCompanionStop", typeof handler === "function" ? handler : null);
}

export function requestLiveCompanionStop(reason?: "takeover"): void {
  const handler = resolveSeamHandler("liveCompanionStop");
  if (!handler) {
    return;
  }
  try {
    handler(reason);
  } catch (error) {
    logWarn("[BILISCRIPT] liveCompanionStop handler failed", { error });
  }
}

export function setAutoAsrOnOpenSuppressed(suppressed: boolean): void {
  readerBusSlots().autoAsrOnOpenSuppressed = Boolean(suppressed);
}

export function isAutoAsrOnOpenSuppressed(): boolean {
  return readerBusSlots().autoAsrOnOpenSuppressed === true;
}

export const readerPorts: ReaderPortImpls = {
  noteManualReaderInteraction(...args) {
    requireSeamHandler("noteManualReaderInteraction")(...args);
  },
  syncReadingViewPlayback(...args) {
    requireSeamHandler("syncReadingViewPlayback")(...args);
  },
  flushReadingSubtitleToIndex(...args) {
    return requireSeamHandler("flushReadingSubtitleToIndex")(...args);
  }
};
