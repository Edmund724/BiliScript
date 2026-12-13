import { sleepWithAbort } from "@biliscript/core/ai/index-translate";
import type { AiContext } from "@biliscript/core/ai/types";
import {
  ASR_PROVIDER_KEYS_STORAGE,
  ASR_PROVIDERS_STORAGE,
  TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE,
  createCloudAsrTranscriber,
  createHeadlessAsrPreviewSessionController,
  isOpenRouterAsrProvider,
  normalizeAsrProvider,
  normalizeTencentFlashExhaustedMonth,
  readAsrFailureSummary,
  resolveActiveAsrProviderId,
  resolveAsrConcurrency,
  runHeadlessAsrPipeline,
  shouldRequireSiliconFlowManualConfirm,
  type AsrPreviewSessionSnapshot,
  type AsrProvider
} from "@biliscript/core/asr";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { resolveAiCredentialKey } from "@biliscript/core/settings/ai-credential-reference";
import { formatAsrFailureNoticeMessage } from "@biliscript/core/settings/asr-failure-notice";
import { readProviderKeysMap } from "@biliscript/core/settings/config-backup";
import { normalizeAsrLanguage } from "@biliscript/core/settings/presets";
import { ASR_SUBTITLE_TRACK_ID } from "@biliscript/core/subtitle/selection";
import { subtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { getAudioUrls } from "./asr-audio-source";
import { androidAudioDecode } from "./audio-decode";

declare function __asrProgress(json: string): void;

export class AsrNotice extends Error {}

interface AsrTask {
  clipKey: string;
  previewKey?: string;
  requestId: string;
  providerId?: string;
  language?: string;
}

async function readKey(storage: StoragePort, provider: AsrProvider) {
  if (provider.type === "deepseek-asr") {
    const records = await storage.get("sync", "aiProviders");
    const keys = readProviderKeysMap(await storage.get("local", "aiProviderKeys"));
    return resolveAiCredentialKey("deepseek-asr", Array.isArray(records) ? records : [], keys).key;
  }
  const keys = readProviderKeysMap(await storage.get("local", ASR_PROVIDER_KEYS_STORAGE));
  return Object.hasOwn(keys, provider.id) ? keys[provider.id] : undefined;
}

async function readConfig(storage: StoragePort, task: AsrTask) {
  const settings = await storage.getMany("sync", [
    ASR_PROVIDERS_STORAGE, "activeAsrProviderId", "asrLanguage", "subtitleSegmentationStrategy",
    "asrSiliconFlowPaidConfirmed"
  ]);
  const raw = settings[ASR_PROVIDERS_STORAGE];
  const providers = (Array.isArray(raw) ? raw : []).map(normalizeAsrProvider).filter(item => item !== null);
  const id = task.providerId?.trim() || resolveActiveAsrProviderId(providers, String(settings.activeAsrProviderId ?? ""));
  const selected = providers.find(item => item.id === id);
  if (!selected?.enabled || selected.type === "builtin-offline" || !/^https:\/\//i.test(selected.baseUrl)) {
    throw new AsrNotice("未配置可用的云端语音识别平台，请选择已启用的 HTTPS 平台。");
  }
  if (shouldRequireSiliconFlowManualConfirm(selected, {
    asrSiliconFlowPaidConfirmed: settings.asrSiliconFlowPaidConfirmed === true
  })) {
    throw new AsrNotice(formatAsrFailureNoticeMessage("asr-siliconflow-paid-blocked"));
  }
  const apiKey = await readKey(storage, selected);
  if (!apiKey) throw new AsrNotice("语音识别平台缺少密钥，请检查平台设置后重试。");
  const language = normalizeAsrLanguage(task.language || settings.asrLanguage);
  return {
    provider: { ...selected, apiKey, language },
    segmentation: settings.subtitleSegmentationStrategy
  };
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
    signal,
    getSegmentationStrategy: () => strategy,
    isGuardPassing: () => !signal.aborted,
    onClearSnapshot() {},
    onCommitSnapshot({ islands, coveredDurationSec, completedChunkIndices, totalChunks }) {
      if (!completedChunkIndices.length || (completed === completedChunkIndices.length && total === totalChunks)) return;
      completed = completedChunkIndices.length;
      total = totalChunks;
      const fraction = totalChunks === completed ? 1 : duration > 0 ? Math.min(coveredDurationSec / duration, 1) : undefined;
      const preview = { islands, coveredDurationSec, completedChunkIndices, totalChunks } satisfies Pick<
        AsrPreviewSessionSnapshot, "islands" | "coveredDurationSec" | "completedChunkIndices" | "totalChunks"
      >;
      const progress = { message: `已转写 ${completed} 个音频片段`, fraction, preview };
      const now = performance.now();
      if (!task.previewKey || now < nextSaveMs) {
        __asrProgress(JSON.stringify(progress));
        return;
      }
      nextSaveMs = now + 10_000;
      void storage.writeCacheEntry(task.previewKey, { ...progress, requestId: task.requestId }, {
        family: "asr-preview", clipKey: task.clipKey
      }).then(
        () => __asrProgress(JSON.stringify({ ...progress, persisted: true })),
        () => __asrProgress(JSON.stringify(progress))
      );
    }
  });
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
    __asrProgress(JSON.stringify({ message: "正在获取 B 站音轨", fraction: 0 }));
    const urls = await getAudioUrls(clip, http, signal);
    signal.throwIfAborted();
    const preview = createPreview(task, storage, signal, language, clip.videoDuration ?? 0, segmentation);
    const transcribe = createCloudAsrTranscriber({
      http,
      tencent: {
        flashQuotaStore: {
          async getExhaustedMonth() {
            return normalizeTencentFlashExhaustedMonth(await storage.get("local", TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE));
          },
          markExhaustedMonth: month => storage.set("local", TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE, month)
        }
      }
    });
    const body = await runHeadlessAsrPipeline({
      audioDecode: androidAudioDecode,
      source: { kind: "url", urls, signal },
      signal,
      provider,
      transcribe,
      videoMeta: { title: clip.title ?? "", description: clip.description ?? "" },
      vadMode: !provider.supportsTimestamps || isOpenRouterAsrProvider(provider) ? "vad" : "fixed",
      concurrency: Math.min(2, resolveAsrConcurrency(provider)),
      engineOptions: {
        maxPendingChunks: 1,
        adaptiveRateLimit: true,
        sleepFor: ms => sleepWithAbort(ms, signal).catch(error => {
          if (!signal.aborted) throw error;
        }),
        onChunkError(_chunk, error) {
          const kind = readAsrFailureSummary(error)?.kind ?? "asr-unknown";
          controller.abort(new AsrNotice(formatAsrFailureNoticeMessage(kind)));
        }
      },
      onStreamEvent: preview.handleStreamEvent
    });
    signal.throwIfAborted();
    if (!body.length) throw new AsrNotice(formatAsrFailureNoticeMessage("asr-empty"));
    return { body, trackId: ASR_SUBTITLE_TRACK_ID, language, sourceKey };
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    controller.abort();
  }
}
