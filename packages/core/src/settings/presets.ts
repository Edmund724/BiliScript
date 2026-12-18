import type { AiProtocol } from "./ai-protocol.js";

export type AsrCredentialMode = "api-key" | "tencent-secret-pair" | "ai-reference";

export interface AsrPresetModelAnnotation {
  readonly label?: string;
  readonly supportsTimestamps?: boolean;
  readonly note?: string;
}

export interface AsrProviderPreset {
  id: string;
  name: string;
  type: string;
  baseUrl: string;
  model: string;
  supportsTimestamps: boolean;
  note?: string;
  language?: string;
  requiresKey?: boolean;
  extraPermissionOrigins?: readonly string[];
  concurrency?: number;
  credentialMode?: AsrCredentialMode;
  modelOptions?: readonly string[];
  modelAnnotations?: Readonly<Record<string, AsrPresetModelAnnotation>>;
}

export const SILICONFLOW_ASR_PRESET_ID = "siliconflow-sensevoice" as const;
export const SILICONFLOW_SENSEVOICE_MODEL_ID = "FunAudioLLM/SenseVoiceSmall" as const;
export const SILICONFLOW_SENSEVOICE_BADGE_LABEL = "免费 · VAD 辅助时间戳" as const;
export const VAD_TIMESTAMP_HINT_LABEL = "VAD 辅助时间戳" as const;
export const SILICONFLOW_SENSEVOICE_MODEL_NOTE =
  "FunAudioLLM/SenseVoiceSmall（免费 · VAD 辅助时间戳）：免费模型，自动通过前端 VAD 切片生成句级时间轴。" as const;
export const SILICONFLOW_API_KEY_URL = "https://cloud.siliconflow.cn/me/account/ak" as const;
export const MODELSCOPE_API_KEY_URL = "https://modelscope.cn/my/settings/token" as const;
export const INTERN_API_KEY_URL = "https://discovery.intern-ai.org.cn/token-plan/home?tabIndex=0" as const;
export const DEEPSEEK_API_KEY_URL = "https://platform.deepseek.com/api_keys" as const;
export const DEEPSEEK_ASR_PRESET_ID = "deepseek-asr" as const;
export const DEEPSEEK_ASR_BASE_URL = "https://api.deepseek.com/v1" as const;
export const BCUT_ASR_PRESET_ID = "bcut-asr";
export const BCUT_ASR_NAME = "必剪（免 Key · 实验性）";
export const BCUT_ASR_BASE_URL = "https://member.bilibili.com/x/bcut/rubick-interface";
export const BCUT_ASR_UPLOAD_HOST = "jssz-boss.biliapi.net";
export const BCUT_ASR_MODEL_ID = "7";
export const BCUT_EXTRA_PERMISSION_ORIGINS = [`https://${BCUT_ASR_UPLOAD_HOST}/*`] as const;
export const BAILIAN_ASR_PRESET_ID = "bailian-paraformer" as const;
export const BUILTIN_OFFLINE_ASR_PRESET_ID = "builtin-offline-sensevoice" as const;
export const BUILTIN_OFFLINE_ASR_MODEL_ID = "sensevoice-small-int8" as const;
export const BAILIAN_ASR_BASE_URL = "https://dashscope.aliyuncs.com" as const;
export const BAILIAN_API_KEY_URL = "https://bailian.console.aliyun.com/cn-beijing/settings/api-key" as const;
export const BAILIAN_FREE_QUOTA_URL =
  "https://bailian.console.aliyun.com/cn-beijing/costing-balance/free-quota?model=paraformer" as const;
export const BAILIAN_EXTRA_PERMISSION_ORIGINS = [
  "https://*.oss-cn-beijing.aliyuncs.com/*",
  "https://*.oss-cn-wulanchabu.aliyuncs.com/*"
] as const;
export const GROQ_ASR_PRESET_ID = "groq-whisper" as const;
export const GROQ_ASR_BASE_URL = "https://api.groq.com/openai/v1" as const;
export const GROQ_API_KEY_URL = "https://console.groq.com/keys" as const;
export const TENCENT_ASR_PRESET_ID = "tencent-asr" as const;
export const TENCENT_ASR_DEFAULT_HOST = "asr.tencentcloudapi.com" as const;
export const TENCENT_ASR_FLASH_HOST = "asr.cloud.tencent.com" as const;
export const TENCENT_ASR_BASE_URL = `https://${TENCENT_ASR_DEFAULT_HOST}` as const;
export const TENCENT_ASR_FLASH_BASE_URL = `https://${TENCENT_ASR_FLASH_HOST}` as const;
export const TENCENT_EXTRA_PERMISSION_ORIGINS = [
  `https://${TENCENT_ASR_FLASH_HOST}/*`
] as const;
export const TENCENT_API_KEY_URL = "https://console.cloud.tencent.com/cam/capi" as const;
export const TENCENT_ASR_GUIDE_URL = "https://edmund724.github.io/BiliScript/docs/tencent-asr.html" as const;
export const TENCENT_ASR_AUTO_ENGINE = "auto" as const;
export const TENCENT_ASR_FREE_ENGINES = [
  "16k_zh",
  "16k_zh-PY",
  "16k_en",
  "16k_yue",
  "16k_zh-TW",
  "16k_zh_medical",
  "16k_ja",
  "16k_ko",
  "16k_vi",
  "16k_ms",
  "16k_id",
  "16k_fil",
  "16k_th",
  "16k_pt",
  "16k_tr",
  "16k_ar",
  "16k_es",
  "16k_hi",
  "16k_fr",
  "16k_de"
] as const;
export const TENCENT_ASR_UI_ENGINES = [
  TENCENT_ASR_AUTO_ENGINE,
  "16k_zh",
  "16k_zh-PY",
  "16k_en",
  "16k_ja",
  "16k_ko",
  "16k_yue"
] as const;
export type TencentAsrFreeEngine = (typeof TENCENT_ASR_FREE_ENGINES)[number];
export type TencentAsrEngineSetting = typeof TENCENT_ASR_AUTO_ENGINE | TencentAsrFreeEngine;
export const OPENROUTER_ASR_PRESET_ID = "openrouter-asr" as const;
export const OPENROUTER_ASR_BASE_URL = "https://openrouter.ai/api/v1" as const;
export const OPENROUTER_API_KEY_URL = "https://openrouter.ai/keys" as const;

export const BAILIAN_ASR_CONCURRENCY = 3 as const;
export const GROQ_ASR_CONCURRENCY = 2 as const;
export const TENCENT_ASR_CONCURRENCY = 2 as const;
export const OPENROUTER_ASR_CONCURRENCY = 2 as const;

export const ASR_PRESET_CONCURRENCY: Readonly<Record<string, number>> =
  typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox"
    ? {
        [BAILIAN_ASR_PRESET_ID]: BAILIAN_ASR_CONCURRENCY,
        [GROQ_ASR_PRESET_ID]: GROQ_ASR_CONCURRENCY,
        [TENCENT_ASR_PRESET_ID]: TENCENT_ASR_CONCURRENCY,
        [OPENROUTER_ASR_PRESET_ID]: OPENROUTER_ASR_CONCURRENCY
      }
    : {
        [BAILIAN_ASR_PRESET_ID]: BAILIAN_ASR_CONCURRENCY,
        [BUILTIN_OFFLINE_ASR_PRESET_ID]: 1,
        [GROQ_ASR_PRESET_ID]: GROQ_ASR_CONCURRENCY,
        [TENCENT_ASR_PRESET_ID]: TENCENT_ASR_CONCURRENCY,
        [OPENROUTER_ASR_PRESET_ID]: OPENROUTER_ASR_CONCURRENCY
      };

export const ASR_PROVIDER_PRESETS: readonly AsrProviderPreset[] = [
  {
    id: BAILIAN_ASR_PRESET_ID,
    name: "阿里云百炼（推荐 · 国内直连 · 每月 10h 免费）",
    type: "dashscope-paraformer",
    baseUrl: BAILIAN_ASR_BASE_URL,
    model: "paraformer-v2",
    supportsTimestamps: true,
    requiresKey: true,
    concurrency: BAILIAN_ASR_CONCURRENCY,
    credentialMode: "api-key",
    extraPermissionOrigins: BAILIAN_EXTRA_PERMISSION_ORIGINS,
    note: "国内直连，每月 10 小时免费额度。请使用华北2（北京）地域通用 API Key，并建议在控制台开启默认关闭的「免费额度用完即停」开关。"
  },
  ...(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox"
    ? []
    : [
        {
          id: BUILTIN_OFFLINE_ASR_PRESET_ID,
          name: "浏览器内置离线（SenseVoice · 免 Key）",
          type: "builtin-offline",
          baseUrl: "",
          model: BUILTIN_OFFLINE_ASR_MODEL_ID,
          supportsTimestamps: true,
          requiresKey: false,
          concurrency: 1,
          note: "首次需下载约 230 MB，永久离线免费，支持中/粤/英/日/韩。音频在浏览器本地离线转写，与需自建服务的「本地 Whisper 服务」不同。"
        }
      ]),
  {
    id: GROQ_ASR_PRESET_ID,
    name: "Groq（推荐 · 需国外网络 · 每日 8h 免费）",
    type: "openai-transcriptions",
    baseUrl: GROQ_ASR_BASE_URL,
    model: "whisper-large-v3-turbo",
    modelOptions: ["whisper-large-v3-turbo", "whisper-large-v3"],
    supportsTimestamps: true,
    requiresKey: true,
    concurrency: GROQ_ASR_CONCURRENCY,
    credentialMode: "api-key",
    note: "需国外网络环境，每日免费 8 小时 / 20 RPM，支持 whisper-large-v3-turbo 与 whisper-large-v3。"
  },
  {
    id: TENCENT_ASR_PRESET_ID,
    name: "腾讯云 ASR（国内直连 · 每月 10h 免费）",
    type: "tencent-asr",
    baseUrl: TENCENT_ASR_BASE_URL,
    model: TENCENT_ASR_AUTO_ENGINE,
    modelOptions: TENCENT_ASR_UI_ENGINES,
    supportsTimestamps: true,
    requiresKey: true,
    concurrency: TENCENT_ASR_CONCURRENCY,
    credentialMode: "tencent-secret-pair",
    extraPermissionOrigins: TENCENT_EXTRA_PERMISSION_ORIGINS,
    note: "国内直连，每月 10 小时免费通用引擎（支持中/英/日/韩/粤等 20 种 16k 通用语种），无需自备 COS。"
  },
  {
    id: OPENROUTER_ASR_PRESET_ID,
    name: "OpenRouter（需国外网络 · 免费模型）",
    type: "openai-transcriptions",
    baseUrl: OPENROUTER_ASR_BASE_URL,
    model: "fish-audio/transcribe-2-pro:free",
    supportsTimestamps: true,
    requiresKey: true,
    concurrency: OPENROUTER_ASR_CONCURRENCY,
    credentialMode: "api-key",
    note: "内置 fish-audio/transcribe-2-pro:free 免费语音转写模型，需国外网络环境，受平台限流约束；OpenRouter 音频接口预检要求账户余额与 Key 额度至少 $0.50（免费模型本身不扣费）。"
  },
  {
    id: SILICONFLOW_ASR_PRESET_ID,
    name: "SiliconFlow 硅基流动（按量计费）",
    type: "openai-transcriptions",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "XingChenAGI/XingChenASR-V3.2",
    modelOptions: ["XingChenAGI/XingChenASR-V3.2", SILICONFLOW_SENSEVOICE_MODEL_ID],
    modelAnnotations: {
      [SILICONFLOW_SENSEVOICE_MODEL_ID]: {
        label: SILICONFLOW_SENSEVOICE_BADGE_LABEL,
        supportsTimestamps: false,
        note: SILICONFLOW_SENSEVOICE_MODEL_NOTE
      }
    },
    supportsTimestamps: true,
    note: "XingChenAGI/* 系列语音转写模型已按量计费（¥0.000168/秒），需先填写硅基流动 API Key，点右侧箭头可拉取可选模型。英文视频请在插件页顶部切换为 English 后刷新。"
  },
  {
    id: DEEPSEEK_ASR_PRESET_ID,
    name: "DeepSeek（无时间戳）",
    type: "deepseek-asr",
    baseUrl: DEEPSEEK_ASR_BASE_URL,
    model: "",
    supportsTimestamps: false,
    requiresKey: false,
    credentialMode: "ai-reference",
    note: "复用 AI 平台官方 DeepSeek Key，按秒计费（$0.116/小时），自动识别语言，时间轴按分段估算。"
  },
  {
    id: BCUT_ASR_PRESET_ID,
    name: BCUT_ASR_NAME,
    type: BCUT_ASR_PRESET_ID,
    baseUrl: BCUT_ASR_BASE_URL,
    model: BCUT_ASR_MODEL_ID,
    supportsTimestamps: true,
    requiresKey: false,
    concurrency: 1,
    extraPermissionOrigins: BCUT_EXTRA_PERMISSION_ORIGINS,
    note: "音频将上传至必剪云端识别，无需登录。连续转写可能触发风控，请稍后重试或切换平台。"
  },
  {
    id: "local-whisper",
    name: "本地 Whisper 服务",
    type: "openai-transcriptions",
    baseUrl: "http://localhost:8000/v1",
    model: "whisper-large-v3",
    supportsTimestamps: true,
    requiresKey: false,
    note: "本地部署，音频不上传任何外部服务。model 可按本地部署情况修改。"
  },
  {
    id: "custom",
    name: "自定义",
    type: "openai-transcriptions",
    baseUrl: "",
    model: "",
    supportsTimestamps: true,
    language: "auto",
    note: "兼容 OpenAI transcriptions 协议的自定义端点。"
  }
];

export interface AiProviderPreset {
  id: string;
  name: string;
  baseUrl: string;
  requiresKey: boolean;
  protocol?: AiProtocol;
  protocolBaseUrls?: Partial<Record<AiProtocol, string>>;
  catalogProvider?: string;
}

export const PRESETS: readonly AiProviderPreset[] = [
  { id: "modelscope",    name: "ModelScope（免费）",       baseUrl: "https://api-inference.modelscope.cn/v1", requiresKey: true, catalogProvider: "modelscope", protocolBaseUrls: { anthropic: "https://api-inference.modelscope.cn" } },
  { id: "sensenova",     name: "SenseNova 商汤（免费）",   baseUrl: "https://token.sensenova.cn/v1", requiresKey: true, catalogProvider: "sensenova", protocolBaseUrls: { anthropic: "https://token.sensenova.cn" } },
  { id: "amd",           name: "AMD Radeon Cloud（免费）", baseUrl: "https://developer.amd.com.cn/radeon/api/v1", requiresKey: true, catalogProvider: "amd", protocolBaseUrls: { anthropic: "https://developer.amd.com.cn/radeon/api" } },
  { id: "intern",        name: "Intern 书生·端砚（免费）", baseUrl: "https://discovery-api.intern-ai.org.cn/v1", requiresKey: true, protocolBaseUrls: { anthropic: "https://discovery-api.intern-ai.org.cn" } },
  { id: "deepseek",      name: "DeepSeek",                 baseUrl: "https://api.deepseek.com/v1", requiresKey: true, catalogProvider: "deepseek", protocol: "anthropic", protocolBaseUrls: { anthropic: "https://api.deepseek.com/anthropic" } },
  { id: "opencodego",    name: "Opencode Go",              baseUrl: "https://opencode.ai/zen/go/v1", requiresKey: true, catalogProvider: "opencode-go", protocolBaseUrls: { anthropic: "https://opencode.ai/zen/go" } },
  { id: "gemini",        name: "Gemini",                   baseUrl: "https://generativelanguage.googleapis.com", requiresKey: true, catalogProvider: "google", protocol: "gemini", protocolBaseUrls: { openai: "https://generativelanguage.googleapis.com/v1beta/openai" } },
  { id: "moonshot",      name: "Kimi",                     baseUrl: "https://api.kimi.com/coding/v1", requiresKey: true, catalogProvider: "kimi-code-plan-cn", protocolBaseUrls: { anthropic: "https://api.kimi.com/coding" } },
  { id: "zhipu",         name: "GLM",                      baseUrl: "https://open.bigmodel.cn/api/paas/v4", requiresKey: true, catalogProvider: "zhipuai", protocolBaseUrls: { anthropic: "https://open.bigmodel.cn/api/anthropic" } },
  { id: "qwen",          name: "Qwen",                     baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", requiresKey: true, catalogProvider: "alibaba-cn", protocolBaseUrls: { anthropic: "https://dashscope.aliyuncs.com/apps/anthropic" } },
  { id: "stepfun",       name: "Stepfun",                  baseUrl: "https://api.stepfun.com/step_plan/v1", requiresKey: true, catalogProvider: "stepfun-step-plan", protocolBaseUrls: { anthropic: "https://api.stepfun.com/step_plan" } },
  { id: "mimo",          name: "Mimo",                     baseUrl: "https://api.xiaomimimo.com/v1", requiresKey: true, catalogProvider: "xiaomi", protocolBaseUrls: { anthropic: "https://api.xiaomimimo.com/anthropic" } },
  { id: "minimax",       name: "MiniMax",                  baseUrl: "https://api.minimaxi.com/v1", requiresKey: true, catalogProvider: "minimax-cn", protocol: "anthropic", protocolBaseUrls: { anthropic: "https://api.minimaxi.com/anthropic" } },
  { id: "openrouter",    name: "OpenRouter",               baseUrl: "https://openrouter.ai/api/v1", requiresKey: true, catalogProvider: "openrouter", protocolBaseUrls: { anthropic: "https://openrouter.ai/api" } },
  { id: "ollama",        name: "llama.cpp（本地）",        baseUrl: "http://localhost:8080/v1", requiresKey: false, protocolBaseUrls: { anthropic: "http://localhost:8080" } },
  { id: "custom",        name: "自定义",                   baseUrl: "", requiresKey: true }
];

export const NO_CATALOG_PRESETS = ["intern", "ollama", "custom"] as const;

export type SearchProviderAccess = "keyless" | "free-quota" | "paid";

export type SearchProviderType = "tavily" | "exa" | "firecrawl";

export interface SearchProviderPreset {
  id: string;
  name: string;
  type: SearchProviderType;
  baseUrl: string;
  access: SearchProviderAccess;
  note?: string;
}

export const DEFAULT_SEARCH_PROVIDER_PRESET: SearchProviderPreset = {
  id: "tavily",
  name: "Tavily",
  type: "tavily",
  baseUrl: "https://api.tavily.com",
  access: "keyless"
};

export const SEARCH_PROVIDER_PRESETS: readonly SearchProviderPreset[] = [
  DEFAULT_SEARCH_PROVIDER_PRESET,
  {
    id: "exa",
    name: "Exa",
    type: "exa",
    baseUrl: "https://api.exa.ai",
    access: "free-quota",
    note: "每月 $10 赠送额度（新账户另赠 $10）"
  },
  {
    id: "firecrawl",
    name: "Firecrawl",
    type: "firecrawl",
    baseUrl: "https://api.firecrawl.dev",
    access: "keyless"
  }
];

export const RETIRED_SEARCH_PRESET_IDS: readonly string[] = [
  "parallel",
  "doubao",
  "deepseek",
  "anysearch"
];

export const DEFAULT_SEARCH_PROVIDER_ORDER: readonly string[] = [
  "tavily",
  "exa",
  "firecrawl"
];

export function normalizeBaseUrl(value: unknown): string {
  return String(value || "").trim().replace(/\/+$/, "");
}

export function presetBaseUrlForProtocol(
  preset: { baseUrl?: string; protocolBaseUrls?: Partial<Record<string, string>> } | null | undefined,
  protocol: unknown
): string {
  const key = typeof protocol === "string" ? protocol : "";
  return preset?.protocolBaseUrls?.[key] ?? preset?.baseUrl ?? "";
}

export interface EffectivePresetRecordLike {
  baseUrl?: unknown;
  protocol?: unknown;
}

export function effectivePresetBaseUrl(
  record: EffectivePresetRecordLike | null | undefined,
  preset: { baseUrl?: string; protocol?: unknown; protocolBaseUrls?: Partial<Record<string, string>> } | null | undefined
): string {
  const own = String(record?.baseUrl || "").trim();
  if (own) return own;
  const protocol = typeof record?.protocol === "string" && record.protocol ? record.protocol : (preset?.protocol ?? "openai");
  return presetBaseUrlForProtocol(preset, protocol);
}

export function normalizeAsrLanguage(value: unknown): "auto" | "zh" | "en" {
  const lang = String(value || "").trim().toLowerCase();
  return lang === "zh" || lang === "en" ? lang : "auto";
}

export function resolveAsrPresetModelAnnotation(
  preset: { modelAnnotations?: Readonly<Record<string, AsrPresetModelAnnotation>> } | null | undefined,
  modelId: unknown
): AsrPresetModelAnnotation | null {
  const annotations = preset?.modelAnnotations;
  if (!annotations) return null;
  const target = typeof modelId === "string" ? modelId.trim().toLowerCase() : "";
  if (!target) return null;
  for (const [key, meta] of Object.entries(annotations)) {
    if (key.toLowerCase() === target) {
      return meta;
    }
  }
  return null;
}
