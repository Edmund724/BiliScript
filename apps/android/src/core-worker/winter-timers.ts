declare function __winterNow(): number;
declare function __winterSchedule(delay: number, evaluating: boolean): number;
declare function __winterWait(token: number): Promise<boolean>;

interface Timer {
  due: number;
  interval: number;
  handler: () => void;
}

const timers = new Map<number, Timer>();
let evaluating = false;
let nextId = 1;

function nextTimer() {
  let next: [number, Timer] | undefined;
  for (const item of timers) {
    if (!next || item[1].due < next[1].due) next = item;
  }
  return next;
}

function schedule() {
  const next = nextTimer();
  const delay = next ? Math.max(0, Math.ceil(next[1].due - __winterNow())) : -1;
  const token = __winterSchedule(delay, evaluating);
  if (evaluating && next) {
    void __winterWait(token).then(current => {
      if (current) tick();
    });
  }
}

function tick() {
  const next = nextTimer();
  if (next && next[1].due <= __winterNow()) {
    const [id, timer] = next;
    if (timer.interval) timer.due = __winterNow() + timer.interval;
    else timers.delete(id);
    timer.handler();
  }
  schedule();
  return "";
}

function start(handler: () => void, timeout: number, repeat: boolean) {
  const id = nextId++;
  const delay = Math.max(0, timeout | 0);
  timers.set(id, { due: __winterNow() + delay, interval: repeat ? Math.max(1, delay) : 0, handler });
  schedule();
  return id;
}

function clear(id?: number) {
  if (id !== undefined && timers.delete(id)) schedule();
}

export const clock = {
  performance: { now: __winterNow },
  setTimeout: (handler: () => void, ms = 0) => start(handler, ms, false),
  setInterval: (handler: () => void, ms = 0) => start(handler, ms, true),
  clearTimeout: clear,
  clearInterval: clear,
  queueMicrotask: (callback: () => void) => { void Promise.resolve().then(callback); },
  __winterTick: tick,
  async __winterEvaluate(run: () => string | Promise<string>) {
    evaluating = true;
    schedule();
    try {
      return await run();
    } finally {
      evaluating = false;
      schedule();
    }
  }
};

function abortError(name: string) {
  return Object.assign(new Error(name), { name });
}

class WorkerAbortSignal implements AbortSignal {
  aborted = false;
  reason: unknown;
  onabort: AbortSignal["onabort"] = null;
  #listeners = new Set<() => void>();

  static abort(reason?: unknown) {
    const signal = new WorkerAbortSignal();
    signal.dispatch(reason);
    return signal;
  }

  static timeout(ms: number) {
    const signal = new WorkerAbortSignal();
    setTimeout(() => signal.dispatch(abortError("TimeoutError")), ms);
    return signal;
  }

  static any(signals: Iterable<AbortSignal>) {
    const sources = [...signals];
    const aborted = sources.find(source => source.aborted);
    if (aborted) return this.abort(aborted.reason);
    const signal = new WorkerAbortSignal();
    const listeners = sources.map(source => () => {
      sources.forEach((item, i) => item.removeEventListener("abort", listeners[i]!));
      signal.dispatch(source.reason);
    });
    sources.forEach((item, i) => item.addEventListener("abort", listeners[i]!));
    return signal;
  }

  addEventListener(type: "abort", listener: () => void) {
    if (type === "abort" && !this.aborted) this.#listeners.add(listener);
  }

  removeEventListener(type: "abort", listener: () => void) {
    if (type === "abort") this.#listeners.delete(listener);
  }

  throwIfAborted() {
    if (this.aborted) throw this.reason;
  }

  dispatch(reason: unknown = abortError("AbortError")) {
    if (this.aborted) return;
    this.aborted = true;
    this.reason = reason;
    const event = { type: "abort", target: this };
    this.onabort?.(event);
    this.#listeners.forEach(listener => Reflect.apply(listener, this, [event]));
    this.#listeners.clear();
  }
}

class WorkerAbortController implements AbortController {
  readonly signal = new WorkerAbortSignal();
  abort(reason?: unknown) {
    this.signal.dispatch(reason);
  }
}

export const cancellation = { AbortSignal: WorkerAbortSignal, AbortController: WorkerAbortController };
