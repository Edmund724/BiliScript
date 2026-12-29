import { mkdir, readFile, writeFile } from "node:fs/promises";
import { buildReplayScenario } from "../../packages/mobile-core/scripts/prepare-replay.mjs";

const worker = await readFile("sample/biliscript-core.js");
await mkdir("build", { recursive: true });
await writeFile("build/replay.js", await buildReplayScenario(worker));
