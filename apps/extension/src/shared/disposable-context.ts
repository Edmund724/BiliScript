type EventListenerLike<TEvent = unknown> =
  | ((event: TEvent) => void)
  | { handleEvent(event: TEvent): void };

interface EventTargetLike<TEvent = unknown> {
  addEventListener(
    type: string,
    listener: EventListenerLike<TEvent>,
    options?: AddEventListenerOptions | boolean
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerLike<TEvent>,
    options?: boolean | { capture?: boolean }
  ): void;
}

type DisposableCleanup =
  | (() => void)
  | { dispose(): void }
  | { disconnect(): void }
  | { abort(): void };

export interface DisposableContext {
  readonly signal: AbortSignal;
  readonly disposed: boolean;
  isDisposed(): boolean;
  addListener<TEvent = unknown>(
    target: EventTargetLike<TEvent> | null | undefined,
    type: string,
    listener: EventListenerLike<TEvent>,
    options?: AddEventListenerOptions | boolean
  ): () => void;
  setTimeout(callback: () => void, delayMs: number): number;
  clearTimeout(id: number): void;
  setInterval(callback: () => void, intervalMs: number): number;
  clearInterval(id: number): void;
  requestAnimationFrame(callback: FrameRequestCallback): number;
  cancelAnimationFrame(id: number): void;
  track(cleanup: DisposableCleanup | null | undefined): () => void;
  createChild(): DisposableContext;
  dispose(): void;
}

function invokeCleanup(cleanup: DisposableCleanup): void {
  if (typeof cleanup === "function") {
    cleanup();
    return;
  }
  if ("dispose" in cleanup && typeof cleanup.dispose === "function") {
    cleanup.dispose();
    return;
  }
  if ("disconnect" in cleanup && typeof cleanup.disconnect === "function") {
    cleanup.disconnect();
    return;
  }
  if ("abort" in cleanup && typeof cleanup.abort === "function") {
    cleanup.abort();
  }
}

function cancelFrame(id: number): void {
  globalThis.cancelAnimationFrame?.(id);
}

export function createDisposableContext(parentSignal?: AbortSignal): DisposableContext {
  const controller = new AbortController();
  const cleanups = new Set<() => void>();
  const timeouts = new Set<number>();
  const intervals = new Set<number>();
  const rafs = new Set<number>();
  let isDisposedFlag = false;

  const clearSet = (ids: Set<number>, clearFn: (id: number) => void): void => {
    for (const id of ids) clearFn(id);
    ids.clear();
  };

  const dispose = (): void => {
    if (isDisposedFlag) {
      return;
    }
    isDisposedFlag = true;
    parentSignal?.removeEventListener("abort", dispose);
    clearSet(timeouts, clearTimeout);
    clearSet(intervals, clearInterval);
    clearSet(rafs, cancelFrame);
    if (!controller.signal.aborted) {
      controller.abort();
    }
    for (const cleanup of [...cleanups].reverse()) {
      try {
        cleanup();
      } catch {
      }
    }
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      dispose();
    } else {
      parentSignal.addEventListener("abort", dispose, { once: true });
    }
  }

  function addListener<TEvent = unknown>(
    target: EventTargetLike<TEvent> | null | undefined,
    type: string,
    listener: EventListenerLike<TEvent>,
    options?: AddEventListenerOptions | boolean
  ): () => void {
    if (!target || isDisposedFlag) {
      return () => {};
    }
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const normalized: AddEventListenerOptions =
      typeof options === "boolean"
        ? { capture, signal: controller.signal }
        : { ...options, signal: controller.signal };
    target.addEventListener(type, listener, normalized);
    return track(() => target.removeEventListener(type, listener, capture));
  }

  function scheduleOneShot<TArg>(
    ids: Set<number>,
    schedule: (cb: (arg: TArg) => void) => number,
    callback: (arg: TArg) => void
  ): number {
    let id = 0;
    let fired = false;
    id = schedule((arg) => {
      fired = true;
      if (id) ids.delete(id);
      if (!isDisposedFlag) callback(arg);
    });
    if (!fired) ids.add(id);
    return id;
  }

  function clearHandle(ids: Set<number>, clearFn: (id: number) => void, id: number): void {
    if (!id) return;
    ids.delete(id);
    clearFn(id);
  }

  function setTrackedTimeout(callback: () => void, delayMs: number): number {
    if (isDisposedFlag) return 0;
    return scheduleOneShot(timeouts, (cb) => Number(setTimeout(() => cb(undefined), delayMs)), callback);
  }

  function clearTrackedTimeout(id: number): void {
    clearHandle(timeouts, clearTimeout, id);
  }

  function setTrackedInterval(callback: () => void, intervalMs: number): number {
    if (isDisposedFlag) return 0;
    const id = Number(
      setInterval(() => {
        if (!isDisposedFlag) callback();
      }, intervalMs)
    );
    intervals.add(id);
    return id;
  }

  function clearTrackedInterval(id: number): void {
    clearHandle(intervals, clearInterval, id);
  }

  function requestTrackedAnimationFrame(callback: FrameRequestCallback): number {
    if (isDisposedFlag || !globalThis.requestAnimationFrame) return 0;
    return scheduleOneShot(rafs, (cb) => globalThis.requestAnimationFrame(cb), callback);
  }

  function cancelTrackedAnimationFrame(id: number): void {
    clearHandle(rafs, cancelFrame, id);
  }

  function track(cleanup: DisposableCleanup | null | undefined): () => void {
    if (!cleanup) {
      return () => {};
    }
    if (isDisposedFlag) {
      try {
        invokeCleanup(cleanup);
      } catch {
      }
      return () => {};
    }
    const run = (): void => {
      if (cleanups.delete(run)) invokeCleanup(cleanup);
    };
    cleanups.add(run);
    return run;
  }

  function createChild(): DisposableContext {
    return createDisposableContext(controller.signal);
  }

  return {
    get signal() {
      return controller.signal;
    },
    get disposed() {
      return isDisposedFlag;
    },
    isDisposed: () => isDisposedFlag,
    addListener,
    setTimeout: setTrackedTimeout,
    clearTimeout: clearTrackedTimeout,
    setInterval: setTrackedInterval,
    clearInterval: clearTrackedInterval,
    requestAnimationFrame: requestTrackedAnimationFrame,
    cancelAnimationFrame: cancelTrackedAnimationFrame,
    track,
    createChild,
    dispose
  };
}
