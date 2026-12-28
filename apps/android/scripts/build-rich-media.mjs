import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRichMedia as buildSharedRichMedia } from "../../../packages/mobile-core/scripts/build-rich-media.mjs";

const androidRoot = resolve(import.meta.dirname, "..");
const defaultOutdir = resolve(androidRoot, "native", "app", "src", "main", "assets", "rich-media");

export function buildRichMedia({ outdir = defaultOutdir, write = true, check = true } = {}) {
  return buildSharedRichMedia({ outdir, write, check });
}

const isCli =
  typeof process !== "undefined" &&
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  await buildRichMedia({ write: true });
}
