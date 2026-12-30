import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { BRIDGE_VERSION } from "../agent-bridge/constants.mjs";
import { isAllowedDirective, scanComments } from "./check-no-comments.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function stripDisallowedComments(code) {
  const comments = scanComments(code).filter((comment) => !isAllowedDirective(comment));
  if (comments.length === 0) return code;
  let out = "";
  let cursor = 0;
  for (const comment of comments) {
    let start = comment.start;
    let end = comment.end;
    if (comment.standalone) {
      const lineStart = code.lastIndexOf("\n", start - 1) + 1;
      start = lineStart;
      if (code[end] === "\r" && code[end + 1] === "\n") {
        end += 2;
      } else if (code[end] === "\n") {
        end += 1;
      }
    }
    if (start > cursor) out += code.slice(cursor, start);
    cursor = Math.max(cursor, end);
  }
  out += code.slice(cursor);
  return out;
}

async function bundleFile({ entryPoint, outfiles, outfile, banner, external }) {
  const result = await build({
    entryPoints: [path.join(root, entryPoint)],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    target: "node22",
    legalComments: "none",
    ...(external ? { external } : {}),
    ...(banner ? { banner: { js: banner } } : {})
  });
  const raw = result.outputFiles[0].text;
  const cleaned = stripDisallowedComments(raw);
  const targets = Array.isArray(outfiles) ? outfiles : [outfile];
  const remaining = scanComments(cleaned).filter((comment) => !isAllowedDirective(comment));
  if (remaining.length > 0) {
    throw new Error(`Disallowed comment remained in ${targets[0]} at line ${remaining[0].startLine}`);
  }
  for (const target of targets) {
    const dest = path.join(root, target);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, cleaned, "utf8");
  }
}

async function main() {
  const npmPkg = JSON.parse(fs.readFileSync(path.join(root, "npm/biliscript/package.json"), "utf8"));
  if (npmPkg.version !== BRIDGE_VERSION) {
    throw new Error(`npm/biliscript/package.json version (${npmPkg.version}) does not match BRIDGE_VERSION (${BRIDGE_VERSION})`);
  }
  await bundleFile({
    entryPoint: "agent-bridge/cli-entry.mjs",
    outfiles: [
      "skills/biliscript/scripts/biliscript.mjs",
      "npm/biliscript/bin/biliscript.mjs"
    ],
    banner: "#!/usr/bin/env node"
  });
  fs.copyFileSync(
    path.join(root, "skills/biliscript/SKILL.md"),
    path.join(root, "npm/biliscript/SKILL.md")
  );
  await bundleFile({
    entryPoint: "packages/dsh-plugin/src/index.mjs",
    outfile: "packages/dsh-plugin/index.js",
    external: ["@deepseek-ai/schemastery"]
  });
  console.log("Built skills/biliscript/scripts/biliscript.mjs, npm/biliscript/bin/biliscript.mjs and packages/dsh-plugin/index.js");
}

await main();
