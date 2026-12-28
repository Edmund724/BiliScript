import { resolve } from "node:path";
import { build } from "esbuild";
import { buildFeedback } from "../../../scripts/build-feedback.mjs";
import { buildNotices } from "../../../scripts/build-notices.mjs";

await build({
  absWorkingDir: resolve(import.meta.dirname, ".."),
  entryPoints: ["src/core-worker/index.ts"],
  outfile: "native/app/src/main/assets/biliscript-core.js",
  bundle: true,
  platform: "neutral",
  format: "iife",
  target: "es2022",
  logLevel: "info"
});

const assets = resolve(import.meta.dirname, "../native/app/src/main/assets");
await buildFeedback("android", assets);
await buildNotices("android", resolve(assets, "third-party-notices.txt"));
