import { AI_PRESET_API_KEY_URLS, ASR_PRESET_API_KEY_URLS } from "@biliscript/core/settings/preset-key-urls";
import {
  BAILIAN_ASR_PRESET_ID,
  GROQ_ASR_PRESET_ID,
  OPENROUTER_ASR_PRESET_ID,
  SILICONFLOW_ASR_PRESET_ID,
  TENCENT_ASR_PRESET_ID
} from "@biliscript/core/settings/presets";

export interface PresetCredentialMeta {
  href: string;
  label: string;
  placeholder: string;
  inputLabel?: string;
}

export const AI_PRESET_CREDENTIAL_META: Readonly<Record<string, PresetCredentialMeta>> = {
  deepseek: {
    href: AI_PRESET_API_KEY_URLS.deepseek,
    label: "获取 DeepSeek Key ↗",
    placeholder: "sk-..."
  },
  qwen: {
    href: AI_PRESET_API_KEY_URLS.qwen,
    label: "获取 Qwen Coding Plan Key ↗",
    placeholder: "sk-sp-..."
  },
  zhipu: {
    href: AI_PRESET_API_KEY_URLS.zhipu,
    label: "获取智谱 GLM Key ↗",
    placeholder: "填写智谱 API Key"
  },
  moonshot: {
    href: AI_PRESET_API_KEY_URLS.moonshot,
    label: "获取 Kimi Key ↗",
    placeholder: "sk-..."
  },
  minimax: {
    href: AI_PRESET_API_KEY_URLS.minimax,
    label: "获取 MiniMax Key ↗",
    placeholder: "填写 MiniMax API Key"
  },
  mimo: {
    href: AI_PRESET_API_KEY_URLS.mimo,
    label: "获取小米 MiMo Token Plan Key ↗",
    placeholder: "tp-..."
  },
  opencodego: {
    href: AI_PRESET_API_KEY_URLS.opencodego,
    label: "获取 Opencode Go Key ↗",
    placeholder: "填写 Opencode Go API Key"
  },
  openai: {
    href: AI_PRESET_API_KEY_URLS.openai,
    label: "获取 OpenAI Key ↗",
    placeholder: "sk-..."
  },
  openrouter: {
    href: AI_PRESET_API_KEY_URLS.openrouter,
    label: "获取 OpenRouter Key ↗",
    placeholder: "sk-or-..."
  },
  stepfun: {
    href: AI_PRESET_API_KEY_URLS.stepfun,
    label: "获取 Stepfun Key ↗",
    placeholder: "填写 Stepfun API Key"
  },
  modelscope: {
    href: AI_PRESET_API_KEY_URLS.modelscope,
    label: "获取 ModelScope Key ↗",
    placeholder: "ms-..."
  },
  amd: {
    href: AI_PRESET_API_KEY_URLS.amd,
    label: "获取 AMD Radeon Cloud Key ↗",
    placeholder: "rc-..."
  },
  sensenova: {
    href: AI_PRESET_API_KEY_URLS.sensenova,
    label: "获取 SenseNova Key ↗",
    placeholder: "填写 SenseNova API Key"
  },
  gemini: {
    href: AI_PRESET_API_KEY_URLS.gemini,
    label: "获取 Gemini Key ↗",
    placeholder: "AIza..."
  }
};

export const ASR_PRESET_CREDENTIAL_META: Readonly<Record<string, PresetCredentialMeta>> = {
  [SILICONFLOW_ASR_PRESET_ID]: {
    href: ASR_PRESET_API_KEY_URLS[SILICONFLOW_ASR_PRESET_ID],
    label: "获取硅基流动 Key ↗",
    placeholder: "sk-...",
    inputLabel: "硅基流动 API Key"
  },
  [BAILIAN_ASR_PRESET_ID]: {
    href: ASR_PRESET_API_KEY_URLS[BAILIAN_ASR_PRESET_ID],
    label: "获取阿里云百炼 Key（北京地域 · 建议开启用完即停）↗",
    placeholder: "sk-...（华北2北京地域通用 API Key）",
    inputLabel: "阿里云百炼 API Key"
  },
  [GROQ_ASR_PRESET_ID]: {
    href: ASR_PRESET_API_KEY_URLS[GROQ_ASR_PRESET_ID],
    label: "获取 Groq Key（需国外网络）↗",
    placeholder: "gsk_...（需国外网络环境）",
    inputLabel: "Groq API Key"
  },
  [TENCENT_ASR_PRESET_ID]: {
    href: ASR_PRESET_API_KEY_URLS[TENCENT_ASR_PRESET_ID],
    label: "获取腾讯云 API 密钥 ↗",
    placeholder: "填写腾讯云 SecretKey",
    inputLabel: "腾讯云 SecretKey"
  },
  [OPENROUTER_ASR_PRESET_ID]: {
    href: ASR_PRESET_API_KEY_URLS[OPENROUTER_ASR_PRESET_ID],
    label: "获取 OpenRouter Key ↗",
    placeholder: "sk-or-v1-...",
    inputLabel: "OpenRouter API Key"
  }
};

export function resolvePresetCredentialMeta(
  kind: "ai" | "asr",
  presetId: string | null | undefined
): PresetCredentialMeta | null {
  const id = typeof presetId === "string" ? presetId.trim() : "";
  if (!id) return null;
  const table = kind === "ai" ? AI_PRESET_CREDENTIAL_META : ASR_PRESET_CREDENTIAL_META;
  return table[id] ?? null;
}
