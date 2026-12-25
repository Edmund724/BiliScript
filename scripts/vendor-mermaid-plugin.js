const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const slimMermaidEntry = path.join(root, "node_modules/mermaid/dist/mermaid.biliscript.mjs");
const mermaidRenderSource = path.join(root, "packages/reader/src/ui/mermaid-render.ts");
const mermaidPackageFile = /[\\/]node_modules[\\/]mermaid[\\/]/;
const dagrePackageFile = /[\\/]node_modules[\\/]dagre-d3-es[\\/]/;

const mermaidSlimAlias = {
  name: "mermaid-slim",
  setup(build) {
    build.onResolve({ filter: /^mermaid$/ }, ({ importer }) => {
      if (path.resolve(importer) !== mermaidRenderSource) return;
      return { path: fs.realpathSync(slimMermaidEntry) };
    });
    build.onResolve({ filter: /^marked$/ }, ({ importer }) => {
      if (!mermaidPackageFile.test(importer)) return;
      return { path: path.join(__dirname, "vendor-marked-stub.mjs") };
    });
    build.onResolve({ filter: /^d3$/ }, ({ importer }) => {
      if (!mermaidPackageFile.test(importer)) return;
      return { path: path.join(__dirname, "vendor-d3-slim.mjs") };
    });
    build.onResolve({ filter: /^@iconify\/utils$/ }, () => ({
      path: path.join(__dirname, "vendor-iconify-stub.mjs")
    }));
    let toolkit;
    build.onResolve({ filter: /^lodash-es$/ }, ({ importer, kind }) => {
      if (!dagrePackageFile.test(importer)) return;
      toolkit ??= build.resolve("es-toolkit/compat", {
        resolveDir: path.dirname(fs.realpathSync(slimMermaidEntry)),
        kind
      });
      return toolkit;
    });
  }
};

module.exports = { mermaidSlimAlias, slimMermaidEntry };
