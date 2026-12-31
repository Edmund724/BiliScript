import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import {
  HOST_INVALID_ORIGIN_HINT,
  HOST_PERMISSION_HINT
} from "../../apps/extension/src/core/host-permissions.js";
import type { AsrRuntimeConfig } from "../../apps/extension/src/entry/offscreen-asr.js";
import {
  installMinimalChromeHost,
  type MinimalChromeHost,
  type MinimalChromeHostOptions
} from "../helpers/chrome-runtime-host.js";
import { clearSharedSlots, setupEnvironment } from "../setup.js";
import { isOffscreenPortAckFrame } from "../../apps/extension/src/core/offscreen-port-protocol.js";

const ASR_BASE_URL = "https://api.siliconflow.cn/v1";

const RUNTIME_CONFIG_BASE: AsrRuntimeConfig = {
  asrAutoFallback: true,
  activeAsrProviderId: "p1",
  providers: [
    {
      id: "p1",
      type: "openai-transcriptions",
      name: "硅基流动",
      presetId: "preset-siliconflow",
      baseUrl: ASR_BASE_URL,
      model: "FunASR-Nano-2512",
      supportsTimestamps: true,
      enabled: true
    }
  ],
  activeKey: "sk-test",
  asrLanguage: "auto"
};

const RUNTIME_CONFIG_RESPONSE = {
  ok: true,
  ...RUNTIME_CONFIG_BASE
};

function resetOffscreenState() {
  vi.resetModules();
  vi.useRealTimers();
  setupEnvironment();
  clearSharedSlots();
}

async function loadOffscreen() {
  return import("../../apps/extension/src/entry/offscreen.js");
}

function connectAsrPort(host: MinimalChromeHost) {
  const listener = host.onConnectListeners.at(-1)!;
  expect(listener, "offscreen.js 应已在模块加载时注册 onConnect 监听").toBeTruthy();
  const listeners = new Set<(message: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  const port = {
    name: "asr-decode",
    sender: { id: chrome.runtime.id },
    postMessage: vi.fn(),
    onMessage: {
      addListener: (fn: (message: unknown) => void) => listeners.add(fn),
      removeListener: (fn: (message: unknown) => void) => listeners.delete(fn)
    },
    onDisconnect: {
      addListener: vi.fn((fn: () => void) => disconnectListeners.add(fn)),
      removeListener: vi.fn((fn: () => void) => disconnectListeners.delete(fn))
    },
    disconnect: vi.fn(() => {
      for (const fn of [...disconnectListeners]) {
        fn();
      }
    })
  };
  listener(port as unknown as chrome.runtime.Port);
  const emitPortMessage = (msg: unknown) => {
    for (const fn of [...listeners]) {
      fn(msg);
    }
  };
  return { port, taskListener: [...listeners][0], emitPortMessage };
}

function businessMessages(port: { postMessage: ReturnType<typeof vi.fn> }): Array<Record<string, unknown>> {
  return port.postMessage.mock.calls
    .map(([message]) => message)
    .filter((message) => !isOffscreenPortAckFrame(message)) as Array<Record<string, unknown>>;
}

async function waitForFirstBusinessMessage(
  port: { postMessage: ReturnType<typeof vi.fn> }
): Promise<Record<string, unknown>> {
  await vi.waitFor(() => expect(businessMessages(port).length).toBeGreaterThan(0));
  const [first] = businessMessages(port);
  if (!first) throw new Error("missing business message");
  return first;
}

function installFakeAudioContext(durationSec: number) {
  const mono = () => {
    const data = new Float32Array(16_000 * durationSec);
    for (let i = 0; i < data.length; i += 1) {
      data[i] = Math.sin(i / 50) * 0.4;
    }
    return data;
  };
  class FakeAudioContext {
    async decodeAudioData() {
      return { duration: durationSec, getChannelData: mono };
    }
    close() {}
  }
  class FakeOfflineAudioContext {
    destination = {};
    createBufferSource() {
      return { buffer: null, connect() {}, start() {} };
    }
    async startRendering() {
      return { getChannelData: mono };
    }
  }
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);
}

function buildStreamFixtures(): { init: Uint8Array; seg: Uint8Array } {
  const writeU32 = (arr: Uint8Array, p: number, value: number) => {
    arr[p] = (value >>> 24) & 0xff;
    arr[p + 1] = (value >>> 16) & 0xff;
    arr[p + 2] = (value >>> 8) & 0xff;
    arr[p + 3] = value & 0xff;
  };
  const makeBox = (type: string, payload: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + payload.length);
    writeU32(out, 0, out.length);
    for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
    out.set(payload, 8);
    return out;
  };
  const ftyp = makeBox("ftyp", new Uint8Array(12));
  const trun = new Uint8Array(8 + 8);
  const dv = new DataView(trun.buffer);
  dv.setUint32(0, 0x000200);
  dv.setUint32(4, 2);
  dv.setUint32(8, 16);
  dv.setUint32(12, 16);
  const moof = makeBox("moof", makeBox("traf", makeBox("trun", trun)));
  const mdat = makeBox("mdat", new Uint8Array(32).fill(0x2a));
  const seg = new Uint8Array(moof.length + mdat.length);
  seg.set(moof, 0);
  seg.set(mdat, moof.length);
  return { init: ftyp, seg };
}

function createHostContext() {
  resetOffscreenState();
  let host = installMinimalChromeHost({
    preserveExisting: true,
    onConnect: true,
    replyStyle: "both",
    replies: { "get-debug-log-gate": { ok: true } }
  });

  function swapHost(options: MinimalChromeHostOptions) {
    const registered = host.onConnectListeners.slice();
    host = installMinimalChromeHost({
      preserveExisting: true,
      onConnect: true,
      ...options
    });
    host.onConnectListeners.push(...registered);
  }

  return {
    getHost: () => host,
    swapHost
  };
}

beforeAll(async () => {
  await import("../../apps/extension/src/entry/offscreen-asr.js");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ASR 转写链真实 Chrome IPC 权限预检与下载放行", () => {
  let host: MinimalChromeHost;
  let fetchMock: ReturnType<typeof vi.fn>;
  let events: string[] = [];
  let checkReply: unknown;

  beforeEach(() => {
    resetOffscreenState();
    events = [];
    checkReply = { granted: true };
    host = installMinimalChromeHost({
      preserveExisting: true,
      onConnect: true,
      replyStyle: "both",
      replies: {
        "get-asr-runtime-config": () => {
          events.push("msg:get-asr-runtime-config");
          return RUNTIME_CONFIG_RESPONSE;
        },
        "check-provider-origin": () => {
          events.push("msg:check-provider-origin");
          return checkReply;
        }
      }
    });
    fetchMock = vi.fn(async (_url: unknown, init?: { method?: string }) => {
      events.push(`fetch:${init?.method || "GET"}`);
      return { ok: false, status: 500 };
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  async function runDecodeTask() {
    const { port, taskListener } = connectAsrPort(host);
    taskListener({ action: "asr-decode", task: { audioUrl: "https://x/a.m4s" } });
    const payload = await waitForFirstBusinessMessage(port);
    return { port, payload };
  }

  it("未授权（SW 回 { granted: false }）阻断下载；已授权放行下载；baseUrl 非法不发 IPC", async () => {
    await loadOffscreen();
    checkReply = { granted: false };

    const denied = await runDecodeTask();
    expect(denied.payload).toEqual({ type: "error", error: HOST_PERMISSION_HINT, kind: "no-asr-config" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(events.indexOf("msg:check-provider-origin")).toBeGreaterThan(events.indexOf("msg:get-asr-runtime-config"));

    checkReply = { granted: true };
    const granted = await runDecodeTask();
    expect(granted.payload).toEqual({
      type: "error",
      error: expect.stringContaining("音频下载失败"),
      kind: "asr-media"
    });
    expect(events.indexOf("msg:check-provider-origin")).toBeLessThan(events.indexOf("fetch:HEAD"));

    events = [];
    fetchMock.mockClear();
    resetOffscreenState();
    host = installMinimalChromeHost({
      preserveExisting: true,
      onConnect: true,
      replyStyle: "both",
      replies: {
        "get-asr-runtime-config": () => ({
          ...RUNTIME_CONFIG_RESPONSE,
          providers: [{ ...RUNTIME_CONFIG_RESPONSE.providers![0], baseUrl: "oops" }]
        }),
        "check-provider-origin": () => {
          events.push("msg:check-provider-origin");
          return { granted: true, status: "granted" };
        }
      }
    });
    vi.stubGlobal("fetch", fetchMock);
    await loadOffscreen();

    const invalid = await runDecodeTask();
    expect(invalid.payload).toEqual({ type: "error", error: HOST_INVALID_ORIGIN_HINT, kind: "no-asr-config" });
    expect(events).not.toContain("msg:check-provider-origin");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

const PROBE_MODEL = "XingChenAGI/XingChenASR-V3.2";
const PROBE_TASK = {
  type: "openai-transcriptions",
  baseUrl: ASR_BASE_URL,
  model: PROBE_MODEL,
  apiKey: "sk-draft",
  language: "auto"
};

interface RecordedProbeRequest {
  url: string;
  init?: RequestInit & { headers?: Record<string, string> };
}

function createProbeContext() {
  resetOffscreenState();
  const requests: RecordedProbeRequest[] = [];
  const messages: string[] = [];
  let platformStatus = 200;
  let platformBody: unknown = { text: "" };

  const host = installMinimalChromeHost({
    preserveExisting: true,
    onConnect: true,
    replyStyle: "both",
    replies: {
      "check-provider-origin": () => ({ granted: true }),
      "get-asr-runtime-config": () => {
        messages.push("get-asr-runtime-config");
        return { ok: true };
      },
      "offscreen-request-close": () => {
        messages.push("offscreen-request-close");
        return { ok: true };
      }
    }
  });

  const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
    requests.push({
      url: String(url),
      ...(init !== undefined ? { init: init as NonNullable<RecordedProbeRequest["init"]> } : {})
    });
    return {
      ok: platformStatus >= 200 && platformStatus < 300,
      status: platformStatus,
      json: async () => platformBody,
      text: async () => JSON.stringify(platformBody)
    };
  });
  vi.stubGlobal("fetch", fetchMock);

  async function runProbe(task: Record<string, unknown> = PROBE_TASK) {
    const { port, taskListener } = connectAsrPort(host);
    taskListener({ action: "asr-probe", task });
    const payload = (await waitForFirstBusinessMessage(port)) as {
      type?: string;
      ok?: boolean;
      error?: string;
      kind?: string;
      status?: number;
    };
    return { port, payload };
  }

  return {
    host,
    fetchMock,
    requests,
    messages,
    runProbe,
    setPlatformResponse: (status: number, body: unknown) => {
      platformStatus = status;
      platformBody = body;
    }
  };
}

describe("探针走真适配器、生命周期簿记与多域权限预检", () => {
  async function parseProbeMultipart(init?: RecordedProbeRequest["init"]): Promise<FormData> {
    const contentType = init?.headers?.["Content-Type"] ?? "";
    expect(contentType).toMatch(/^multipart\/form-data;\s*boundary=/);
    expect(init?.body).toBeInstanceOf(Uint8Array);
    const bytes = init?.body instanceof Uint8Array ? init.body : new Uint8Array();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return new Response(copy, { headers: { "Content-Type": contentType } }).formData();
  }

  it("已授权打真 OpenAI 适配器（同 URL/Authorization/multipart/language=en 且不读配置），401 同源上报", async () => {
    const probe = createProbeContext();
    await loadOffscreen();

    const okRes = await probe.runProbe();
    expect(okRes.payload).toEqual({ type: "probe-result", ok: true });
    expect(probe.messages).not.toContain("get-asr-runtime-config");
    expect(probe.requests).toHaveLength(1);
    const { url, init } = probe.requests[0];
    expect(url).toBe(`${ASR_BASE_URL}/audio/transcriptions`);
    expect(init?.method).toBe("POST");
    expect(init?.headers?.Authorization).toBe("Bearer sk-draft");
    const firstForm = await parseProbeMultipart(init);
    expect(firstForm.get("model")).toBe(PROBE_MODEL);
    expect(firstForm.get("response_format")).toBe("verbose_json");

    await probe.runProbe({ ...PROBE_TASK, language: "en" });
    expect(probe.requests[1].url).toBe(`${ASR_BASE_URL}/audio/transcriptions`);
    const secondForm = await parseProbeMultipart(probe.requests[1].init);
    expect(secondForm.get("language")).toBe("en");

    probe.setPlatformResponse(401, { code: 30014, data: null, message: "Token is invalid." });
    const errRes = await probe.runProbe();
    expect(errRes.payload).toMatchObject({
      type: "probe-result",
      ok: false,
      kind: "asr-auth",
      status: 401
    });
    expect(errRes.payload.error).toContain("HTTP 401");
    expect(errRes.payload.error).toContain("Token is invalid");
    expect(probe.requests).toHaveLength(3);
  });

  it("探针终态照走端口簿记：回执发完后在短宽限窗口到期触发文档自关判定", async () => {
    const probe = createProbeContext();
    vi.useFakeTimers();
    try {
      await loadOffscreen();
      const { DEFAULT_ASR_IDLE_GRACE_MS } = await import("../../apps/extension/src/entry/offscreen-lifecycle.js");

      await probe.runProbe();
      expect(probe.messages).not.toContain("offscreen-request-close");

      await vi.advanceTimersByTimeAsync(DEFAULT_ASR_IDLE_GRACE_MS);
      expect(probe.messages).toContain("offscreen-request-close");
    } finally {
      vi.useRealTimers();
    }
  });

  it("百炼多域权限预检：缺 OSS 权限即拒发请求；全域名授权后分发至百炼与腾讯云适配器", async () => {
    resetOffscreenState();
    const checkedOrigins: string[] = [];
    const bailianTask = {
      presetId: "bailian-paraformer",
      type: "dashscope-paraformer",
      baseUrl: "https://dashscope.aliyuncs.com/api/v1",
      model: "paraformer-v2",
      apiKey: "sk-bailian",
      language: "zh"
    };

    let grantOss = false;
    const host = installMinimalChromeHost({
      preserveExisting: true,
      onConnect: true,
      replyStyle: "both",
      replies: {
        "check-provider-origin": (msg: unknown) => {
          const origin =
            typeof msg === "object" && msg !== null && "origin" in msg
              ? String((msg as { origin?: unknown }).origin || "")
              : "";
          checkedOrigins.push(origin);
          if (origin.includes("oss-cn-beijing")) {
            return { granted: grantOss };
          }
          return { granted: true };
        },
        "offscreen-request-close": { ok: true }
      }
    });
    await loadOffscreen();
    const fetchMock = vi.fn(async (url: unknown, _init?: RequestInit) => {
      const target = String(url);
      if (target.includes("/uploads")) {
        return new Response(
          JSON.stringify({
            data: {
              policy: "p",
              signature: "s",
              upload_dir: "dir",
              upload_host: "https://dashscope-file-mgr.oss-cn-beijing.aliyuncs.com",
              oss_access_key_id: "ak",
              x_oss_object_acl: "private",
              x_oss_forbid_overwrite: "true"
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (target.includes("dashscope-file-mgr.oss-cn-beijing.aliyuncs.com")) {
        return new Response(null, { status: 204 });
      }
      if (target.includes("/services/audio/asr/transcription")) {
        return new Response(JSON.stringify({ output: { task_id: "t-1" } }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
      if (target.includes("/tasks/t-1")) {
        return new Response(
          JSON.stringify({
            output: {
              task_id: "t-1",
              task_status: "SUCCEEDED",
              results: [
                {
                  subtask_status: "SUCCEEDED",
                  transcription_url: "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/res.json"
                }
              ]
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (target.includes("dashscope-result-bj.oss-cn-beijing.aliyuncs.com")) {
        return new Response(JSON.stringify({ transcripts: [{ text: "ok", sentences: [] }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
      if (target.includes("asr.tencentcloudapi.com")) {
        return new Response(
          JSON.stringify({ Response: { RequestId: "r-1", Data: { TaskId: 42, Status: 2, Result: "ok", ResultDetail: [] } } }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const blocked = connectAsrPort(host);
    blocked.taskListener({ action: "asr-probe", task: bailianTask });
    expect(await waitForFirstBusinessMessage(blocked.port)).toMatchObject({
      type: "probe-result",
      ok: false,
      kind: "no-asr-config"
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(checkedOrigins.some((o) => o.includes("oss-cn-beijing"))).toBe(true);

    grantOss = true;
    const bailianOk = connectAsrPort(host);
    bailianOk.taskListener({ action: "asr-probe", task: bailianTask });
    expect(await waitForFirstBusinessMessage(bailianOk.port)).toEqual({ type: "probe-result", ok: true });
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("dashscope.aliyuncs.com"))).toBe(true);

    const tencentOk = connectAsrPort(host);
    tencentOk.taskListener({
      action: "asr-probe",
      task: {
        presetId: "tencent-asr",
        type: "tencent-asr",
        baseUrl: "https://asr.tencentcloudapi.com",
        model: "auto",
        apiKey: JSON.stringify({ secretId: "sid", secretKey: "skey" }),
        language: "zh"
      }
    });
    expect(await waitForFirstBusinessMessage(tencentOk.port)).toEqual({ type: "probe-result", ok: true });
    const tencentProbeCall = fetchMock.mock.calls.find(([u]) => String(u).includes("asr.tencentcloudapi.com"));
    const tencentProbeInit = tencentProbeCall?.[1];
    const tencentProbeBody: unknown =
      tencentProbeInit && typeof tencentProbeInit === "object" && "body" in tencentProbeInit
        ? JSON.parse(String(tencentProbeInit.body))
        : null;
    expect(tencentProbeBody).toMatchObject({
      EngineModelType: "16k_zh",
      ResTextFormat: 2
    });
  });
});

describe("推流解码握手、腾讯云适配器接线与 AgentBridge 透传", () => {
  let ctx: ReturnType<typeof createHostContext>;

  beforeEach(() => {
    ctx = createHostContext();
  });

  it("stream 模式完整握手：stream-ready → init/chunk + stream-ack → end → done", async () => {
    await loadOffscreen();
    ctx.swapHost({
      replies: {
        "get-asr-runtime-config": { ...RUNTIME_CONFIG_RESPONSE, asrAutoFallback: false },
        "check-provider-origin": { granted: true },
        "offscreen-request-close": { ok: true }
      }
    });
    installFakeAudioContext(5);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ text: "hello youtube", segments: [{ start: 0, end: 2, text: "hello youtube" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      )
    );

    const { port, emitPortMessage } = connectAsrPort(ctx.getHost());
    emitPortMessage({ action: "asr-decode", task: { sourceMode: "stream", trigger: "manual" } });
    await vi.waitFor(() =>
      expect(port.postMessage.mock.calls.some(([m]) => m?.type === "stream-ready")).toBe(true)
    );

    const { init, seg } = buildStreamFixtures();
    emitPortMessage({ action: "asr-stream-init", dataBase64: bytesToBase64(init) });
    emitPortMessage({ action: "asr-stream-chunk", seq: 1, dataBase64: bytesToBase64(seg) });
    await vi.waitFor(() =>
      expect(port.postMessage.mock.calls.some(([m]) => m?.type === "stream-ack" && m?.seq === 1)).toBe(true)
    );
    emitPortMessage({ action: "asr-stream-end" });

    await vi.waitFor(() =>
      expect(port.postMessage.mock.calls.some(([m]) => m?.type === "done")).toBe(true)
    );
    const doneMsg = port.postMessage.mock.calls.find(([m]) => m?.type === "done")![0];
    expect(doneMsg.totalChunks).toBe(1);
    expect(doneMsg.failedChunks).toBe(0);
  });

  it("asr-decode 携带 videoMeta 且腾讯云引擎为 auto 时，全链路透传至适配器并按标题脚本选择 16k_ja", async () => {
    await loadOffscreen();
    const tencentBodies: unknown[] = [];
    ctx.swapHost({
      replyStyle: "both",
      replies: {
        "get-asr-runtime-config": () => ({
          ok: true,
          asrAutoFallback: true,
          activeAsrProviderId: "p_tx_auto",
          activeKey: JSON.stringify({ secretId: "sid-auto", secretKey: "skey-auto" }),
          asrLanguage: "auto",
          providers: [
            {
              id: "p_tx_auto",
              presetId: "tencent-asr",
              name: "腾讯云 ASR",
              type: "tencent-asr",
              baseUrl: "https://asr.tencentcloudapi.com",
              model: "auto",
              supportsTimestamps: true,
              enabled: true
            }
          ]
        }),
        "check-provider-origin": () => ({ granted: true }),
        "offscreen-request-close": { ok: true }
      }
    });
    installFakeAudioContext(5);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        if (String(url).includes("asr.tencentcloudapi.com")) {
          const action =
            init?.headers && typeof init.headers === "object" && "X-TC-Action" in init.headers
              ? String(Reflect.get(init.headers, "X-TC-Action"))
              : "";
          if (action === "CreateRecTask" && typeof init?.body === "string") {
            tencentBodies.push(JSON.parse(init.body));
            return new Response(JSON.stringify({ Response: { Data: { TaskId: 9001 } } }), {
              status: 200,
              headers: { "content-type": "application/json" }
            });
          }
          return new Response(
            JSON.stringify({
              Response: {
                Data: {
                  Status: 2,
                  Result: "[0:0.000,0:1.500] こんにちは世界",
                  ResultDetail: null
                }
              }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response("not found", { status: 404 });
      })
    );

    const { port, emitPortMessage } = connectAsrPort(ctx.getHost());
    emitPortMessage({
      action: "asr-decode",
      task: {
        sourceMode: "stream",
        trigger: "manual",
        videoMeta: {
          title: "【歌ってみた】夜に駆ける / YOASOBI",
          description: "搬运自外网，这是一段很长的中文搬运介绍。"
        }
      }
    });
    await vi.waitFor(() =>
      expect(port.postMessage.mock.calls.some(([m]) => m?.type === "stream-ready")).toBe(true)
    );
    const { init, seg } = buildStreamFixtures();
    emitPortMessage({ action: "asr-stream-init", dataBase64: bytesToBase64(init) });
    emitPortMessage({ action: "asr-stream-chunk", seq: 1, dataBase64: bytesToBase64(seg) });
    emitPortMessage({ action: "asr-stream-end" });

    await vi.waitFor(() =>
      expect(port.postMessage.mock.calls.some(([m]) => m?.type === "done")).toBe(true)
    );
    expect(tencentBodies[0]).toMatchObject({ EngineModelType: "16k_ja", ResTextFormat: 0 });
  });

  it("agent-bridge-offscreen-asr 透传 PGC/PUGV 参数并在试看受限时返回结构化 reason", async () => {
    const messageListeners: Array<
      (
        message: unknown,
        sender: chrome.runtime.MessageSender,
        sendResponse: (resp: unknown) => void
      ) => boolean | void
    > = [];
    const addMessageListener = vi.spyOn(chrome.runtime.onMessage, "addListener").mockImplementation((fn) => {
      messageListeners.push(
        fn as (
          message: unknown,
          sender: chrome.runtime.MessageSender,
          sendResponse: (resp: unknown) => void
        ) => boolean | void
      );
    });
    await loadOffscreen();
    addMessageListener.mockRestore();
    const fetchedUrls: string[] = [];
    ctx.swapHost({
      replyStyle: "both",
      replies: {
        "offscreen-request-close": { ok: true },
        "fetch-json": (msg: unknown) => {
          const url = String((msg as { url?: unknown })?.url || "");
          fetchedUrls.push(url);
          return {
            ok: true,
            data: {
              code: 0,
              data: {
                is_preview: 1,
                dash: {
                  audio: [{ bandwidth: 64800, baseUrl: "https://upos-sz-mirrorcos.bilivideo.com/preview.m4s" }]
                }
              }
            }
          };
        }
      }
    });

    const response = await new Promise<Record<string, unknown>>((resolve, reject) => {
      let handled = false;
      for (const listener of messageListeners) {
        const keepOpen = listener(
          {
            type: "agent-bridge-offscreen-asr",
            asrConfigHash: "0".repeat(64),
            bvid: "cheese~88002",
            cid: "99002",
            contentKind: "cheese",
            aid: "77002",
            epId: "88002",
            expectedDurationSec: 1800,
            isPreviewHint: true,
            trigger: "manual"
          },
          {} as chrome.runtime.MessageSender,
          (resp: unknown) => resolve((resp || {}) as Record<string, unknown>)
        );
        if (keepOpen === true) {
          handled = true;
          break;
        }
      }
      if (!handled) {
        reject(new Error("agent-bridge-offscreen-asr listener not found"));
      }
    });

    expect(fetchedUrls).toEqual([
      "https://api.bilibili.com/pugv/player/web/playurl?avid=77002&cid=99002&ep_id=88002&fnval=16"
    ]);
    expect(response.ok).toBe(false);
    expect(response.reason).toBe("bili-preview-only");
  });

  it("offscreen 无 chrome.storage.local 时经 background 读写腾讯云极速版耗尽月缓存，且探针清缓存并校验 AppID", async () => {
    const currentMonth = (() => {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    })();
    let persistedExhaustedMonth = "";
    const quotaMessages: Array<Record<string, unknown>> = [];

    resetOffscreenState();
    const tencentKeyWithAppId = JSON.stringify({
      secretId: "AKID_OFFSCREEN",
      secretKey: "SECRET_OFFSCREEN",
      appId: "1250000099"
    });
    const host = installMinimalChromeHost({
      preserveExisting: true,
      onConnect: true,
      replyStyle: "both",
      replies: {
        "check-provider-origin": { granted: true, status: "granted" },
        "offscreen-request-close": { ok: true },
        "get-asr-runtime-config": () => ({
          ok: true,
          asrAutoFallback: true,
          activeAsrProviderId: "asr_tx",
          providers: [
            {
              id: "asr_tx",
              presetId: "tencent-asr",
              name: "腾讯云 ASR",
              type: "tencent-asr",
              baseUrl: "https://asr.tencentcloudapi.com",
              model: "16k_zh",
              supportsTimestamps: true,
              enabled: true
            }
          ],
          activeKey: tencentKeyWithAppId,
          asrLanguage: "auto",
          ...(persistedExhaustedMonth ? { tencentFlashExhaustedMonth: persistedExhaustedMonth } : {})
        }),
        "tencent-asr-flash-quota": (rawMsg: unknown) => {
          const msg = rawMsg && typeof rawMsg === "object" ? (rawMsg as Record<string, unknown>) : {};
          quotaMessages.push(msg);
          if (msg.op === "set" && typeof msg.month === "string") {
            persistedExhaustedMonth = msg.month;
          } else if (msg.op === "clear") {
            persistedExhaustedMonth = "";
          }
          return { ok: true };
        }
      }
    });
    Reflect.deleteProperty(globalThis.chrome, "storage");
    await loadOffscreen();
    expect(globalThis.chrome.storage).toBeUndefined();

    installFakeAudioContext(30);
    const requestUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const target = String(url);
        requestUrls.push(target);
        if (target.includes("asr.cloud.tencent.com")) {
          return new Response(JSON.stringify({ code: 4004, message: "resource package exhausted" }), {
            status: 200,
            headers: { "content-type": "application/json" }
          });
        }
        return new Response(
          JSON.stringify({
            Response: { Data: { TaskId: 99, Status: 2, Result: "[0:0.000,0:1.000] ok", ResultDetail: [] } }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      })
    );

    const { init, seg } = buildStreamFixtures();
    const { port, emitPortMessage } = connectAsrPort(host);
    emitPortMessage({ action: "asr-decode", task: { sourceMode: "stream", trigger: "manual" } });
    await vi.waitFor(() =>
      expect(port.postMessage.mock.calls.some(([m]) => m?.type === "stream-ready")).toBe(true)
    );
    emitPortMessage({ action: "asr-stream-init", dataBase64: bytesToBase64(init) });
    emitPortMessage({ action: "asr-stream-chunk", seq: 1, dataBase64: bytesToBase64(seg) });
    emitPortMessage({ action: "asr-stream-end" });

    await vi.waitFor(() =>
      expect(port.postMessage.mock.calls.some(([m]) => m?.type === "done")).toBe(true)
    );
    expect(port.postMessage.mock.calls.find(([m]) => m?.type === "done")?.[0]?.failedChunks).toBe(0);
    expect(persistedExhaustedMonth).toBe(currentMonth);
    expect(quotaMessages).toContainEqual({ type: "tencent-asr-flash-quota", op: "set", month: currentMonth });
    expect(requestUrls.filter((u) => u.includes("asr.cloud.tencent.com")).length).toBeGreaterThanOrEqual(1);

    requestUrls.length = 0;
    const secondVideo = connectAsrPort(host);
    secondVideo.emitPortMessage({ action: "asr-decode", task: { sourceMode: "stream", trigger: "manual" } });
    await vi.waitFor(() =>
      expect(secondVideo.port.postMessage.mock.calls.some(([m]) => m?.type === "stream-ready")).toBe(true)
    );
    secondVideo.emitPortMessage({ action: "asr-stream-init", dataBase64: bytesToBase64(init) });
    secondVideo.emitPortMessage({ action: "asr-stream-chunk", seq: 1, dataBase64: bytesToBase64(seg) });
    secondVideo.emitPortMessage({ action: "asr-stream-end" });
    await vi.waitFor(() =>
      expect(secondVideo.port.postMessage.mock.calls.some(([m]) => m?.type === "done")).toBe(true)
    );
    expect(requestUrls.filter((u) => u.includes("asr.cloud.tencent.com"))).toHaveLength(0);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const target = String(url);
        requestUrls.push(target);
        if (target.includes("asr.cloud.tencent.com")) {
          return new Response(JSON.stringify({ code: 4002, message: "auth failed" }), {
            status: 200,
            headers: { "content-type": "application/json" }
          });
        }
        return new Response(
          JSON.stringify({
            Response: { Data: { TaskId: 100, Status: 2, Result: "ok", ResultDetail: [] } }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      })
    );
    const quotaCountBeforeProbes = quotaMessages.length;
    requestUrls.length = 0;
    const badAppIdProbe = connectAsrPort(host);
    badAppIdProbe.taskListener({
      action: "asr-probe",
      task: {
        presetId: "tencent-asr",
        type: "tencent-asr",
        baseUrl: "https://asr.tencentcloudapi.com",
        model: "auto",
        apiKey: tencentKeyWithAppId,
        language: "auto"
      }
    });
    const badProbeResult = await waitForFirstBusinessMessage(badAppIdProbe.port);
    expect(badProbeResult).toMatchObject({ type: "probe-result", ok: false, kind: "asr-auth" });
    expect(String(badProbeResult.error ?? "")).toContain("APPID");
    expect(persistedExhaustedMonth).toBe(currentMonth);
    expect(quotaMessages).toHaveLength(quotaCountBeforeProbes);
    expect(requestUrls.some((u) => u.includes("asr.cloud.tencent.com"))).toBe(true);
    expect(requestUrls.some((u) => u.includes("asr.tencentcloudapi.com"))).toBe(false);

    persistedExhaustedMonth = "";
    requestUrls.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const target = String(url);
        requestUrls.push(target);
        if (target.includes("asr.cloud.tencent.com")) {
          return new Response(
            JSON.stringify({ code: 4004, message: "AppID 资源包耗尽，请开通后付费或者购买资源包" }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify({
            Response: { Data: { TaskId: 101, Status: 2, Result: "", ResultDetail: [] } }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      })
    );
    const fallbackProbe = connectAsrPort(host);
    fallbackProbe.taskListener({
      action: "asr-probe",
      task: {
        presetId: "tencent-asr",
        type: "tencent-asr",
        baseUrl: "https://asr.tencentcloudapi.com",
        model: "auto",
        apiKey: tencentKeyWithAppId,
        language: "auto"
      }
    });
    expect(await waitForFirstBusinessMessage(fallbackProbe.port)).toEqual({ type: "probe-result", ok: true });
    expect(persistedExhaustedMonth).toBe("");
    expect(quotaMessages).toHaveLength(quotaCountBeforeProbes);
    expect(requestUrls.some((u) => u.includes("asr.cloud.tencent.com"))).toBe(true);
    expect(requestUrls.some((u) => u.includes("asr.tencentcloudapi.com"))).toBe(true);
  });

  it("存量腾讯云仅授权标准版域时：无 AppID 的 probe 与 decode 正常放行，有 AppID 明确报缺权限", async () => {
    resetOffscreenState();
    const keyWithoutAppId = JSON.stringify({ secretId: "AKID_STD", secretKey: "SECRET_STD" });
    const keyWithAppId = JSON.stringify({
      secretId: "AKID_FLASH",
      secretKey: "SECRET_FLASH",
      appId: "1250000099"
    });
    let activeKey = keyWithoutAppId;
    const checkedOrigins: string[] = [];

    const host = installMinimalChromeHost({
      preserveExisting: true,
      onConnect: true,
      replyStyle: "both",
      replies: {
        "check-provider-origin": (rawMsg: unknown) => {
          const origin =
            rawMsg && typeof rawMsg === "object" && "origin" in rawMsg
              ? String(rawMsg.origin || "")
              : "";
          checkedOrigins.push(origin);
          if (origin.includes("asr.cloud.tencent.com")) {
            return { granted: false, status: "denied" };
          }
          return { granted: true, status: "granted" };
        },
        "offscreen-request-close": { ok: true },
        "get-asr-runtime-config": () => ({
          ok: true,
          asrAutoFallback: true,
          activeAsrProviderId: "asr_tx",
          providers: [
            {
              id: "asr_tx",
              presetId: "tencent-asr",
              name: "腾讯云 ASR",
              type: "tencent-asr",
              baseUrl: "https://asr.tencentcloudapi.com",
              model: "16k_zh",
              supportsTimestamps: true,
              enabled: true
            }
          ],
          activeKey,
          asrLanguage: "auto"
        })
      }
    });
    await loadOffscreen();
    installFakeAudioContext(10);

    const fetchMock = vi.fn(async (url: unknown, _init?: RequestInit) => {
      if (String(url).includes("asr.tencentcloudapi.com")) {
        return new Response(
          JSON.stringify({
            Response: { Data: { TaskId: 77, Status: 2, Result: "[0:0.000,0:1.000] std ok", ResultDetail: [] } }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("unexpected", { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const probeNoAppId = connectAsrPort(host);
    probeNoAppId.taskListener({
      action: "asr-probe",
      task: {
        presetId: "tencent-asr",
        type: "tencent-asr",
        baseUrl: "https://asr.tencentcloudapi.com",
        model: "auto",
        apiKey: keyWithoutAppId,
        language: "zh"
      }
    });
    expect(await waitForFirstBusinessMessage(probeNoAppId.port)).toEqual({ type: "probe-result", ok: true });
    expect(checkedOrigins.some((o) => o.includes("asr.cloud.tencent.com"))).toBe(false);

    const { init, seg } = buildStreamFixtures();
    const decodeNoAppId = connectAsrPort(host);
    decodeNoAppId.emitPortMessage({ action: "asr-decode", task: { sourceMode: "stream", trigger: "manual" } });
    await vi.waitFor(() =>
      expect(decodeNoAppId.port.postMessage.mock.calls.some(([m]) => m?.type === "stream-ready")).toBe(true)
    );
    decodeNoAppId.emitPortMessage({ action: "asr-stream-init", dataBase64: bytesToBase64(init) });
    decodeNoAppId.emitPortMessage({ action: "asr-stream-chunk", seq: 1, dataBase64: bytesToBase64(seg) });
    decodeNoAppId.emitPortMessage({ action: "asr-stream-end" });
    await vi.waitFor(() =>
      expect(decodeNoAppId.port.postMessage.mock.calls.some(([m]) => m?.type === "done")).toBe(true)
    );
    expect(decodeNoAppId.port.postMessage.mock.calls.find(([m]) => m?.type === "done")?.[0]?.failedChunks).toBe(0);
    expect(checkedOrigins.some((o) => o.includes("asr.cloud.tencent.com"))).toBe(false);

    fetchMock.mockClear();
    const probeWithAppId = connectAsrPort(host);
    probeWithAppId.taskListener({
      action: "asr-probe",
      task: {
        presetId: "tencent-asr",
        type: "tencent-asr",
        baseUrl: "https://asr.tencentcloudapi.com",
        model: "auto",
        apiKey: keyWithAppId,
        language: "zh"
      }
    });
    expect(await waitForFirstBusinessMessage(probeWithAppId.port)).toMatchObject({
      type: "probe-result",
      ok: false,
      kind: "no-asr-config"
    });
    expect(fetchMock).not.toHaveBeenCalled();

    activeKey = keyWithAppId;
    const decodeWithAppId = connectAsrPort(host);
    decodeWithAppId.emitPortMessage({ action: "asr-decode", task: { sourceMode: "stream", trigger: "manual" } });
    await vi.waitFor(() =>
      expect(decodeWithAppId.port.postMessage.mock.calls.some(([m]) => m?.type === "error")).toBe(true)
    );
    expect(decodeWithAppId.port.postMessage.mock.calls.find(([m]) => m?.type === "error")?.[0]).toMatchObject({
      type: "error",
      kind: "no-asr-config"
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(checkedOrigins.some((o) => o.includes("asr.cloud.tencent.com"))).toBe(true);
  });
});
