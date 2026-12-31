import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { staticImportersOf, walkExtensionFiles } from "../helpers/static-imports.js";
import { NO_CATALOG_PRESETS, PRESETS } from "@biliscript/core/settings/presets";
import { lookupCatalogMeta, resolveCatalogProvider } from "@biliscript/core/ai/model-catalog";
import { resolveModelLimits } from "@biliscript/core/ai/model-limits";
import {
  UPSTREAM_CATALOG,
  UPSTREAM_CATALOG_SOURCE,
  lookupUpstreamModelMeta
} from "@biliscript/core/ai/catalog/models-dev-catalog.generated";
import { MODEL_LIMITS } from "@biliscript/core/ai/catalog/models-dev-limits.generated";
import {
  ASSIGNMENTS, DEPRECATED_MODELS, MODEL_ID_ALIASES, UPSTREAM_THINKING_SOURCE, VALUESETS
} from "@biliscript/core/ai/catalog/models-dev-thinking.generated";

const CATALOG_CONSUMER = "@biliscript/core/ai/model-catalog.ts";
const EXTENSION_SRC_DIR = "apps/extension/src";
const CORE_SRC_DIR = "packages/core/src";
const UPSTREAM_GENERATED_MODULE = "packages/core/src/ai/catalog/models-dev-catalog.generated.ts";
const THINKING_GENERATED_MODULE = "packages/core/src/ai/catalog/models-dev-thinking.generated.ts";
const CATALOG_IDENTITY_MODULE = "packages/core/src/ai/catalog-identity.ts";

const EXPECTED_CATALOG_PROVIDERS: ReadonlyArray<readonly [string, string]> = [
  ["modelscope", "modelscope"],
  ["sensenova", "sensenova"],
  ["amd", "amd"],
  ["deepseek", "deepseek"],
  ["opencodego", "opencode-go"],
  ["openai", "openai"],
  ["gemini", "google"],
  ["moonshot", "kimi-code-plan-cn"],
  ["zhipu", "zhipuai"],
  ["qwen", "alibaba-cn"],
  ["stepfun", "stepfun-step-plan"],
  ["mimo", "xiaomi"],
  ["minimax", "minimax-cn"],
  ["openrouter", "openrouter"]
];

function sourceFilesReferencing(pattern: RegExp): string[] {
  const roots: ReadonlyArray<{ dir: string; prefix: string }> = [
    { dir: EXTENSION_SRC_DIR, prefix: "" },
    { dir: CORE_SRC_DIR, prefix: "@biliscript/core/" }
  ];
  const matches: string[] = [];
  for (const { dir, prefix } of roots) {
    for (const file of walkExtensionFiles(dir)) {
      if (pattern.test(readFileSync(file, "utf8"))) {
        matches.push(prefix + relative(dir, file).split(sep).join("/"));
      }
    }
  }
  return matches.sort();
}

function snapshotHash(data: unknown): string {
  return "sha256:" + createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

describe("models.dev 上游目录产物（10 号票起的 UI 数据源）", () => {
  it("展开目录后保留上游字段、模型顺序和所有有效的运行时上限", () => {
    const providers = UPSTREAM_CATALOG_SOURCE.upstreams.map(({ id, doc }) => ({ id, doc, models: UPSTREAM_CATALOG[id] }));
    expect(snapshotHash(providers)).toBe(UPSTREAM_CATALOG_SOURCE.contentHash);
    const expected = providers.map(({ id, models }) => [
      id,
      Object.values(models)
        .filter(({ contextWindow, maxTokens }) => contextWindow > 0 && maxTokens > 0)
        .map((model) => [model.id, [model.contextWindow, model.maxTokens]])
    ]);
    expect(Object.entries(MODEL_LIMITS).map(([id, rows]) => [id, Object.entries(rows)])).toEqual(expected);
  });

  it("展开思考档位后保留每条值集指派、废弃标记和别名", () => {
    const valuesets = Object.entries(VALUESETS).map(([id, { toggle = false, effort = null, budget = null, label }]) => ({
      id, toggle, effort, budget,
      off: toggle ? "toggle" : effort?.includes("none") ? "effort-none" : null,
      label
    }));
    const aliases = MODEL_ID_ALIASES.map(({ provider, localId, upstream, valuesetId }) => ({
      provider, localId, upstream, valuesetId
    }));
    expect(snapshotHash({ valuesets, assignments: ASSIGNMENTS, deprecated: DEPRECATED_MODELS, aliases }))
      .toBe(UPSTREAM_THINKING_SOURCE.contentHash);
  });

  it("产物覆盖所有登记的上游目录且每家非空", () => {
    const registered = new Set(EXPECTED_CATALOG_PROVIDERS.map(([, provider]) => provider));
    expect(Object.keys(UPSTREAM_CATALOG).sort()).toEqual([...registered].sort());
    for (const provider of registered) {
      expect(Object.keys(UPSTREAM_CATALOG[provider] ?? {}).length, `${provider} 目录非空`).toBeGreaterThan(0);
    }
    expect(UPSTREAM_CATALOG_SOURCE.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(UPSTREAM_CATALOG_SOURCE.source).toBe("https://models.dev/api.json");
  });

  it("叶子：产物零 import（静态与动态都没有）", () => {
    const source = readFileSync(UPSTREAM_GENERATED_MODULE, "utf8");
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/^\s*export\s+[^;]*?\s+from\s/m);
    expect(source).not.toMatch(/\bimport\s*\(/);
  });

  it("只准懒加载：产物只被 ai/model-catalog.ts 静态引用，且它自己不被人静态引用", () => {
    expect(staticImportersOf("models-dev-catalog.generated")).toEqual([CATALOG_CONSUMER]);
    expect(staticImportersOf("/model-catalog")).toEqual([]);
  });

  it("SW 静态图守卫：scripts/build.js 的禁区清单点名本产物（与新产物路径一起守）", () => {
    const build = readFileSync("scripts/build.js", "utf8");
    const list = build.slice(
      build.indexOf("BACKGROUND_FORBIDDEN_STATIC_SOURCES"),
      build.indexOf("function assertBackgroundStaticGraphSlim")
    );
    expect(list).toContain("models-dev-catalog\\.generated\\.ts");
    for (const other of ["models-dev-thinking\\.generated\\.ts", "models-dev-limits\\.generated\\.ts", "model-catalog\\.ts", "model-limits\\.ts"]) {
      expect(list).toContain(other);
    }
  });
});

describe("preset → catalogProvider（单源 = core/presets.ts）", () => {
  it("覆盖：每个 preset 恰好是「有 catalogProvider」或「在无数据白名单」之一", () => {
    const white = new Set<string>(NO_CATALOG_PRESETS);
    const unregistered = PRESETS.filter(
      (preset) => !preset.catalogProvider && !white.has(preset.id)
    ).map((preset) => preset.id);
    const contradictory = PRESETS.filter(
      (preset) => preset.catalogProvider && white.has(preset.id)
    ).map((preset) => preset.id);
    expect(unregistered, `preset 既无 catalogProvider 又不在白名单：${unregistered.join(", ")}`).toEqual([]);
    expect(contradictory, `preset 登记了 catalogProvider 又在白名单：${contradictory.join(", ")}`).toEqual([]);
  });

  it("白名单单源：条目都是真实 preset、且都没登记 catalogProvider", () => {
    const ids = new Set(PRESETS.map((preset) => preset.id));
    for (const id of NO_CATALOG_PRESETS) {
      expect(ids.has(id), `白名单里的 ${id} 不是现存 preset`).toBe(true);
    }
    expect(PRESETS.filter((preset) => !preset.catalogProvider).map((preset) => preset.id).sort()).toEqual(
      [...NO_CATALOG_PRESETS].sort()
    );
  });

  it("预设与上游目录的映射符合预期", () => {
    const mapped = PRESETS.filter((preset) => preset.catalogProvider).map(
      (preset) => `${preset.id} → ${preset.catalogProvider}`
    );
    expect(mapped).toEqual(EXPECTED_CATALOG_PROVIDERS.map(([preset, provider]) => `${preset} → ${provider}`));
  });

  it("有目录的预设至少一条模型可查，ollama / custom 全 null", () => {
    for (const [presetId, providerId] of EXPECTED_CATALOG_PROVIDERS) {
      const preset = PRESETS.find((item) => item.id === presetId)!;
      expect(resolveCatalogProvider(presetId, preset.baseUrl), presetId).toBe(providerId);
      const table = UPSTREAM_CATALOG[providerId];
      expect(Object.keys(table ?? {}).length, `${providerId} 目录为空`).toBeGreaterThan(0);
      const [firstModel] = Object.keys(table);
      expect(
        lookupCatalogMeta(presetId, preset.baseUrl, firstModel),
        `${presetId}/${firstModel} 未命中`
      ).not.toBeNull();
    }
    for (const presetId of NO_CATALOG_PRESETS) {
      const preset = PRESETS.find((item) => item.id === presetId)!;
      expect(resolveCatalogProvider(presetId, preset.baseUrl), presetId).toBeNull();
      expect(lookupCatalogMeta(presetId, preset.baseUrl, "deepseek-v4-pro"), presetId).toBeNull();
    }
  });

  it("反向：每个 catalogProvider 值都能在产物里查到条目（写错 id 即红）", () => {
    for (const preset of PRESETS) {
      if (!preset.catalogProvider) continue;
      const table = UPSTREAM_CATALOG[preset.catalogProvider];
      expect(table, `${preset.id} → ${preset.catalogProvider} 在产物里没有该 provider`).toBeTruthy();
      expect(Object.keys(table).length, `${preset.id} → ${preset.catalogProvider} 目录为空`).toBeGreaterThan(0);
    }
  });
});

describe("查表（10 号票：精确 → 折叠大小写 → 别名表）", () => {
  it("命中：(上游 provider, modelId) 精确匹配，protocol 不参与", () => {
    expect(lookupUpstreamModelMeta("deepseek", "deepseek-v4-pro")).toEqual({
      id: "deepseek-v4-pro",
      name: "DeepSeek V4 Pro",
      reasoning: true,
      input: ["text"],
      contextWindow: 1048576,
      maxTokens: 393216
    });
  });

  it("未命中：未知 provider / 未知 model / 跨 provider 的 id 都返回 null", () => {
    expect(lookupCatalogMeta("no-such-preset", "", "glm-5.3")).toBeNull();
    expect(lookupCatalogMeta("deepseek", "", "no-such-model")).toBeNull();
    expect(lookupCatalogMeta("deepseek", "", "glm-5.3")).toBeNull();
  });

  it("大小写折叠：ZhipuAI/GLM-5.2 与 zhipuai/glm-5.2 都命中（modelscope 的混排 id）", () => {
    const exact = lookupCatalogMeta("modelscope", "", "ZhipuAI/GLM-5.2");
    expect(exact?.id).toBe("ZhipuAI/GLM-5.2");
    expect(exact?.contextWindow).toBe(1000000);
    expect(lookupCatalogMeta("modelscope", "", "zhipuai/glm-5.2")).toEqual(exact);
    expect(lookupCatalogMeta("zhipu", "", "glm-4.6")?.id).toBe("glm-4.6");
    expect(lookupCatalogMeta("zhipu", "", "GLM-4.6")).toEqual(lookupCatalogMeta("zhipu", "", "glm-4.6"));
    expect(lookupCatalogMeta("minimax", "", "minimax-m2")?.id).toBe("MiniMax-M2");
  });

  it("别名表：k3 ↔ kimi-k3 双向命中（02 产物 MODEL_ID_ALIASES，本模块只 import）", () => {
    const upstream = lookupCatalogMeta("moonshot", "", "k3");
    expect(upstream?.id).toBe("k3");
    expect(lookupCatalogMeta("moonshot", "", "kimi-k3")).toEqual(upstream);
    expect(lookupCatalogMeta("moonshot", "", "kimi-k2.6")).toBeNull();
  });

  it("别名表唯一一份：声明只在 02 产物里，源码中只有它和消费方提到它", () => {
    expect(sourceFilesReferencing(/export const MODEL_ID_ALIASES\b/)).toEqual([
      "@biliscript/core/" + relative(CORE_SRC_DIR, THINKING_GENERATED_MODULE).split(sep).join("/")
    ]);
    expect(sourceFilesReferencing(/MODEL_ID_ALIASES/)).toEqual([
      "@biliscript/core/ai/catalog-identity.ts",
      "@biliscript/core/ai/catalog/models-dev-thinking.generated.ts"
    ]);
    const consumer = readFileSync(CATALOG_IDENTITY_MODULE, "utf8");
    expect(consumer).toMatch(/import \{ MODEL_ID_ALIASES \} from "\.\/catalog\/models-dev-thinking\.generated\.js"/);
    expect(consumer).not.toMatch(/localId\s*:/);
    const keys = MODEL_ID_ALIASES.map((alias) => `${alias.provider}\u0000${alias.localId}`);
    expect(new Set(keys).size).toBe(MODEL_ID_ALIASES.length);
  });

  it("presetId 优先于 host：已知预设不因 baseUrl 漂移；protocol 字段完全不参与", () => {
    expect(resolveCatalogProvider("ollama", "https://api.xiaomimimo.com/v1")).toBeNull();
    expect(resolveCatalogProvider("deepseek", "https://api.openai.com/v1")).toBe("deepseek");
    expect(lookupCatalogMeta("minimax", "https://api.minimaxi.com/anthropic", "MiniMax-M2")).toEqual(
      lookupCatalogMeta("minimax", "https://api.minimaxi.com/v1", "MiniMax-M2")
    );
  });

  it("host 兜底：custom / 未知 presetId 按 baseUrl 推断", () => {
    expect(resolveCatalogProvider("custom", "https://api.xiaomimimo.com/v1")).toBe("xiaomi");
    expect(resolveCatalogProvider("no-such-preset", "https://openrouter.ai/api/v1")).toBe("openrouter");
    expect(resolveCatalogProvider("custom", "https://api.minimaxi.com/anthropic")).toBe("minimax-cn");
  });

  it("查不到即 null：空/非法 baseUrl、无 host、空模型 id 都落空", () => {
    expect(resolveCatalogProvider("custom", "")).toBeNull();
    expect(resolveCatalogProvider("custom", "not-a-url")).toBeNull();
    expect(resolveCatalogProvider(undefined, undefined)).toBeNull();
    expect(lookupCatalogMeta("custom", "", "mimo-v2.5")).toBeNull();
    expect(lookupCatalogMeta("deepseek", "", "   ")).toBeNull();
  });
});

describe("对话请求的模型窗口", () => {
  it("按预设、模型别名和主机匹配同一份窗口数据", () => {
    expect(resolveModelLimits({ presetId: "deepseek", model: "DEEPSEEK-V4-PRO" }))
      .toEqual({ contextWindow: 1048576, maxTokens: 393216 });
    expect(resolveModelLimits({ presetId: "moonshot", model: "kimi-k3" }))
      .toEqual(expect.objectContaining({ contextWindow: UPSTREAM_CATALOG["kimi-code-plan-cn"].k3.contextWindow }));
    expect(resolveModelLimits({ baseUrl: "https://api.minimaxi.com/anthropic", model: "minimax-m2" }))
      .toEqual(expect.objectContaining({ contextWindow: UPSTREAM_CATALOG["minimax-cn"]["MiniMax-M2"].contextWindow }));
  });

  it("无效窗口、未知平台和不存在的模型均留给预算策略处理", () => {
    expect(resolveModelLimits({ presetId: "openai", model: "gpt-image-2" })).toBeUndefined();
    expect(resolveModelLimits({ presetId: "custom", baseUrl: "https://example.org", model: "deepseek-v4-pro" })).toBeUndefined();
    expect(resolveModelLimits({ presetId: "deepseek", model: "constructor" })).toBeUndefined();
  });
});

describe("09 §7.1 后果冻结（用户裁定接受的后果，不是 bug）", () => {
  it("zhipu 的上游 identity = zhipuai（不是 09 对账用的兄弟家 zhipuai-coding-plan）", () => {
    const preset = PRESETS.find((item) => item.id === "zhipu")!;
    expect(resolveCatalogProvider("zhipu", preset.baseUrl)).toBe("zhipuai");
    expect(Object.keys(UPSTREAM_CATALOG["zhipuai"] ?? {}).length).toBeGreaterThan(0);
    expect(UPSTREAM_CATALOG["zhipuai-coding-plan"]).toBeUndefined();
  });

  it("提示面消失的 8 条：新目录查不到（有意缺席，不回落猜测值）", () => {
    const deliberatelyAbsent: ReadonlyArray<readonly [string, string, string]> = [
      ["opencodego", "glm-5.1", "opencode-go/glm-5.1"],
      ["openrouter", "inclusionai/ling-3.0-flash-fin:free", "openrouter/inclusionai/ling-3.0-flash-fin:free"],
      ["openrouter", "mistralai/codestral-2508:batch", "openrouter/mistralai/codestral-2508:batch"],
      ["openrouter", "openai/gpt-3.5-turbo:batch", "openrouter/openai/gpt-3.5-turbo:batch"],
      ["openrouter", "openai/gpt-oss-20b:batch", "openrouter/openai/gpt-oss-20b:batch"],
      ["openrouter", "openai/o3-mini:batch", "openrouter/openai/o3-mini:batch"],
      ["openrouter", "z-ai/glm-5.3:batch", "openrouter/z-ai/glm-5.3:batch"],
      ["zhipu", "glm-5.3-highspeed", "zai-coding-cn/glm-5.3-highspeed"]
    ];
    for (const [presetId, modelId, origin] of deliberatelyAbsent) {
      expect(lookupCatalogMeta(presetId, "", modelId), `${origin} 不该在新目录里查到`).toBeNull();
    }
  });

  it("模态列口径（09 §6）：只看该 provider 条目的 input 是否含 image，pdf/video/audio 不进判定", () => {
    expect(lookupCatalogMeta("zhipu", "", "glm-5v-turbo")?.input).toEqual(["text", "image", "video", "pdf"]);
    expect(lookupCatalogMeta("zhipu", "", "glm-5v-turbo")?.input.includes("image")).toBe(true);
    expect(lookupCatalogMeta("deepseek", "", "deepseek-v4-pro")?.input).toEqual(["text"]);
  });
});
