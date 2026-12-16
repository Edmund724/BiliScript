import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const entry = new URL("../packages/reader/src/styles/tokens-primitive.css", import.meta.url);
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(entry)],
  bundle: true,
  write: false
});

export const tokensCss = outputFiles[0].text;
