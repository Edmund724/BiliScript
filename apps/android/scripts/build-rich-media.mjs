import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const androidRoot = resolve(import.meta.dirname, "..");
const outdir = resolve(androidRoot, "native", "app", "src", "main", "assets", "rich-media");

export async function buildRichMedia({ write = true, check = true } = {}) {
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
    write: false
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
