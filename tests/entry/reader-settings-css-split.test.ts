import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const READER_CSS = "packages/reader/src/styles/reader.css";
const SETTINGS_CSS_FILES = [
  "packages/reader/src/styles/reader-settings-shell.css",
  "packages/reader/src/styles/reader-settings-rows.css",
  "packages/reader/src/styles/reader-settings-providers.css"
];
const COMPONENT_CSS = "packages/reader/src/styles/custom-select.css";
const INJECTOR = "apps/extension/src/shared/style-injector.ts";
const SETTINGS_PANEL = "apps/extension/src/ui/settings-panel.ts";
const COMPONENT_MODULE = "apps/extension/src/ui/desktop-controls.ts";

const SETTINGS_MARKERS = ["biliscript-reading-settings-host", "provider-editor-"];
const COMPONENT_MARKER = "custom-select-";

const SELECT_SCOPE = "@scope (#biliscript-reading-view, .onboarding-page)";

function unscopedSelectRules(css: string, shared: boolean): string[] {
  const stack: string[] = [];
  const unscoped: string[] = [];
  for (const [, raw, brace] of css.matchAll(/([^{}]*)([{}])/g)) {
    if (brace === "}") {
      stack.pop();
      continue;
    }
    const head = raw.trim();
    const scoped = stack.some((scope) => shared
      ? scope === SELECT_SCOPE
      : /^@scope \(#biliscript-reading-view(?: \.biliscript-reading-settings-host)?\)$/.test(scope)
    );
    if (!scoped && head.includes(".custom-select-")) {
      const selectors = head.split(/,(?![^()]*\))/).map((selector) => selector.trim());
      unscoped.push(...selectors.filter((selector) =>
        !selector.startsWith("#biliscript-reading-view ") &&
        !(shared && selector.startsWith(".onboarding-page .custom-select-"))
      ));
    }
    stack.push(head);
  }
  return unscoped;
}

describe("设置分区 CSS 拆分（arch-slim-4/04）", () => {
  it("reader.css 不含设置分区与组件表标记（守卫回流）", () => {
    const text = read(READER_CSS);
    for (const marker of [...SETTINGS_MARKERS, COMPONENT_MARKER]) {
      expect(text.includes(marker), `${READER_CSS} 仍含设置分区标记 ${marker}`).toBe(false);
    }
  });

  it("设置分区表组持有全部设置分区标记，组件表持有组件标记", () => {
    const files = SETTINGS_CSS_FILES.map((rel) => read(rel));
    for (const marker of SETTINGS_MARKERS) {
      const holder = files.findIndex((text) => text.includes(marker));
      expect(holder, `设置分区表组缺少标记 ${marker}`).toBeGreaterThan(-1);
    }
    expect(read(COMPONENT_CSS).includes(COMPONENT_MARKER), `${COMPONENT_CSS} 缺少标记 ${COMPONENT_MARKER}`).toBe(true);
  });

  it("自定义下拉仅匹配阅读视图与引导页", () => {
    const component = read(COMPONENT_CSS);
    expect(component).toContain(SELECT_SCOPE + " {");
    expect(component).not.toMatch(/:is\([^)]*#biliscript-reading-view[^)]*\.onboarding-page/);
    expect(unscopedSelectRules(component, true)).toEqual([]);
    expect(SETTINGS_CSS_FILES.flatMap((rel) => unscopedSelectRules(read(rel), false))).toEqual([]);
  });

  it("门控入口打包共享按钮和确认框", () => {
    const gate = read("packages/reader/src/styles/reader-gate.css");
    expect(gate).toContain('@import "./components/buttons.css";');
    expect(read("packages/reader/src/styles/components/buttons.css")).not.toContain(".custom-select-trigger");
    expect(gate).toContain('@import "./components/confirm-dialog.css";');
  });

  it("引导页按门控、共享下拉、页面差异的顺序加载样式", () => {
    const html = read("apps/extension/public/onboarding.html");
    const styles = [...html.matchAll(/<link rel="stylesheet" href="(?:\.\/)?entry\/styles\/([^"]+)"/g)].map((match) => match[1]);
    expect(styles.filter((name) => ["reader-gate.css", "custom-select.css", "onboarding.css"].includes(name))).toEqual([
      "reader-gate.css",
      "custom-select.css",
      "onboarding.css"
    ]);
  });

  it("设置反馈跨栏吸底，隐藏后不占网格位置", () => {
    const shell = read(SETTINGS_CSS_FILES[0]);
    expect(shell).toMatch(/\.biliscript-set-actions\s*\{[^}]*display: contents;/);
    expect(shell).toMatch(/\.biliscript-set-actions > [^{]*\.biliscript-set-status[^{]*\{[^}]*grid-column: 1 \/ -1;/);
    const status = shell.match(/\.biliscript-set-status\.biliscript-set-status-floating\[data-floating="1"\]\s*\{[^}]*\}/)?.[0];
    expect(status).toContain("position: sticky;");
    expect(status).toContain("bottom: var(--biliscript-space-md);");
    expect(status).toMatch(/&\[hidden\]\s*\{\s*display: none;/);
  });

  it("快捷键冲突标记录入按钮，行内错误与密钥错误留在各自容器内", () => {
    const rows = read(SETTINGS_CSS_FILES[1]);
    expect(rows).toMatch(/\.biliscript-shortcut-key-btn\[aria-invalid="true"\]\s*\{[^}]*border-color: var\(--biliscript-reader-warning\);/);
    expect(rows).toMatch(/\.biliscript-shortcut-row-error\s*\{[^}]*padding-inline: var\(--biliscript-space-lg\);/);
    expect(rows).toMatch(/\.biliscript-siliconflow-key-error\s*\{[^}]*margin-top:/);
  });

  it("壳静态模板的 settings-group 留守 reader.css（不随分区搬走）", () => {
    expect(read(READER_CSS).includes("biliscript-reading-settings-group")).toBe(true);
  });

  it("style-injector 暴露设置表三件套（ensure/whenReady）与三份路径，settings-panel 顶挂载接线", () => {
    const injector = read(INJECTOR);
    expect(injector).toMatch(/export function ensureReaderSettingsStyles/);
    expect(injector).toMatch(/export function whenReaderSettingsStylesReady/);
    expect(injector).toMatch(/entry\/styles\/reader-settings-shell\.css/);
    expect(injector).toMatch(/entry\/styles\/reader-settings-rows\.css/);
    expect(injector).toMatch(/entry\/styles\/reader-settings-providers\.css/);
    expect(injector.includes('"entry/styles/reader-settings.css"')).toBe(false);

    const panel = read(SETTINGS_PANEL);
    expect(panel).toMatch(/ensureReaderSettingsStyles\(\)/);
    expect(panel).toMatch(/whenReaderSettingsStylesReady/);
  });

  it("组件表接线：injector 暴露 ensureCustomSelectStyles 与路径，桌面宿主挂载，不塞进设置三件套数组", () => {
    const injector = read(INJECTOR);
    expect(injector).toMatch(/export function ensureCustomSelectStyles/);
    expect(injector).toMatch(/entry\/styles\/custom-select\.css/);

    const settingsPaths = injector.match(/const READER_SETTINGS_STYLE_PATHS = \[[^\]]*\]/);
    expect(settingsPaths, "READER_SETTINGS_STYLE_PATHS 未找到").not.toBeNull();
    for (const rel of [
      "entry/styles/reader-settings-shell.css",
      "entry/styles/reader-settings-rows.css",
      "entry/styles/reader-settings-providers.css"
    ]) {
      expect(settingsPaths![0], `设置三件套缺 ${rel}`).toContain(rel);
    }
    expect(settingsPaths![0].includes("custom-select.css")).toBe(false);

    expect(read(COMPONENT_MODULE)).toMatch(/ensureCustomSelectStyles\(\)/);

    const build = read("scripts/build.js");
    expect(build).toContain('path.join(extensionRoot, "entry/styles")');
    expect(build).toContain('path.join(root, "packages/reader/src/styles")');

    const declaredStyles = [...injector.matchAll(/"entry\/styles\/[a-z-]+\.css"/g)].map((match) => match[0].slice(1, -1));
    expect(declaredStyles).toContain("entry/styles/custom-select.css");
    for (const rel of declaredStyles) {
      const sources = [join(ROOT, "apps/extension/src", rel), join(ROOT, "packages/reader/src", rel.slice("entry/".length))];
      expect(sources.filter((source) => existsSync(source)), rel).toHaveLength(1);
    }
  });

  it("所有 ::-webkit-scrollbar 规则保持在 @scope 外部，防止作用域错放或失效", () => {
    const cssFiles = [
      READER_CSS,
      "packages/reader/src/styles/components/overlay-scrollbar.css",
      "packages/reader/src/styles/reader-chat.css",
      "packages/reader/src/styles/reader-gate.css",
      ...SETTINGS_CSS_FILES
    ];
    const violations: string[] = [];
    for (const rel of cssFiles) {
      const lines = read(rel).split("\n");
      let depth = 0;
      const scopeStack: number[] = [];
      for (let i = 0; i < lines.length; i += 1) {
        const raw = lines[i]!;
        const line = raw.trim();
        if (/^@scope\b/.test(line) && line.includes("{")) {
          scopeStack.push(depth + 1);
        }
        if (line.includes("::-webkit-scrollbar") && scopeStack.length > 0) {
          violations.push(`${rel}:${i + 1}: ${line}`);
        }
        const opens = (raw.match(/\{/g) ?? []).length;
        const closes = (raw.match(/\}/g) ?? []).length;
        depth += opens - closes;
        while (scopeStack.length > 0 && depth < scopeStack[scopeStack.length - 1]!) {
          scopeStack.pop();
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("reader-gate.css 的 @scope 覆写规则统一带 #biliscript-reading-view 保持 ID 特指度优势", () => {
    const gate = read("packages/reader/src/styles/reader-gate.css");
    const bareScopes = gate
      .split("\n")
      .map((line, idx) => ({ line: line.trim(), num: idx + 1 }))
      .filter(({ line }) => /:scope(?!#biliscript-reading-view)/.test(line))
      .map(({ line, num }) => `reader-gate.css:${num}: ${line}`);
    expect(bareScopes).toEqual([]);
  });
});
