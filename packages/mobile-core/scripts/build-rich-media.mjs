import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";

export const mobileCoreRoot = resolve(import.meta.dirname, "..");
export const richMediaDir = resolve(mobileCoreRoot, "src", "rich-media");

export async function buildRichMedia({ outdir, write = true, check = true } = {}) {
  const html = await readFile(resolve(richMediaDir, "index.html"), "utf8");
  const css = await readFile(resolve(richMediaDir, "styles.css"), "utf8");
  const targetOutdir = outdir ? resolve(outdir) : resolve(mobileCoreRoot, "dist", "rich-media");
  const result = await build({
    absWorkingDir: mobileCoreRoot,
    entryPoints: ["src/rich-media/main.ts"],
    tsconfig: "tsconfig.rich-media.json",
    outdir: targetOutdir,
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
    await mkdir(targetOutdir, { recursive: true });
    const files = new Map(result.outputFiles.map((file) => [file.path, file.contents]));
    files.set(resolve(targetOutdir, "index.html"), html);
    files.set(resolve(targetOutdir, "styles.css"), css);
    await Promise.all([...files].map(([filePath, data]) => writeFile(filePath, data)));
    const totalBytes = result.outputFiles.reduce((sum, file) => sum + file.contents.length, 0);
    console.log(
      `Rich-media bundle built: ${Object.keys(result.metafile.inputs).length} inputs, ${totalBytes} bytes JS.`
    );
  }

  return { result, html, css, outdir: targetOutdir };
}
