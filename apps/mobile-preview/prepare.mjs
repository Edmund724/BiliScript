import { resolve } from "node:path";
import { prepareReplay } from "../../packages/mobile-core/scripts/prepare-replay.mjs";

await prepareReplay(resolve(import.meta.dirname, "sample"));
