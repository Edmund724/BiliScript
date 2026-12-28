import { assertMermaidInputs } from "../../../scripts/build-guards.js";
import { relative, resolve } from "node:path";

const mobileCoreRoot = resolve(import.meta.dirname, "..");
const repoRoot = resolve(mobileCoreRoot, "..", "..");

const allowedReaderModules = new Set([
  "ui/mermaid-render.ts",
  "ui/svg-sanitize.ts",
  "ui/markdown-block-constants.ts",
  "shared/active-host.ts",
  "shared/cross-doc.ts"
]);

const allowedCoreModules = new Set([
  "shared/font-tokens.ts",
  "shared/logging.ts"
]);

const forbiddenNodeModuleTokens = [
  "/katex/",
  "/lodash-es/",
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
  assertMermaidInputs(metafile);
  for (const input of Object.keys(metafile.inputs)) {
    const rel = relative(repoRoot, resolve(mobileCoreRoot, input)).replaceAll("\\", "/");
    if (rel.startsWith("packages/mobile-core/src/rich-media/")) continue;

    if (rel.startsWith("packages/reader/src/") && allowedReaderModules.has(rel.slice("packages/reader/src/".length))) {
      continue;
    }

    if (rel.startsWith("packages/core/src/") && allowedCoreModules.has(rel.slice("packages/core/src/".length))) {
      continue;
    }

    if (rel.includes("node_modules/")) {
      for (const forbidden of forbiddenNodeModuleTokens) {
        if (rel.includes(forbidden)) {
          throw new Error(`Rich-media bundle pulled forbidden dependency ${rel}`);
        }
      }
      continue;
    }

    throw new Error(`Rich-media bundle disallows module: ${rel}`);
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
