import { mergeChunkResults } from "@biliscript/core/asr/pipeline";
import { prepareAsrTrack } from "@biliscript/core/asr/spacing";
import { normalizeSubtitleItems } from "@biliscript/core/subtitle/signature";
import { createLoopbackChunkHost } from "../agent-bridge/offscreen-asr.js";
import { runBiliAsrChunks } from "../asr/bili-chunks.js";
import { ASR_TASK_CLEANUP, ASR_TASK_PREPARE, normalizeAsrVideoMetadata } from "../asr/protocol.js";
import { sendRuntimeMessagePromise } from "../shared/messaging.js";
import { subtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { beginAsrRecovery } from "../asr/recovery.js";
import {
  createAsrDecodeHandler,
  requestAsrRuntimeConfig,
  resolveAsrProvider,
  type CreateAsrDecodeHandlerDeps
} from "./offscreen-asr.js";
import type { LinkedVideoTranscriber } from "./offscreen-linked-video.js";

export async function transcribeLinkedBiliVideo(
  { unit, transport, signal, onNotice, batchRetry }: Parameters<LinkedVideoTranscriber>[0],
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
  let recovery: Awaited<ReturnType<typeof beginAsrRecovery>> | undefined;
  let saved = false;
  try {
    signal.throwIfAborted();
    if (batchRetry !== undefined && !unit.isPreview) {
      recovery = await beginAsrRecovery({
        site: "bilibili", bvid, cid, title: meta.title, pageIndex: unit.pageIndex,
        durationSec: duration, audioTrackId: ""
      }, batchRetry);
    }
    const videoMeta = normalizeAsrVideoMetadata(meta);
    const host = createLoopbackChunkHost(createAsrDecodeHandler(deps, config));
    const { results, failedChunks, skippedSegments } = await runBiliAsrChunks({
      bvid, cid, contentKind, aid, epId, expectedDurationSec: duration
    }, host, {
      ...(recovery ? { recoveryId: recovery.id } : {}),
      trigger: "on-demand",
      ...(videoMeta ? { videoMeta } : {}),
      signal,
      onProgress: onNotice
    }, transport);
    signal.throwIfAborted();
    const items = failedChunks || skippedSegments
      ? []
      : prepareAsrTrack(normalizeSubtitleItems(mergeChunkResults(results)));
    if (!items.length) throw new Error("未取得完整转写");
    const trackKey = subtitleSourceKey({
      kind: "asr", providerId: provider.id, model: provider.model, lang: provider.language
    });
    const written = await sendRuntimeMessagePromise({
      type: "subtitle-cache", op: "put-raw", bvid, cid, trackKey, kind: "asr", items,
      ...(provider.language ? { lang: provider.language } : {})
    });
    saved = written.ok && written.handled === true;
    if (saved) {
      await sendRuntimeMessagePromise({ type: "subtitle-cache", op: "prune-asr", bvid, cid, keepTrackKey: trackKey });
      await sendRuntimeMessagePromise({ type: "subtitle-cache", op: "clear-translated", bvid, cid, sourceTrackKey: "asr" });
    }
    return items;
  } finally {
    await recovery?.finish(saved).catch(() => {});
    if (prepared.ruleId) {
      await sendRuntimeMessagePromise({ type: "offload-task", taskType: ASR_TASK_CLEANUP, ruleId: prepared.ruleId }).catch(() => {});
    }
  }
}
