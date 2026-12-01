export interface EventSubscribeOptions {
  signal?: AbortSignal;
  once?: boolean;
}

export type TypedEventListener<Payload> = (payload: Payload) => void;

export interface TypedEventBus<TEventMap extends object> {
  on<K extends keyof TEventMap>(
    event: K,
    listener: TypedEventListener<TEventMap[K]>,
    options?: EventSubscribeOptions
  ): () => void;
  once<K extends keyof TEventMap>(
    event: K,
    listener: TypedEventListener<TEventMap[K]>,
    options?: Omit<EventSubscribeOptions, "once">
  ): () => void;
  emit<K extends keyof TEventMap>(
    event: K,
    ...args: TEventMap[K] extends void ? [payload?: TEventMap[K]] : [payload: TEventMap[K]]
  ): void;
  listenerCount<K extends keyof TEventMap>(event?: K): number;
  clear(): void;
}

export function createTypedEventBus<TEventMap extends object>(): TypedEventBus<TEventMap> {
  const registry = new Map<keyof TEventMap, Set<TypedEventListener<unknown>>>();

  function on<K extends keyof TEventMap>(
    event: K,
    listener: TypedEventListener<TEventMap[K]>,
    options?: EventSubscribeOptions
  ): () => void {
    if (typeof listener !== "function") {
      return () => {};
    }
    const signal = options?.signal;
    if (signal?.aborted) {
      return () => {};
    }

    let listeners = registry.get(event);
    if (!listeners) {
      listeners = new Set();
      registry.set(event, listeners);
    }

    let active = true;
    const unsubscribe = (): void => {
      if (!active) {
        return;
      }
      active = false;
      listeners?.delete(wrapped);
      if (listeners && listeners.size === 0) {
        registry.delete(event);
      }
      if (signal) {
        signal.removeEventListener("abort", unsubscribe);
      }
    };

    const wrapped: TypedEventListener<unknown> = (payload) => {
      if (!active) {
        return;
      }
      if (options?.once) {
        unsubscribe();
      }
      listener(payload as TEventMap[K]);
    };

    listeners.add(wrapped);
    if (signal) {
      signal.addEventListener("abort", unsubscribe, { once: true });
    }
    return unsubscribe;
  }

  function once<K extends keyof TEventMap>(
    event: K,
    listener: TypedEventListener<TEventMap[K]>,
    options?: Omit<EventSubscribeOptions, "once">
  ): () => void {
    return on(event, listener, { ...options, once: true });
  }

  function emit<K extends keyof TEventMap>(
    event: K,
    ...args: TEventMap[K] extends void ? [payload?: TEventMap[K]] : [payload: TEventMap[K]]
  ): void {
    const listeners = registry.get(event);
    if (!listeners || listeners.size === 0) {
      return;
    }
    const payload = args[0];
    for (const listener of [...listeners]) {
      try {
        listener(payload);
      } catch {
      }
    }
  }

  function listenerCount<K extends keyof TEventMap>(event?: K): number {
    if (event !== undefined) {
      return registry.get(event)?.size ?? 0;
    }
    let total = 0;
    for (const listeners of registry.values()) {
      total += listeners.size;
    }
    return total;
  }

  function clear(): void {
    registry.clear();
  }

  return { on, once, emit, listenerCount, clear };
}

export type DisposableCleanup =
  | (() => void)
  | { dispose(): void }
  | { disconnect(): void }
  | { abort(): void };

export interface DisposableContext {
  readonly signal: AbortSignal;
  readonly disposed: boolean;
  isDisposed(): boolean;
  addListener<T extends EventTarget>(
    target: T | null | undefined,
    type: string,
    listener: EventListenerOrEventListenerObject,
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

export function createDisposableContext(parentSignal?: AbortSignal): DisposableContext {
  const controller = new AbortController();
  const cleanups: Array<() => void> = [];
  const timeouts = new Set<number>();
  const intervals = new Set<number>();
  const rafs = new Set<number>();
  let isDisposedFlag = false;

  const clearSet = (ids: Set<number>, clearFn?: (id: number) => void): void => {
    if (clearFn) {
      for (const id of ids) {
        clearFn(id);
      }
    }
    ids.clear();
  };

  const dispose = (): void => {
    if (isDisposedFlag) {
      return;
    }
    isDisposedFlag = true;
    parentSignal?.removeEventListener("abort", dispose);
    clearSet(timeouts, globalThis.clearTimeout);
    clearSet(intervals, globalThis.clearInterval);
    clearSet(rafs, typeof globalThis.cancelAnimationFrame === "function" ? globalThis.cancelAnimationFrame : undefined);
    if (!controller.signal.aborted) {
      controller.abort();
    }
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (!cleanup) {
        continue;
      }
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

  function addListener<T extends EventTarget>(
    target: T | null | undefined,
    type: string,
    listener: EventListenerOrEventListenerObject,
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
    let removed = false;
    return track(() => {
      if (removed) return;
      removed = true;
      target.removeEventListener(type, listener, capture);
    });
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

  function clearHandle(ids: Set<number>, clearFn: ((id: number) => void) | undefined, id: number): void {
    if (!id) return;
    ids.delete(id);
    clearFn?.(id);
  }

  function setTrackedTimeout(callback: () => void, delayMs: number): number {
    if (isDisposedFlag) return 0;
    return scheduleOneShot(timeouts, (cb) => Number(globalThis.setTimeout(cb, delayMs)), callback);
  }

  function clearTrackedTimeout(id: number): void {
    clearHandle(timeouts, globalThis.clearTimeout, id);
  }

  function setTrackedInterval(callback: () => void, intervalMs: number): number {
    if (isDisposedFlag) return 0;
    const id = Number(
      globalThis.setInterval(() => {
        if (!isDisposedFlag) callback();
      }, intervalMs)
    );
    intervals.add(id);
    return id;
  }

  function clearTrackedInterval(id: number): void {
    clearHandle(intervals, globalThis.clearInterval, id);
  }

  function requestTrackedAnimationFrame(callback: FrameRequestCallback): number {
    if (isDisposedFlag || typeof globalThis.requestAnimationFrame !== "function") return 0;
    return scheduleOneShot(rafs, (cb) => globalThis.requestAnimationFrame(cb), callback);
  }

  function cancelTrackedAnimationFrame(id: number): void {
    clearHandle(
      rafs,
      typeof globalThis.cancelAnimationFrame === "function" ? globalThis.cancelAnimationFrame : undefined,
      id
    );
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
    let active = true;
    const run = (): void => {
      if (!active) {
        return;
      }
      active = false;
      const idx = cleanups.indexOf(run);
      if (idx !== -1) {
        cleanups.splice(idx, 1);
      }
      invokeCleanup(cleanup);
    };
    cleanups.push(run);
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
