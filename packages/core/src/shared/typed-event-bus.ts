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
