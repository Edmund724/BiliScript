import { afterEach, describe, expect, it, vi } from "vitest";
import { createOcrWorkers } from "../../apps/extension/src/ocr/workers.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("OCR 专用 Worker 创建", () => {
  it("Worker 构造并投递模型成功后通知重型记录，构造失败不通知", () => {
    vi.stubGlobal("__BILISCRIPT_TARGET__", "chromium");
    const posted: unknown[] = [];
    let terminated = 0;
    class FakeWorker {
      onerror: unknown = null;
      onmessageerror: unknown = null;
      onmessage: unknown = null;
      constructor(readonly url: string, readonly options: unknown) {}
      postMessage(message: unknown) {
        posted.push(message);
      }
      terminate() {
        terminated += 1;
      }
    }
    vi.stubGlobal("Worker", FakeWorker);

    const model = {
      detector: new Uint8Array([1]),
      recognizer: new Uint8Array([2]),
      alphabet: ["", "a"]
    };
    const onWorkerCreated = vi.fn();
    const pool = createOcrWorkers(
      model,
      new AbortController().signal,
      async () => {},
      onWorkerCreated
    );
    expect(onWorkerCreated).toHaveBeenCalledTimes(1);
    expect(posted).toEqual([model]);
    pool.dispose();
    expect(terminated).toBe(1);

    const failedCreated = vi.fn();
    vi.stubGlobal(
      "Worker",
      class {
        constructor() {
          throw new Error("worker failed");
        }
      }
    );
    const failedPool = createOcrWorkers(
      model,
      new AbortController().signal,
      async () => {},
      failedCreated
    );
    expect(failedCreated).not.toHaveBeenCalled();
    expect(posted).toHaveLength(1);
    failedPool.dispose();
  });
});
