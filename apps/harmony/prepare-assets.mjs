import { resolve } from "node:path";
import { prepareSettingsAssets } from "../../packages/mobile-core/scripts/prepare-assets.mjs";

await prepareSettingsAssets("harmony", resolve(import.meta.dirname, "arkui/entry/src/main/resources/rawfile"));
