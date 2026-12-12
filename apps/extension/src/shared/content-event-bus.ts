// BILISCRIPT_DUAL_INSTANCE_STATEFUL
import {
  createDisposableContext,
  createTypedEventBus,
  type DisposableContext,
  type TypedEventBus
} from "./typed-event-bus.js";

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

export interface ContentEventMap {
  "subtitle:status-phase": string;
  "reader:closed": void;
  "host:url-change": HostUrlChangeEvent;
  "clip:switch-start": ClipSwitchStartEvent;
  "clip:switch-settled": ClipSwitchSettledEvent;
  "offline-asr:status-changed": OfflineAsrStatusChangedEvent;
  "chat:history-pruned": ChatHistoryPrunedEvent;
}

interface ContentEventBusSlot {
  bus: TypedEventBus<ContentEventMap>;
  lastSubtitleStatusPhase: string;
  clipScope: DisposableContext;
}

const CONTENT_EVENT_BUS_SLOT_KEY = "__BILISCRIPT_EVENT_BUS__";

declare global {
  var __BILISCRIPT_EVENT_BUS__: ContentEventBusSlot | undefined;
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

export function getContentEventBus(): TypedEventBus<ContentEventMap> {
  return getContentEventBusSlot().bus;
}

export const contentEventBus: TypedEventBus<ContentEventMap> = {
  on(event, listener, options) {
    return getContentEventBusSlot().bus.on(event, listener, options);
  },
  once(event, listener, options) {
    return getContentEventBusSlot().bus.once(event, listener, options);
  },
  emit(event, ...args) {
    return getContentEventBusSlot().bus.emit(event, ...args);
  },
  listenerCount(event) {
    return getContentEventBusSlot().bus.listenerCount(event);
  },
  clear() {
    getContentEventBusSlot().bus.clear();
  }
};

export function getLastSubtitleStatusPhase(): string {
  return getContentEventBusSlot().lastSubtitleStatusPhase;
}

export function setLastSubtitleStatusPhase(phase: string): void {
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
