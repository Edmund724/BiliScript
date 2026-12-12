import { createTypedEventBus, type EventSubscribeOptions } from "./typed-event-bus.js";

export type SubtitleStatusListener = (phase: string) => void;

export interface SubtitleStatusBus {
  publish(phase: string): void;
  getPhase(): string;
  subscribe(listener: SubtitleStatusListener, options?: EventSubscribeOptions): () => void;
  reset(): void;
}

export interface SubtitleStatusBusBackend {
  publish(phase: string): void;
  getPhase(): string;
  subscribe(listener: SubtitleStatusListener, options?: EventSubscribeOptions): () => void;
}

declare global {
  var __BILISCRIPT_SUBTITLE_STATUS_BACKEND__: SubtitleStatusBusBackend | undefined;
}

export function createSubtitleStatusBus(): SubtitleStatusBus {
  const bus = createTypedEventBus<{ phase: string }>();
  let lastPhase = "";

  return {
    publish(phase: string): void {
      const next = String(phase || "");
      if (!next) {
        return;
      }
      lastPhase = next;
      bus.emit("phase", next);
    },
    getPhase(): string {
      return lastPhase;
    },
    subscribe(listener: SubtitleStatusListener, options?: EventSubscribeOptions): () => void {
      return bus.on("phase", listener, options);
    },
    reset(): void {
      lastPhase = "";
      bus.clear();
    }
  };
}

function getDefaultSubtitleStatusBackend(): SubtitleStatusBusBackend {
  let backend = globalThis.__BILISCRIPT_SUBTITLE_STATUS_BACKEND__;
  if (!backend) {
    backend = createSubtitleStatusBus();
    globalThis.__BILISCRIPT_SUBTITLE_STATUS_BACKEND__ = backend;
  }
  return backend;
}

export function registerSubtitleStatusBusBackend(backend: SubtitleStatusBusBackend | undefined): void {
  globalThis.__BILISCRIPT_SUBTITLE_STATUS_BACKEND__ = backend;
}

export function publishSubtitleStatusPhase(phase: string): void {
  const next = String(phase || "");
  if (!next) {
    return;
  }
  getDefaultSubtitleStatusBackend().publish(next);
}

export function getSubtitleStatusPhase(): string {
  return getDefaultSubtitleStatusBackend().getPhase();
}

export function subscribeSubtitleStatusPhase(
  listener: SubtitleStatusListener,
  options?: EventSubscribeOptions
): () => void {
  return getDefaultSubtitleStatusBackend().subscribe(listener, options);
}
