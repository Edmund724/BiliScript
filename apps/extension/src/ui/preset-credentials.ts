import {
  BAILIAN_API_KEY_URL,
  BAILIAN_ASR_PRESET_ID,
  DEEPSEEK_API_KEY_URL,
  GROQ_API_KEY_URL,
  GROQ_ASR_PRESET_ID,
  INTERN_API_KEY_URL,
  MODELSCOPE_API_KEY_URL,
  OPENROUTER_API_KEY_URL,
  OPENROUTER_ASR_PRESET_ID,
  SILICONFLOW_API_KEY_URL,
  SILICONFLOW_ASR_PRESET_ID,
  TENCENT_API_KEY_URL,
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
    href: DEEPSEEK_API_KEY_URL,
    label: "获取 DeepSeek Key ↗",
    placeholder: "sk-..."
  },
  qwen: {
    href: "https://bailian.console.aliyun.com/?apiKey=1#/api-key",
    label: "获取通义千问 Key ↗",
    placeholder: "sk-..."
  },
  zhipu: {
    href: "https://www.bigmodel.cn/usercenter/proj-mgmt/apikeys",
    label: "获取智谱 GLM Key ↗",
    placeholder: "填写智谱 API Key"
  },
  moonshot: {
    href: "https://www.kimi.com/code/console",
    label: "获取 Kimi Key ↗",
    placeholder: "sk-..."
  },
  minimax: {
    href: "https://platform.minimax.cn/console/keys",
    label: "获取 MiniMax Key ↗",
    placeholder: "填写 MiniMax API Key"
  },
  mimo: {
    href: "https://platform.xiaomimimo.com/#/console/api-keys",
    label: "获取小米 MiMo Key ↗",
    placeholder: "sk-..."
  },
  opencodego: {
    href: "https://opencode.ai/console",
    label: "获取 Opencode Go Key ↗",
    placeholder: "填写 Opencode Go API Key"
  },
  openrouter: {
    href: "https://openrouter.ai/keys",
    label: "获取 OpenRouter Key ↗",
    placeholder: "sk-or-..."
  },
  stepfun: {
    href: "https://platform.stepfun.com/interface-key",
    label: "获取 Stepfun Key ↗",
    placeholder: "填写 Stepfun API Key"
  },
  modelscope: {
    href: MODELSCOPE_API_KEY_URL,
    label: "获取 ModelScope Key ↗",
    placeholder: "ms-..."
  },
  amd: {
    href: "https://developer.amd.com.cn/radeon/tokenfactory",
    label: "获取 AMD Radeon Cloud Key ↗",
    placeholder: "rc-..."
  },
  sensenova: {
    href: "https://platform.sensenova.cn/console/keys",
    label: "获取 SenseNova Key ↗",
    placeholder: "填写 SenseNova API Key"
  },
  intern: {
    href: INTERN_API_KEY_URL,
    label: "获取书生·端砚 Key ↗",
    placeholder: "填写书生·端砚 API Key"
  },
  gemini: {
    href: "https://aistudio.google.com/apikey",
    label: "获取 Gemini Key ↗",
    placeholder: "AIza..."
  }
};

export const ASR_PRESET_CREDENTIAL_META: Readonly<Record<string, PresetCredentialMeta>> = {
  [SILICONFLOW_ASR_PRESET_ID]: {
    href: SILICONFLOW_API_KEY_URL,
    label: "获取硅基流动 Key ↗",
    placeholder: "sk-...",
    inputLabel: "硅基流动 API Key"
  },
  [BAILIAN_ASR_PRESET_ID]: {
    href: BAILIAN_API_KEY_URL,
    label: "获取阿里云百炼 Key（北京地域 · 建议开启用完即停）↗",
    placeholder: "sk-...（华北2北京地域通用 API Key）",
    inputLabel: "阿里云百炼 API Key"
  },
  [GROQ_ASR_PRESET_ID]: {
    href: GROQ_API_KEY_URL,
    label: "获取 Groq Key（需国外网络）↗",
    placeholder: "gsk_...（需国外网络环境）",
    inputLabel: "Groq API Key"
  },
  [TENCENT_ASR_PRESET_ID]: {
    href: TENCENT_API_KEY_URL,
    label: "获取腾讯云 API 密钥 ↗",
    placeholder: "填写腾讯云 SecretKey",
    inputLabel: "腾讯云 SecretKey"
  },
  [OPENROUTER_ASR_PRESET_ID]: {
    href: OPENROUTER_API_KEY_URL,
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
