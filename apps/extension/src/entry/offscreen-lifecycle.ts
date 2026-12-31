import type { OffscreenPortLifecycleClass } from "../core/offscreen-port-protocol.js";
import { consumeRuntimeLastError } from "../shared/messaging.js";
import type { OffscreenCloseReason } from "../shared/messaging-protocol.js";

export type { OffscreenCloseReason };

export const DEFAULT_HEAVY_IDLE_GRACE_MS = 4_000;
export const DEFAULT_ASR_IDLE_GRACE_MS = DEFAULT_HEAVY_IDLE_GRACE_MS;
export const DEFAULT_MEDIA_IDLE_GRACE_MS = 45_000;
export const DEFAULT_LIGHT_IDLE_MS = 10 * 60_000;
export const DEFAULT_LIGHT_TAB_CHECK_DELAY_MS = 1_500;
export const DEFAULT_KEEPALIVE_INTERVAL_MS = 5_000;

export interface LifetimePort {
  onDisconnect: {
    addListener(listener: () => void): void;
    removeListener?(listener: () => void): void;
  };
}

export interface OffscreenCloseRequest {
  reason: OffscreenCloseReason;
  onlyIfNoBilibiliTabs?: boolean;
}

export interface OffscreenKeepaliveOptions {
  readonly enabled: boolean;
  readonly intervalMs?: number;
  readonly notify: () => void | Promise<unknown>;
}

export interface OffscreenLifetimeOptions {
  closeSelf: (request: OffscreenCloseRequest) => void | Promise<void>;
  heavyIdleGraceMs?: number;
  mediaIdleGraceMs?: number;
  lightIdleMs?: number;
  lightTabCheckDelayMs?: number;
  keepalive?: OffscreenKeepaliveOptions;
}

export interface OffscreenPortTrackOptions {
  readonly lifecycle?: OffscreenPortLifecycleClass;
  readonly keepalive?: boolean;
}

export interface OffscreenTaskOptions {
  readonly keepalive?: boolean;
}

export interface OffscreenLifetime {
  trackPort(port: LifetimePort, options?: OffscreenPortTrackOptions): () => void;
  noteTaskTerminal(port: LifetimePort): void;
  noteHeavyResourceLoaded(kind?: string): void;
  setIdleHold(active: boolean): void;
  withTask<T>(run: () => Promise<T>, options?: OffscreenTaskOptions): Promise<T>;
  retainKeepalive(): () => void;
  notifyAllBilibiliTabsClosed(): void;
  dispose(): void;
}

export function shouldCloseAfterAsrTask(
  activePortCount: unknown,
  activeTaskCount: unknown
): boolean {
  return Number(activePortCount) <= 0 && Number(activeTaskCount) <= 0;
}

function normalizeDelay(value: number | undefined, fallback: number): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

function normalizeKeepaliveInterval(value: number | undefined): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : DEFAULT_KEEPALIVE_INTERVAL_MS;
}

interface PortRecord {
  readonly port: LifetimePort;
  readonly lifecycle: OffscreenPortLifecycleClass;
  readonly listener: () => void;
  readonly release: () => void;
  keepaliveRelease: (() => void) | null;
  active: boolean;
  released: boolean;
}

export function createOffscreenLifetime({
  closeSelf,
  heavyIdleGraceMs = DEFAULT_HEAVY_IDLE_GRACE_MS,
  mediaIdleGraceMs = DEFAULT_MEDIA_IDLE_GRACE_MS,
  lightIdleMs = DEFAULT_LIGHT_IDLE_MS,
  lightTabCheckDelayMs = DEFAULT_LIGHT_TAB_CHECK_DELAY_MS,
  keepalive
}: OffscreenLifetimeOptions): OffscreenLifetime {
  const heavyGrace = normalizeDelay(heavyIdleGraceMs, DEFAULT_HEAVY_IDLE_GRACE_MS);
  const mediaGrace = normalizeDelay(mediaIdleGraceMs, DEFAULT_MEDIA_IDLE_GRACE_MS);
  const lightIdle = normalizeDelay(lightIdleMs, DEFAULT_LIGHT_IDLE_MS);
  const tabCheckDelay = normalizeDelay(lightTabCheckDelayMs, DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
  const keepaliveInterval = normalizeKeepaliveInterval(keepalive?.intervalMs);

  const records = new Map<LifetimePort, PortRecord>();
  const keepaliveTokens = new Set<symbol>();
  const heavyResourceKinds = new Set<string>();
  let activePortCount = 0;
  let activeTasks = 0;
  let idleHold = false;
  let heavyResident = false;
  let pendingMediaGrace = false;
  let hasObservedActivity = false;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  let tabCheckTimer: ReturnType<typeof setTimeout> | null = null;
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;

  function isIdle(): boolean {
    return !idleHold && shouldCloseAfterAsrTask(activePortCount, activeTasks);
  }

  function clearCloseTimers(): void {
    if (closeTimer !== null) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
    if (tabCheckTimer !== null) {
      clearTimeout(tabCheckTimer);
      tabCheckTimer = null;
    }
  }

  function invokeClose(request: OffscreenCloseRequest): void {
    if (disposed || !isIdle()) {
      return;
    }
    closeSelf(request);
  }

  function scheduleIdleReclaim(): void {
    if (disposed || !hasObservedActivity || !isIdle()) {
      clearCloseTimers();
      return;
    }
    clearCloseTimers();

    if (heavyResident) {
      closeTimer = setTimeout(() => {
        closeTimer = null;
        invokeClose({ reason: "asr-idle" });
      }, heavyGrace);
      return;
    }

    if (pendingMediaGrace) {
      closeTimer = setTimeout(() => {
        closeTimer = null;
        invokeClose({ reason: "media-idle" });
      }, mediaGrace);
      return;
    }

    closeTimer = setTimeout(() => {
      closeTimer = null;
      if (tabCheckTimer !== null) {
        clearTimeout(tabCheckTimer);
        tabCheckTimer = null;
      }
      invokeClose({ reason: "light-idle" });
    }, lightIdle);

    tabCheckTimer = setTimeout(() => {
      tabCheckTimer = null;
      invokeClose({ reason: "no-bilibili-tabs", onlyIfNoBilibiliTabs: true });
    }, tabCheckDelay);
  }

  function startKeepaliveTimer(): void {
    if (disposed || keepaliveTimer !== null) {
      return;
    }
    if (!keepalive?.enabled || keepaliveTokens.size === 0) {
      return;
    }
    keepaliveTimer = setInterval(() => {
      if (disposed || keepaliveTokens.size === 0) {
        return;
      }
      try {
        void Promise.resolve(keepalive.notify()).catch(() => {});
      } catch {
      }
    }, keepaliveInterval);
  }

  function stopKeepaliveTimer(): void {
    if (keepaliveTimer !== null) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
  }

  function retainKeepalive(): () => void {
    if (disposed) {
      return () => {};
    }
    const token = Symbol("offscreen-keepalive");
    keepaliveTokens.add(token);
    if (keepaliveTokens.size === 1) {
      startKeepaliveTimer();
    }
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      keepaliveTokens.delete(token);
      if (keepaliveTokens.size === 0) {
        stopKeepaliveTimer();
      }
    };
  }

  function detachRecord(record: PortRecord): void {
    try {
      record.port.onDisconnect.removeListener?.(record.listener);
    } catch {
    }
    if (records.get(record.port) === record) {
      records.delete(record.port);
    }
    if (record.active) {
      record.active = false;
      activePortCount -= 1;
    }
    if (record.keepaliveRelease) {
      const release = record.keepaliveRelease;
      record.keepaliveRelease = null;
      release();
    }
  }

  function markActivity(): void {
    hasObservedActivity = true;
    pendingMediaGrace = false;
    clearCloseTimers();
  }

  return {
    trackPort(port, options) {
      if (disposed) {
        return () => {};
      }
      const existing = records.get(port);
      if (existing) {
        return existing.release;
      }
      markActivity();
      const lifecycle = options?.lifecycle ?? "light";
      const record: PortRecord = {
        port,
        lifecycle,
        listener: () => {},
        release: () => {},
        keepaliveRelease: options?.keepalive === true ? retainKeepalive() : null,
        active: true,
        released: false
      };
      const release = (): void => {
        if (record.released) {
          return;
        }
        record.released = true;
        detachRecord(record);
        if (lifecycle === "heavy-media") {
          pendingMediaGrace = true;
        }
        scheduleIdleReclaim();
      };
      const listener = (): void => {
        consumeRuntimeLastError();
        release();
      };
      Object.assign(record, { listener, release });
      activePortCount += 1;
      records.set(port, record);
      try {
        port.onDisconnect.addListener(listener);
      } catch {
        release();
      }
      return release;
    },

    noteTaskTerminal(port) {
      if (disposed) {
        return;
      }
      const record = records.get(port);
      if (record) {
        if (record.lifecycle === "asr") {
          record.release();
        }
        return;
      }
      hasObservedActivity = true;
      scheduleIdleReclaim();
    },

    noteHeavyResourceLoaded(kind) {
      if (disposed) {
        return;
      }
      heavyResident = true;
      if (kind) {
        heavyResourceKinds.add(kind);
      }
      hasObservedActivity = true;
      pendingMediaGrace = false;
      scheduleIdleReclaim();
    },

    setIdleHold(active) {
      if (disposed) {
        return;
      }
      const next = Boolean(active);
      if (idleHold === next) {
        return;
      }
      idleHold = next;
      if (next) {
        hasObservedActivity = true;
        pendingMediaGrace = false;
        clearCloseTimers();
      } else {
        scheduleIdleReclaim();
      }
    },

    async withTask<T>(run: () => Promise<T>, options?: OffscreenTaskOptions): Promise<T> {
      if (disposed) {
        return run();
      }
      markActivity();
      activeTasks += 1;
      const releaseKeepalive = options?.keepalive === true ? retainKeepalive() : null;
      try {
        return await run();
      } finally {
        activeTasks -= 1;
        releaseKeepalive?.();
        scheduleIdleReclaim();
      }
    },

    retainKeepalive,

    notifyAllBilibiliTabsClosed() {
      if (disposed || !isIdle()) {
        return;
      }
      if (tabCheckTimer !== null) {
        clearTimeout(tabCheckTimer);
        tabCheckTimer = null;
      }
      invokeClose({ reason: "no-bilibili-tabs", onlyIfNoBilibiliTabs: true });
    },

    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      clearCloseTimers();
      stopKeepaliveTimer();
      keepaliveTokens.clear();
      for (const record of [...records.values()]) {
        if (record.released) {
          continue;
        }
        record.released = true;
        detachRecord(record);
      }
      records.clear();
      activePortCount = 0;
      activeTasks = 0;
      idleHold = false;
      pendingMediaGrace = false;
      hasObservedActivity = false;
      heavyResident = false;
      heavyResourceKinds.clear();
    }
  };
}
