import { workerTasks } from "../helpers/android-cache-storage";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeWavBytes } from "@biliscript/core/asr/wav-encode";
import { subtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { runAndroidAsr } from "../../packages/mobile-core/src/core-worker/asr";
import { createHttpPort } from "../../packages/mobile-core/src/core-worker/http";
import { createPublicReader, saveAsr } from "../../packages/mobile-core/src/core-worker/public-reader";
import { createSettings } from "../../packages/mobile-core/src/core-worker/settings";
import { createStoragePort } from "../../packages/mobile-core/src/core-worker/storage";

afterEach(() => vi.unstubAllGlobals());

const VIDEO = "BV1asrAuto225";
const AUDIO_URL = "https://upos-test.bilivideo.com/audio.m4s";

function createAndroidWorkerEnv(transcriptText: string) {
  const values = new Map<string, string>();
  const meta = new Map<
    string,
    { key: string; family: string; clipKey: string; updatedAtMs: number; lastUsedAtMs: number; bytes: number }
  >();
  let clock = 1000;
  vi.stubGlobal("__bsStorage", {
    ...workerTasks(),
    acquireClip() {},
    releaseClip() {},
    touch() {},
    activeClips: () => "[]",
    keys: (scope: string) =>
      JSON.stringify(
        Array.from(values.keys())
          .filter((k) => k.startsWith(scope))
          .map((k) => k.slice(scope.length))
      ),
    metadata: () => JSON.stringify(Array.from(meta.values())),
    totalBytes: () => 0,
    read: (scope: string, key: string) => values.get(scope + key),
    write(scope: string, data: string) {
      const rows: Array<{
        key: string;
        json: string;
        family?: string;
        clipKey?: string;
        updatedAtMs?: number;
        lastUsedAtMs?: number;
        bytes?: number;
      }> = JSON.parse(data);
      for (const row of rows) {
        values.set(scope + row.key, row.json);
        if (scope === "cache" && row.family) {
          clock += 1;
          meta.set(row.key, {
            key: row.key,
            family: row.family,
            clipKey: row.clipKey ?? "",
            bytes: row.bytes ?? row.json.length,
            updatedAtMs: row.updatedAtMs ?? clock,
            lastUsedAtMs: row.lastUsedAtMs ?? clock
          });
        }
      }
    }
  });

  const peak = 0.125;
  const samples = new Float32Array(16_000).fill(peak);
  const pcm = new Uint8Array(samples.buffer);
  let reads = 0;
  vi.stubGlobal("__audioOpen", async () => {});
  vi.stubGlobal("__audioRead", async () => {
    reads += 1;
  });
  vi.stubGlobal("__audioTake", () => (reads <= 2 ? pcm : new Uint8Array()));
  vi.stubGlobal("__audioPeak", () => peak);
  vi.stubGlobal("__encodeWav", (bytes: Uint8Array, sampleRate: number) =>
    encodeWavBytes(new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / Float32Array.BYTES_PER_ELEMENT), sampleRate)
  );
  vi.stubGlobal("__audioClose", () => {});
  vi.stubGlobal("__subtitleProgress", () => {});

  const replies = new Map<string, unknown>([
    ["/x/web-interface/view", { code: 0, data: { aid: 88, bvid: VIDEO, pages: [{ page: 1, cid: 303, duration: 10 }] } }],
    ["/x/tag/archive/tags", { code: 0, data: [] }],
    ["/x/player/wbi/v2", { code: 0, data: { subtitle: { subtitles: [] } } }],
    ["/x/player/playurl", { code: 0, data: { dash: { audio: [{ id: 30216, baseUrl: AUDIO_URL }] } } }],
    ["/x/player/wbi/playurl", { code: 0, data: { dash: { audio: [{ id: 30216, baseUrl: AUDIO_URL }] } } }]
  ]);
  const chunks = new Map<string, Uint8Array[]>();
  let next = 0;
  vi.stubGlobal("__httpReserve", () => String(++next));
  vi.stubGlobal("__httpOpen", async (id: string, options: string) => {
    const { url, method } = JSON.parse(options);
    if (method === "POST") {
      chunks.set(id, [new TextEncoder().encode(JSON.stringify({ text: transcriptText }))]);
      return JSON.stringify({ status: 200, url, headers: {} });
    }
    const reply = replies.get(new URL(url).pathname);
    if (!reply) throw new Error(`unexpected url: ${url}`);
    chunks.set(id, [new TextEncoder().encode(JSON.stringify(reply))]);
    return JSON.stringify({ status: 200, url, headers: {} });
  });
  vi.stubGlobal("__httpRead", async (id: string) => chunks.get(id)?.shift() ?? null);
  vi.stubGlobal("__httpCancel", (id: string) => chunks.delete(id));

  const http = createHttpPort();
  const storage = createStoragePort();
  const settings = createSettings(storage, http);
  return { http, storage, settings, reader: () => createPublicReader(http, storage) };
}

describe("Android core-worker 自动检测语音转写语种实时收敛与同语种防自译", () => {
  it("asrLanguage=auto 转写中文后收敛为 zh / asr-zh，命中 auto 缓存同样收敛且阻止中译中", async () => {
    const env = createAndroidWorkerEnv("大家好，今天我们来聊聊 TypeScript 架构设计。");
    await env.settings.saveProviders("asr", [
      {
        id: "groq",
        name: "Groq",
        presetId: "groq-whisper",
        apiKey: "fixture",
        type: "openai-transcriptions",
        baseUrl: "https://api.groq.com/openai/v1",
        model: "whisper-large-v3"
      }
    ]);
    await env.settings.saveSettings({
      activeAsrProviderId: "groq",
      asrLanguage: "auto",
      readerBilingualTargetLang: "zh"
    });

    const reader = env.reader();
    const opened = await reader.open(VIDEO);
    expect(opened.asrEligible).toBe(true);

    const asrResult = await runAndroidAsr(
      { clipKey: opened.clipKey, requestId: "req-1" },
      opened.clip,
      env.http,
      env.storage
    );
    expect(asrResult.language).toBe("zh");
    expect(asrResult.sourceKey).toBe(
      subtitleSourceKey({ kind: "asr", providerId: "groq", model: "whisper-large-v3", lang: "auto" })
    );

    const fields = await saveAsr(env.storage, opened.clipKey, opened.clip, asrResult);
    expect(fields.selectedSubtitleLang).toBe("zh");
    expect(fields.subtitleOptions?.[0]?.lan).toBe("asr-zh");

    const reopened = await env.reader().open(VIDEO);
    expect(reopened.clip.selectedSubtitleLang).toBe("zh");
    expect(reopened.clip.subtitleOptions?.[0]?.lan).toBe("asr-zh");

    const guarded = await reader.prepareTranslation(opened.clipKey, "asr", "zh");
    expect(guarded.target).toBe("en");

    const explicitJa = await reader.prepareTranslation(opened.clipKey, "asr", "ja");
    expect(explicitJa.target).toBe("ja");
  });

  it("asrLanguage=auto 转写英文后收敛为 en / asr-en，保留译为中文目标", async () => {
    const env = createAndroidWorkerEnv("Welcome back to the channel, today we build a compiler.");
    await env.settings.saveProviders("asr", [
      {
        id: "groq",
        name: "Groq",
        presetId: "groq-whisper",
        apiKey: "fixture",
        type: "openai-transcriptions",
        baseUrl: "https://api.groq.com/openai/v1",
        model: "whisper-large-v3"
      }
    ]);
    await env.settings.saveSettings({
      activeAsrProviderId: "groq",
      asrLanguage: "auto",
      readerBilingualTargetLang: "zh"
    });

    const reader = env.reader();
    const opened = await reader.open(VIDEO);
    const asrResult = await runAndroidAsr(
      { clipKey: opened.clipKey, requestId: "req-2" },
      opened.clip,
      env.http,
      env.storage
    );
    expect(asrResult.language).toBe("en");

    const fields = await saveAsr(env.storage, opened.clipKey, opened.clip, asrResult);
    expect(fields.selectedSubtitleLang).toBe("en");
    expect(fields.subtitleOptions?.[0]?.lan).toBe("asr-en");

    const prepared = await reader.prepareTranslation(opened.clipKey, "asr", "zh");
    expect(prepared.target).toBe("zh");
  });

  it("多音轨 ASR 缓存键剥离 :track~ 后缀后正确解析语种与 trackLan", async () => {
    const env = createAndroidWorkerEnv("大家好，今天测试多音轨语音转写缓存。");
    const reader = env.reader();
    const opened = await reader.open(VIDEO);
    const autoMultiTrackKey = subtitleSourceKey({
      kind: "asr",
      providerId: "groq",
      model: "whisper-large-v3",
      lang: "auto",
      audioTrackId: "en.4"
    });
    await saveAsr(env.storage, opened.clipKey, opened.clip, {
      sourceKey: autoMultiTrackKey,
      body: [{ from: 0, to: 4, content: "大家好，今天测试多音轨语音转写缓存。" }],
      language: "auto"
    });

    const reopened = await env.reader().open(VIDEO);
    expect(reopened.clip.selectedSubtitleLang).toBe("zh");
    expect(reopened.clip.subtitleOptions?.[0]?.lan).toBe("asr-zh");

    const explicitJaKey = subtitleSourceKey({
      kind: "asr",
      providerId: "groq",
      model: "whisper-large-v3",
      lang: "ja",
      audioTrackId: "ja.2"
    });
    await saveAsr(env.storage, opened.clipKey, opened.clip, {
      sourceKey: explicitJaKey,
      body: [{ from: 0, to: 4, content: "12345" }],
      language: "ja"
    });
    const reopenedJa = await env.reader().open(VIDEO);
    expect(reopenedJa.clip.selectedSubtitleLang).toBe("ja");
    expect(reopenedJa.clip.subtitleOptions?.[0]?.lan).toBe("asr-ja");
  });
});
