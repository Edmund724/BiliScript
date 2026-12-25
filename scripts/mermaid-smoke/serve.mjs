import http from "node:http";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";

const port = Number(process.env.PORT ?? 8791);
const page = await readFile(new URL("./harness.html", import.meta.url));
const { outputFiles } = await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ["../../packages/reader/src/ui/mermaid-render.ts"],
  bundle: true,
  format: "esm",
  write: false
});

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  if (pathname === "/" || pathname === "/scripts/mermaid-smoke/harness.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page);
  } else if (pathname === "/mermaid-render.mjs") {
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" }).end(outputFiles[0].contents);
  } else {
    res.writeHead(404).end("not found");
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`mermaid smoke server: http://127.0.0.1:${port}/scripts/mermaid-smoke/harness.html`);
});
