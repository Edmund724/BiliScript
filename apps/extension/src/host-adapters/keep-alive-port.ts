import type {
  KeepAliveLease,
  KeepAlivePort,
  KeepAliveProgressUpdate,
  KeepAliveRequest,
  KeepAliveTaskKind
} from "@biliscript/core/ports/keep-alive";
import { acquireSwKeepalive, type SwKeepaliveHandle } from "../ai/sw-keepalive.js";

export interface KeepAliveTaskSnapshot {
  readonly taskId: string;
  readonly clipKey: string;
  readonly kind: KeepAliveTaskKind;
  readonly title?: string;
  readonly detail?: string;
  readonly progress?: number;
  readonly leaseCount: number;
}

export interface ExtensionKeepAlivePort extends KeepAlivePort {
  isActive(taskId: string): boolean;
  getActiveLeaseCount(): number;
  listActiveTasks(): readonly KeepAliveTaskSnapshot[];
  releaseAll(): void;
}

export interface ExtensionKeepAlivePortOptions {
  readonly acquireBackend?: () => SwKeepaliveHandle | null | Promise<SwKeepaliveHandle | null>;
  readonly onStateChange?: (snapshot: readonly KeepAliveTaskSnapshot[]) => void;
  readonly onTaskProgress?: (task: KeepAliveTaskSnapshot) => void;
}

interface InternalTaskEntry {
  readonly taskId: string;
  clipKey: string;
  kind: KeepAliveTaskKind;
  title?: string;
  detail?: string;
  progress?: number;
  readonly leaseTokens: Set<symbol>;
}

function toTaskSnapshot(entry: InternalTaskEntry): KeepAliveTaskSnapshot {
  return {
    taskId: entry.taskId,
    clipKey: entry.clipKey,
    kind: entry.kind,
    ...(entry.title !== undefined ? { title: entry.title } : {}),
    ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
    ...(entry.progress !== undefined ? { progress: entry.progress } : {}),
    leaseCount: entry.leaseTokens.size
  };
}

function safeReleaseBackend(handle: SwKeepaliveHandle | null): void {
  if (!handle) {
    return;
  }
  try {
    handle.release();
  } catch {
  }
}

export function createExtensionKeepAlivePort(
  options: ExtensionKeepAlivePortOptions = {}
): ExtensionKeepAlivePort {
  const acquireBackend = options.acquireBackend ?? acquireSwKeepalive;
  const tasks = new Map<string, InternalTaskEntry>();
  let totalActiveLeases = 0;
  let backendHandle: SwKeepaliveHandle | null = null;
  let pendingBackendAcquire: Promise<SwKeepaliveHandle | null> | null = null;
  let backendGeneration = 0;

  function listActiveTasks(): readonly KeepAliveTaskSnapshot[] {
    return [...tasks.values()].map(toTaskSnapshot);
  }

  function notifyStateChange(): void {
    options.onStateChange?.(listActiveTasks());
  }

  function releaseBackendIfIdle(): void {
    if (totalActiveLeases > 0) {
      return;
    }
    backendGeneration += 1;
    pendingBackendAcquire = null;
    const handle = backendHandle;
    backendHandle = null;
    safeReleaseBackend(handle);
  }

  async function ensureBackendAcquired(): Promise<void> {
    if (backendHandle !== null) {
      return;
    }
    if (pendingBackendAcquire !== null) {
      await pendingBackendAcquire;
      return;
    }
    const startGeneration = backendGeneration;
    const promise = (async (): Promise<SwKeepaliveHandle | null> => {
      let handle: SwKeepaliveHandle | null = null;
      try {
        handle = await acquireBackend();
      } catch {
        handle = null;
      }
      if (totalActiveLeases === 0 || backendGeneration !== startGeneration) {
        safeReleaseBackend(handle);
        return null;
      }
      backendHandle = handle;
      return handle;
    })().finally(() => {
      if (pendingBackendAcquire === promise) {
        pendingBackendAcquire = null;
      }
    });
    pendingBackendAcquire = promise;
    await promise;
  }

  function releaseLeaseToken(taskId: string, token: symbol): void {
    const entry = tasks.get(taskId);
    if (!entry || !entry.leaseTokens.delete(token)) {
      return;
    }
    totalActiveLeases = Math.max(0, totalActiveLeases - 1);
    if (entry.leaseTokens.size === 0) {
      tasks.delete(taskId);
    }
    if (totalActiveLeases === 0) {
      releaseBackendIfIdle();
    }
    notifyStateChange();
  }

  async function acquire(request: KeepAliveRequest): Promise<KeepAliveLease> {
    const taskId = String(request.taskId ?? "").trim();
    if (!taskId) {
      throw new Error("KeepAlive taskId 不能为空");
    }
    const clipKey = String(request.clipKey ?? "").trim();
    if (!clipKey) {
      throw new Error("KeepAlive clipKey 不能为空");
    }

    const token = Symbol(taskId);
    let entry = tasks.get(taskId);
    if (!entry) {
      entry = {
        taskId,
        clipKey,
        kind: request.kind,
        ...(request.title !== undefined ? { title: request.title } : {}),
        ...(request.detail !== undefined ? { detail: request.detail } : {}),
        leaseTokens: new Set([token])
      };
      tasks.set(taskId, entry);
    } else {
      entry.clipKey = clipKey;
      entry.kind = request.kind;
      if (request.title !== undefined) {
        entry.title = request.title;
      }
      if (request.detail !== undefined) {
        entry.detail = request.detail;
      }
      entry.leaseTokens.add(token);
    }

    totalActiveLeases += 1;
    await ensureBackendAcquired();
    notifyStateChange();

    let released = false;
    return {
      taskId,
      clipKey,
      kind: request.kind,
      update(progress: KeepAliveProgressUpdate): void {
        if (released) {
          return;
        }
        const current = tasks.get(taskId);
        if (!current || !current.leaseTokens.has(token)) {
          return;
        }
        if (progress.title !== undefined) {
          current.title = progress.title;
        }
        if (progress.detail !== undefined) {
          current.detail = progress.detail;
        }
        if (typeof progress.progress === "number" && Number.isFinite(progress.progress)) {
          current.progress = progress.progress;
        }
        options.onTaskProgress?.(toTaskSnapshot(current));
        notifyStateChange();
      },
      release(): void {
        if (released) {
          return;
        }
        released = true;
        releaseLeaseToken(taskId, token);
      }
    };
  }

  function isActive(taskId: string): boolean {
    const normalized = String(taskId ?? "").trim();
    if (!normalized) {
      return false;
    }
    const entry = tasks.get(normalized);
    return entry !== undefined && entry.leaseTokens.size > 0;
  }

  function getActiveLeaseCount(): number {
    return totalActiveLeases;
  }

  function releaseAll(): void {
    if (totalActiveLeases === 0 && backendHandle === null && tasks.size === 0) {
      return;
    }
    tasks.clear();
    totalActiveLeases = 0;
    releaseBackendIfIdle();
    notifyStateChange();
  }

  return {
    acquire,
    isActive,
    getActiveLeaseCount,
    listActiveTasks,
    releaseAll
  };
}
