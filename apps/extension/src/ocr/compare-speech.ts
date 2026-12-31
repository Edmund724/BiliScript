import { BUILTIN_OFFLINE_ASR_MODEL_ID } from "@biliscript/core/settings/offline-asr-model";
import { MIN_REVIEW_GAP, reviewPictureSubtitles } from "@biliscript/core/subtitle/speech-review";
import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import { resolveBiliAudio } from "../asr/audio-source.js";
import { isOfflineModelStatusSnapshot } from "../asr/offline-model-protocol.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { isOcrUrl, type SpeechStart } from "./protocol.js";

type Request = Pick<SpeechStart, "lines" | "mode" | "duration"> & { bvid: string; cid: string };
export type ScanResult =
  | { kind: "done"; lines: SubtitleBodyItem[] }
  | { kind: "failed"; error?: string }
  | { kind: "missing" | "miss" };

export async function modelReady(modelId: string, signal: AbortSignal) {
  const status = await sendRuntimeMessage({ type: "offline-asr-model", op: "status", modelId });
  signal.throwIfAborted();
  if (!status?.ok || !isOfflineModelStatusSnapshot(status.status) || status.status.modelId !== modelId) {
    throw new Error("读取本机模型状态失败");
  }
  return status.status.phase === "ready";
}

export async function compareSpeech(
  request: Request, signal: AbortSignal, scan: (start: SpeechStart) => Promise<ScanResult>
): Promise<ScanResult> {
  const { bvid, cid, lines, duration, mode } = request;
  if (mode === "gaps" && !lines.some((line, i) => line.ocrUncertain ||
    line.from - (lines[i - 1]?.to ?? 0) >= MIN_REVIEW_GAP) &&
    duration - (lines.at(-1)?.to ?? 0) < MIN_REVIEW_GAP) return { kind: "miss" };
  const { readLocalSpeech } = await import("./tracks.js");
  const cached = await readLocalSpeech(bvid, cid, duration);
  signal.throwIfAborted();
  if (cached) {
    const reviewed = reviewPictureSubtitles(lines, cached, duration, mode, "sentence");
    signal.throwIfAborted();
    if (reviewed.some(line => line.speechReview)) return { kind: "done", lines: reviewed };
  }
  if (!await modelReady(BUILTIN_OFFLINE_ASR_MODEL_ID, signal)) return { kind: "missing" };
  const source = await resolveBiliAudio({ bvid, cid, contentKind: "ugc", expectedDurationSec: duration });
  signal.throwIfAborted();
  const urls = [source.url, ...source.backupUrls].filter(isOcrUrl);
  if (!urls.length) return { kind: "failed" };
  return scan({ kind: "speech", mode, duration, lines, urls });
}
