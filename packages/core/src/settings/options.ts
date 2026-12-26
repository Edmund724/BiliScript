import {
  INDEX_TRANSLATE_DEFAULT_MODEL,
  INDEX_TRANSLATE_LABEL,
  INDEX_TRANSLATE_PROVIDER_ID,
  SILICONFLOW_TRANSLATE_PROVIDER_ID
} from "../ai/subtitle-translate-config.js";
import type { AsrProviderType } from "../asr/asr-provider-normalize.js";
import { TEXT_ATTACHMENT_MAX_BYTES, TEXT_ATTACHMENT_MAX_COUNT } from "../shared/text-attachments.js";
import { PROTOCOL_OPTIONS } from "./ai-protocol.js";
import { DEFAULT_INITIAL_QUICK_PROMPTS } from "./current-default-prompts.js";
import { CHAT_HISTORY_MAX_COUNT_OPTIONS, DOWNLOAD_FORMAT_VALUES, VIDEO_CACHE_MAX_MB_OPTIONS } from "./defaults.js";
import { LIVE_INTERPRET_TARGET_LANG_OPTIONS } from "./interpret-subtitle-preferences.js";
import { ASR_LANGUAGE_OPTIONS, SEARCH_PROVIDER_PRESETS } from "./presets.js";

const ASR_LABELS = {
  "openai-transcriptions": "OpenAI Transcriptions",
  "dashscope-paraformer": "阿里云百炼 Paraformer",
  "tencent-asr": "腾讯云 ASR",
  "deepseek-asr": "DeepSeek ASR",
  "custom-streaming": "自定义流式端点"
} satisfies Record<Exclude<AsrProviderType, "builtin-offline" | "bcut-asr">, string>;

export const SETTINGS_OPTIONS = {
  initialQuickPrompts: DEFAULT_INITIAL_QUICK_PROMPTS,
  textAttachments: { maxBytes: TEXT_ATTACHMENT_MAX_BYTES, maxCount: TEXT_ATTACHMENT_MAX_COUNT },
  targetLanguages: LIVE_INTERPRET_TARGET_LANG_OPTIONS,
  asrLanguages: ASR_LANGUAGE_OPTIONS,
  subtitleExportFormats: DOWNLOAD_FORMAT_VALUES.filter(value => !value.includes("-"))
    .map(value => ({ value, label: value.toUpperCase() })),
  aiProtocols: PROTOCOL_OPTIONS,
  asrTypes: Object.entries(ASR_LABELS).map(([value, label]) => ({ value, label })),
  searchTypes: SEARCH_PROVIDER_PRESETS.map(({ type, name }) => ({ value: type, label: name })),
  videoCacheMb: VIDEO_CACHE_MAX_MB_OPTIONS,
  chatHistoryMaxCount: CHAT_HISTORY_MAX_COUNT_OPTIONS,
  indexTranslateProviderId: INDEX_TRANSLATE_PROVIDER_ID,
  indexTranslateLabel: INDEX_TRANSLATE_LABEL,
  indexTranslateDefaultModel: INDEX_TRANSLATE_DEFAULT_MODEL,
  siliconFlowTranslateProviderId: SILICONFLOW_TRANSLATE_PROVIDER_ID
} as const;
