import { prepareSettingsAssets } from "../../../packages/mobile-core/scripts/prepare-assets.mjs";

await prepareSettingsAssets("android", process.argv[2]);
