import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeWavBytes } from "@biliscript/core/asr/wav-encode";
import { runAndroidAsr } from "../../packages/mobile-core/src/core-worker/asr.js";
import { createHttpPort } from "../../packages/mobile-core/src/core-worker/http.js";
import { createSettings } from "../../packages/mobile-core/src/core-worker/settings.js";
import { installWorkerStorage } from "../helpers/android-cache-storage";

const clip = { bvid: "BV1q9He6SEyX", cid: "42428139464" };
const task = { clipKey: "test-clip", requestId: "test-request" };
interface TestProvider {
  id: string;
  name: string;
  presetId: string;
  apiKey: string;
  type: string;
  baseUrl: string;
  model: string;
  supportsTimestamps?: boolean;
}

const provider: TestProvider = {
  id: "groq", name: "Groq", presetId: "groq-whisper", apiKey: "fixture",
  type: "openai-transcriptions",
  baseUrl: "https://api.groq.com/openai/v1",
  model: "whisper-large-v3"
};
const audioUrl = "https://upos-test.bilivideo.com/audio.m4s";

async function startWorker(
  seconds: number,
  responses: (number | null)[],
  options: { provider?: TestProvider; samples?: Float32Array; recoverable?: boolean } = {}
) {
  const { cache } = installWorkerStorage();
  const controller = new AbortController();
  const selectedProvider = options.provider ?? provider;
  const samples = options.samples ?? new Float32Array(16_000).fill(0.125);
  const peak = samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
  const pcm = new Uint8Array(samples.buffer);
  const closeAudio = vi.fn();
  const progress: string[] = [];
  let reads = 0;
  vi.stubGlobal("__audioOpen", async () => {});
  vi.stubGlobal("__audioRead", async () => { reads++; });
  vi.stubGlobal("__audioTake", () => reads <= seconds ? pcm : new Uint8Array());
  vi.stubGlobal("__audioPeak", () => peak);
  vi.stubGlobal("__encodeWav", (pcm: Uint8Array, sampleRate: number) => {
    const samples = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
    return encodeWavBytes(samples, sampleRate);
  });
  vi.stubGlobal("__audioClose", closeAudio);
  vi.stubGlobal("__subtitleProgress", (json: string) => progress.push(json));

  let nextId = 0;
  const uploads: string[] = [];
  const blocked = new Map<string, () => void>();
  const bodies = new Map<string, unknown>();
  vi.stubGlobal("__httpReserve", () => String(++nextId));
  vi.stubGlobal("__httpLocalNotice", (service: string) => service + "连接失败，请检查局域网。");
  vi.stubGlobal("__httpOpen", async (id: string, json: string) => {
    const { method, url } = JSON.parse(json);
    if (method === "GET") {
      bodies.set(id, { code: 0, data: { dash: { audio: [{ id: 30216, baseUrl: audioUrl }] } } });
      return JSON.stringify({ status: 200, headers: {}, url });
    }
    uploads.push(url);
    const status = responses.shift();
    if (status === null) return null;
    if (!status) return new Promise((_, reject) => blocked.set(id, () => reject(new Error("cancelled"))));
    bodies.set(id, status === 200 ? { text: "已识别的人声" } : { error: "private-response" });
    return JSON.stringify({ status, headers: { "retry-after": "2" }, url });
  });
  vi.stubGlobal("__httpRead", async (id: string) => {
    const body = bodies.get(id);
    bodies.delete(id);
    return body ? new TextEncoder().encode(JSON.stringify(body)) : null;
  });
  vi.stubGlobal("__httpCancel", (id: string) => {
    blocked.get(id)?.();
    blocked.delete(id);
  });
  const http = createHttpPort();
  const settings = createSettings(http);
  await settings.saveProviders("asr", [selectedProvider]);
  await settings.saveSettings({ activeAsrProviderId: selectedProvider.id, asrLanguage: "en" });
  const request = options.recoverable
    ? { ...task, previewKey: "asr-preview:" + task.clipKey, recoveryKey: "asr-pending:" + task.clipKey }
    : task;
  const run = (language?: string) => {
    reads = 0;
    return runAndroidAsr({ ...request, ...(language ? { language } : {}) }, { ...clip, videoDuration: seconds }, http, controller.signal);
  };
  return { result: run(), run, cache, controller, closeAudio, reads: () => reads, uploads, blocked, progress };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Android QuickJS 转写任务", () => {
  it("中断后拒绝沿用变化的配置和音频，恢复原条件只上传未完成片段", async () => {
    const samples = new Float32Array(16_000).fill(0.125);
    const job = await startWorker(20, [200, 401, 200], { samples, recoverable: true });
    await expect(job.result).rejects.toThrow(/API Key/);
    expect(job.uploads).toHaveLength(2);
    expect(JSON.stringify([...job.cache])).not.toMatch(/fixture|private-response|audio\.m4s/);
    await expect(job.run("zh")).rejects.toThrow("配置已变化");
    samples.fill(-0.125);
    await expect(job.run()).rejects.toThrow("音轨");
    expect(job.uploads).toHaveLength(2);
    samples.fill(0.125);
    await expect(job.run()).resolves.toMatchObject({ trackId: "asr" });
    expect(job.uploads).toHaveLength(3);
  });

  it("局域网连接失败取消另一片上传，保留失败片的局域网提示", async () => {
    const job = await startWorker(120, [0, null]);
    await expect(job.result).rejects.toThrow("语音转写服务连接失败，请检查局域网。");
    expect(job.blocked.size).toBe(0);
    expect(job.uploads).toHaveLength(2);
  });

  it("上传阻塞时暂停长视频解码，取消同时解除队列等待、关闭解码和所有在途请求", async () => {
    vi.useFakeTimers();
    const job = await startWorker(660, []);
    await vi.advanceTimersByTimeAsync(0);
    expect(job.blocked.size).toBe(2);
    expect(job.reads()).toBeGreaterThan(240);
    expect(job.reads()).toBeLessThan(420);
    expect(job.closeAudio).not.toHaveBeenCalled();
    job.controller.abort();
    await expect(job.result).rejects.toMatchObject({ name: "AbortError" });
    expect(job.closeAudio).toHaveBeenCalledOnce();
    expect(job.blocked.size).toBe(0);
    expect(job.uploads).toHaveLength(2);
  });

  it("固定分片平台沿用扩展并发档位，自定义端点最多十路在途", async () => {
    vi.useFakeTimers();
    const job = await startWorker(660, [], {
      provider: {
        ...provider,
        id: "custom",
        name: "自定义",
        presetId: "custom",
        baseUrl: "https://asr.example.com/v1"
      }
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(job.blocked.size).toBe(10);
    job.controller.abort();
    await expect(job.result).rejects.toMatchObject({ name: "AbortError" });
    expect(job.closeAudio).toHaveBeenCalledOnce();
    expect(job.blocked.size).toBe(0);
  });

  it("VAD 平台按扩展八并发错峰上传", async () => {
    vi.useFakeTimers();
    const samples = new Float32Array(16_000);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = Math.sin((2 * Math.PI * 300 * i) / 16_000) * 0.22;
    }
    const job = await startWorker(120, [], {
      provider: {
        ...provider,
        id: "custom-vad",
        name: "自定义 VAD",
        presetId: "custom",
        baseUrl: "https://asr.example.com/v1",
        supportsTimestamps: false
      },
      samples
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(job.blocked.size).toBe(8);
    job.controller.abort();
    await expect(job.result).rejects.toMatchObject({ name: "AbortError" });
    expect(job.closeAudio).toHaveBeenCalledOnce();
    expect(job.blocked.size).toBe(0);
  });

  it("限流遵守 Retry-After，再次提交同一片并生成字幕", async () => {
    vi.useFakeTimers();
    const job = await startWorker(2, [429, 200]);
    await vi.advanceTimersByTimeAsync(1999);
    expect(job.uploads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(job.result).resolves.toMatchObject({
      trackId: "asr", language: "en", body: [{ content: "已识别的人声", from: 0, to: 2 }]
    });
    expect(job.uploads).toHaveLength(2);
    expect(job.closeAudio).toHaveBeenCalledOnce();
  });

  it("退避期间取消立即结束，未消耗剩余的重试时间或重发音频", async () => {
    vi.useFakeTimers();
    const job = await startWorker(2, [429, 200]);
    await vi.advanceTimersByTimeAsync(0);
    expect(job.uploads).toHaveLength(1);
    job.controller.abort();
    await expect(job.result).rejects.toMatchObject({ name: "AbortError" });
    expect(vi.getTimerCount()).toBe(0);
    expect(job.uploads).toHaveLength(1);
  });

  it("已出现预览后鉴权失败，拒绝返回残缺成稿且不转发平台原文", async () => {
    const job = await startWorker(20, [200, 401]);
    await expect(job.result).rejects.toThrow(/API Key/);
    await expect(job.result).rejects.not.toThrow(/private-response/);
    expect(job.progress.join("")).toContain("已识别的人声");
    expect(job.progress.join("")).not.toMatch(/fixture|private-response/);
    expect(job.closeAudio).toHaveBeenCalledOnce();
  });
});
