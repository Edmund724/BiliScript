import { resolve } from "node:path";
import { build } from "esbuild";

const mobileCoreRoot = resolve(import.meta.dirname, "..");

export async function buildCoreWorker({
  outfile,
  extraContents = "",
  write = true,
  logLevel = "silent"
} = {}) {
  const baseOptions = {
    absWorkingDir: mobileCoreRoot,
    bundle: true,
    platform: "neutral",
    format: "iife",
    target: "es2022",
    write,
    logLevel
  };

  if (extraContents) {
    return build({
      ...baseOptions,
      ...(outfile ? { outfile } : {}),
      stdin: {
        resolveDir: mobileCoreRoot,
        contents: `import "./src/core-worker/index.ts";\n${extraContents}`
      }
    });
  }

  return build({
    ...baseOptions,
    entryPoints: ["src/core-worker/index.ts"],
    ...(outfile ? { outfile } : {})
  });
}
