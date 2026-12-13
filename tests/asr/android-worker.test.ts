import { afterEach, describe, expect, it, vi } from "vitest";
import { runAndroidAsr } from "../../apps/android/src/core-worker/asr.js";
import { createHttpPort } from "../../apps/android/src/core-worker/http.js";
import { createStoragePort } from "../../apps/android/src/core-worker/storage.js";

const clip = { bvid: "BV1q9He6SEyX", cid: "42428139464" };
const task = { clipKey: "test-clip", requestId: "test-request" };
const provider = {
  id: "groq",
  type: "openai-transcriptions",
  baseUrl: "https://api.groq.com/openai/v1",
  model: "whisper-large-v3"
};
const audioUrl = "https://upos-test.bilivideo.com/audio.m4s";

function startWorker(seconds: number, responses: number[]) {
  const settings = new Map<string, unknown>([
    ["sync.asrProviders", [provider]],
    ["local.asrProviderKeys", { groq: "fixture" }]
  ]);
  vi.stubGlobal("__bsStorage", {
    totalBytes: () => 0,
    read: (scope: string, key: string) => JSON.stringify(settings.get(`${scope}.${key}`))
  });
  const controller = new AbortController();
  const samples = new Int16Array(16_000).fill(4096);
  const pcm = new Uint8Array(samples.buffer);
  const closeAudio = vi.fn();
  const progress: string[] = [];
  let reads = 0;
  vi.stubGlobal("__audioOpen", async () => {});
  vi.stubGlobal("__audioRead", async () => { reads++; });
  vi.stubGlobal("__audioTake", () => reads <= seconds ? pcm : new Uint8Array());
  vi.stubGlobal("__audioClose", closeAudio);
  vi.stubGlobal("__asrProgress", (json: string) => progress.push(json));

  let nextId = 0;
  const uploads: string[] = [];
  const blocked = new Map<string, () => void>();
  const bodies = new Map<string, unknown>();
  vi.stubGlobal("__httpReserve", () => String(++nextId));
  vi.stubGlobal("__httpOpen", async (id: string, json: string) => {
    const { method, url } = JSON.parse(json);
    if (method === "GET") {
      bodies.set(id, { code: 0, data: { dash: { audio: [{ id: 30216, baseUrl: audioUrl }] } } });
      return JSON.stringify({ status: 200, headers: {}, url });
    }
    uploads.push(url);
    const status = responses.shift();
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
  const result = runAndroidAsr(task, { ...clip, videoDuration: seconds }, createHttpPort(), createStoragePort(), controller.signal);
  return { result, controller, closeAudio, reads: () => reads, uploads, blocked, progress };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Android QuickJS 转写任务", () => {
  it("上传阻塞时暂停长视频解码，取消同时解除队列等待、关闭解码和所有在途请求", async () => {
    vi.useFakeTimers();
    const job = startWorker(660, []);
    await vi.advanceTimersByTimeAsync(0);
    expect(job.blocked.size).toBe(2);
    expect(job.reads()).toBeLessThan(240);
    expect(job.closeAudio).not.toHaveBeenCalled();
    job.controller.abort();
    await expect(job.result).rejects.toMatchObject({ name: "AbortError" });
    expect(job.closeAudio).toHaveBeenCalledOnce();
    expect(job.blocked.size).toBe(0);
    expect(job.uploads).toHaveLength(2);
  });

  it("限流遵守 Retry-After，再次提交同一片并生成字幕", async () => {
    vi.useFakeTimers();
    const job = startWorker(2, [429, 200]);
    await vi.advanceTimersByTimeAsync(1999);
    expect(job.uploads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(job.result).resolves.toMatchObject({
      trackId: "asr", language: "auto", body: [{ content: "已识别的人声", from: 0, to: 2 }]
    });
    expect(job.uploads).toHaveLength(2);
    expect(job.closeAudio).toHaveBeenCalledOnce();
  });

  it("退避期间取消立即结束，未消耗剩余的重试时间或重发音频", async () => {
    vi.useFakeTimers();
    const job = startWorker(2, [429, 200]);
    await vi.advanceTimersByTimeAsync(0);
    expect(job.uploads).toHaveLength(1);
    job.controller.abort();
    await expect(job.result).rejects.toMatchObject({ name: "AbortError" });
    expect(vi.getTimerCount()).toBe(0);
    expect(job.uploads).toHaveLength(1);
  });

  it("已出现预览后鉴权失败，拒绝返回残缺成稿且不转发平台原文", async () => {
    const job = startWorker(20, [200, 401]);
    await expect(job.result).rejects.toThrow(/API Key/);
    await expect(job.result).rejects.not.toThrow(/private-response/);
    expect(job.progress.join("")).toContain("已识别的人声");
    expect(job.progress.join("")).not.toMatch(/fixture|private-response/);
    expect(job.closeAudio).toHaveBeenCalledOnce();
  });
});
