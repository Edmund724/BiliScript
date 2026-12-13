import { resolve } from "node:path";
import { build } from "esbuild";

await build({
  absWorkingDir: resolve(import.meta.dirname, ".."),
  entryPoints: ["src/core-worker/index.ts"],
  outfile: "android/app/src/main/assets/biliscript-core.js",
  bundle: true,
  platform: "neutral",
  format: "iife",
  target: "es2022",
  logLevel: "info"
});
