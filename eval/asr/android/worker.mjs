import { buildChunkPlan } from "@biliscript/core/asr/chunker";
import { streamAsrAudioChunks } from "@biliscript/core/asr/vad-pipeline";
import { mergeChunkResults } from "@biliscript/core/asr/pipeline";
import { androidAudioDecode } from "../../../apps/android/src/core-worker/audio-decode.ts";
import {
  decodeSenseVoiceCtc, parseSenseVoiceTokens
} from "../../../apps/extension/src/asr/sensevoice-decoder.ts";

const tokens = parseSenseVoiceTokens(__asrTokens());

function decode(ids, chunkDurationSec) {
  // 贪心解码只依赖各帧最大值的编号。仅展开本片出现过的词，保留空白符的 0 号位。
  const used = [...new Set([0, ...ids])];
  const alphabet = used.map(id => tokens[id]);
  const columns = new Map(used.map((id, i) => [id, i]));
  const logits = new Float32Array(ids.length * used.length);
  ids.forEach((id, i) => { logits[i * used.length + columns.get(id)] = 1; });
  const { text, segments } = decodeSenseVoiceCtc({
    logits, logitsLength: ids.length, vocabSize: used.length, tokens: alphabet, chunkDurationSec
  });
  return { text, segments: segments.map(s => ({ start: s.from, end: s.to, text: s.content })) };
}

globalThis.evaluateSpeech = async () => {
  const records = [];
  const source = [__asrPcm()];
  const decoder = androidAudioDecode.createAudioDecoder();
  const stream = await streamAsrAudioChunks(source, {
    mode: "fixed", plan: buildChunkPlan("builtin-offline"), skipWavEncode: true,
    decodeSegment: bytes => decoder.decode(bytes),
    onChunk({ index, startSec, durationSec, overlapLeadSec, pcm16k }) {
      const input = new Uint8Array(pcm16k.buffer, pcm16k.byteOffset, pcm16k.byteLength);
      const ids = JSON.parse(__asrNative(input));
      records.push({ index, startSec, durationSec, overlapLeadSec, result: decode(ids, durationSec) });
    }
  });
  if (stream.skippedSegments || !records.length || stream.totalChunks !== records.length) {
    throw new Error("Android 转写分片不完整");
  }
  const lines = mergeChunkResults(records);
  if (!lines.length) throw new Error("Android 转写没有生成字幕");
  return JSON.stringify({
    chunks: records.map(({ startSec, durationSec, overlapLeadSec }) => ({ startSec, durationSec, overlapLeadSec })),
    lines
  });
};
