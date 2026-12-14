import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const androidRoot = resolve(import.meta.dirname, "..");
const repoRoot = resolve(androidRoot, "..", "..");
const outdir = resolve(androidRoot, "android", "app", "src", "main", "assets", "rich-media");
const slimMermaidEntry = resolve(repoRoot, "node_modules", "mermaid", "dist", "mermaid.biliscript.mjs");
const vendorMermaidSlimScript = resolve(repoRoot, "scripts", "vendor-mermaid-slim.mjs");
const mermaidRenderSource = resolve(repoRoot, "packages", "reader", "src", "ui", "mermaid-render.ts");

const mermaidPackageFile = /(?:[\\/]node_modules[\\/]mermaid[\\/]|[\\/]mermaid@[^\\/]+[\\/]node_modules[\\/]mermaid[\\/])/;
const lodashEsPackageFile = /(?:[\\/]node_modules[\\/]lodash-es[\\/]|[\\/]lodash-es@[^\\/]+[\\/]node_modules[\\/]lodash-es[\\/])/;

function ensureSlimMermaid() {
  if (!existsSync(slimMermaidEntry)) {
    execFileSync(process.execPath, [vendorMermaidSlimScript], { stdio: "inherit" });
  }
}

function createMermaidSlimPlugin() {
  return {
    name: "android-rich-media-mermaid-slim",
    setup(buildApi) {
      buildApi.onResolve({ filter: /^marked$/ }, (args) => {
        if (!mermaidPackageFile.test(args.importer)) return undefined;
        return { path: resolve(repoRoot, "scripts", "vendor-marked-stub.mjs") };
      });
      buildApi.onResolve({ filter: /^d3$/ }, (args) => {
        if (!mermaidPackageFile.test(args.importer)) return undefined;
        return { path: resolve(repoRoot, "scripts", "vendor-d3-slim.mjs") };
      });
      buildApi.onResolve({ filter: /^mermaid$/ }, (args) => {
        if (args.path !== "mermaid" || resolve(args.importer) !== mermaidRenderSource) {
          return undefined;
        }
        return { path: realpathSync(slimMermaidEntry) };
      });
      buildApi.onResolve({ filter: /^@iconify\/utils$/ }, () => ({
        path: resolve(repoRoot, "scripts", "vendor-iconify-stub.mjs")
      }));
      buildApi.onResolve({ filter: /^\.\/_root\.js$/ }, (args) => {
        if (!lodashEsPackageFile.test(args.importer)) return undefined;
        return { path: resolve(repoRoot, "scripts", "vendor-lodash-root-stub.mjs") };
      });
    }
  };
}

export async function buildRichMedia({ write = true, check = true } = {}) {
  ensureSlimMermaid();
  const html = await readFile(resolve(androidRoot, "src", "rich-media", "index.html"), "utf8");
  const css = await readFile(resolve(androidRoot, "src", "rich-media", "styles.css"), "utf8");
  const result = await build({
    absWorkingDir: androidRoot,
    entryPoints: ["src/rich-media/main.ts"],
    tsconfig: "tsconfig.rich-media.json",
    outdir,
    bundle: true,
    format: "esm",
    splitting: false,
    platform: "browser",
    target: "es2022",
    minify: true,
    metafile: true,
    write: false,
    plugins: [createMermaidSlimPlugin()]
  });

  if (check) {
    const { checkRichMedia } = await import("./check-rich-media.mjs");
    checkRichMedia(result, html);
  }

  if (write) {
    await mkdir(outdir, { recursive: true });
    const files = new Map(result.outputFiles.map((file) => [file.path, file.contents]));
    files.set(resolve(outdir, "index.html"), html);
    files.set(resolve(outdir, "styles.css"), css);
    await Promise.all([...files].map(([filePath, data]) => writeFile(filePath, data)));
    const totalBytes = result.outputFiles.reduce((sum, file) => sum + file.contents.length, 0);
    console.log(
      `Rich-media bundle built: ${Object.keys(result.metafile.inputs).length} inputs, ${totalBytes} bytes JS.`
    );
  }

  return { result, html, outdir };
}

const isCli =
  typeof process !== "undefined" &&
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  await buildRichMedia({ write: true });
}
