import { copyFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "..");

export async function buildFeedback(platform, outDir) {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: root,
      contents: `
        export { ASR_PROVIDER_PRESETS } from "./packages/core/src/settings/presets.ts";
        ${platform === "android"
          ? 'export { aiPresets as presets } from "./packages/mobile-core/src/core-worker/providers.ts";'
          : 'export { PRESETS as presets } from "./packages/core/src/settings/presets.ts";'}
        export { UPSTREAM_CATALOG } from "./packages/core/src/ai/catalog/models-dev-catalog.generated.ts";
        export { TTS_PRESETS } from "./packages/core/src/shared/tts.ts";
        export { INDEX_TRANSLATE_BUILTIN_PROVIDER, SILICONFLOW_TRANSLATE_BUILTIN_PROVIDER }
          from "./packages/core/src/ai/subtitle-translate-config.ts";
      `
    },
    write: false, bundle: true, format: "esm", platform: "node"
  });
  const { presets, ASR_PROVIDER_PRESETS, UPSTREAM_CATALOG, TTS_PRESETS,
    INDEX_TRANSLATE_BUILTIN_PROVIDER, SILICONFLOW_TRANSLATE_BUILTIN_PROVIDER
  } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

  const catalog = {};
  function add({ id, name, baseUrl }, models, alternatives = []) {
    const alternateUrls = alternatives.filter(url => url && url !== baseUrl);
    catalog[id] = {
      name: name.split("（")[0], baseUrl, models: [...new Set(models.filter(Boolean))],
      ...(alternateUrls.length ? { alternateUrls } : {})
    };
  }
  for (const preset of presets) {
    if (!preset.baseUrl.startsWith("https://")) continue;
    add(preset, Object.keys(UPSTREAM_CATALOG[preset.catalogProvider ?? preset.id] ?? {}),
      Object.values(preset.protocolBaseUrls ?? {}));
  }
  for (const preset of ASR_PROVIDER_PRESETS) {
    if (!preset.baseUrl.startsWith("https://") && !(platform === "extension" && preset.type === "builtin-offline")) continue;
    add(preset, [preset.model, ...(preset.modelOptions ?? []), preset.streamingModel], [preset.streamingUrl]);
  }
  for (const preset of [INDEX_TRANSLATE_BUILTIN_PROVIDER, SILICONFLOW_TRANSLATE_BUILTIN_PROVIDER]) {
    add(preset, preset.models);
    if (preset.presetId !== preset.id) add({ ...preset, id: preset.presetId }, preset.models);
  }
  for (const preset of TTS_PRESETS) {
    if (preset.kind === "openai") continue;
    add({ ...preset, id: "tts-" + preset.kind }, [preset.model]);
  }
  await writeFile(resolve(outDir, "feedback-catalog.json"), JSON.stringify(catalog));
  if (platform === "android") {
    await copyFile(resolve(root, "packages/core/src/shared/feedback.json"), resolve(outDir, "feedback.json"));
  }
}
