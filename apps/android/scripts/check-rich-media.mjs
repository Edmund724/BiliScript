import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const allowedReaderModules = new Set([
  "ui/math-render.ts",
  "ui/mermaid-render.ts",
  "ui/svg-render.ts",
  "ui/graphic-card-shell.ts",
  "ui/markdown-block-constants.ts",
  "ui/icon-registry.ts",
  "ui/icon-svg.ts",
  "ui/player-icons.generated.ts",
  "ui/ui-icons.generated.ts",
  "ui/copy-feedback.ts",
  "ui/reading-icons.ts",
  "ui/trigger-motion.ts",
  "ui/spring-motion.ts",
  "shared/active-host.ts",
  "shared/cross-doc.ts"
]);

const allowedCoreModules = new Set([
  "shared/font-tokens.ts",
  "shared/logging.ts"
]);

const allowedVendorScripts = new Set([
  "vendor-marked-stub.mjs",
  "vendor-d3-slim.mjs",
  "vendor-iconify-stub.mjs",
  "vendor-lodash-root-stub.mjs"
]);

const forbiddenNodeModuleTokens = [
  "/roughjs/",
  "/dayjs/",
  "/elkjs/",
  "/@mermaid-js/layout-elk/",
  "/cytoscape/"
];

const requiredCspDirectives = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'none'"
];

export function checkRichMedia({ metafile, outputFiles }, html) {
  for (const input of Object.keys(metafile.inputs)) {
    const id = input.replaceAll("\\", "/");
    if (id.startsWith("src/rich-media/")) continue;

    const readerMatch = /^(?:\.\.\/)+packages\/reader\/src\/(.+)$/.exec(id);
    if (readerMatch && allowedReaderModules.has(readerMatch[1])) continue;

    const coreMatch = /^(?:\.\.\/)+packages\/core\/src\/(.+)$/.exec(id);
    if (coreMatch && allowedCoreModules.has(coreMatch[1])) continue;

    const vendorMatch = /^(?:\.\.\/)+scripts\/(.+)$/.exec(id);
    if (vendorMatch && allowedVendorScripts.has(vendorMatch[1])) continue;

    if (id.includes("node_modules/")) {
      for (const forbidden of forbiddenNodeModuleTokens) {
        if (id.includes(forbidden)) {
          throw new Error(`Rich-media bundle pulled forbidden dependency ${id}`);
        }
      }
      continue;
    }

    throw new Error(`Rich-media bundle disallows module: ${id}`);
  }

  for (const directive of requiredCspDirectives) {
    if (!html.includes(directive)) {
      throw new Error(`Rich-media index.html missing required CSP directive: ${directive}`);
    }
  }
  if (html.includes("'unsafe-eval'") || /https?:\/\//i.test(html)) {
    throw new Error("Rich-media index.html contains unsafe CSP or external URL");
  }

  for (const file of [...outputFiles, { path: "index.html", text: html }]) {
    if (/\bchrome\b(?!-extension)/.test(file.text)) {
      throw new Error(`Rich-media artifact ${file.path} references chrome API`);
    }
    if (/\b(?:biliscriptCore|Capacitor|BiliScriptReader)\b/.test(file.text)) {
      throw new Error(`Rich-media artifact ${file.path} references disallowed host runtime symbol`);
    }
    if (/Function\(\s*["']return this["']\s*\)/.test(file.text)) {
      throw new Error(`Rich-media artifact ${file.path} contains Function("return this")`);
    }
  }
}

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
