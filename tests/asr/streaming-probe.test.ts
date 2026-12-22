import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import {
  resolveStreamingProbeTarget,
  type StreamingTarget
} from "../../apps/extension/src/asr/streaming-target.js";
import { testStreamingTargetConnection } from "../../apps/extension/src/asr/streaming-probe.js";

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  binaryType = "blob";
  readyState = FakeWebSocket.CONNECTING;
  sent: Array<string | ArrayBuffer | Uint8Array> = [];
  closed: Array<{ code?: number; reason?: string }> = [];
  private listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string | ArrayBuffer | Uint8Array): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.closed.push({ ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) });
  }

  private emit(type: string, event: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }

  emitOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.emit("open", {});
  }

  emitMessage(data: string): void {
    this.emit("message", { data });
  }

  emitError(): void {
    this.emit("error", {});
  }
}

let updateSessionRules: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetModuleState();
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  updateSessionRules = vi.fn(async () => {});
  const chromeStub = globalThis.chrome as unknown as Record<string, unknown>;
  chromeStub.runtime = { ...(chromeStub.runtime as object), id: "test-extension-id" };
  chromeStub.declarativeNetRequest = { updateSessionRules };
});

describe("resolveStreamingProbeTarget", () => {
  it("校验自定义端点地址与模型，补齐默认值", () => {
    const ok = resolveStreamingProbeTarget({
      type: "custom-streaming",
      streamingUrl: "ws://localhost:8080/asr",
      streamingProtocol: "pcm-json",
      streamingLanguage: "auto"
    });
    expect(ok).toEqual({
      ok: true,
      target: expect.objectContaining({
        type: "custom-streaming",
        presetId: "custom-streaming",
        streamingUrl: "ws://localhost:8080/asr",
        streamingModel: "",
        streamingLanguage: "auto",
        streamingProtocol: "pcm-json"
      })
    });
    expect(
      resolveStreamingProbeTarget({
        type: "custom-streaming",
        streamingUrl: "wss://example.com/realtime",
        streamingProtocol: "openai-realtime"
      })
    ).toEqual({ ok: false, error: "请填写流式模型名" });
    expect(
      resolveStreamingProbeTarget({
        type: "custom-streaming",
        streamingUrl: "ws://example.com/realtime",
        streamingModel: "whisper-1"
      })
    ).toEqual({ ok: false, error: "非回环地址必须使用 wss://" });
  });

  it("腾讯与百炼校验凭据字段", () => {
    expect(
      resolveStreamingProbeTarget({
        type: "tencent-asr",
        apiKey: JSON.stringify({ secretId: "AKID", secretKey: "SK" })
      })
    ).toEqual({ ok: false, error: "腾讯云实时识别需要填写 AppID" });
    expect(
      resolveStreamingProbeTarget({
        type: "dashscope-paraformer",
        apiKey: ""
      })
    ).toEqual({ ok: false, error: "请填写阿里云百炼 API Key" });
    expect(resolveStreamingProbeTarget({ type: "openai-transcriptions" })).toEqual({
      ok: false,
      error: "暂不支持的流式平台类型：openai-transcriptions"
    });
  });
});

describe("testStreamingTargetConnection", () => {
  function customTarget(overrides: Partial<StreamingTarget> = {}): StreamingTarget {
    return {
      providerId: "probe",
      presetId: "custom-streaming",
      name: "probe",
      type: "custom-streaming",
      streamingUrl: "wss://example.com/realtime",
      streamingModel: "gpt-4o-transcribe",
      streamingLanguage: "zh",
      streamingProtocol: "openai-realtime",
      apiKey: "sk-test",
      ...overrides
    };
  }

  it("OpenAI Realtime 兼容端点：注入 Bearer 规则，会话就绪后立即关闭且不发送音频", async () => {
    const promise = testStreamingTargetConnection(customTarget(), new AbortController().signal);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0]!;
    expect(ws.url).toBe("wss://example.com/realtime");
    expect(updateSessionRules).toHaveBeenCalledWith(
      expect.objectContaining({
        addRules: [
          expect.objectContaining({
            id: 9006,
            action: {
              type: "modifyHeaders",
              requestHeaders: [{ header: "Authorization", operation: "set", value: "Bearer sk-test" }]
            }
          })
        ]
      })
    );
    ws.emitOpen();
    expect(ws.sent).toHaveLength(1);
    expect(JSON.parse(String(ws.sent[0]))).toMatchObject({
      type: "session.update",
      session: { type: "transcription" }
    });
    ws.emitMessage(JSON.stringify({ type: "session.created" }));
    ws.emitMessage(JSON.stringify({ type: "session.updated" }));
    await expect(promise).resolves.toEqual({ ok: true, message: "流式连接成功" });
    expect(ws.sent).toHaveLength(1);
    expect(ws.closed.some((entry) => entry.code === 1000)).toBe(true);
    expect(
      updateSessionRules.mock.calls.some((call) => {
        const arg = call[0] as { removeRuleIds?: number[] };
        return Array.isArray(arg.removeRuleIds) && arg.removeRuleIds.includes(9006);
      })
    ).toBe(true);
  });

  it("腾讯实时识别：签名 URL 握手确认即就绪，不注入 DNR 规则", async () => {
    const target: StreamingTarget = {
      providerId: "probe",
      presetId: "tencent-asr",
      name: "probe",
      type: "tencent-asr",
      streamingUrl: "wss://asr.cloud.tencent.com/asr/v2",
      streamingModel: "16k_zh",
      streamingLanguage: "zh",
      streamingProtocol: "tencent-realtime",
      apiKey: "",
      tencent: { appId: "1250000000", secretId: "AKIDtest", secretKey: "secret-key" }
    };
    const promise = testStreamingTargetConnection(target, new AbortController().signal);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0]!;
    const url = new URL(ws.url);
    expect(url.pathname).toBe("/asr/v2/1250000000");
    expect(url.searchParams.get("signature")).toBeTruthy();
    expect(updateSessionRules).not.toHaveBeenCalled();
    ws.emitOpen();
    expect(ws.sent).toEqual([]);
    ws.emitMessage(JSON.stringify({ code: 0, message: "success" }));
    await expect(promise).resolves.toEqual({ ok: true, message: "流式连接成功" });
    expect(ws.closed.some((entry) => entry.code === 1000)).toBe(true);
  });

  it("服务端错误返回失败原因并清理规则", async () => {
    const promise = testStreamingTargetConnection(customTarget(), new AbortController().signal);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    ws.emitMessage(
      JSON.stringify({ type: "error", error: { message: "Invalid API key", code: "invalid_api_key" } })
    );
    const result = await promise;
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toContain("Invalid API key");
    expect(
      updateSessionRules.mock.calls.some((call) => {
        const arg = call[0] as { removeRuleIds?: number[] };
        return Array.isArray(arg.removeRuleIds) && arg.removeRuleIds.includes(9006);
      })
    ).toBe(true);
  });

  it("中止信号取消等待并关闭连接", async () => {
    const abort = new AbortController();
    const promise = testStreamingTargetConnection(customTarget(), abort.signal);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0]!;
    abort.abort();
    const result = await promise;
    expect(result.ok).toBe(false);
    expect(ws.closed.some((entry) => entry.code === 1000)).toBe(true);
  });
});
