type ReadResult<T> = { done: true; value?: never } | { done: false; value: T };

interface Source<T> {
  start?(controller: Controller<T>): void | Promise<void>;
  pull?(controller: Controller<T>): void | Promise<void>;
  cancel?(reason: unknown): void | Promise<void>;
}

interface Controller<T> {
  enqueue(value: T): void;
  close(): void;
  error(reason: unknown): void;
}

export class WorkerReadableStream<T> {
  #source: Source<T>;
  #controller: Controller<T>;
  #queue: T[] = [];
  #reads: { resolve(result: ReadResult<T>): void; reject(reason: unknown): void }[] = [];
  #locked = false;
  #pulling = true;
  #state: "open" | "closed" | "errored" = "open";
  #error: unknown;

  constructor(source: Source<T> = {}) {
    this.#source = source;
    this.#controller = {
      enqueue: value => {
        if (this.#state !== "open") throw new TypeError("数据流已关闭");
        const request = this.#reads.shift();
        if (request) request.resolve({ value, done: false });
        else this.#queue.push(value);
      },
      close: () => {
        if (this.#state !== "open") return;
        this.#state = "closed";
        for (const read of this.#reads.splice(0)) read.resolve({ done: true });
      },
      error: reason => {
        if (this.#state !== "open") return;
        this.#state = "errored";
        this.#error = reason;
        this.#queue = [];
        for (const read of this.#reads.splice(0)) read.reject(reason);
      }
    };
    void Promise.resolve(source.start?.(this.#controller)).then(() => {
      this.#pulling = false;
      this.#pull();
    }, this.#controller.error);
  }

  get locked() { return this.#locked; }

  #pull() {
    if (this.#pulling || !this.#reads.length || this.#state !== "open" || !this.#source.pull) return;
    this.#pulling = true;
    void Promise.resolve().then(() => this.#source.pull?.(this.#controller)).then(() => {
      this.#pulling = false;
      this.#pull();
    }, this.#controller.error);
  }

  async #cancel(reason: unknown) {
    if (this.#state === "errored") throw this.#error;
    this.#queue = [];
    if (this.#state === "closed") return;
    this.#controller.close();
    await this.#source.cancel?.(reason);
  }

  async cancel(reason?: unknown) {
    if (this.#locked) throw new TypeError("请通过当前读取器取消数据流");
    await this.#cancel(reason);
  }

  getReader() {
    if (this.#locked) throw new TypeError("数据流已有读取器");
    this.#locked = true;
    let released = false;
    return {
      read: async (): Promise<ReadResult<T>> => {
        if (released) throw new TypeError("读取器已释放");
        if (this.#state === "errored") throw this.#error;
        if (this.#queue.length) return { done: false, value: this.#queue.shift()! };
        if (this.#state === "closed") return { done: true };
        return new Promise((resolve, reject) => {
          this.#reads.push({ resolve, reject });
          this.#pull();
        });
      },
      cancel: async (reason?: unknown) => {
        if (released) throw new TypeError("读取器已释放");
        await this.#cancel(reason);
      },
      releaseLock: () => {
        if (released) return;
        released = true;
        this.#locked = false;
        for (const read of this.#reads.splice(0)) read.reject(new TypeError("读取器已释放"));
      }
    };
  }

  async *[Symbol.asyncIterator]() {
    const reader = this.getReader();
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) return;
        yield result.value;
      }
    } finally {
      if (this.#state === "open") await reader.cancel();
      reader.releaseLock();
    }
  }
}
