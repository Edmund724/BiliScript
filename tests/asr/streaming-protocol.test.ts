import { describe, expect, it } from "vitest";
import { base64ToBytes, bytesToBase64 } from "@biliscript/core/shared/bytes";
import {
  buildTencentRealtimeUrl,
  createStreamingProtocolDriver,
  describeStreamingCloseError,
  resolveStreamingDefaults,
  streamingPermissionOriginsFromUrl,
  supportsBatchAsrType,
  supportsStreamingAsrType,
  validateStreamingUrl
} from "@biliscript/core/asr/streaming";
import {
  BAILIAN_ASR_REALTIME_DEFAULT_MODEL,
  BAILIAN_ASR_REALTIME_URL,
  TENCENT_ASR_REALTIME_DEFAULT_ENGINE,
  TENCENT_ASR_REALTIME_URL
} from "@biliscript/core/settings/presets";
import {
  canUseProviderForLiveStreaming,
  normalizeAsrProvider
} from "@biliscript/core/asr/asr-provider-normalize";
import { resolveAsrPermissionOrigins } from "../../apps/extension/src/asr/asr-origins.js";

function json(value: unknown): string {
  return JSON.stringify(value);
}

describe("validateStreamingUrl 与权限 origin", () => {
  it("接受 wss 与回环 ws，去掉末尾斜杠", () => {
    expect(validateStreamingUrl("wss://example.com/realtime/")).toEqual({
      ok: true,
      url: "wss://example.com/realtime"
    });
    expect(validateStreamingUrl("ws://localhost:8080/asr")).toEqual({
      ok: true,
      url: "ws://localhost:8080/asr"
    });
    expect(validateStreamingUrl("ws://127.0.0.1:9000/asr").ok).toBe(true);
    expect(validateStreamingUrl("ws://[::1]:9000/asr").ok).toBe(true);
  });

  it("拒绝空值、非 WebSocket 协议、非回环 ws、userinfo、fragment 与密钥查询参数", () => {
    expect(validateStreamingUrl("")).toEqual({ ok: false, error: "请填写 WebSocket 地址" });
    expect(validateStreamingUrl("https://example.com/ws").error).toContain("ws://");
    expect(validateStreamingUrl("ws://example.com/ws")).toEqual({
      ok: false,
      error: "非回环地址必须使用 wss://"
    });
    expect(validateStreamingUrl("wss://user:pass@example.com/ws").error).toContain("用户名或密码");
    expect(validateStreamingUrl("wss://example.com/ws#frag").error).toContain("#");
    for (const key of ["key", "api_key", "apikey", "token", "access_token", "secret", "signature", "sig", "auth", "password", "x-api-key"]) {
      expect(validateStreamingUrl(`wss://example.com/ws?${key}=abc`).ok, key).toBe(false);
    }
    expect(validateStreamingUrl("wss://example.com/ws?region=cn").ok).toBe(true);
  });

  it("按目标域成对派生 HTTPS/WSS 或 HTTP/WS 权限", () => {
    expect(streamingPermissionOriginsFromUrl("wss://example.com/realtime")).toEqual([
      "https://example.com/*",
      "wss://example.com/*"
    ]);
    expect(streamingPermissionOriginsFromUrl("ws://127.0.0.1:8080/asr")).toEqual([
      "http://127.0.0.1/*",
      "ws://127.0.0.1/*"
    ]);
    expect(streamingPermissionOriginsFromUrl("https://example.com")).toEqual([]);
    expect(streamingPermissionOriginsFromUrl("")).toEqual([]);
  });

  it("ASR 权限派生包含流式 origin，腾讯无 AppID 时跳过极速版与实时 WSS", () => {
    const custom = resolveAsrPermissionOrigins({
      type: "custom-streaming",
      streamingUrl: "wss://asr.example.com/realtime"
    });
    expect(custom).toEqual(["https://asr.example.com/*", "wss://asr.example.com/*"]);

    const tencentNoAppId = resolveAsrPermissionOrigins({
      type: "tencent-asr",
      baseUrl: "https://asr.tencentcloudapi.com",
      streamingUrl: TENCENT_ASR_REALTIME_URL,
      includeTencentFlash: false
    });
    expect(tencentNoAppId).not.toContain("wss://asr.cloud.tencent.com/*");
    expect(tencentNoAppId).not.toContain("https://asr.cloud.tencent.com/*");

    const tencentWithAppId = resolveAsrPermissionOrigins({
      type: "tencent-asr",
      baseUrl: "https://asr.tencentcloudapi.com",
      streamingUrl: TENCENT_ASR_REALTIME_URL,
      includeTencentFlash: true
    });
    expect(tencentWithAppId).toContain("https://asr.cloud.tencent.com/*");
    expect(tencentWithAppId).toContain("wss://asr.cloud.tencent.com/*");
  });
});

describe("resolveStreamingDefaults 与 provider 归一化", () => {
  it("腾讯与百炼返回固定流式地址与默认模型，自定义端点保留用户配置", () => {
    expect(resolveStreamingDefaults("tencent-asr", {})).toEqual({
      streamingUrl: TENCENT_ASR_REALTIME_URL,
      streamingModel: TENCENT_ASR_REALTIME_DEFAULT_ENGINE,
      streamingLanguage: "zh",
      streamingProtocol: "tencent-realtime",
      supportsBatch: true,
      supportsStreaming: true
    });
    expect(resolveStreamingDefaults("dashscope-paraformer", { streamingLanguage: "auto" })).toEqual({
      streamingUrl: BAILIAN_ASR_REALTIME_URL,
      streamingModel: BAILIAN_ASR_REALTIME_DEFAULT_MODEL,
      streamingLanguage: "auto",
      streamingProtocol: "bailian-realtime",
      supportsBatch: true,
      supportsStreaming: true
    });
    expect(
      resolveStreamingDefaults("custom-streaming", {
        streamingUrl: " wss://example.com/asr ",
        streamingModel: " gpt-4o-transcribe ",
        streamingLanguage: "en",
        streamingProtocol: "pcm-json"
      })
    ).toEqual({
      streamingUrl: "wss://example.com/asr",
      streamingModel: "gpt-4o-transcribe",
      streamingLanguage: "en",
      streamingProtocol: "pcm-json",
      supportsBatch: false,
      supportsStreaming: true
    });
  });

  it("仅流式类型输出流式字段，自定义流式仅支持直播字幕", () => {
    const custom = normalizeAsrProvider({
      id: "s1",
      presetId: "custom-streaming",
      name: "本地端点",
      type: "custom-streaming",
      baseUrl: "https://ignored.example.com",
      model: "ignored",
      streamingUrl: "ws://localhost:8080/asr",
      streamingModel: "",
      streamingLanguage: "en",
      streamingProtocol: "pcm-json"
    });
    expect(custom).toMatchObject({
      id: "s1",
      type: "custom-streaming",
      baseUrl: "",
      model: "",
      streamingUrl: "ws://localhost:8080/asr",
      streamingModel: "",
      streamingLanguage: "en",
      streamingProtocol: "pcm-json",
      supportsBatch: false,
      supportsStreaming: true
    });
    expect(canUseProviderForLiveStreaming(custom)).toBe(true);
    expect(canUseProviderForLiveStreaming({ type: "groq-whisper" })).toBe(false);
    expect(supportsStreamingAsrType("tencent-asr")).toBe(true);
    expect(supportsStreamingAsrType("dashscope-paraformer")).toBe(true);
    expect(supportsStreamingAsrType("openai-transcriptions")).toBe(false);
    expect(supportsBatchAsrType("custom-streaming")).toBe(false);
    expect(supportsBatchAsrType("tencent-asr")).toBe(true);

    const batch = normalizeAsrProvider({
      id: "b1",
      presetId: "custom",
      name: "自定义",
      type: "openai-transcriptions",
      baseUrl: "https://example.com/v1",
      model: "whisper-1"
    });
    expect(batch).not.toHaveProperty("streamingUrl");
    expect(batch).not.toHaveProperty("streamingProtocol");
  });
});

describe("腾讯实时识别签名与协议", () => {
  it("按字典序拼接全部查询参数并计算 HMAC-SHA1 签名", async () => {
    const url = await buildTencentRealtimeUrl({
      baseUrl: TENCENT_ASR_REALTIME_URL,
      appId: "1250000000",
      secretId: "AKIDtest",
      secretKey: "secret-key",
      engineModelType: "16k_zh",
      voiceId: "voice-1",
      nowMs: 1700000000000,
      nonce: "123456"
    });
    const parsed = new URL(url);
    expect(parsed.protocol).toBe("wss:");
    expect(parsed.host).toBe("asr.cloud.tencent.com");
    expect(parsed.pathname).toBe("/asr/v2/1250000000");
    expect(parsed.searchParams.get("engine_model_type")).toBe("16k_zh");
    expect(parsed.searchParams.get("expired")).toBe("1700000300");
    expect(parsed.searchParams.get("needvad")).toBe("1");
    expect(parsed.searchParams.get("nonce")).toBe("123456");
    expect(parsed.searchParams.get("secretid")).toBe("AKIDtest");
    expect(parsed.searchParams.get("timestamp")).toBe("1700000000");
    expect(parsed.searchParams.get("voice_format")).toBe("1");
    expect(parsed.searchParams.get("voice_id")).toBe("voice-1");

    const signStr =
      "asr.cloud.tencent.com/asr/v2/1250000000?engine_model_type=16k_zh&expired=1700000300&needvad=1&nonce=123456&secretid=AKIDtest&timestamp=1700000000&voice_format=1&voice_id=voice-1";
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode("secret-key"),
      { name: "HMAC", hash: "SHA-1" },
      false,
      ["sign"]
    );
    const signatureBytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(signStr)));
    expect(parsed.searchParams.get("signature")).toBe(bytesToBase64(signatureBytes));
  });

  it("握手确认后返回 ready，按 index 过滤旧句迟到修订，错误码区分可重试", async () => {
    const driver = await createStreamingProtocolDriver({
      type: "tencent-asr",
      model: "16k_zh",
      tencent: { appId: "1250000000", secretId: "AKIDtest", secretKey: "secret-key" },
      nowMs: 1700000000000,
      nonce: "123456"
    });
    expect(driver.protocol).toBe("tencent-realtime");
    expect(driver.readyOnOpen).toBe(false);
    expect(driver.buildInitialMessages()).toEqual([]);
    expect(driver.buildStopMessage()).toBe(json({ type: "end" }));
    const pcm = new Uint8Array([1, 2, 3, 4]);
    expect(driver.buildAudioMessage(pcm)).toBe(pcm);

    expect(driver.handleMessage(json({ code: 0, message: "success", voice_id: "voice-1" }))).toEqual([
      { kind: "ready" }
    ]);
    expect(
      driver.handleMessage(
        json({
          code: 0,
          result: { slice_type: 1, index: 0, voice_text_str: "实时" }
        })
      )
    ).toEqual([{ kind: "interim", text: "实时", id: "0" }]);
    expect(
      driver.handleMessage(
        json({
          code: 0,
          result: { slice_type: 2, index: 0, voice_text_str: "实时字幕" }
        })
      )
    ).toEqual([{ kind: "final", text: "实时字幕", id: "0" }]);
    expect(
      driver.handleMessage(
        json({
          code: 0,
          result: { slice_type: 1, index: 0, voice_text_str: "实时" }
        })
      )
    ).toEqual([]);
    expect(
      driver.handleMessage(
        json({
          code: 0,
          result: { slice_type: 2, index: 1, voice_text_str: "下一句" }
        })
      )
    ).toEqual([{ kind: "final", text: "下一句", id: "1" }]);

    expect(driver.handleMessage(json({ code: 4002, message: "auth failed" }))).toEqual([
      expect.objectContaining({ kind: "error", fatal: true, retryable: false })
    ]);
    expect(driver.handleMessage(json({ code: 4004, message: "resource exhausted" }))).toEqual([
      expect.objectContaining({ kind: "error", fatal: true, retryable: false })
    ]);
    expect(driver.handleMessage(json({ code: 5000, message: "server busy" }))).toEqual([
      expect.objectContaining({ kind: "error", fatal: true, retryable: true })
    ]);
  });
});

describe("百炼实时识别协议", () => {
  it("携带 Bearer 鉴权并发送 run-task，按 sentence_id 过滤旧句", async () => {
    const driver = await createStreamingProtocolDriver({
      type: "dashscope-paraformer",
      model: "paraformer-realtime-v2",
      language: "zh",
      apiKey: "sk-bailian"
    });
    expect(driver.protocol).toBe("bailian-realtime");
    expect(driver.authHeaderName).toBe("Authorization");
    expect(driver.authHeaderValue).toBe("Bearer sk-bailian");
    expect(driver.readyOnOpen).toBe(false);
    const [runTaskRaw] = driver.buildInitialMessages();
    const runTask = JSON.parse(runTaskRaw ?? "{}") as {
      header: { action: string; task_id: string; streaming: string };
      payload: {
        model: string;
        parameters: { format: string; sample_rate: number; language_hints?: string[] };
      };
    };
    expect(runTask.header.action).toBe("run-task");
    expect(runTask.header.streaming).toBe("duplex");
    expect(runTask.header.task_id).toBeTruthy();
    expect(runTask.payload.model).toBe("paraformer-realtime-v2");
    expect(runTask.payload.parameters).toEqual({
      format: "pcm",
      sample_rate: 16000,
      language_hints: ["zh"]
    });
    const finish = JSON.parse(driver.buildStopMessage() ?? "{}") as {
      header: { action: string; task_id: string };
    };
    expect(finish.header.action).toBe("finish-task");
    expect(finish.header.task_id).toBe(runTask.header.task_id);

    expect(
      driver.handleMessage(
        json({ header: { event: "task-started", task_id: runTask.header.task_id }, payload: {} })
      )
    ).toEqual([{ kind: "ready" }]);
    expect(
      driver.handleMessage(
        json({
          header: { event: "result-generated" },
          payload: { output: { sentence: { sentence_id: 0, text: "你", sentence_end: false } } }
        })
      )
    ).toEqual([{ kind: "interim", text: "你", id: "0" }]);
    expect(
      driver.handleMessage(
        json({
          header: { event: "result-generated" },
          payload: { output: { sentence: { sentence_id: 0, text: "你好", sentence_end: true } } }
        })
      )
    ).toEqual([{ kind: "final", text: "你好", id: "0" }]);
    expect(
      driver.handleMessage(
        json({
          header: { event: "result-generated" },
          payload: { output: { sentence: { sentence_id: 0, text: "你", sentence_end: false } } }
        })
      )
    ).toEqual([]);
    expect(
      driver.handleMessage(
        json({
          header: { event: "result-generated" },
          payload: { output: { sentence: { sentence_id: 1, text: "世界", sentence_end: true } } }
        })
      )
    ).toEqual([{ kind: "final", text: "世界", id: "1" }]);
    expect(
      driver.handleMessage(
        json({
          header: { event: "task-failed", error_code: "InvalidApiKey", error_message: "bad key" }
        })
      )
    ).toEqual([expect.objectContaining({ kind: "error", fatal: true, retryable: false })]);
    expect(
      driver.handleMessage(
        json({
          header: { event: "task-failed", error_code: "InternalError", error_message: "busy" }
        })
      )
    ).toEqual([expect.objectContaining({ kind: "error", fatal: true, retryable: true })]);
  });

  it("语言为自动时不传 language_hints", async () => {
    const driver = await createStreamingProtocolDriver({
      type: "dashscope-paraformer",
      language: "auto",
      apiKey: "sk-bailian"
    });
    const runTask = JSON.parse(driver.buildInitialMessages()[0] ?? "{}") as {
      payload: { parameters: Record<string, unknown> };
    };
    expect(runTask.payload.parameters).toEqual({ format: "pcm", sample_rate: 16000 });
  });
});

describe("OpenAI Realtime 兼容协议", () => {
  function decodeAudioFrames(raw: string | Uint8Array | Array<string | Uint8Array>): string[] {
    const list = Array.isArray(raw) ? raw : [raw];
    return list.map((item) => {
      expect(typeof item).toBe("string");
      return item as string;
    });
  }

  it("发送嵌套 session.update，将 16k PCM 重采样到 24k 并累积增量", async () => {
    const driver = await createStreamingProtocolDriver({
      type: "custom-streaming",
      protocol: "openai-realtime",
      streamingUrl: "wss://example.com/realtime",
      model: "gpt-4o-transcribe",
      language: "en",
      apiKey: "sk-custom"
    });
    expect(driver.authHeaderValue).toBe("Bearer sk-custom");
    const update = JSON.parse(driver.buildInitialMessages()[0] ?? "{}") as {
      type: string;
      session: {
        type: string;
        audio: {
          input: {
            format: { type: string; rate: number };
            transcription: { model: string; language?: string };
            turn_detection?: { type: string };
          };
        };
      };
    };
    expect(update.type).toBe("session.update");
    expect(update.session.type).toBe("transcription");
    expect(update.session.audio.input.format).toEqual({ type: "audio/pcm", rate: 24000 });
    expect(update.session.audio.input.transcription).toEqual({ model: "gpt-4o-transcribe", language: "en" });
    expect(update.session.audio.input.turn_detection).toEqual({ type: "server_vad" });

    const pcm = new Uint8Array(new Int16Array([1000, 3000]).buffer);
    const [append] = decodeAudioFrames(driver.buildAudioMessage(pcm));
    const parsed = JSON.parse(append ?? "{}") as { type: string; audio: string };
    expect(parsed.type).toBe("input_audio_buffer.append");
    const resampled = base64ToBytes(parsed.audio);
    expect(resampled.byteLength).toBe(6);
    const view = new DataView(resampled.buffer);
    expect([view.getInt16(0, true), view.getInt16(2, true), view.getInt16(4, true)]).toEqual([
      1000,
      2333,
      3000
    ]);

    expect(driver.handleMessage(json({ type: "session.created" }))).toEqual([]);
    expect(driver.handleMessage(json({ type: "session.updated" }))).toEqual([{ kind: "ready" }]);
    expect(
      driver.handleMessage(
        json({ type: "conversation.item.input_audio_transcription.delta", item_id: "item_1", delta: "你" })
      )
    ).toEqual([{ kind: "interim", text: "你", id: "item_1" }]);
    expect(
      driver.handleMessage(
        json({ type: "conversation.item.input_audio_transcription.delta", item_id: "item_1", delta: "好" })
      )
    ).toEqual([{ kind: "interim", text: "你好", id: "item_1" }]);
    expect(
      driver.handleMessage(
        json({
          type: "conversation.item.input_audio_transcription.completed",
          item_id: "item_1",
          transcript: "你好"
        })
      )
    ).toEqual([{ kind: "final", text: "你好", id: "item_1" }]);
    expect(
      driver.handleMessage(
        json({ type: "conversation.item.input_audio_transcription.delta", item_id: "item_1", delta: "旧" })
      )
    ).toEqual([]);
    expect(
      driver.handleMessage(
        json({
          type: "conversation.item.input_audio_transcription.completed",
          item_id: "item_1",
          transcript: "你好"
        })
      )
    ).toEqual([]);
  });

  it("旧式端点拒绝 session.update 时回退 transcription_session.update", async () => {
    const driver = await createStreamingProtocolDriver({
      type: "custom-streaming",
      protocol: "openai-realtime",
      streamingUrl: "wss://example.com/realtime",
      model: "whisper-1"
    });
    expect(driver.drainOutgoing()).toEqual([]);
    expect(
      driver.handleMessage(
        json({ type: "error", error: { type: "invalid_request_error", message: "Unknown event type: session.update" } })
      )
    ).toEqual([]);
    const outgoing = driver.drainOutgoing();
    expect(outgoing).toHaveLength(1);
    const beta = JSON.parse(outgoing[0] ?? "{}") as {
      type: string;
      session: { input_audio_format: string; input_audio_transcription: { model: string } };
    };
    expect(beta.type).toBe("transcription_session.update");
    expect(beta.session.input_audio_format).toBe("pcm16");
    expect(beta.session.input_audio_transcription.model).toBe("whisper-1");
    expect(driver.handleMessage(json({ type: "transcription_session.updated" }))).toEqual([
      { kind: "ready" }
    ]);
  });

  it("gpt-live-transcribe 不启用 server_vad，按 8 秒音频提交一次 turn", async () => {
    const driver = await createStreamingProtocolDriver({
      type: "custom-streaming",
      protocol: "openai-realtime",
      streamingUrl: "wss://example.com/realtime",
      model: "gpt-live-transcribe"
    });
    const update = JSON.parse(driver.buildInitialMessages()[0] ?? "{}") as {
      session: { audio: { input: Record<string, unknown> } };
    };
    expect(update.session.audio.input).not.toHaveProperty("turn_detection");
    const messages = decodeAudioFrames(driver.buildAudioMessage(new Uint8Array(16000 * 2 * 8)));
    expect(messages).toHaveLength(2);
    expect((JSON.parse(messages[0] ?? "{}") as { type: string }).type).toBe("input_audio_buffer.append");
    expect((JSON.parse(messages[1] ?? "{}") as { type: string }).type).toBe("input_audio_buffer.commit");
  });
});

describe("轻量 PCM+JSON 自定义协议", () => {
  it("发送 start，处理 ready/interim/final，按 id 去重并区分错误可重试", async () => {
    const driver = await createStreamingProtocolDriver({
      type: "custom-streaming",
      protocol: "pcm-json",
      streamingUrl: "wss://example.com/asr",
      model: "",
      language: "zh"
    });
    expect(driver.authHeaderValue).toBeUndefined();
    const start = JSON.parse(driver.buildInitialMessages()[0] ?? "{}") as Record<string, unknown>;
    expect(start).toEqual({
      type: "start",
      model: "",
      language: "zh",
      format: "pcm_s16le",
      sampleRate: 16000,
      channels: 1
    });
    expect(driver.buildStopMessage()).toBe(json({ type: "stop" }));
    expect(driver.handleMessage(json({ type: "ready" }))).toEqual([{ kind: "ready" }]);
    expect(driver.handleMessage(json({ type: "interim", id: "s1", text: "你" }))).toEqual([
      { kind: "interim", text: "你", id: "s1" }
    ]);
    expect(driver.handleMessage(json({ type: "final", id: "s1", text: "你好" }))).toEqual([
      { kind: "final", text: "你好", id: "s1" }
    ]);
    expect(driver.handleMessage(json({ type: "interim", id: "s1", text: "你" }))).toEqual([]);
    expect(driver.handleMessage(json({ type: "interim", id: "s2", text: "再见" }))).toEqual([
      { kind: "interim", text: "再见", id: "s2" }
    ]);
    expect(driver.handleMessage(json({ type: "error", message: "提示", fatal: false }))).toEqual([
      { kind: "error", message: "提示", fatal: false, retryable: false }
    ]);
    expect(driver.handleMessage(json({ type: "error", message: "协议错误" }))).toEqual([
      { kind: "error", message: "协议错误", fatal: true, retryable: false }
    ]);
    expect(driver.handleMessage(json({ type: "error", message: "busy", retryable: true }))).toEqual([
      { kind: "error", message: "busy", fatal: true, retryable: true }
    ]);
    expect(
      driver.handleMessage(json({ type: "error", message: "server error", retryable: false }))
    ).toEqual([{ kind: "error", message: "server error", fatal: true, retryable: false }]);
  });
});

describe("流式错误分类", () => {
  it("鉴权、额度、协议错误不可重试，断线与服务端临时错误可重试", () => {
    expect(describeStreamingCloseError(1008, "")).toEqual({
      message: "鉴权失败，请检查平台密钥或签名配置。",
      retryable: false
    });
    expect(describeStreamingCloseError(4005, "").retryable).toBe(false);
    expect(describeStreamingCloseError(1002, "protocol")).toEqual({
      message: "protocol",
      retryable: false
    });
    expect(describeStreamingCloseError(1006, "")).toEqual({
      message: "连接已断开，请检查网络后重试。",
      retryable: true
    });
    expect(describeStreamingCloseError(1011, "server restart")).toEqual({
      message: "连接已断开：server restart",
      retryable: true
    });
  });
});
