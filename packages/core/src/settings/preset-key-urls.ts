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
} from "./presets.js";

export const AI_PRESET_API_KEY_URLS = {
  deepseek: DEEPSEEK_API_KEY_URL,
  qwen: "https://bailian.console.aliyun.com/?apiKey=1#/api-key",
  zhipu: "https://www.bigmodel.cn/usercenter/proj-mgmt/apikeys",
  moonshot: "https://www.kimi.com/code/console",
  minimax: "https://platform.minimax.cn/console/keys",
  mimo: "https://platform.xiaomimimo.com/#/console/api-keys",
  opencodego: "https://opencode.ai/console",
  openrouter: OPENROUTER_API_KEY_URL,
  stepfun: "https://platform.stepfun.com/interface-key",
  modelscope: MODELSCOPE_API_KEY_URL,
  amd: "https://developer.amd.com.cn/radeon/tokenfactory",
  sensenova: "https://platform.sensenova.cn/console/keys",
  intern: INTERN_API_KEY_URL,
  gemini: "https://aistudio.google.com/apikey"
} as const;

export const ASR_PRESET_API_KEY_URLS = {
  [SILICONFLOW_ASR_PRESET_ID]: SILICONFLOW_API_KEY_URL,
  [BAILIAN_ASR_PRESET_ID]: BAILIAN_API_KEY_URL,
  [GROQ_ASR_PRESET_ID]: GROQ_API_KEY_URL,
  [TENCENT_ASR_PRESET_ID]: TENCENT_API_KEY_URL,
  [OPENROUTER_ASR_PRESET_ID]: OPENROUTER_API_KEY_URL
} as const;
