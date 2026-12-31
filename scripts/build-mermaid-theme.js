const { deepStrictEqual } = require("node:assert/strict");
const { dirname, resolve } = require("node:path");
const { pathToFileURL } = require("node:url");

const renderer = resolve(__dirname, "../packages/reader/src/ui/mermaid-render.ts");

const mermaidThemePlugin = {
  name: "reader-mermaid-themes",
  setup(build) {
    build.onResolve({ filter: /^@mermaid-js\/core\/theme$/, namespace: "file" }, ({ importer, path }) => {
      if (importer === renderer) return { path, namespace: "reader-mermaid-themes" };
    });
    build.onLoad({ filter: /.*/, namespace: "reader-mermaid-themes" }, async ({ path }) => {
      const resolveDir = dirname(renderer);
      const entry = require.resolve(path, { paths: [resolveDir] });
      const { loadTheme } = await import(pathToFileURL(entry));
      const themes = { default: await loadTheme("default"), dark: await loadTheme("dark") };
      const data = JSON.stringify(themes);
      deepStrictEqual(JSON.parse(data), themes, "Mermaid 主题无法无损序列化，请核对主题格式");
      return {
        resolveDir,
        contents: `
          export { createTheme } from ${JSON.stringify(path)};
          const themes = ${data};
          export async function loadTheme(name) { return themes[name]; }
        `,
      };
    });
  },
};

module.exports = { mermaidThemePlugin };
