import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { prepareSettingsAssets } from "../../packages/mobile-core/scripts/prepare-assets.mjs";
import { prepareReplay } from "../../packages/mobile-core/scripts/prepare-replay.mjs";
import { buildRichMedia } from "../../packages/mobile-core/scripts/build-rich-media.mjs";

const data = resolve(import.meta.dirname, "sample");
await prepareReplay(data);
await prepareSettingsAssets("ios", data);
const { result, css: styles } = await buildRichMedia({ write: false });
const page = `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${styles}</style></head><body><main id="stage" aria-live="off"></main></body></html>`;
await writeFile(resolve(data, "rich-media.html"), page);
await writeFile(resolve(data, "rich-media.js"), result.outputFiles[0].contents);
