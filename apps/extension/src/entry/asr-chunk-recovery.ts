import type { AsrProvider } from "@biliscript/core/asr/asr-provider-normalize";
import type { TranscribeChunk } from "@biliscript/core/asr/engine";
import type { AsrVideoMetadata, TranscriptionResult } from "@biliscript/core/asr/protocol";
import { resolveTencentFreeEngine } from "@biliscript/core/asr/tencent-engine-router";

export interface AsrChunkRecovery {
  lookup(recoveryId: string, configHash: string, index: number, chunkHash: string): Promise<TranscriptionResult | null>;
  save(recoveryId: string, configHash: string, index: number, chunkHash: string, result: TranscriptionResult): Promise<void>;
}

async function digest(input: BufferSource | string): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function createChunkRecovery(
  recoveryId: string, storage: AsrChunkRecovery | undefined, provider: AsrProvider, videoMeta: AsrVideoMetadata | undefined
) {
  if (!storage) throw new Error("无法核对转写进度，请重新打开文摘。");
  const { id, type, presetId, baseUrl, model, language, supportsTimestamps } = provider;
  const configHash = await digest(JSON.stringify([
    id, type, presetId, baseUrl, model, language, supportsTimestamps,
    type === "tencent-asr" ? resolveTencentFreeEngine(model, videoMeta) : null
  ]));
  const entries = new WeakMap<TranscribeChunk, { hash: string; result: TranscriptionResult | null }>();
  return {
    async prepare(chunk: TranscribeChunk) {
      const { index, startSec, durationSec, overlapLeadSec, speechRanges, pcm16k, wavBlob } = chunk;
      const audio = await digest(pcm16k ? pcm16k.slice() : await wavBlob.arrayBuffer());
      const hash = await digest(JSON.stringify([
        index, startSec, durationSec, overlapLeadSec ?? 0,
        speechRanges?.map(range => [range.startSample, range.endSample]), audio
      ]));
      const result = await storage.lookup(recoveryId, configHash, index, hash);
      entries.set(chunk, { hash, result });
    },
    read(chunk: TranscribeChunk) {
      const entry = entries.get(chunk);
      if (!entry) throw new Error("音频片段未经校验，请重新打开文摘。");
      return entry.result;
    },
    async save(chunk: TranscribeChunk, { text, segments, words }: TranscriptionResult) {
      const entry = entries.get(chunk);
      if (!entry) return;
      await storage.save(recoveryId, configHash, chunk.index, entry.hash, {
        text,
        ...(segments ? { segments: segments.map(({ start, end, text }) => ({ start, end, text })) } : {}),
        ...(words ? { words: words.map(({ start, end, word }) => ({ start, end, word })) } : {})
      });
    }
  };
}
