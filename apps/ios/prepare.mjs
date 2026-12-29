import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { prepareSettingsAssets } from "../../packages/mobile-core/scripts/prepare-assets.mjs";
import { prepareReplay } from "../../packages/mobile-core/scripts/prepare-replay.mjs";

const data = resolve(import.meta.dirname, "sample");
await prepareReplay(data);
await prepareSettingsAssets("ios", data);
await rm(resolve(data, "rich-media.html"), { force: true });
await rm(resolve(data, "rich-media.js"), { force: true });
