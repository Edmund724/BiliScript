import { describe, expect, it, vi } from "vitest";
import type { HttpStreamPort, HttpStreamResponse } from "@biliscript/core/ports/http-stream";
import { createExtensionHostPorts } from "../../apps/extension/src/host-adapters/index.js";
import { createMemoryStorageArea } from "../helpers/memory-storage-area.js";

describe("host-adapters/index", () => {
  it("createExtensionHostPorts 组合六大端口并复用共享 HttpStreamPort", async () => {
    const requestSpy = vi.fn(
      async (): Promise<HttpStreamResponse> => ({
        status: 200,
        ok: true,
        url: "https://api.bilibili.com/x/web-interface/nav",
        headers: { "content-type": "application/json" },
        stream: {
          async *[Symbol.asyncIterator]() {}
        },
        text: async () => "{}",
        json: async () => ({ code: 0, data: { isLogin: true, mid: 88 } }),
        bytes: async () => new Uint8Array(0),
        cancel: async () => {}
      })
    );

    const sharedHttp: HttpStreamPort = {
      supportsStreaming: true,
      request: requestSpy
    };

    const ports = createExtensionHostPorts({
      http: sharedHttp,
      storage: {
        syncArea: createMemoryStorageArea(),
        localArea: createMemoryStorageArea()
      },
      keepAlive: {
        acquireBackend: () => ({ release: vi.fn() })
      }
    });

    expect(ports.http).toBe(sharedHttp);
    expect(await ports.auth.getAuthState("bilibili")).toEqual({
      site: "bilibili",
      status: "authenticated",
      accountId: "88"
    });
    expect(requestSpy).toHaveBeenCalledTimes(1);

    await ports.storage.set("sync", "lang", "zh-CN");
    expect(await ports.storage.get("sync", "lang")).toBe("zh-CN");

    const lease = await ports.keepAlive.acquire({
      taskId: "t-1",
      clipKey: "bilibili|BV1x|1",
      kind: "overview"
    });
    expect(ports.keepAlive.isActive("t-1")).toBe(true);
    await lease.release();
    expect(ports.keepAlive.getActiveLeaseCount()).toBe(0);
  });
});
