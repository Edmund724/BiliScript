import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkRichMedia } from "../../../packages/mobile-core/scripts/check-rich-media.mjs";

export { checkRichMedia };

const isCli =
  typeof process !== "undefined" &&
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  const { buildRichMedia } = await import("./build-rich-media.mjs");
  const { result, html, outdir } = await buildRichMedia({ write: false, check: false });
  const requiredOutputs = ["index.html", "main.js", "styles.css"];
  for (const name of requiredOutputs) {
    const content = await readFile(resolve(outdir, name), "utf8");
    if (!content.trim()) {
      throw new Error(`Rich-media output is empty: ${name}`);
    }
  }
  checkRichMedia(result, html);
  const nonVendorInputs = Object.keys(result.metafile.inputs)
    .map((input) => input.replaceAll("\\", "/"))
    .filter((id) => !id.includes("node_modules/"));
  console.log(
    `Rich-media guard passed: ${Object.keys(result.metafile.inputs).length} inputs (${nonVendorInputs.length} workspace modules), ${result.outputFiles.length} built JS asset(s).`
  );
}
