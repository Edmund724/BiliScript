import { prepareAsrTrack } from "@biliscript/core/asr/spacing";
import { normalizeSubtitleItems } from "@biliscript/core/subtitle/signature";
import { createLoopbackChunkHost } from "../agent-bridge/offscreen-asr.js";
import { runAsrPipeline } from "../asr/pipeline.js";
import { ASR_TASK_CLEANUP, ASR_TASK_PREPARE, normalizeAsrVideoMetadata } from "../asr/protocol.js";
import { sendRuntimeMessagePromise } from "../shared/messaging.js";
import { persistDirectAsrSubtitleToCache } from "../subtitle/direct-subtitle-cache.js";
import {
  createAsrDecodeHandler,
  requestAsrRuntimeConfig,
  resolveAsrProvider,
  type CreateAsrDecodeHandlerDeps
} from "./offscreen-asr.js";
import type { LinkedVideoTranscriber } from "./offscreen-linked-video.js";

export async function transcribeLinkedBiliVideo(
  { unit, transport, signal, onNotice }: Parameters<LinkedVideoTranscriber>[0],
  deps: CreateAsrDecodeHandlerDeps
) {
  const config = await requestAsrRuntimeConfig();
  const provider = resolveAsrProvider(config, { trigger: "on-demand" });
  if (!provider.apiKey.trim() && provider.type !== "bcut-asr" && provider.type !== "builtin-offline" &&
      !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(provider.baseUrl)) {
    throw new Error("语音识别平台缺少凭据");
  }
  signal.throwIfAborted();
  const prepared = await sendRuntimeMessagePromise({ type: "offload-task", taskType: ASR_TASK_PREPARE });
  if (!prepared?.ok) throw new Error("音频解码服务启动失败");
  const { storageBvid: bvid, cid, meta, duration, contentKind, aid, epId } = unit;
  try {
    signal.throwIfAborted();
    const videoMeta = normalizeAsrVideoMetadata(meta);
    let complete = false;
    const raw = await runAsrPipeline({
      bvid, cid, contentKind, aid, epId,
      trigger: "on-demand",
      expectedDurationSec: duration,
      ...(videoMeta ? { videoMeta } : {}),
      signal,
      onProgress: onNotice,
      sourceTransport: transport,
      chunkHost: createLoopbackChunkHost(createAsrDecodeHandler(deps, config)),
      onAttemptOutcome: outcome => {
        complete = !outcome.failedChunks && !outcome.skippedSegments;
      }
    });
    signal.throwIfAborted();
    const items = prepareAsrTrack(normalizeSubtitleItems(raw));
    if (!complete || !items.length) throw new Error("未取得完整转写");
    await persistDirectAsrSubtitleToCache({
      site: "bilibili", bvid, cid,
      identity: { kind: "asr", providerId: provider.id, model: provider.model, lang: provider.language },
      body: items
    });
    return items;
  } finally {
    if (prepared.ruleId) {
      await sendRuntimeMessagePromise({ type: "offload-task", taskType: ASR_TASK_CLEANUP, ruleId: prepared.ruleId }).catch(() => {});
    }
  }
}
