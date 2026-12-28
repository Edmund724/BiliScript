import { resolve } from "node:path";
import { buildCoreWorker } from "../../../packages/mobile-core/scripts/build-core-worker.mjs";
import { buildFeedback } from "../../../scripts/build-feedback.mjs";
import { buildNotices } from "../../../scripts/build-notices.mjs";

const assets = resolve(import.meta.dirname, "../native/app/src/main/assets");

await buildCoreWorker({
  outfile: resolve(assets, "biliscript-core.js"),
  write: true,
  logLevel: "info"
});

await buildFeedback("android", assets);
await buildNotices("android", resolve(assets, "third-party-notices.txt"));
