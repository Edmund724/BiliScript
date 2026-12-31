// packages/core/src/ai/catalog/models-dev-thinking.generated.ts — 生成产物，勿手改。
//
// 来源：https://models.dev/api.json（构建期抓取；上游无版本号，溯源靠 source + contentHash）
// 生成：pnpm catalog:sync:thinking（scripts/sync-models-dev-thinking.mjs）
// 口径：14 个上游 provider 的 reasoning 模型 → 归一值集常量表 VALUESETS + 指派表
//       ASSIGNMENTS。值集按结构去重；指派只回答「属于哪个值集」，线格式（怎么落请求体）
//       是 adapter 与 ai/thinking-wire-map.ts 的职责。501 个模型直接有
//       reasoning_options（取值序 19 号票：值集覆盖表 > canonical_model_id（13 号票 canonical
//       优先：direct 非空时也先借 canonical_model_id 的词表，悬空才回落 direct）> direct；
//       canonical 重定向表见 --report 的 canonical 优先节，值集覆盖表见 --report 的值集覆盖节；
//       能力补声明（本仓给一行补 off 写点，先增强上游事实再走同一取值序）见 --report 的本仓补声明节）；
//       51 个缺口里 8 个按 canonical_model_id /
//       别名表借到原生词表，其余 43 个标「未知词表」（不进表，查表返回 null =
//       请求侧不发参）。逐条借词来源与缺口清单在 --report / --matrix 工件。
//
// 值集 id 文法：<part>("+"<part>)*，part = "toggle" | effort 档位按上游顺序用 "-" 连接
// （如 low-medium-high）| "b" 或 "b:<min>-<max>"（缺省一边留空，如 b:-81920）。label 沿用
// ai/thinking-profiles.ts 的 CLASSES 命名（hybrid/always/switch/effort/budget/none）；
// 值集 id 才是键。刻意不带：reasoning_options 原文、线格式、offUnavailable / offFallback /
// streamOnly / probe 等产品语义（04/05/08 号票）。
//
// 叶子纪律：零 import（静态/动态都没有），只导出纯数据与纯查表函数；上游数据只在构建期
// 被读，请求路径（core/provider-http.ts → ai/completion.ts → ai/adapters/*）绝不引用本模块
// （scripts/build.js 的 assertBackgroundStaticGraphSlim 把本文件列为 SW 静态图禁区）。
// 同一份上游数据重跑幂等（git diff 为空）：没有生成/抓取时间戳，抓取时间只在 --report 里。

export interface ThinkingBudgetRange {
  readonly min?: number;
  readonly max?: number;
}

// 值集表存的结构（键 = 值集 id，见文件头 id 文法）。省缺 = toggle false / effort 无 /
// budget 无：表里只写真值（少一半 null/false，更好读），查表结果一律补全。
// off 是 (toggle, effort) 的纯函数，不重复存进表 —— 查表结果里按 offChannelOf 派生。
export interface ThinkingValueset {
  readonly label: string;
  readonly toggle?: boolean;
  readonly effort?: readonly string[];
  readonly budget?: ThinkingBudgetRange;
}

// 别名表条目：本仓/历史口径的 localId → 上游 id（upstream）+ 它对应的值集；reason 逐条
// 写清理由（可审），生成期保证 upstream 在快照里有词表。
export interface ThinkingModelAlias {
  readonly provider: string;
  readonly localId: string;
  readonly upstream: string;
  readonly valuesetId: string;
  readonly reason: string;
}

// 查表结果：归一后的档位空间 + 派生 off + deprecated（「表里有但废弃」≠「表里没有」）。
export interface ThinkingModelFact {
  readonly valuesetId: string;
  readonly label: string;
  readonly toggle: boolean;
  readonly effort: readonly string[] | null;
  readonly budget: ThinkingBudgetRange | null;
  readonly off: "toggle" | "effort-none" | null;
  readonly deprecated: boolean;
}

// 数据版本（UI 的 title 展示与漂移判定用）：contentHash = 值集 + 指派 + deprecated +
// 别名指向的 sha256（别名 reason 是文档，不进 hash）。同一份上游数据两次生成必然同值。
export const UPSTREAM_THINKING_SOURCE = {
  source: "https://models.dev/api.json",
  contentHash: "sha256:0e89d44947b5e6ebabb07fcd03d488ec5368b2f7be7971acd275dbc595d4c7f3",
  counts: {
    models: 674,
    reasoning: 552,
    withOptions: 501,
    gaps: 51,
    borrowed: 8,
    unknown: 43,
    effortSets: 32,
    valuesets: 46,
    deprecated: 60,
    aliases: 4
  }
} as const;

export const VALUESETS: Readonly<Record<string, ThinkingValueset>> = {
  "b:128-32768": { label: "always-budget", budget: { min: 128, max: 32768 } },
  "high-xhigh": { label: "always-effort", effort: ["high", "xhigh"] },
  "high-xhigh-max": { label: "always-effort", effort: ["high", "xhigh", "max"] },
  "low-high": { label: "always-effort", effort: ["low", "high"] },
  "low-high-max": { label: "always-effort", effort: ["low", "high", "max"] },
  "low-medium": { label: "always-effort", effort: ["low", "medium"] },
  "low-medium-high": { label: "always-effort", effort: ["low", "medium", "high"] },
  "low-medium-high-xhigh": { label: "always-effort", effort: ["low", "medium", "high", "xhigh"] },
  "low-medium-high-xhigh-max": { label: "always-effort", effort: ["low", "medium", "high", "xhigh", "max"] },
  "low-medium-xhigh": { label: "always-effort", effort: ["low", "medium", "xhigh"] },
  "medium-high-xhigh": { label: "always-effort", effort: ["medium", "high", "xhigh"] },
  "minimal-high": { label: "always-effort", effort: ["minimal", "high"] },
  "minimal-low-medium-high": { label: "always-effort", effort: ["minimal", "low", "medium", "high"] },
  "minimal-low-medium-high-max": { label: "always-effort", effort: ["minimal", "low", "medium", "high", "max"] },
  "minimal-low-medium-high-xhigh": { label: "always-effort", effort: ["minimal", "low", "medium", "high", "xhigh"] },
  "minimal-low-medium-high-xhigh-max": { label: "always-effort", effort: ["minimal", "low", "medium", "high", "xhigh", "max"] },
  "none-high": { label: "hybrid-effort-none", effort: ["none", "high"] },
  "none-low-high": { label: "hybrid-effort-none", effort: ["none", "low", "high"] },
  "none-low-high-max": { label: "hybrid-effort-none", effort: ["none", "low", "high", "max"] },
  "none-low-high-xhigh+b:1-262144": { label: "hybrid-effort-budget-none", effort: ["none", "low", "high", "xhigh"], budget: { min: 1, max: 262144 } },
  "none-low-medium+b": { label: "hybrid-effort-budget-none", effort: ["none", "low", "medium"], budget: {} },
  "none-low-medium-high": { label: "hybrid-effort-none", effort: ["none", "low", "medium", "high"] },
  "none-low-medium-high-xhigh": { label: "hybrid-effort-none", effort: ["none", "low", "medium", "high", "xhigh"] },
  "none-low-medium-high-xhigh-max": { label: "hybrid-effort-none", effort: ["none", "low", "medium", "high", "xhigh", "max"] },
  "none-low-medium-xhigh": { label: "hybrid-effort-none", effort: ["none", "low", "medium", "xhigh"] },
  "none-medium-high+b": { label: "hybrid-effort-budget-none", effort: ["none", "medium", "high"], budget: {} },
  "none-medium-xhigh": { label: "hybrid-effort-none", effort: ["none", "medium", "xhigh"] },
  "none-minimal-high": { label: "hybrid-effort-none", effort: ["none", "minimal", "high"] },
  "none-minimal-low-medium-high": { label: "hybrid-effort-none", effort: ["none", "minimal", "low", "medium", "high"] },
  "none-minimal-low-medium-high-max": { label: "hybrid-effort-none", effort: ["none", "minimal", "low", "medium", "high", "max"] },
  "none-minimal-low-medium-high-xhigh-max": { label: "hybrid-effort-none", effort: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] },
  "toggle": { label: "hybrid-switch", toggle: true },
  "toggle+b": { label: "hybrid-switch-budget", toggle: true, budget: {} },
  "toggle+b:-262144": { label: "hybrid-switch-budget", toggle: true, budget: { max: 262144 } },
  "toggle+b:-81920": { label: "hybrid-switch-budget", toggle: true, budget: { max: 81920 } },
  "toggle+b:0-24576": { label: "hybrid-switch-budget", toggle: true, budget: { min: 0, max: 24576 } },
  "toggle+b:1-": { label: "hybrid-switch-budget", toggle: true, budget: { min: 1 } },
  "toggle+b:1024-": { label: "hybrid-switch-budget", toggle: true, budget: { min: 1024 } },
  "toggle+b:512-24576": { label: "hybrid-switch-budget", toggle: true, budget: { min: 512, max: 24576 } },
  "toggle+high-max": { label: "hybrid-switch-effort", toggle: true, effort: ["high", "max"] },
  "toggle+low-high-max": { label: "hybrid-switch-effort", toggle: true, effort: ["low", "high", "max"] },
  "toggle+low-medium-high+b:1024-": { label: "hybrid-switch-effort-budget", toggle: true, effort: ["low", "medium", "high"], budget: { min: 1024 } },
  "toggle+low-medium-high-max+b:1024-": { label: "hybrid-switch-effort-budget", toggle: true, effort: ["low", "medium", "high", "max"], budget: { min: 1024 } },
  "toggle+low-medium-high-xhigh-max": { label: "hybrid-switch-effort", toggle: true, effort: ["low", "medium", "high", "xhigh", "max"] },
  "toggle+low-medium-xhigh+b:-262144": { label: "hybrid-switch-effort-budget", toggle: true, effort: ["low", "medium", "xhigh"], budget: { max: 262144 } },
  "toggle+low-medium-xhigh+b:0-262144": { label: "hybrid-switch-effort-budget", toggle: true, effort: ["low", "medium", "xhigh"], budget: { min: 0, max: 262144 } },
};

// 值集序号从 1 开始，负号表示上游已将该模型标为 deprecated。
function expandAssignments(providers: Record<string, Record<string, number>>): {
  ASSIGNMENTS: Readonly<Record<string, Readonly<Record<string, string>>>>;
  DEPRECATED_MODELS: readonly string[];
} {
  const ids = Object.keys(VALUESETS);
  const assignments: Record<string, Record<string, string>> = {};
  const deprecated: string[] = [];
  for (const [provider, rows] of Object.entries(providers)) {
    const table: Record<string, string> = {};
    for (const [id, index] of Object.entries(rows)) {
      table[id] = ids[Math.abs(index) - 1]!;
      if (index < 0) deprecated.push(provider + "/" + id);
    }
    assignments[provider] = table;
  }
  return { ASSIGNMENTS: assignments, DEPRECATED_MODELS: deprecated };
}

export const { ASSIGNMENTS, DEPRECATED_MODELS } = expandAssignments(
  {
    "deepseek": {
      "deepseek-v4-flash-vision-exp": -41,
      "deepseek-v4-flash": -41,
      "deepseek-flash": 41,
      "deepseek-v4-pro": 41
    },
    "alibaba-cn": {
      "kimi-k3.1-pro-prime": 5,
      "glm-5.2": 40,
      "qwen3.7-plus": 33,
      "glm-5.2-fast-preview": 40,
      "kimi-k2.6": 32,
      "qwen3.6-flash": 33,
      "qwen3.5-flash": -35,
      "deepseek-v4-flash-0731": 41,
      "qwen3.6-35b-a3b": 33,
      "kimi-k3": 5,
      "qwen3.5-397b-a17b": -33,
      "glm-5": -32,
      "qwen4-35b-a3b": 20,
      "qwen3.5-35b-a3b": -33,
      "qwen3.8-flash": 45,
      "qwen3.6-27b": 33,
      "glm-5.1": 32,
      "qwen3.8-omni-flash": 25,
      "qwen-plus": -33,
      "qwen3-omni-flash": -32,
      "qwen3.7-max": 33,
      "kimi-k2.5": -35,
      "deepseek-v4.1-flash-1214": 41,
      "qwen3-vl-plus": -33,
      "kimi-k3.1-pro": 5,
      "qwen3.5-plus": -33,
      "qwen3.8-max": 46,
      "qwen3.6-plus": 33,
      "deepseek-v4.1-flash": 41,
      "qwen3.5-27b": -33,
      "qwen-flash": -33,
      "glm-5.3": 5,
      "deepseek-v4-pro": 41,
      "qwen3.7-flash": 34,
      "qwen4-max": 20,
      "glm-5.3-prime": 5,
      "qwen3.5-122b-a10b": -33,
      "glm-5.4": 5,
      "kimi/kimi-k3": 5,
      "kimi/kimi-k3.1-pro-highspeed": 5,
      "kimi/kimi-k3.1-pro": 5,
      "vanchin/deepseek-v4.1-flash-1214": 41,
      "vanchin/deepseek-v4.1-flash": 41,
      "vanchin/deepseek-v4-pro-0813": 41,
      "vanchin/deepseek-v4-pro": 41,
      "antdigital/Ling-3.1-flash": 32,
      "antdigital/ling-3.2-air": 32,
      "xiaomi/mimo-v2.6-pro-ultraspeed": 32,
      "MiniMax/MiniMax-M3.1-Flash": 9,
      "MiniMax/MiniMax-M4": 9,
      "MiniMax/MiniMax-M3": 32,
      "ZHIPU/GLM-5.3": 5,
      "ZHIPU/GLM-5.3-Flash": 5,
      "ZHIPU/GLM-5.3-FlashX": 5,
      "ZHIPU/GLM-5.4": 5,
      "siliconflow/deepseek-v3.2": 32,
      "siliconflow/deepseek-v3.1-terminus": 32,
      "stepfun/step-5": 9,
      "stepfun/step-3.7-flash": 7
    },
    "zhipuai": {
      "glm-5.2": 40,
      "glm-5v-turbo": 32,
      "glm-4.6v-flash": 32,
      "glm-4.7": 32,
      "glm-5": 32,
      "glm-4.6v": 32,
      "glm-4.5-air": 32,
      "glm-5.3-flash": 5,
      "glm-5.3-flashx-legal": 5,
      "glm-5.1": 32,
      "glm-4.6": 32,
      "glm-4.5-flash": -32,
      "glm-4.7-flashx": 32,
      "glm-5.3-flashx": 5,
      "glm-5.3": 5,
      "glm-4.7-flash": 32,
      "glm-4.5v": 32,
      "glm-5.4": 5,
      "glm-4.5": -32
    },
    "kimi-code-plan-cn": {
      "k3.2-flash": 5,
      "kimi-for-coding": 19,
      "k3-256k": -5,
      "k3": -5,
      "k3.1-pro": 5,
      "k3.1-pro-highspeed": 5
    },
    "xiaomi": {
      "mimo-v2.6-flash": 32,
      "mimo-v2.6-pro-ultraspeed": 32,
      "mimo-v2.6-pro": 32
    },
    "opencode-go": {
      "longcat-2.5": 32,
      "glm-5.2": -40,
      "qwen3.7-plus": 33,
      "cat-jam-free": -9,
      "deepseek-v4.1-flash-fast": 41,
      "subq-savant-1.5": 5,
      "claude-haiku-5-5": 44,
      "step-5-preview-free": -7,
      "gpt-5.6-luna": 24,
      "step-5-preview": -7,
      "kimi-k3": 5,
      "kimi-k3.1-pro-fast": 5,
      "gemini-4-argon": 7,
      "beam-free": -9,
      "qwen3.8-flash": 45,
      "glm-5.3-flash": 5,
      "minimax-m3.1-flash-free": -9,
      "gpt-6-luna": 24,
      "beam-contributor": 9,
      "muse-spark-1.2-contributor": -15,
      "minimax-m3.1-flash": 9,
      "hy4": 17,
      "crouton-alpha-free": -16,
      "subq-savant-1.4": 5,
      "grok-4.7": 8,
      "minimax-m3": 32,
      "gemini-4-argon-contributor": -7,
      "kimi-k3.1-pro": 5,
      "longcat-2.0": -32,
      "qwen3.8-max": 46,
      "muse-spark-1.3-contributor": -16,
      "hy4-flash": 17,
      "longcat-2.5-free": -32,
      "deepseek-v4.1-flash": 5,
      "longcat-2.5-preview-free": -32,
      "mimo-v2.6-flash": 32,
      "subq-savant-1.4-free": -5,
      "glm-5.3": 5,
      "muse-ember-1.1": 16,
      "hy3": -18,
      "glm-5.3-fast": 5,
      "hy4-preview": -17,
      "step-5": 9,
      "deepseek-v4-pro": 41,
      "muse-ember-1.1-free": -16,
      "qwen4-max": 20,
      "space-bunny": -9,
      "kimi-k3.2-flash": 5,
      "minimax-m4": 9,
      "glm-5.4": 5,
      "mimo-v2.6-pro": 32
    },
    "openrouter": {
      "fireworks/ember-1": -19,
      "~anthropic/claude-sonnet-latest": 9,
      "~anthropic/claude-opus-latest": 9,
      "~anthropic/claude-haiku-latest": 24,
      "~anthropic/claude-fable-latest": 9,
      "z-ai/glm-5.2": 40,
      "z-ai/glm-5v-turbo": 32,
      "z-ai/glm-4.7": 32,
      "z-ai/glm-5": 32,
      "z-ai/glm-4.6v": 32,
      "z-ai/glm-5.3-flash:tee": 5,
      "z-ai/glm-4.5-air": 32,
      "z-ai/glm-5.3-flash": 5,
      "z-ai/glm-5.3-flashx-legal": 5,
      "z-ai/glm-5.3:tee": 5,
      "z-ai/glm-5.1": 32,
      "z-ai/glm-4.6": 32,
      "z-ai/glm-5.3:free": 5,
      "z-ai/glm-5.3-flashx": 5,
      "z-ai/glm-5.3": 5,
      "z-ai/glm-4.7-flash": 32,
      "z-ai/glm-5.1:tee": 32,
      "z-ai/glm-5.3-prime": 5,
      "z-ai/glm-5.4": 5,
      "qwen/qwen3.7-plus": 33,
      "qwen/qwen3.5-flash-02-23": 32,
      "qwen/qwen3.6-flash": 33,
      "qwen/qwen3.6-35b-a3b": 33,
      "qwen/qwen3.5-397b-a17b": 33,
      "qwen/qwen4-35b-a3b": 20,
      "qwen/qwen3.5-35b-a3b": 33,
      "qwen/qwen3.8-flash": 45,
      "qwen/qwen3.8-max-0902": 15,
      "qwen/qwen3.8-2.4t-a95b": -10,
      "qwen/qwen3.5-plus-20260420": 32,
      "qwen/qwen3.6-27b": 33,
      "qwen/qwen3.8-omni-flash": 25,
      "qwen/qwen3.5-9b": 32,
      "qwen/qwen3-30b-a3b": 32,
      "qwen/qwen3-32b": 32,
      "qwen/qwen3.7-max": 33,
      "qwen/qwen3.8-27b:tee": 25,
      "qwen/qwen3.8-max-prime": 15,
      "qwen/qwen3.5-27b:tee": 33,
      "qwen/qwen3.8-27b": 25,
      "qwen/qwen3.6-27b:tee": 33,
      "qwen/qwen4-35b-a3b:tee": 20,
      "qwen/qwen3.6-plus": 33,
      "qwen/qwen3.5-plus-02-15": 32,
      "qwen/qwen3.5-27b": 33,
      "qwen/qwen3-14b": 32,
      "qwen/qwen3.7-flash": 34,
      "qwen/qwen4-max": 20,
      "qwen/qwen3.5-122b-a10b": 33,
      "baidu/ernie-5.5-flash-preview": 22,
      "baidu/ernie-light-dt-1.0-intl": 19,
      "motif-technologies/motif-3": 32,
      "~deepseek/deepseek-flash-latest": 19,
      "~deepseek/deepseek-flash-latest:tee": 19,
      "~deepseek/deepseek-v4-flash-latest": 19,
      "~deepseek/deepseek-pro-latest": 19,
      "sakana/fugu-ultra-v2": 3,
      "sakana/fugu-ultra": 2,
      "sakana/fugu-max": 2,
      "sakana/sakana-namazu": 32,
      "moonshotai/kimi-k2.6": 32,
      "moonshotai/kimi-k3.1-pro:tee": 5,
      "moonshotai/kimi-k3": 5,
      "moonshotai/kimi-k2.5": -32,
      "moonshotai/kimi-k3.1-pro": 5,
      "moonshotai/kimi-k3:tee": 5,
      "moonshotai/kimi-k3.2-flash": 9,
      "particle-ai/particle-1:free": 31,
      "particle-ai/particle-1": 31,
      "google/gemini-4-hydrogen": 8,
      "google/gemini-omni-1.2-flash": 4,
      "google/gemma-4-31b-it:free": 32,
      "google/gemini-3-pro-image": 4,
      "google/gemini-3.1-flash-lite": 13,
      "google/gemma-4-31b-it:tee": 32,
      "google/gemini-4-carbon": 7,
      "google/gemini-3.1-pro-preview": 7,
      "google/gemini-omni-1.1-flash": 4,
      "google/gemini-2.5-flash-lite": 39,
      "google/gemini-3.1-flash-image": 12,
      "google/gemma-4-31b-it": 32,
      "google/gemini-4-argon": 7,
      "google/gemini-3.1-flash-lite-preview": -29,
      "google/gemini-3.8-flash": 7,
      "google/gemini-3.5-flash-lite": 13,
      "google/gemini-nano-banana-2.1": 28,
      "google/gemini-3.7-flash": -7,
      "google/gemini-nano-banana-3": 28,
      "google/gemini-helium": 15,
      "google/gemini-3-flash-preview": 13,
      "google/gemma-4-26b-a4b-it:free": 32,
      "google/gemini-3.6-flash": -13,
      "google/gemini-3.1-pro-preview-customtools": 7,
      "google/gemma-4-26b-a4b-it": 32,
      "google/gemini-3.5-flash": 13,
      "google/gemma-4-26b-a4b-it:tee": 32,
      "google/gemini-4-neon": 8,
      "google/gemini-2.5-pro-preview": -1,
      "google/gemini-3.1-flash-image-preview": -28,
      "google/gemini-3.1-flash-lite-image": 12,
      "anthropic/claude-fable-5.2": 9,
      "anthropic/claude-sonnet-5": 44,
      "anthropic/claude-sonnet-4.5": 32,
      "anthropic/claude-opus-4.8": 44,
      "anthropic/claude-opus-4.6": 43,
      "anthropic/claude-haiku-5.5": 44,
      "anthropic/claude-sonnet-5.6": 9,
      "anthropic/claude-fable-5": 9,
      "anthropic/claude-opus-5.6": 9,
      "anthropic/claude-opus-5": 44,
      "anthropic/claude-haiku-4.5": 38,
      "anthropic/claude-opus-4.1": -32,
      "anthropic/claude-sonnet-4.6": 43,
      "anthropic/claude-opus-4.7": 44,
      "anthropic/claude-fable-5.1": 9,
      "anthropic/claude-sonnet-5.5": 9,
      "anthropic/claude-opus-4.5": 42,
      "anthropic/claude-opus-5.5": 9,
      "ibm-granite/granite-4.2-8b": 18,
      "~z-ai/glm-flash-latest": 5,
      "~z-ai/glm-flash-latest:tee": 5,
      "~z-ai/glm-latest:tee": 5,
      "~z-ai/glm-latest": 5,
      "subquadratic/subq-savant-1.5": 16,
      "~openai/gpt-astra-latest": 9,
      "~openai/gpt-luna-latest": 24,
      "~openai/gpt-sol-latest": 9,
      "~openai/gpt-terra-latest": 24,
      "~openai/gpt-mini-latest": 23,
      "reflection/beam-1.0-501b-a23b": 9,
      "prime-intellect/intellect-4": 5,
      "prime-intellect/intellect-4:free": 5,
      "xiaomi/mimo-v2.6-flash-mopd": 32,
      "xiaomi/mimo-v2.6-flash": 32,
      "xiaomi/mimo-v2.6-pro-ultraspeed": 32,
      "xiaomi/mimo-v2.6-pro": 32,
      "meta/muse-ember": 16,
      "meta/muse-glimmer-30b": 8,
      "meta/muse-spark-open": 8,
      "meta/muse-spark-1.3": 16,
      "meta/muse-wonder": 16,
      "meta/muse-spark-1.1": 15,
      "meta/muse-glimmer-1.5": 8,
      "meta/muse-ember-1.1": 16,
      "meta/muse-spark-1.2": 15,
      "aion-labs/aion-3.5": 5,
      "aion-labs/aion-3.5-mini": 5,
      "bytedance-seed/seed-2.0-mini": 29,
      "bytedance-seed/seed-2-1-turbo": 32,
      "bytedance-seed/seed-2.0-lite": 29,
      "deepseek/deepseek-v4.1-flash-1017": 41,
      "deepseek/deepseek-chat-v3.1": 32,
      "deepseek/deepseek-v4-flash-vision-exp": 41,
      "deepseek/deepseek-v4-flash": 41,
      "deepseek/deepseek-v4-flash-0731": 41,
      "deepseek/deepseek-v3.2": 32,
      "deepseek/deepseek-v3.2-exp": 32,
      "deepseek/deepseek-v3.1-terminus": 32,
      "deepseek/deepseek-v4.1-flash-1214": 19,
      "deepseek/deepseek-v4.1-flash": 41,
      "deepseek/deepseek-v4.1-flash-1214:tee": 19,
      "deepseek/deepseek-v4-pro-0813": 41,
      "deepseek/deepseek-v4.1-flash-1017:tee": 41,
      "deepseek/deepseek-v4-pro": 41,
      "minimax/minimax-m3.1-flash": 9,
      "minimax/minimax-m3": 32,
      "minimax/minimax-m4": 9,
      "perceptron/perceptron-mk1.5": 29,
      "perceptron/perceptron-mk1": 32,
      "thinkingmachines/inkling": 30,
      "thinkingmachines/inkling-2-small:tee": 14,
      "thinkingmachines/inkling-2-small": 14,
      "thinkingmachines/inkling-2-mini": 30,
      "thinkingmachines/inkling-2-mini:tee": 30,
      "mistralai/mistral-small-2603": 17,
      "mistralai/mistral-5-flash": 5,
      "mistralai/mistral-large-4-0": 7,
      "mistralai/mistral-medium-3-5": 17,
      "mistralai/mistral-5-nano": 5,
      "elorian/glimpse": 32,
      "~google/gemini-carbon-latest": 7,
      "~google/gemini-flash-latest": 15,
      "~google/gemini-pro-latest": 7,
      "~google/gemini-neon-latest": 8,
      "~google/gemini-helium-latest": 15,
      "~x-ai/grok-latest": 8,
      "cohere/command-a-plus": 37,
      "inclusionai/ling-3.1-flash": 32,
      "inclusionai/lingsante-3.1-air-vl": -32,
      "inclusionai/ling-3.2-air": 32,
      "inclusionai/ling-3.2-flash": 32,
      "amazon/nova-2-lite-v1": 32,
      "tencent/hy4.1-flash": 17,
      "tencent/hy4": 18,
      "tencent/hy4-flash": 32,
      "tencent/hy4.1-flash:tee": 17,
      "upstage/solar-pro4": 31,
      "upstage/solar-mini-4-5": 31,
      "upstage/solar-pro-4-contributor": 31,
      "radixark/daisyrose-27b": 25,
      "nex-agi/nex-ic": 32,
      "~moonshotai/kimi-pro-latest": 19,
      "~moonshotai/kimi-pro-latest:tee": 19,
      "~moonshotai/kimi-latest": 19,
      "~moonshotai/kimi-latest:tee": 19,
      "openai/gpt-6-sol-pro": 24,
      "openai/gpt-5.1-codex": 7,
      "openai/gpt-5": -13,
      "openai/gpt-6.2-sol-pro": 9,
      "openai/gpt-5-nano": -13,
      "openai/gpt-5.1-codex-mini": 7,
      "openai/gpt-5.6-sol-pro": 24,
      "openai/gpt-5.4-pro": 11,
      "openai/gpt-6-sol": 24,
      "openai/gpt-5.6-luna": 24,
      "openai/gpt-5.6-terra-pro": 24,
      "openai/gpt-5.5": 23,
      "openai/gpt-5.2-codex": 8,
      "openai/gpt-5.2": 23,
      "openai/gpt-5.6-sol": 24,
      "openai/gpt-5.6-terra": 24,
      "openai/gpt-6-luna": 24,
      "openai/gpt-5.4-mini": 23,
      "openai/gpt-6-astra": 9,
      "openai/gpt-5.3-codex": 23,
      "openai/gpt-6.2-sol": 9,
      "openai/gpt-6.2-astra": 9,
      "openai/gpt-5.4-nano": 23,
      "openai/gpt-oss-120b": 7,
      "openai/gpt-5.5-pro": 11,
      "openai/gpt-6.2-astra-pro": 9,
      "openai/gpt-6.3-astra": 9,
      "openai/gpt-6.1-sol": 9,
      "openai/gpt-oss-safeguard-20b": 7,
      "openai/gpt-5.1-codex-max": 8,
      "openai/gpt-6-astra-pro": 9,
      "openai/gpt-5.4": 23,
      "openai/gpt-6.1-terra": 24,
      "openai/gpt-5.6-luna-pro": 24,
      "openai/gpt-5.2-pro": 11,
      "openai/gpt-6-luna-pro": 24,
      "openai/gpt-oss-20b": 7,
      "openai/gpt-5-mini": 13,
      "openai/gpt-5.4-image-2": 23,
      "openai/gpt-6.1-terra-pro": 24,
      "openai/gpt-5.1": 22,
      "openai/gpt-6.1-sol-pro": 9,
      "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free": 33,
      "nvidia/nemotron-3.5-super-vl": 32,
      "nvidia/nemotron-3-ultra-550b-a55b": 26,
      "nvidia/nemotron-3.5-lightning": 32,
      "nvidia/nemotron-3-super-120b-a12b": 21,
      "nvidia/nemotron-3-ultra-550b-a55b:free": 26,
      "nvidia/nemotron-3.5-super-vl:free": 32,
      "nvidia/nemotron-3.5-lightning:free": 32,
      "ricursiveai/ripple-65b-preview": 32,
      "prism-ml/ternary-bonsai-2-9b": 32,
      "prism-ml/ternary-bonsai-2-27b": 27,
      "x-ai/grok-4.20": 32,
      "x-ai/grok-4.3": 23,
      "x-ai/grok-4.6": 8,
      "x-ai/grok-4.5": 8,
      "x-ai/grok-4.7": 8,
      "x-ai/grok-4.20-multi-agent": 8,
      "stepfun/step-5": 9,
      "stepfun/step-3.7-flash": 7,
      "kt/midm-k-3.0-pro": 32
    },
    "stepfun-step-plan": {
      "step-3.5-flash": 4,
      "step-3.5-flash-2603": 4,
      "deepseek-v4.1-flash": 41,
      "step-5": 9,
      "step-3.7-flash": 7
    },
    "modelscope": {
      "Qwen/Qwen3.8-Flash-Next": 45,
      "Qwen/Qwen3.5-122B-A10B": 33,
      "Qwen/Qwen3.5-35B-A3B": 33,
      "Qwen/Qwen4-35B-A3B": 20,
      "Qwen/Qwen3.5-27B": 33,
      "Qwen/Qwen3.5-397B-A17B": 33,
      "Qwen/Qwen3.8-27B": 45,
      "ZhipuAI/GLM-5.2": 40,
      "deepseek-ai/DeepSeek-V4.1-Flash-1214": 41,
      "deepseek-ai/DeepSeek-V4.1-Flash-1017": 41,
      "deepseek-ai/DeepSeek-V4-Pro-0813": 41
    },
    "amd": {
      "DeepSeek-V4-Flash": 41,
      "MiMo-V2.6-Flash": 32,
      "DeepSeek-V4-Flash-Vision-Exp": -41,
      "Qwen3.8-Flash-Next": 10,
      "GLM-5.3-Flash": 5,
      "Gemma-4-31B-IT": 32,
      "Hy4-flash": 17,
      "Qwen4-35B-A3B": 20,
      "DeepSeek-V4.1-Flash": 41,
      "Qwen3.8-27B": 6
    },
    "sensenova": {
      "glm-5.2": 40,
      "deepseek-v4-flash": 41,
      "sensenova-6.8-flash-lite": 22,
      "kimi-k3": 5,
      "sensenova-6.9-flash": 41,
      "deepseek-flash": 41,
      "deepseek-v4-pro": 41
    },
    "minimax-cn": {
      "DeepSeek-Flash": 41,
      "MiniMax-M4-Highspeed": 9,
      "MiniMax-M3.1-Flash": 9,
      "MiniMax-M4": 9,
      "MiniMax-M3": 32
    },
    "google": {
      "gemini-4-hydrogen": 8,
      "gemini-flash-latest": 7,
      "gemini-3-pro-image": 4,
      "gemini-3.1-flash-lite": 13,
      "gemini-flash-lite-latest": 13,
      "gemini-4-carbon": 7,
      "gemini-3.1-pro-preview": 7,
      "gemini-pro-latest": 7,
      "gemini-3.1-flash-live-preview": 13,
      "gemini-2.5-flash-lite": 39,
      "gemini-3.1-flash-image": -12,
      "gemma-4-31b-it": 32,
      "gemini-4-argon": -7,
      "gemini-3.8-flash": 7,
      "gemini-3.5-flash-lite": 13,
      "gemini-3.7-flash": -7,
      "gemini-helium": 15,
      "gemini-3-flash-preview": 13,
      "gemini-3.6-flash": 13,
      "gemini-3.1-pro-preview-customtools": 7,
      "gemma-4-26b-a4b-it": 32,
      "gemini-2.5-pro": -1,
      "gemini-3.5-flash": -13,
      "gemini-4-neon": 8,
      "gemini-3.1-flash-lite-image": 12,
      "gemini-2.5-flash": -36
    },
    "openai": {
      "gpt-5.4-pro": 11,
      "gpt-daybreak-red-latest": -24,
      "gpt-6-sol": 24,
      "gpt-5.6-luna": 24,
      "gpt-6-luna-healthcare": 24,
      "gpt-5.5": 23,
      "gpt-5.2": 23,
      "gpt-5.6-sol": 24,
      "gpt-5.6-terra": 24,
      "gpt-6-luna": 24,
      "gpt-5.4-mini": 23,
      "gpt-6-astra": 9,
      "gpt-5.3-codex": -23,
      "gpt-6.2-sol": 9,
      "gpt-6.1-terra-healthcare": 24,
      "gpt-6.2-astra-healthcare": 9,
      "gpt-6.2-astra": 9,
      "gpt-5.4-nano": -23,
      "gpt-6-astra-healthcare": 9,
      "gpt-5.5-pro": 11,
      "gpt-6.3-astra": 9,
      "gpt-daybreak-blue-latest": -24,
      "gpt-6.1-sol": 9,
      "gpt-6.1-sol-healthcare": 9,
      "gpt-5.6": 24,
      "gpt-5.4": 23,
      "gpt-6.1-terra": 24,
      "gpt-5.2-pro": 11,
      "gpt-6.3-astra-healthcare": 9,
      "gpt-6.2-sol-healthcare": 9,
      "gpt-5.1": -22
    }
  }
);

// 别名表（spec 裁定 13：精确匹配 + 折叠大小写 + 别名表）。生成期已校验每条 upstream
// 在快照里有词表；reason 是逐条理由（上游 id 依据），可审。
export const MODEL_ID_ALIASES: readonly ThinkingModelAlias[] = [
  { provider: "kimi-code-plan-cn", localId: "kimi-k3", upstream: "kimi-code-plan-cn/k3", valuesetId: "low-high-max", reason: "上游没有 kimi-k3，实际 id 是 k3（canonical_model_id = moonshotai/kimi-k3）；本仓 thinking-profiles 的 EXCEPTIONS/TAXONOMY 用 kimi-k3 称呼它。" },
  { provider: "kimi-code-plan-cn", localId: "kimi-k2.6", upstream: "moonshotai/kimi-k2.6", valuesetId: "toggle", reason: "上游 kimi-code-plan-cn 没有 kimi-k2.6；本仓 TAXONOMY 的 kimi-k2.6 模式指原生 moonshotai 的 K2.6（词表 toggle）。" },
  { provider: "stepfun-step-plan", localId: "step-3.7", upstream: "stepfun-step-plan/step-3.7-flash", valuesetId: "low-medium-high", reason: "上游只有 step-3.7-flash（没有 step-3.7 本身）；本仓 TAXONOMY 用前缀 step-3.7 命中它。" },
  { provider: "opencode-go", localId: "kimi-k2.6", upstream: "moonshotai/kimi-k2.6", valuesetId: "toggle", reason: "上游 opencode-go/kimi-k2.6 词表为空数组（deprecated）且无 canonical 可借；原生 moonshotai 同名模型是 toggle。" },
];

// 纯查表（请求路径的唯一入口）：键 = (上游 provider id, 模型 id)。
//   命中序：精确 → 折叠大小写 → 别名表；都不中返回 null（fail-closed：未知词表的模型
//   请求侧不发任何思考参数，行为同今日）。
// provider 也折叠大小写（上游 provider id 全小写，请求侧来源可能是 preset 名）。
export function lookupThinkingFact(upstreamId: unknown, modelId: unknown): ThinkingModelFact | null {
  if (typeof upstreamId !== "string" || typeof modelId !== "string") {
    return null;
  }
  const providerKey = upstreamId.trim().toLowerCase();
  const modelKey = modelId.trim();
  if (providerKey.length === 0 || modelKey.length === 0) {
    return null;
  }
  const resolved = resolveThinkingKey(providerKey, modelKey);
  if (!resolved) {
    return null;
  }
  const valueset = VALUESETS[resolved.valuesetId];
  if (!valueset) {
    return null;
  }
  return {
    valuesetId: resolved.valuesetId,
    label: valueset.label,
    toggle: valueset.toggle === true,
    effort: valueset.effort ?? null,
    budget: valueset.budget ?? null,
    off: offChannelOf(valueset),
    deprecated: DEPRECATED_MODELS.includes(`${resolved.provider}/${resolved.modelId}`)
  };
}

// 关思考怎么表达（单源派生）：有开关走平台开关；effort 词表含 none 走 effort none；
// 两者都没有 = 关不掉。与 spec §词汇覆盖缺口 的归一规则一一对应。
function offChannelOf(valueset: ThinkingValueset): "toggle" | "effort-none" | null {
  if (valueset.toggle === true) {
    return "toggle";
  }
  return valueset.effort && valueset.effort.includes("none") ? "effort-none" : null;
}

interface ResolvedThinkingKey {
  readonly provider: string;
  readonly modelId: string;
  readonly valuesetId: string;
}

function resolveThinkingKey(providerKey: string, modelKey: string): ResolvedThinkingKey | null {
  const table = ASSIGNMENTS[providerKey];
  if (table) {
    const exact = table[modelKey];
    if (exact) {
      return { provider: providerKey, modelId: modelKey, valuesetId: exact };
    }
    const folded = modelKey.toLowerCase();
    for (const [candidate, valuesetId] of Object.entries(table)) {
      if (candidate.toLowerCase() === folded) {
        return { provider: providerKey, modelId: candidate, valuesetId };
      }
    }
  }
  const folded = modelKey.toLowerCase();
  for (const alias of MODEL_ID_ALIASES) {
    if (alias.provider !== providerKey || alias.localId.toLowerCase() !== folded) {
      continue;
    }
    const slash = alias.upstream.indexOf("/");
    if (slash > 0) {
      return {
        provider: alias.upstream.slice(0, slash),
        modelId: alias.upstream.slice(slash + 1),
        valuesetId: alias.valuesetId
      };
    }
  }
  return null;
}
