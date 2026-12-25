import { sleepWithAbort } from "@biliscript/core/ai/index-translate";
import type { AiContext } from "@biliscript/core/ai/types";
import {
  TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE,
  VAD_MAX_QUEUED_CHUNKS,
  createCloudAsrTranscriber,
  createHeadlessAsrPreviewSessionController,
  isKnownTimestamplessAsrModel,
  isOpenRouterAsrProvider,
  normalizeTencentFlashExhaustedMonth,
  readAsrFailureSummary,
  resolveAsrConcurrency,
  resolveVadCloudScheduling,
  runHeadlessAsrPipeline,
  shouldRequireSiliconFlowManualConfirm,
  type AsrPreviewSessionSnapshot
} from "@biliscript/core/asr";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import { formatDictation } from "@biliscript/core/asr/dictation-format";
import { describeDictation, dictationArgs, dictationFailure, dictationText } from "@biliscript/core/asr/dictation";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { formatAsrFailureNoticeMessage } from "@biliscript/core/settings/asr-failure-notice";
import { normalizeAsrLanguage } from "@biliscript/core/settings/presets";
import {
  ASR_SUBTITLE_TRACK_ID,
  getLangFamily,
  resolveAsrTrackLan
} from "@biliscript/core/subtitle/selection";
import { subtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { getMediaUrls } from "./media-source";
import { androidAudioDecode, androidEncodeWav } from "./audio-decode";
import { LocalNetworkFailure } from "./http";
import { asrConfig, dictationProvider } from "./settings";

declare function __subtitleProgress(json: string): void;

export class AsrNotice extends Error {}

const FIXED_MAX_PENDING_CHUNKS = 4;

interface AsrTask {
  clipKey: string;
  previewKey?: string;
  requestId: string;
  providerId?: string;
  language?: string;
}

async function readConfig(storage: StoragePort, task: AsrTask) {
  const { provider: selected, settings, apiKey } = await asrConfig(storage, task.providerId);
  if (!selected?.enabled || selected.type === "builtin-offline" || !/^https:\/\//i.test(selected.baseUrl)) {
    throw new AsrNotice("未配置可用的云端语音识别平台，请选择已启用的 HTTPS 平台。");
  }
  if (shouldRequireSiliconFlowManualConfirm(selected, {
    asrSiliconFlowPaidConfirmed: selected.id === settings.activeAsrProviderId && settings.asrSiliconFlowPaidConfirmed === true
  })) {
    throw new AsrNotice(formatAsrFailureNoticeMessage("asr-siliconflow-paid-blocked"));
  }
  if (!apiKey && selected.type !== "bcut-asr") throw new AsrNotice("语音识别平台缺少密钥，请检查平台设置后重试。");
  const language = normalizeAsrLanguage(task.language || settings.asrLanguage);
  return {
    provider: { ...selected, apiKey, language },
    segmentation: settings.subtitleSegmentationStrategy
  };
}

function formatMinutes(seconds: number): string {
  const minutes = Math.round(Math.max(0, seconds) / 6) / 10;
  return Number.isInteger(minutes) ? String(minutes) : minutes.toFixed(1);
}

function createPreview(
  task: AsrTask, storage: StoragePort, signal: AbortSignal, language: string, duration: number, strategy: unknown
) {
  let nextSaveMs = 0;
  let completed = 0;
  let total: number | null = null;
  return createHeadlessAsrPreviewSessionController({
    runId: 1,
    clipKey: task.clipKey,
    sourceLabel: language,
    configuredLanguage: language,
    signal,
    getSegmentationStrategy: () => strategy,
    isGuardPassing: () => !signal.aborted,
    onClearSnapshot() {},
    onCommitSnapshot({ islands, coveredDurationSec, completedChunkIndices, totalChunks }) {
      if (!completedChunkIndices.length || (completed === completedChunkIndices.length && total === totalChunks)) return;
      completed = completedChunkIndices.length;
      total = totalChunks;
      const hasTotal = totalChunks !== null && totalChunks > 0;
      const finished = hasTotal && completed >= totalChunks;
      const fraction = finished
        ? 1
        : duration > 0
          ? Math.min(coveredDurationSec / duration, 0.99)
          : hasTotal
            ? Math.min(completed / totalChunks, 0.99)
            : undefined;
      const percent = fraction === undefined ? undefined : Math.round(fraction * 100);
      const message = duration > 0
        ? `已转写 ${formatMinutes(coveredDurationSec)}/${formatMinutes(duration)} 分钟${percent !== undefined ? `（${percent}%）` : ""}`
        : hasTotal
          ? `已转写 ${completed}/${totalChunks} 个音频片段（${percent ?? 0}%）`
          : `已转写 ${completed} 个音频片段`;
      const preview = { islands, coveredDurationSec, completedChunkIndices, totalChunks } satisfies Pick<
        AsrPreviewSessionSnapshot, "islands" | "coveredDurationSec" | "completedChunkIndices" | "totalChunks"
      >;
      const progress = { message, fraction, preview };
      const now = performance.now();
      if (!task.previewKey || now < nextSaveMs) {
        __subtitleProgress(JSON.stringify(progress));
        return;
      }
      nextSaveMs = now + 10_000;
      void storage.writeCacheEntry(task.previewKey, { ...progress, requestId: task.requestId }, {
        family: "asr-preview", clipKey: task.clipKey
      }).then(
        () => __subtitleProgress(JSON.stringify({ ...progress, persisted: true })),
        () => __subtitleProgress(JSON.stringify(progress))
      );
    }
  });
}

function cloudTranscriber(http: HttpStreamPort, storage: StoragePort): ReturnType<typeof createCloudAsrTranscriber> {
  return args => {
    let local: LocalNetworkFailure | undefined;
    const upload = createCloudAsrTranscriber({
      http: {
        supportsStreaming: http.supportsStreaming,
        request: request => http.request(request).catch(error => {
          if (error instanceof LocalNetworkFailure) local = error;
          throw error;
        })
      },
      tencent: {
        flashQuotaStore: {
          async getExhaustedMonth() {
            return normalizeTencentFlashExhaustedMonth(await storage.get("local", TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE));
          },
          markExhaustedMonth: month => storage.set("local", TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE, month)
        }
      }
    });
    return upload(args).catch(error => { throw local ?? error; });
  };
}

const DICTATION_CONSENT = "dictationConsent";

export async function prepareDictation(storage: StoragePort) {
  const target = describeDictation(await dictationProvider(storage));
  const confirmed = await storage.get("local", DICTATION_CONSENT) === target.key;
  return { ...target, confirmed };
}

export async function confirmDictation(storage: StoragePort, key: string) {
  const target = await prepareDictation(storage);
  if (key !== target.key) return { error: "语音识别服务已变更，请重新确认后录音。" };
  await storage.set("local", DICTATION_CONSENT, key);
  return true;
}

export async function transcribeDictation(
  storage: StoragePort, http: HttpStreamPort, key: string, pcm: Uint8Array, before: string, after: string
) {
  if (await storage.get("local", DICTATION_CONSENT) !== key) {
    return { error: "请先确认语音输入使用的识别服务。" };
  }
  const controller = new AbortController();
  try {
    const args = dictationArgs(await dictationProvider(storage), key, pcm, controller.signal);
    const text = dictationText(await cloudTranscriber(http, storage)(args));
    return formatDictation(text, before, after);
  } catch (error) {
    return { error: error instanceof LocalNetworkFailure ? error.notice("语音识别服务") : dictationFailure(error) };
  } finally {
    controller.abort();
  }
}

export async function runAndroidAsr(
  task: AsrTask,
  clip: AiContext,
  http: HttpStreamPort,
  storage: StoragePort,
  callerSignal?: AbortSignal
) {
  const controller = new AbortController();
  const signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
  try {
    signal.throwIfAborted();
    const { provider, segmentation } = await readConfig(storage, task);
    signal.throwIfAborted();
    const { id: providerId, model, language } = provider;
    const sourceKey = subtitleSourceKey({ kind: "asr", providerId, model, lang: language });
    __subtitleProgress(JSON.stringify({ message: "正在获取 B 站音轨", fraction: 0 }));
    const urls = await getMediaUrls(clip, http, signal);
    signal.throwIfAborted();
    const preview = createPreview(task, storage, signal, language, clip.videoDuration ?? 0, segmentation);
    const vadMode =
      !provider.supportsTimestamps ||
      isKnownTimestamplessAsrModel(provider) ||
      isOpenRouterAsrProvider(provider);
    const scheduling = vadMode
      ? resolveVadCloudScheduling(provider)
      : { concurrency: resolveAsrConcurrency(provider), adaptiveRateLimit: true };
    const body = await runHeadlessAsrPipeline({
      audioDecode: androidAudioDecode,
      encodeWav: androidEncodeWav,
      source: { kind: "url", urls, signal },
      signal,
      provider,
      transcribe: cloudTranscriber(http, storage),
      videoMeta: { title: clip.title ?? "", description: clip.description ?? "" },
      vadMode: vadMode ? "vad" : "fixed",
      concurrency: scheduling.concurrency,
      engineOptions: {
        ...scheduling,
        maxPendingChunks: vadMode ? VAD_MAX_QUEUED_CHUNKS : FIXED_MAX_PENDING_CHUNKS,
        ...(provider.type === "bcut-asr" ? { retries: 0, maxPendingChunks: 1 } : {}),
        sleepFor: ms => sleepWithAbort(ms, signal).catch(error => {
          if (!signal.aborted) throw error;
        }),
        onChunkError(_chunk, error) {
          const kind = readAsrFailureSummary(error)?.kind ?? "asr-unknown";
          const message = error instanceof LocalNetworkFailure
            ? error.notice("语音转写服务") : formatAsrFailureNoticeMessage(kind);
          controller.abort(new AsrNotice(message));
        }
      },
      onStreamEvent: preview.handleStreamEvent
    });
    signal.throwIfAborted();
    if (!body.length) throw new AsrNotice(formatAsrFailureNoticeMessage("asr-empty"));
    const resolvedTrackLan = resolveAsrTrackLan({ configuredLanguage: language, items: body });
    const resolvedLanguage = getLangFamily(resolvedTrackLan) || language;
    return { body, trackId: ASR_SUBTITLE_TRACK_ID, language: resolvedLanguage, sourceKey };
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    controller.abort();
  }
}
