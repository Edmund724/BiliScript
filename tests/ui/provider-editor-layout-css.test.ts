import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const PROVIDERS_CSS = read("packages/reader/src/styles/reader-settings-providers.css");
const READER_CSS = read("packages/reader/src/styles/reader.css");

function ruleBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = Array.from(css.matchAll(new RegExp(`(?:^|[,{\\n]\\s*)${escaped}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, "g")));
  return matches.map((m) => m[1] ?? "").join("\n");
}

describe("平台编辑 Modal：矮容器滚动与窄面板折行", () => {
  it("Dialog 自身不滚动，字段区独立滚动（表头与底部动作常驻）", () => {
    expect(PROVIDERS_CSS).toContain("@scope (#biliscript-reading-view)");
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-host")).toContain(
      "padding: var(--biliscript-space-2xl)"
    );
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-dialog")).toContain(
      "overflow: hidden"
    );
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-dialog")).toContain(
      "max-height: 100%"
    );
    const body = ruleBlock(PROVIDERS_CSS, ".provider-editor-body");
    expect(body).toContain("overflow-y: auto");
    expect(body).toContain("min-height: 0");
  });

  it("表单是纵向 flex 容器，撑满 Dialog 并允许字段区收缩", () => {
    const form = ruleBlock(PROVIDERS_CSS, ".provider-editor-form");
    expect(form).toContain("display: flex");
    expect(form).toContain("flex-direction: column");
    expect(form).toContain("min-height: 0");
  });

  it("模型行在窄面板保持单行不换行，输入盒与省略层弹性收缩且状态槽固定宽度；底部动作可折行", () => {
    const row = ruleBlock(PROVIDERS_CSS, ".provider-editor-model-row");
    expect(row).toContain("flex-wrap: nowrap");
    expect(row).toContain("min-width: 0");
    expect(
      ruleBlock(PROVIDERS_CSS, ":scope#biliscript-reading-view .provider-editor-model-box .provider-editor-model-value")
    ).toContain("flex: 1 1 0");
    expect(
      ruleBlock(PROVIDERS_CSS, ":scope#biliscript-reading-view .provider-editor-model-box .provider-editor-model-value")
    ).toContain("min-width: 0");
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-model-tail")).toContain("direction: rtl");
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-model-tail")).toContain(
      "text-overflow: ellipsis"
    );
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-model-status")).toContain("width: 16px");
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-foot")).toContain("flex-wrap: wrap");
  });

  it("400px 窄面板：两层弹层都按视口宽度收缩（不横向溢出）", () => {
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-host")).toContain(
      "padding: var(--biliscript-space-2xl)"
    );
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-dialog")).toContain(
      "width: min(560px, 100%)"
    );
    expect(ruleBlock(READER_CSS, ".confirm-dialog")).toContain(
      "width: min(320px, calc(100% - 48px))"
    );
  });

  it("字段错误节点隐藏时不占位（无错误时布局与旧版一致）", () => {
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-field-error[hidden]")).toContain(
      "display: none"
    );
  });

  it("确认框在矮容器内可滚动（标题、说明与动作都不被裁掉）", () => {
    const dialog = ruleBlock(READER_CSS, ".confirm-dialog");
    expect(dialog).toContain("max-height: calc(100% - 48px)");
    expect(dialog).toContain("overflow-y: auto");
    expect(dialog).toContain("overscroll-behavior: contain");
    expect(ruleBlock(READER_CSS, ".confirm-dialog-title")).toContain("font-weight: 700");
  });
});

describe("语义色、校验作用域、玻璃防透字与窄屏/字号缩放适配", () => {
  const ROWS_CSS = read("packages/reader/src/styles/reader-settings-rows.css");
  const SHELL_CSS = read("packages/reader/src/styles/reader-settings-shell.css");
  const GATE_CSS = read("packages/reader/src/styles/reader-gate.css");

  it("表单校验和连接异常使用警告色，模型列表与目录提示使用正文色", () => {
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-field-error")).toContain(
      "var(--biliscript-reader-warning)"
    );
    expect(ruleBlock(PROVIDERS_CSS, '.provider-editor-status[data-error="true"]')).toContain(
      "var(--biliscript-reader-warning)"
    );
    expect(ruleBlock(PROVIDERS_CSS, '.provider-editor-model-result[data-state="error"]')).toContain(
      "var(--biliscript-reader-warning)"
    );
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-catalog-error")).toContain(
      "var(--biliscript-reader-text)"
    );
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-fetch-error")).toContain(
      "var(--biliscript-reader-text)"
    );
    expect(ruleBlock(ROWS_CSS, ".provider-editor-host .ai-provider-model-error")).toContain(
      "var(--biliscript-reader-warning)"
    );
    expect(ruleBlock(SHELL_CSS, '.biliscript-set-status[data-error="true"]')).toContain(
      "var(--biliscript-reader-warning)"
    );
    expect(ruleBlock(READER_CSS, ".biliscript-reading-explain-card-state.is-error")).toContain(
      "var(--biliscript-reader-warning)"
    );
  });

  it(":user-valid / :user-invalid 严格收窄到带 required / pattern 约束的输入", () => {
    const providerValid = PROVIDERS_CSS.match(/.*:user-valid\s*\{[^}]*\}/g) ?? [];
    const providerInvalid = PROVIDERS_CSS.match(/.*:user-invalid\s*\{[^}]*\}/g) ?? [];
    expect(providerValid.length).toBeGreaterThan(0);
    expect(providerInvalid.length).toBeGreaterThan(0);
    for (const rule of [...providerValid, ...providerInvalid]) {
      expect(rule).toContain(":is([required], [pattern])");
    }

    const gateValid = GATE_CSS.match(/.*:user-valid\s*\{[^}]*\}/g) ?? [];
    const gateInvalid = GATE_CSS.match(/.*:user-invalid\s*\{[^}]*\}/g) ?? [];
    expect(gateValid.length).toBeGreaterThan(0);
    expect(gateInvalid.length).toBeGreaterThan(0);
    for (const rule of [...gateValid, ...gateInvalid]) {
      expect(rule).toContain(":is([required], [pattern])");
    }
    expect(gateInvalid[0]).toContain("var(--biliscript-reader-warning)");
  });

  it("子视图实底隔离底层头/表防 Flyme 透字叠影；底栏可折行、控件改 min-height 并支持长错换行", () => {
    expect(
      ruleBlock(
        PROVIDERS_CSS,
        ".provider-editor-dialog:has(> .provider-editor-fetch-dialog) > :is(.provider-editor-head, .provider-editor-form)"
      )
    ).toContain("visibility: hidden");
    const gateFetch = ruleBlock(GATE_CSS, ":scope#biliscript-reading-view .provider-editor-fetch-dialog");
    expect(gateFetch).toContain("background: var(--biliscript-reader-surface)");
    expect(gateFetch).toContain("backdrop-filter: none");

    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-fetch-foot")).toContain(
      "flex-wrap: wrap"
    );
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-status")).toContain(
      "overflow-wrap: anywhere"
    );
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-cancel")).toContain("min-height: 32px");
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-save")).toContain("min-height: 32px");
  });

  it("服务商编辑器仅主提交按钮使用主强调色，平台测试按钮为中性实体次级键，获取模型/模型行测试保持透明无框文字键并区分真禁用与繁忙态", () => {
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-save")).toContain("var(--biliscript-reader-accent)");
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-fetch-confirm")).toContain("var(--biliscript-reader-accent)");

    const testMatch = PROVIDERS_CSS.match(/(?:^|\n)\s*\.provider-editor-test\s*\{([^}]*)\}/);
    const testBlock = testMatch?.[1] ?? "";
    expect(testBlock, ".provider-editor-test 不应使用主强调色").not.toContain("var(--biliscript-reader-accent");
    expect(testBlock, ".provider-editor-test 应使用中性次级底色").toContain(
      "background: var(--btn-secondary-bg, var(--biliscript-reader-surface-2))"
    );
    expect(testBlock, ".provider-editor-test 应具备可见描边").toContain(
      "border: 1px solid var(--biliscript-reader-border)"
    );
    expect(testBlock, ".provider-editor-test 应使用胶囊按钮圆角").toContain("border-radius: var(--btn-radius)");

    for (const selector of [
      ".provider-editor-model-test",
      ".provider-editor-fetch"
    ]) {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const baseMatch = PROVIDERS_CSS.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
      const block = baseMatch?.[1] ?? "";
      expect(block, `${selector} 不应使用主强调色`).not.toContain("var(--biliscript-reader-accent");
      expect(block, `${selector} 应为透明无框文字键`).toContain("background: transparent");
      expect(block, `${selector} 应为透明无框文字键`).toContain("border: 0");
    }

    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-model-result[data-state=\"ok\"]::before")).toContain(
      "width: 6px"
    );
    expect(PROVIDERS_CSS).not.toContain(".provider-editor-model-badge");
    expect(PROVIDERS_CSS).not.toContain('content: "未保存"');

    expect(PROVIDERS_CSS).toMatch(/\.provider-editor-save[\s\S]*\.provider-editor-test[\s\S]*\):disabled:not\(\[aria-busy="true"\]\):not\(\[data-busy="1"\]\)/);
    expect(PROVIDERS_CSS).toContain("var(--btn-disabled-bg)");
    expect(PROVIDERS_CSS).toContain("cursor: not-allowed;");
    expect(PROVIDERS_CSS).toMatch(/\.provider-editor-model-remove[\s\S]*\):disabled:not\(\[aria-busy="true"\]\):not\(\[data-busy="1"\]\)/);
    expect(PROVIDERS_CSS).toContain("var(--btn-ghost-disabled-bg)");
    expect(PROVIDERS_CSS).toMatch(/\.provider-editor-test[\s\S]*\):is\(\[aria-busy="true"\], \[data-busy="1"\]\)/);
    expect(PROVIDERS_CSS).toContain("cursor: wait;");

    const fetchListBlock = ruleBlock(PROVIDERS_CSS, ".provider-editor-fetch-list");
    expect(fetchListBlock).toContain(
      "--select-option-radius: max(0px, calc(var(--biliscript-radius-panel) - var(--biliscript-space-sm) - 1px))"
    );
    expect(ruleBlock(PROVIDERS_CSS, ':scope:not([data-palette="editorial"]) .provider-editor-fetch-list')).toContain(
      "--select-option-radius: max(0px, calc(var(--biliscript-radius-panel) - var(--biliscript-space-sm)))"
    );
  });

  it("配置备份单选卡去框中框、筛选计数去虚线且等宽、紧凑图标小圆角、只读 MCP 标签中性化与标题排版对齐", () => {
    const modeOption = ruleBlock(ROWS_CSS, ".biliscript-config-backup-mode-option");
    expect(modeOption).toContain("border: 1px solid transparent");
    expect(modeOption).toContain("background: var(--biliscript-reader-surface-2)");
    const modeChecked = ruleBlock(ROWS_CSS, '.biliscript-config-backup-mode-option:has(input[type="radio"]:checked)');
    expect(modeChecked).toContain("border-color: transparent");
    expect(modeChecked).toContain("background: var(--biliscript-reader-accent-soft)");
    expect(ROWS_CSS).toMatch(/@scope\s*\(#biliscript-reading-view\[data-palette="editorial"\]\)[\s\S]*\.biliscript-config-backup-mode-option:has\(input\[type="radio"\]:checked\)\s*\{[^}]*border-color:\s*var\(--biliscript-reader-accent\)/);

    const modelCount = ruleBlock(ROWS_CSS, ".provider-editor-host .ai-provider-model-count");
    expect(modelCount).not.toContain("border-top");
    expect(modelCount).toContain("font-variant-numeric: tabular-nums");
    const searchItem = ruleBlock(ROWS_CSS, ".provider-editor-host .ai-provider-model-search-item");
    expect(searchItem).not.toContain("border-bottom");

    const bridgeIcon = ruleBlock(ROWS_CSS, ".biliscript-agent-bridge-icon");
    expect(bridgeIcon).toContain("border-radius: var(--biliscript-radius-sm)");
    expect(bridgeIcon).not.toContain("--biliscript-radius-panel-inner");

    const mcpReadonly = ruleBlock(ROWS_CSS, '.biliscript-agent-mcp-tool-badge[data-readonly="true"]');
    expect(mcpReadonly).toContain("background: transparent");
    expect(mcpReadonly).not.toContain("var(--biliscript-reader-accent");

    for (const [css, selector] of [
      [SHELL_CSS, ".biliscript-settings-nav-title"],
      [SHELL_CSS, ".biliscript-set-h"],
      [PROVIDERS_CSS, ".provider-editor-title"],
      [PROVIDERS_CSS, ".provider-editor-fetch-title"],
      [ROWS_CSS, ".agent-bridge-install-dialog h2"],
      [ROWS_CSS, ".agent-bridge-pair-dialog h2"]
    ] as const) {
      const block = ruleBlock(css, selector);
      expect(block, `${selector} 缺少 text-wrap: balance`).toContain("text-wrap: balance");
      expect(block, `${selector} 缺少 letter-spacing: -0.015em`).toContain("letter-spacing: -0.015em");
    }

    const divider = ruleBlock(
      SHELL_CSS,
      ".biliscript-set-card > :not([hidden], .biliscript-collapsible-trigger, .biliscript-about-brand-row, .biliscript-about-actions):has(~ :not([hidden]))"
    );
    expect(divider).toContain("border-bottom: 1px solid var(--biliscript-reader-border)");
  });

  it("弹窗与直播间伴看设置接入无框顶栏渐隐幕布、本地表面覆写与降级守卫", () => {
    const PLAYER_AI_CSS = read("apps/extension/src/entry/styles/player-ai.css");

    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-head")).toContain("border-bottom: none");
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-head::after")).toContain("--biliscript-subpage-nav-scrim-bg");
    expect(ruleBlock(PROVIDERS_CSS, '.provider-editor-head[data-biliscript-scrolled="1"]::after')).toContain("opacity: 1");
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-dialog")).toContain(
      "--biliscript-subpage-nav-scrim-bg: var(--biliscript-reader-surface)"
    );
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-fetch-dialog")).toContain(
      "--biliscript-subpage-nav-scrim-bg: var(--biliscript-reader-surface)"
    );
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-fetch-head::before")).toContain("display: none");
    expect(ruleBlock(PROVIDERS_CSS, ".provider-editor-fetch-list")).toContain(
      "scroll-padding-top: var(--biliscript-subpage-nav-scroll-pad, 80px)"
    );
    expect(PROVIDERS_CSS).toContain("html[data-biliscript-panel-resizing=\"1\"] #biliscript-reading-view .provider-editor-head::after");
    expect(PROVIDERS_CSS).toContain('#biliscript-reading-view .provider-editor-head[data-biliscript-scrolled="1"]::after');
    expect(GATE_CSS).not.toMatch(/:scope#biliscript-reading-view\s+\.provider-editor-head\s*\{[^}]*border-bottom:/);

    expect(ruleBlock(ROWS_CSS, ".agent-bridge-install-dialog")).toContain(
      "scroll-padding-top: var(--biliscript-subpage-nav-scroll-pad, 80px)"
    );
    expect(GATE_CSS).toContain("--biliscript-subpage-nav-scrim-bg: var(--biliscript-reader-popover-bg);");
    expect(GATE_CSS).toContain("--biliscript-subpage-nav-scrim-bg: var(--biliscript-surface-elevated);");

    expect(PLAYER_AI_CSS).toContain("--biliscript-subpage-nav-scrim-bg: var(--biliscript-reader-surface);");
    expect(PLAYER_AI_CSS).toContain("scroll-padding-top: var(--biliscript-subpage-nav-scroll-pad, 80px);");
    expect(PLAYER_AI_CSS).not.toContain("#biliscript-live-room-settings .biliscript-set-header-row");
  });
});
