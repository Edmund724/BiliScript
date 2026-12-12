import { describe, expect, it, vi } from "vitest";
import type {
  HttpStreamPort,
  HttpStreamRequest,
  HttpStreamResponse
} from "@biliscript/core/ports/http-stream";
import { ASR_DOWNLOAD_LIMIT_MESSAGE } from "@biliscript/core/asr/protocol";
import {
  createExtensionAudioDecodePort,
  DEFAULT_AUDIO_TARGET_SAMPLE_RATE,
  type AudioBufferLike,
  type AudioContextLike,
  type OfflineAudioContextLike
} from "../../apps/extension/src/host-adapters/audio-decode-port.js";

function makeStreamResponse(options: {
  status?: number;
  headers?: Record<string, string>;
  chunks?: Uint8Array[];
  url?: string;
  onCancel?: (reason?: unknown) => void;
}): HttpStreamResponse {
  const status = options.status ?? 200;
  const chunks = options.chunks ?? [];
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(options.headers ?? {})) {
    headers[k.toLowerCase()] = v;
  }
  return {
    status,
    ok: status >= 200 && status < 300,
    url: options.url ?? "https://cdn.example.com/audio.m4s",
    headers,
    stream: {
      async *[Symbol.asyncIterator]() {
        for (const chunk of chunks) {
          yield chunk;
        }
      }
    },
    async text() {
      return "";
    },
    async json() {
      return {};
    },
    async bytes() {
      return chunks[0] ?? new Uint8Array(0);
    },
    async cancel(reason?: unknown) {
      options.onCancel?.(reason);
    }
  };
}

function writeU32BE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function makeMp4Box(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  writeU32BE(out, 0, out.length);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(payload, 8);
  return out;
}

function makeMinimalFmp4Payload(): Uint8Array {
  const trunPayload = new Uint8Array(16);
  trunPayload[2] = 0x02;
  trunPayload[3] = 0x00;
  writeU32BE(trunPayload, 4, 1);
  writeU32BE(trunPayload, 8, 4);
  const trun = makeMp4Box("trun", trunPayload.subarray(0, 12));
  const traf = makeMp4Box("traf", trun);
  const moof = makeMp4Box("moof", traf);
  const mdat = makeMp4Box("mdat", new Uint8Array([0x21, 0x22, 0x23, 0x24]));
  const combined = new Uint8Array(moof.length + mdat.length);
  combined.set(moof, 0);
  combined.set(mdat, moof.length);
  return combined;
}

async function collectSegments(
  iter: AsyncIterableIterator<{ segment: Uint8Array; index?: number }>
): Promise<Uint8Array[]> {
  const out: Uint8Array[] = [];
  for await (const item of iter) {
    out.push(item.segment);
  }
  return out;
}

describe("host-adapters/audio-decode-port", () => {
  it("从 chunks 音源顺序产出分段、响应中止并强制执行下载量上限", async () => {
    const port = createExtensionAudioDecodePort({ downloadCapBytes: 10 });
    expect(port.targetSampleRate).toBe(DEFAULT_AUDIO_TARGET_SAMPLE_RATE);

    const stream: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        yield new Uint8Array([1, 2, 3]);
        yield new Uint8Array(0);
        yield new Uint8Array([4, 5, 6, 7]);
      }
    };

    const segments = await collectSegments(
      port.openAudioSource({ kind: "chunks", stream }, () => false)
    );
    expect(segments.map((s) => [...s])).toEqual([
      [1, 2, 3],
      [4, 5, 6, 7]
    ]);

    const overCapStream: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        yield new Uint8Array(6);
        yield new Uint8Array(6);
      }
    };
    await expect(
      collectSegments(port.openAudioSource({ kind: "chunks", stream: overCapStream }, () => false))
    ).rejects.toThrow(ASR_DOWNLOAD_LIMIT_MESSAGE);
  });

  it("URL 音源支持 HEAD 大小探测、主地址失败切换备用地址以及 fMP4 转 ADTS 抽取", async () => {
    const requests: HttpStreamRequest[] = [];
    const fmp4Bytes = makeMinimalFmp4Payload();

    const http: HttpStreamPort = {
      supportsStreaming: true,
      async request(req: HttpStreamRequest): Promise<HttpStreamResponse> {
        requests.push(req);
        if (req.method === "HEAD") {
          return makeStreamResponse({
            status: 200,
            headers: { "content-length": String(fmp4Bytes.byteLength) }
          });
        }
        if (req.url.includes("primary")) {
          return makeStreamResponse({ status: 503, url: req.url });
        }
        return makeStreamResponse({
          status: 200,
          url: req.url,
          headers: { "content-type": "audio/mp4" },
          chunks: [fmp4Bytes]
        });
      }
    };

    const port = createExtensionAudioDecodePort({
      http,
      extractFmp4Adts: true,
      moofsPerSegment: 1
    });

    const segments = await collectSegments(
      port.openAudioSource(
        {
          kind: "url",
          urls: ["https://primary.bilivideo.com/a.m4s", "https://backup.bilivideo.com/a.m4s"],
          headers: { Referer: "https://www.bilibili.com/" }
        },
        () => false
      )
    );

    expect(segments).toHaveLength(1);
    expect(segments[0]?.[0]).toBe(0xff);
    expect(segments[0]?.[1]).toBe(0xf1);
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "HEAD https://primary.bilivideo.com/a.m4s",
      "GET https://primary.bilivideo.com/a.m4s",
      "GET https://backup.bilivideo.com/a.m4s"
    ]);
  });

  it("URL 音源在 HEAD 超过最大体积、空 URL 列表或强制 fMP4 校验失败时抛出明确错误", async () => {
    const oversizedHttp: HttpStreamPort = {
      supportsStreaming: true,
      async request(): Promise<HttpStreamResponse> {
        return makeStreamResponse({
          status: 200,
          headers: { "content-length": "999999" }
        });
      }
    };

    const oversizedPort = createExtensionAudioDecodePort({
      http: oversizedHttp,
      maxAudioBytes: 1024
    });

    await expect(
      collectSegments(
        oversizedPort.openAudioSource(
          { kind: "url", urls: ["https://cdn.example.com/long.m4s"] },
          () => false
        )
      )
    ).rejects.toThrow("视频过长");

    await expect(
      collectSegments(oversizedPort.openAudioSource({ kind: "url", urls: [] }, () => false))
    ).rejects.toThrow("URL 列表为空");

    const invalidFmp4Http: HttpStreamPort = {
      supportsStreaming: true,
      async request(req): Promise<HttpStreamResponse> {
        if (req.method === "HEAD") {
          return makeStreamResponse({ status: 405 });
        }
        return makeStreamResponse({
          status: 200,
          chunks: [new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])]
        });
      }
    };

    const strictFmp4Port = createExtensionAudioDecodePort({
      http: invalidFmp4Http,
      extractFmp4Adts: true
    });

    await expect(
      collectSegments(
        strictFmp4Port.openAudioSource(
          { kind: "url", urls: ["https://cdn.example.com/bad.bin"] },
          () => false
        )
      )
    ).rejects.toThrow("仅支持 fMP4 音轨");
  });

  it("支持注入 decodeBytes 函数与 Web Audio 重采样解码，并在关闭后拒绝继续解码", async () => {
    const decodeBytes = vi.fn(async (bytes: Uint8Array) => new Float32Array(bytes.byteLength).fill(0.25));
    const injectedPort = createExtensionAudioDecodePort({ decodeBytes });

    const decoder = await injectedPort.createAudioDecoder({
      targetSampleRate: 16_000,
      targetChannels: 1
    });
    const pcm = await decoder.decode(new Uint8Array([10, 20, 30, 40]));
    expect([...pcm]).toEqual([0.25, 0.25, 0.25, 0.25]);
    expect(decodeBytes).toHaveBeenCalledWith(new Uint8Array([10, 20, 30, 40]), {
      targetSampleRate: 16_000,
      targetChannels: 1
    });

    await expect(decoder.decode(new Uint8Array(0))).rejects.toThrow("输入音频数据为空");

    await decoder.close();
    await expect(decoder.decode(new Uint8Array([1]))).rejects.toThrow("已关闭");

    const closeSpy = vi.fn();
    const renderedSamples = new Float32Array([0.1, -0.2, 0.3]);

    class FakeAudioContext implements AudioContextLike {
      async decodeAudioData(): Promise<AudioBufferLike> {
        return {
          duration: 0.25,
          sampleRate: 48_000,
          numberOfChannels: 2,
          getChannelData: () => new Float32Array([0.5, 0.5])
        };
      }
      close(): void {
        closeSpy();
      }
    }

    const offlineCtorSpy = vi.fn();
    class FakeOfflineAudioContext implements OfflineAudioContextLike {
      readonly destination = {};
      constructor(channels: number, length: number, sampleRate: number) {
        offlineCtorSpy(channels, length, sampleRate);
      }
      createBufferSource() {
        return {
          buffer: null as AudioBufferLike | null,
          connect: vi.fn(),
          start: vi.fn()
        };
      }
      async startRendering(): Promise<AudioBufferLike> {
        return {
          duration: 0.25,
          sampleRate: 16_000,
          numberOfChannels: 1,
          getChannelData: () => renderedSamples
        };
      }
    }

    const webAudioPort = createExtensionAudioDecodePort({
      audioContextCtor: FakeAudioContext,
      offlineAudioContextCtor: FakeOfflineAudioContext
    });

    const webDecoder = await webAudioPort.createAudioDecoder();
    const resampled = await webDecoder.decode(new Uint8Array([0xff, 0xf1, 0x50, 0x80]));
    expect(resampled).toBe(renderedSamples);
    expect(offlineCtorSpy).toHaveBeenCalledWith(1, 4000, 16_000);

    await webDecoder.close();
    await webDecoder.close();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("URL 音源透传 AbortSignal：source.signal 中止时立即中止在途 http.request 且不重试备用地址", async () => {
    const observedSignals: Array<AbortSignal | undefined> = [];
    let releaseGetRequest: (() => void) | null = null;
    const getEntered = new Promise<void>((resolve) => {
      releaseGetRequest = resolve;
    });

    const http: HttpStreamPort = {
      supportsStreaming: true,
      async request(req: HttpStreamRequest): Promise<HttpStreamResponse> {
        observedSignals.push(req.signal);
        if (req.method === "HEAD") {
          return makeStreamResponse({ status: 200, headers: { "content-length": "64" } });
        }
        releaseGetRequest?.();
        return new Promise<HttpStreamResponse>((_resolve, reject) => {
          req.signal?.addEventListener(
            "abort",
            () => {
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            },
            { once: true }
          );
        });
      }
    };

    const port = createExtensionAudioDecodePort({ http });
    const sourceController = new AbortController();
    const iter = port.openAudioSource(
      {
        kind: "url",
        urls: ["https://primary.bilivideo.com/a.m4s", "https://backup.bilivideo.com/a.m4s"],
        signal: sourceController.signal
      },
      () => false
    );

    const nextPromise = iter.next();
    await getEntered;
    sourceController.abort(new Error("user-cancelled"));

    const step = await nextPromise;
    expect(step.done).toBe(true);
    expect(observedSignals).toHaveLength(2);
    expect(observedSignals[0]?.aborted).toBe(true);
    expect(observedSignals[1]?.aborted).toBe(true);
  });

  it("URL 音源生成器提前 return() 时中止传给 http.request 的 AbortSignal 并取消底层响应流", async () => {
    const observedSignals: Array<AbortSignal | undefined> = [];
    const onCancel = vi.fn();

    const http: HttpStreamPort = {
      supportsStreaming: true,
      async request(req: HttpStreamRequest): Promise<HttpStreamResponse> {
        observedSignals.push(req.signal);
        if (req.method === "HEAD") {
          return makeStreamResponse({ status: 200, headers: { "content-length": "16" } });
        }
        return makeStreamResponse({
          status: 200,
          headers: { "content-type": "audio/wav" },
          chunks: [new Uint8Array([1, 2, 3, 4]), new Uint8Array([5, 6, 7, 8])],
          onCancel
        });
      }
    };

    const port = createExtensionAudioDecodePort({ http, extractFmp4Adts: false });
    const iter = port.openAudioSource(
      {
        kind: "url",
        urls: ["https://cdn.example.com/audio.wav"]
      },
      () => false
    );

    const first = await iter.next();
    expect(first.done).toBe(false);
    expect([...(first.value?.segment ?? [])]).toEqual([1, 2, 3, 4]);

    const ret = await iter.return?.();
    expect(ret?.done).toBe(true);
    expect(observedSignals).toHaveLength(2);
    expect(observedSignals[1]?.aborted).toBe(true);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
