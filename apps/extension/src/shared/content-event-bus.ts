// BILISCRIPT_DUAL_INSTANCE_STATEFUL
import { createDisposableContext, type DisposableContext } from "./disposable-context.js";
import {
  createTypedEventBus,
  type EventSubscribeOptions,
  type TypedEventBus
} from "@biliscript/core/shared/typed-event-bus";

export interface ClipSwitchStartEvent {
  url: string;
  signature: string;
  runId: number;
}

export interface ClipSwitchSettledEvent {
  url: string;
  signature: string;
}

export interface HostUrlChangeEvent {
  url: string;
}

export interface OfflineAsrStatusChangedEvent {
  readonly modelId?: string;
  readonly source?: "probe" | "panel" | "banner";
}

export interface ChatHistoryPrunedEvent {
  readonly removedIds: readonly string[];
  readonly detachedCurrent: boolean;
}

export interface SidePanelStateChangedEvent {
  readonly open: boolean;
}

export interface ContentEventMap {
  "subtitle:status-phase": string;
  "reader:closed": void;
  "host:url-change": HostUrlChangeEvent;
  "clip:switch-start": ClipSwitchStartEvent;
  "clip:switch-settled": ClipSwitchSettledEvent;
  "offline-asr:status-changed": OfflineAsrStatusChangedEvent;
  "chat:history-pruned": ChatHistoryPrunedEvent;
  "side-panel:state-changed": SidePanelStateChangedEvent;
}

interface ContentEventBusSlot {
  bus: TypedEventBus<ContentEventMap>;
  lastSubtitleStatusPhase: string;
  clipScope: DisposableContext;
}

interface SubtitleStatusBusBackendBridge {
  publish(phase: string): void;
  getPhase(): string;
  subscribe(listener: (phase: string) => void, options?: EventSubscribeOptions): () => void;
}

const CONTENT_EVENT_BUS_SLOT_KEY = "__BILISCRIPT_EVENT_BUS__";

declare global {
  var __BILISCRIPT_EVENT_BUS__: ContentEventBusSlot | undefined;
  var __BILISCRIPT_SUBTITLE_STATUS_BACKEND__: SubtitleStatusBusBackendBridge | undefined;
}

function getContentEventBusSlot(): ContentEventBusSlot {
  let slot = globalThis[CONTENT_EVENT_BUS_SLOT_KEY];
  if (!slot) {
    slot = {
      bus: createTypedEventBus<ContentEventMap>(),
      lastSubtitleStatusPhase: "",
      clipScope: createDisposableContext()
    };
    globalThis[CONTENT_EVENT_BUS_SLOT_KEY] = slot;
  }
  return slot;
}

const contentSubtitleStatusBackend: SubtitleStatusBusBackendBridge = {
  publish(phase: string): void {
    const next = String(phase || "");
    if (!next) {
      return;
    }
    const slot = getContentEventBusSlot();
    slot.lastSubtitleStatusPhase = next;
    slot.bus.emit("subtitle:status-phase", next);
  },
  getPhase(): string {
    return getContentEventBusSlot().lastSubtitleStatusPhase;
  },
  subscribe(listener: (phase: string) => void, options?: EventSubscribeOptions): () => void {
    return getContentEventBusSlot().bus.on("subtitle:status-phase", listener, options);
  }
};

function bindSubtitleStatusBackend(): void {
  globalThis.__BILISCRIPT_SUBTITLE_STATUS_BACKEND__ = contentSubtitleStatusBackend;
}

bindSubtitleStatusBackend();

export function getContentEventBus(): TypedEventBus<ContentEventMap> {
  bindSubtitleStatusBackend();
  return getContentEventBusSlot().bus;
}

export const contentEventBus: TypedEventBus<ContentEventMap> = {
  on(event, listener, options) {
    bindSubtitleStatusBackend();
    return getContentEventBusSlot().bus.on(event, listener, options);
  },
  once(event, listener, options) {
    bindSubtitleStatusBackend();
    return getContentEventBusSlot().bus.once(event, listener, options);
  },
  emit(event, ...args) {
    bindSubtitleStatusBackend();
    return getContentEventBusSlot().bus.emit(event, ...args);
  },
  listenerCount(event) {
    bindSubtitleStatusBackend();
    return getContentEventBusSlot().bus.listenerCount(event);
  },
  clear() {
    bindSubtitleStatusBackend();
    getContentEventBusSlot().bus.clear();
  }
};

export function getLastSubtitleStatusPhase(): string {
  bindSubtitleStatusBackend();
  return getContentEventBusSlot().lastSubtitleStatusPhase;
}

export function setLastSubtitleStatusPhase(phase: string): void {
  bindSubtitleStatusBackend();
  getContentEventBusSlot().lastSubtitleStatusPhase = phase;
}

export function getCurrentClipScope(): DisposableContext {
  const slot = getContentEventBusSlot();
  if (slot.clipScope.isDisposed()) {
    slot.clipScope = createDisposableContext();
  }
  return slot.clipScope;
}

export function resetClipScope(): DisposableContext {
  const slot = getContentEventBusSlot();
  slot.clipScope.dispose();
  slot.clipScope = createDisposableContext();
  return slot.clipScope;
}
