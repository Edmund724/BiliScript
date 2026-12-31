import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_SOURCE, LIMITS_MODULE, modelDictionary, renderModelLimits, renderModelTable, UPSTREAM_PROVIDERS
} from "./models-dev-upstream-providers.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODULE_FILE = "packages/core/src/ai/catalog/models-dev-catalog.generated.ts";

const KEEP_FIELDS = ["id", "name", "reasoning", "input", "contextWindow", "maxTokens"];

const MAX_DRIFT_RATIO = 0.3;

function fail(message) {
  console.error(`sync-models-dev-catalog: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = {
    input: DEFAULT_SOURCE,
    out: MODULE_FILE,
    report: null,
    expectModels: null,
    force: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--force") {
      options.force = true;
      continue;
    }
    const value = argv[i + 1];
    if (flag === "--input" || flag === "--out" || flag === "--report" || flag === "--expect-models") {
      if (value === undefined) fail(`${flag} 缺参数值`);
      i += 1;
      if (flag === "--input") options.input = value;
      else if (flag === "--out") options.out = value;
      else if (flag === "--report") options.report = value;
      else {
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed <= 0) fail(`--expect-models 需要正整数，收到 "${value}"`);
        options.expectModels = parsed;
      }
      continue;
    }
    fail(
      `未知参数 "${flag}"。用法：--input <path|url> --out <path> [--expect-models <n>] [--force] [--report <path>]`
    );
  }
  return options;
}

function readPreviousModelCount(outputPath) {
  if (!fs.existsSync(outputPath)) return null;
  const content = fs.readFileSync(outputPath, "utf8");
  const sourceBlock = content.match(/export const UPSTREAM_CATALOG_SOURCE = \{[\s\S]*?\} as const;/);
  if (!sourceBlock) return null;
  let total = 0;
  let matched = false;
  for (const match of sourceBlock[0].matchAll(/\bmodels:\s*(\d+)\b/g)) {
    total += Number(match[1]);
    matched = true;
  }
  return matched ? total : null;
}

async function readSnapshot(input) {
  if (/^https?:\/\//.test(input)) {
    let response;
    try {
      response = await fetch(input);
    } catch (error) {
      fail(`抓取 ${input} 失败：${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) {
      fail(`抓取 ${input} 失败：HTTP ${response.status} ${response.statusText}`);
    }
    return { text: await response.text(), fetched: true };
  }
  if (!fs.existsSync(input)) {
    fail(`输入快照不存在：${input}`);
  }
  return { text: fs.readFileSync(input, "utf8"), fetched: false };
}

function pickModel(upstreamId, modelId, model) {
  if (!model || typeof model !== "object") {
    fail(`${upstreamId}/${modelId}: 上游模型不是对象`);
  }
  if (model.id !== modelId) {
    fail(
      `${upstreamId}/${modelId}: 模型自带 id 与它的键不一致（${JSON.stringify(model.id)}），` +
        `产物以键为查表键，需重新审议。`
    );
  }
  if (typeof model.name !== "string" || model.name.length === 0) {
    fail(`${upstreamId}/${modelId}: 上游缺 name，产物字段口径需复核。`);
  }
  if (typeof model.reasoning !== "boolean") {
    fail(`${upstreamId}/${modelId}: 上游缺 reasoning，产物字段口径需复核。`);
  }
  const input = model.modalities && model.modalities.input;
  if (!Array.isArray(input) || input.length === 0 || input.some((item) => typeof item !== "string" || item.length === 0)) {
    fail(`${upstreamId}/${modelId}: 上游缺 modalities.input，产物字段口径需复核。`);
  }
  for (const [field, value] of [
    ["limit.context", model.limit && model.limit.context],
    ["limit.output", model.limit && model.limit.output]
  ]) {
    if (!Number.isInteger(value) || value < 0) {
      fail(`${upstreamId}/${modelId}: 上游缺 ${field}（收到 ${JSON.stringify(value)}），产物字段口径需复核。`);
    }
  }
  return {
    id: modelId,
    name: model.name,
    reasoning: model.reasoning,
    input: [...input],
    contextWindow: model.limit.context,
    maxTokens: model.limit.output
  };
}

function cropCatalog(api) {
  const upstreams = UPSTREAM_PROVIDERS.map(({ preset, id }) => {
    const provider = api[id];
    if (!provider || typeof provider !== "object") {
      fail(`快照里没有上游 provider "${id}"（preset ${preset}）。上游改了 provider id？先核对 spec 的映射表。`);
    }
    if (typeof provider.doc !== "string" || provider.doc.length === 0) {
      fail(`上游 provider "${id}" 的 doc 为空，产物溯源信息失效。`);
    }
    const upstreamModels = provider.models;
    if (!upstreamModels || typeof upstreamModels !== "object" || Object.keys(upstreamModels).length === 0) {
      fail(`上游 provider "${id}" 的 models 为空，产物会是空目录。`);
    }
    const models = {};
    for (const [modelId, model] of Object.entries(upstreamModels)) {
      models[modelId] = pickModel(id, modelId, model);
    }
    return { id, doc: provider.doc, models };
  });
  return upstreams;
}

function hashCatalog(upstreams) {
  return createHash("sha256").update(JSON.stringify(upstreams), "utf8").digest("hex");
}

function renderModule({ source, contentHash, upstreams, totalModels }) {
  const capabilities = modelDictionary();
  const limits = modelDictionary();
  const models = renderModelTable(upstreams, ({ id, name, reasoning, input, contextWindow, maxTokens }) => {
    const row = [capabilities.index(reasoning, input), limits.index(contextWindow, maxTokens)];
    if (name !== id) row.push(name);
    return row;
  });
  const sourceRows = upstreams.map(
    ({ id, doc, models }) =>
      `    { id: ${JSON.stringify(id)}, doc: ${JSON.stringify(doc)}, models: ${Object.keys(models).length} },`
  );

  const header = `// ${MODULE_FILE} — 生成产物，勿手改。
//
// 来源：${source}（构建期抓取；上游没有版本号，溯源靠下面的 source + contentHash）
// 生成：pnpm catalog:sync:upstream（scripts/sync-models-dev-catalog.mjs）
// 口径：${upstreams.length} 个上游 provider / ${totalModels} 个模型，每个模型只保留
//       ${KEEP_FIELDS.join(" / ")}（input ← modalities.input，逐字照搬全部取值）。
//
// 刻意不带的字段（01 号票非目标，留给 02/09/10 号票）：reasoning_options /
// tool_call / interleaved / canonical_model_id / cost / release_date /
// last_updated / status / description / family / attachment / structured_output /
// temperature / knowledge / open_weights / modalities.output；上游 provider 的
// env / npm / api / name 也不带 —— 线格式方言由本仓平台层持有（spec 决策 4）。
//
// 叶子纪律：本模块零 import（静态/动态都没有），只导出纯数据与一个纯查表函数，
// 对齐 ai/protocol-vocab.ts「词表叶不拖入协议栈」。消费方只准经 UI 侧懒加载入口
// 动态 import，不得进 SW 静态图（scripts/build.js 的 assertBackgroundStaticGraphSlim）。
//
// 产物是提交进仓库的构建期数据：同一份上游数据重跑幂等（git diff 为空），所以这里
// 没有生成/抓取时间戳 —— 抓取时间只出现在 --report 写的报告文件里。上游数据只在
// 构建期被读；请求路径（provider-http → completion → adapters）绝不引用本模块。
`;

  return `${header}
export interface CatalogModelMeta {
  readonly id: string;
  readonly name: string;
  readonly reasoning: boolean;
  readonly input: readonly string[];
  readonly contextWindow: number;
  readonly maxTokens: number;
}

// 数据版本（UI 的 title 展示用）：contentHash = 下面 ${upstreams.length} 家子集数据的 sha256，
// 不含 api.json 里其余 provider；据此判断「上游这份目录是否还是同一份」。
export const UPSTREAM_CATALOG_SOURCE = {
  source: ${JSON.stringify(source)},
  contentHash: "sha256:${contentHash}",
  upstreams: [
${sourceRows.join("\n")}
  ]
} as const;

function expandCatalog(data: {
  capabilities: [reasoning: boolean, input: string[]][];
  limits: [contextWindow: number, maxTokens: number][];
  models: Record<string, Record<string, [capability: number, limit: number, name?: string]>>;
}) {
  const result: Record<string, Record<string, CatalogModelMeta>> = {};
  for (const [provider, rows] of Object.entries(data.models)) {
    const table: Record<string, CatalogModelMeta> = {};
    for (const [id, [capability, limit, name = id]] of Object.entries(rows)) {
      const [reasoning, input] = data.capabilities[capability]!;
      const [contextWindow, maxTokens] = data.limits[limit]!;
      table[id] = { id, name, reasoning, input: [...input], contextWindow, maxTokens };
    }
    result[provider] = table;
  }
  return result;
}

export const UPSTREAM_CATALOG: Readonly<Record<string, Readonly<Record<string, CatalogModelMeta>>>> = expandCatalog({
  "capabilities": ${capabilities.render()},
  "limits": ${limits.render()},
  "models": ${models}
});

// 查表：键是 (upstreamId, modelId)——preset 到 upstreamId 的映射留在调用侧
// （10 号票搬进 presets.ts）。精确匹配、不做大小写折叠；查不到返回 null，
// 不抛错、不回落猜测值。
export function lookupUpstreamModelMeta(upstreamId: unknown, modelId: unknown): CatalogModelMeta | null {
  if (typeof upstreamId !== "string" || typeof modelId !== "string") {
    return null;
  }
  const table = UPSTREAM_CATALOG[upstreamId];
  if (!table) {
    return null;
  }
  return table[modelId] ?? null;
}
`;
}

function summaryLines({ source, input, contentHash, upstreams, totalModels, bytes }) {
  const lines = [
    `sync-models-dev-catalog: ${upstreams.length} 个上游 provider / ${totalModels} 个模型 / ${bytes} B`,
    `  source: ${source}`,
    `  input: ${input}`,
    `  contentHash: sha256:${contentHash}`
  ];
  for (const { id, models } of upstreams) {
    lines.push(`  ${id}: ${Object.keys(models).length}`);
  }
  return lines;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const { text, fetched } = await readSnapshot(options.input);

  let api;
  try {
    api = JSON.parse(text);
  } catch (error) {
    fail(`输入不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!api || typeof api !== "object" || Array.isArray(api)) {
    fail(`输入顶层不是 provider 表（${options.input}）。`);
  }

  const upstreams = cropCatalog(api);
  const totalModels = upstreams.reduce((sum, upstream) => sum + Object.keys(upstream.models).length, 0);
  const outputPath = path.resolve(rootDir, options.out);
  const prevTotalModels = readPreviousModelCount(outputPath);

  if (options.expectModels !== null) {
    if (totalModels !== options.expectModels) {
      fail(`模型总数为 ${totalModels}，--expect-models 期望 ${options.expectModels}。`);
    }
  } else if (prevTotalModels !== null && prevTotalModels > 0 && !options.force) {
    const driftRatio = Math.abs(totalModels - prevTotalModels) / prevTotalModels;
    if (driftRatio > MAX_DRIFT_RATIO) {
      fail(
        `模型总数变动过大（${prevTotalModels} → ${totalModels}，变化 ${(driftRatio * 100).toFixed(1)}% > ${MAX_DRIFT_RATIO * 100}%）。` +
          `确认上游快照无截断后可加 --force 写入。`
      );
    }
  }

  const contentHash = hashCatalog(upstreams);
  const output = renderModule({
    source: DEFAULT_SOURCE,
    contentHash,
    upstreams,
    totalModels
  });
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, output);
  if (outputPath === path.resolve(rootDir, MODULE_FILE)) {
    fs.writeFileSync(path.resolve(rootDir, LIMITS_MODULE), renderModelLimits(upstreams));
  }

  const bytes = Buffer.byteLength(output);
  const lines = summaryLines({
    source: DEFAULT_SOURCE,
    input: options.input,
    contentHash,
    upstreams,
    totalModels,
    bytes
  });
  console.log(lines.join("\n"));

  if (options.report) {
    const reportPath = path.resolve(rootDir, options.report);
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    const capturedAt = new Date().toISOString();
    fs.writeFileSync(
      reportPath,
      `${lines.join("\n")}\n  capturedAt: ${capturedAt}${fetched ? " (fetched)" : " (local input)"}\n`
    );
  }
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error));
});
