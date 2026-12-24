import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const READER_CSS = "packages/reader/src/styles/reader.css";
const CHAT_CSS = "packages/reader/src/styles/reader-chat.css";
const INJECTOR = "apps/extension/src/shared/style-injector.ts";
const UI_RENDERER = "apps/extension/src/ui/ui-renderer.ts";
const CHAT_TAB = "apps/extension/src/reader/chat/tab.ts";

const CHAT_MARKERS = [
  "chat-hero",
  "chat-model-panel",
  "chat-thinking",
  "chat-suggestions",
  "chat-history-",
  "chat-center-error",
  "chat-timestamp-link",
  "chat-send-btn"
];

describe("对话分区 CSS 拆分（arch-slim-4/07）", () => {
  it("reader.css 不含对话分区 .chat-* 规则（守卫回流）", () => {
    const text = read(READER_CSS);
    for (const marker of CHAT_MARKERS) {
      expect(text.includes(marker), `${READER_CSS} 仍含对话分区标记 ${marker}`).toBe(false);
    }
  });

  it("reader-chat.css 持有全部对话分区标记", () => {
    const text = read(CHAT_CSS);
    for (const marker of CHAT_MARKERS) {
      expect(text.includes(marker), `${CHAT_CSS} 缺少标记 ${marker}`).toBe(true);
    }
  });

  it("壳常驻分区保留 intent 卡，滚动条由共享样式管理", () => {
    const text = read(READER_CSS);
    expect(text.includes("biliscript-reading-chat-intent")).toBe(true);
    expect(text).not.toContain("::-webkit-scrollbar");
  });

  it("style-injector 暴露对话表挂载原语与三份路径（无 onload 门控）", () => {
    const injector = read(INJECTOR);
    expect(injector).toMatch(/export function ensureReaderChatStyles/);
    expect(injector).toMatch(/entry\/styles\/reader-chat\.css/);
    const CHAT_STYLE_PATHS = [
      "entry/styles/github-markdown.css",
      "entry/styles/github-markdown-theme.css",
      "entry/styles/reader-chat.css"
    ];
    let cursor = -1;
    for (const path of CHAT_STYLE_PATHS) {
      const at = injector.indexOf(path);
      expect(at, `${INJECTOR} 缺少对话表路径 ${path}`).toBeGreaterThan(-1);
      expect(at, `${INJECTOR} 对话表路径 ${path} 顺序与 READER_CHAT_STYLE_PATHS 不符`).toBeGreaterThan(
        cursor
      );
      cursor = at;
    }
  });

  it("两个挂载点在场：setReaderScriptTab chat 分支 + chat-tab 模块顶兜底", () => {
    const renderer = read(UI_RENDERER);
    expect(renderer).toMatch(/if \(tab === "chat"\)\s*\{\s*ensureReaderChatStyles\(\);/);
    const chatTab = read(CHAT_TAB);
    expect(chatTab).toMatch(/^ensureReaderChatStyles\(\);/m);
  });
});

function extractScopeBody(cssText: string, scopeHeader: string): string {
  const start = cssText.indexOf(scopeHeader);
  if (start === -1) return "";
  const open = cssText.indexOf("{", start);
  if (open === -1) return "";
  let depth = 0;
  for (let i = open; i < cssText.length; i += 1) {
    if (cssText[i] === "{") depth += 1;
    else if (cssText[i] === "}") {
      depth -= 1;
      if (depth === 0) return cssText.slice(open + 1, i);
    }
  }
  return "";
}

describe("长回复屏外段落跳过渲染（M13）", () => {
  const BLOCKS = ["p", "h3", "h4", "h5", "h6", "ul", "ol", "pre", "table", "blockquote", "hr"];

  const findRule = (cssText: string, selector: string) =>
    (cssText.replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]+\{[^}]*\}/g) || []).find((rule) => {
      const [head, body] = rule.split("{");
      return (
        head
          .split(",")
          .map((part: string) => part.trim())
          .includes(selector) && body.includes("content-visibility: auto")
      );
    });

  it("reader-chat.css 对话区 markdown 块级容器逐块 c-v:auto + auto 记忆占位（流式消息豁免）", () => {
    const chatScope = extractScopeBody(read(CHAT_CSS), "@scope (#biliscript-reading-view .biliscript-reading-chat)");
    expect(chatScope.length).toBeGreaterThan(0);
    for (const block of BLOCKS) {
      const rule = findRule(chatScope, `.chat-msg-assistant:not(.chat-msg-streaming) ${block}`);
      expect(rule, `chat 分区缺块级 c-v 规则: ${block}`).toBeTruthy();
      expect(rule).toMatch(/contain-intrinsic-size: auto none auto \d+px;/);
    }
  });

  it("reader-chat.css 对话消息、已渲染 Mermaid 与折叠思考块启用离屏隔离，流式态与浮层展开态显式豁免", () => {
    const chatScope = extractScopeBody(read(CHAT_CSS), "@scope (#biliscript-reading-view .biliscript-reading-chat)");
    expect(chatScope.length).toBeGreaterThan(0);
    const completedMsgRule = findRule(chatScope, ".chat-msg:not(.chat-msg-streaming)");
    expect(completedMsgRule, "缺少已完成对话消息容器 c-v:auto 规则").toBeTruthy();
    expect(completedMsgRule).toMatch(/contain-intrinsic-size: auto none auto \d+px;/);

    const mermaidRule = findRule(
      chatScope,
      '.chat-msg-assistant:not(.chat-msg-streaming) .biliscript-md-mermaid[data-biliscript-mermaid="done"]'
    );
    expect(mermaidRule, "缺少已渲染 Mermaid 容器 c-v:auto 规则").toBeTruthy();
    expect(mermaidRule).toMatch(/contain-intrinsic-size: auto none auto \d+px;/);

    const collapsedThinkingRule = findRule(
      chatScope,
      ".chat-msg:not(.chat-msg-streaming) .chat-thinking.chat-thinking-collapsed"
    );
    const collapsedThoughtChainRule = findRule(
      chatScope,
      ".chat-msg:not(.chat-msg-streaming) .chat-thought-chain.chat-thought-chain-collapsed"
    );
    expect(collapsedThinkingRule, "缺少折叠思考块 c-v:auto 规则").toBeTruthy();
    expect(collapsedThoughtChainRule, "缺少折叠思维链 c-v:auto 规则").toBeTruthy();
    expect(collapsedThinkingRule).toMatch(/contain-intrinsic-size: auto none auto \d+px;/);

    const visibleRules = (chatScope.replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]+\{[^}]*\}/g) || []).filter((rule) =>
      rule.includes("content-visibility: visible")
    );
    const streamingVisible = visibleRules.find((rule) =>
      rule.includes(".chat-msg.chat-msg-streaming")
    );
    expect(streamingVisible, "缺少流式消息显式 content-visibility: visible 豁免").toBeTruthy();
    expect(streamingVisible).toContain(".chat-msg:has(");

    const findSubtitleContainerContentVisibilityViolations = (cssText: string) => {
      const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
      const containerRules = (stripped.match(/[^{}]+\{[^}]*\}/g) || []).filter((rule) =>
        /\.biliscript-reading-subtitle(?![-\w])/.test(rule.split("{")[0])
      );
      return {
        matchedCount: containerRules.length,
        violations: containerRules.filter((rule) => rule.includes("content-visibility"))
      };
    };

    const subtitleCheck = findSubtitleContainerContentVisibilityViolations(read(READER_CSS));
    expect(
      subtitleCheck.matchedCount,
      "未在 reader.css 找到 .biliscript-reading-subtitle 容器规则（防止空转通过）"
    ).toBeGreaterThan(0);
    expect(
      subtitleCheck.violations,
      "字幕列表容器 .biliscript-reading-subtitle 不得启用 content-visibility 离屏隔离（跨屏划词与页内查找边界）"
    ).toEqual([]);

    expect(
      findSubtitleContainerContentVisibilityViolations(
        ".biliscript-reading-subtitle { content-visibility: auto; }"
      ).violations
    ).toHaveLength(1);
  });

  it("reader.css 解释卡同步逐块 c-v:auto；概览条目统一为 auto 记忆 + none 宽占位", () => {
    const css = read(READER_CSS);
    for (const block of BLOCKS) {
      const rule = findRule(css, `.biliscript-reading-explain-card-answer ${block}`);
      expect(rule, `解释卡缺块级 c-v 规则: ${block}`).toBeTruthy();
      expect(rule).toMatch(/contain-intrinsic-size: auto none auto \d+px;/);
    }
    expect(css).toMatch(
      /\.biliscript-reading-item \{[^}]*contain-intrinsic-size: auto none auto var\(--biliscript-reader-item-estimate, 44px\);/s
    );
  });
});

describe("对话域分割线样式", () => {
  it("reader-chat.css 对话域 hr 覆盖 height:1px / margin:16px 0", () => {
    const chatScope = extractScopeBody(read(CHAT_CSS), "@scope (#biliscript-reading-view .biliscript-reading-chat)");
    const rule = (chatScope.replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]+\{[^}]*\}/g) || []).find((r) => {
      const [head] = r.split("{");
      return head.trim() === ".markdown-body hr";
    });
    expect(rule, `${CHAT_CSS} 缺对话域 hr 瘦身规则`).toBeTruthy();
    expect(rule).toMatch(/height: 1px;/);
    expect(rule).toContain("margin: var(--bs-gap-group) 0;");
  });

  it("解释卡域（reader.css）无 markdown-body hr 高度覆盖", () => {
    const css = read(READER_CSS).replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/\.markdown-body hr\s*\{/);
  });
});

describe("历史内容模式投影", () => {
  it("通过显式抽屉状态属性隐藏标签行和对话内容，直接切换而无透明叠字或 :has() 整子树失效", () => {
    const css = read(CHAT_CSS);
    const viewScope = extractScopeBody(css, "@scope (#biliscript-reading-view)");
    const chatScope = extractScopeBody(css, "@scope (#biliscript-reading-view .biliscript-reading-chat)");

    expect(css).not.toContain("#biliscript-reading-tab-body-chat");
    expect(viewScope).not.toContain(":has(.chat-history-popover");
    expect(viewScope).not.toContain(":has(.chat-note-draft-drawer");
    expect(chatScope).not.toContain(":scope:has(> .chat-history-popover");
    expect(chatScope).not.toContain(":scope:has(> .chat-note-draft-drawer");

    const tabsRule = (viewScope.match(/[^{}]+\{[^}]*\}/g) || []).find((r) =>
      r.includes('.biliscript-reading-script-panel[data-active-tab="chat"][data-chat-sheet-open="1"] > .biliscript-reading-tabs-row')
    );
    expect(tabsRule).toBeTruthy();
    expect(tabsRule).not.toContain(":has(");
    expect(tabsRule).not.toContain("~");
    expect(tabsRule).not.toMatch(/opacity|transition|@starting-style/);

    const contentRule = (chatScope.match(/[^{}]+\{[^}]*\}/g) || []).find(
      (r) =>
        r.includes(':scope[data-chat-active-sheet="history"] > :not(.chat-history-popover)') &&
        r.includes(':scope[data-chat-active-sheet="note-draft"] > :not(.chat-note-draft-drawer)')
    );
    expect(contentRule).toBeTruthy();
    expect(contentRule).not.toContain("~");
    expect(contentRule).not.toMatch(/opacity|transition|@starting-style/);
  });
});

describe("AI 对话工作区视觉层级、分层禁用、同心圆角与排版防抖契约（#181）", () => {
  it("模型选择面板、更多排版菜单与输入卡附件消费基于真实间距的同心圆角公式", () => {
    const css = read(CHAT_CSS).replace(/\/\*[\s\S]*?\*\//g, "");

    expect(css).toContain(
      "--chat-more-item-radius: max(var(--biliscript-radius-xs), calc(var(--biliscript-radius-lg) - var(--biliscript-space-sm) - 1px));"
    );
    expect(css).toContain(
      "--chat-more-item-radius: max(var(--biliscript-radius-xs), calc(var(--biliscript-radius-lg) - var(--biliscript-space-sm)));"
    );
    expect(css).toContain(
      "--chat-model-option-radius: max(var(--biliscript-radius-xs), calc(var(--biliscript-radius-panel) - var(--biliscript-space-md) - 1px));"
    );
    expect(css).toContain(
      "--chat-model-option-radius: max(var(--biliscript-radius-xs), calc(var(--biliscript-radius-panel) - var(--biliscript-space-md)));"
    );
    const gate = read("packages/reader/src/styles/reader-gate.css");
    const primitive = read("packages/reader/src/styles/tokens-primitive.css");
    expect(gate).toContain("--biliscript-radius-xs: var(--biliscript-primitive-radius-4);");
    expect(primitive).toContain("--biliscript-primitive-radius-4: 4px;");
    expect(css).toMatch(/\.chat-file-chip\s*\{[^}]*border-radius:\s*var\(--chat-input-inner-radius\);/s);
    expect(css).toMatch(/\.chat-image-preview,\s*\.chat-image-skeleton\s*\{[^}]*border-radius:\s*var\(--chat-input-inner-radius\);/s);
    expect(css).not.toContain("var(--biliscript-radius-panel) - 11px");
    expect(css).not.toContain("var(--biliscript-radius-lg) - 9px");
  });

  it("持久模式开关胶囊开启态弱化高饱和实线外框，实底主强调色仅保留给主确认动作", () => {
    const css = read(CHAT_CSS).replace(/\/\*[\s\S]*?\*\//g, "");

    expect(css).toMatch(
      /:is\(\s*\.chat-native-video-toggle,\s*\.chat-thinking-single-pill,\s*\.chat-web-search-pill,\s*\.chat-mcp-toggle-pill\s*\)\.is-active[^{]*\{[^}]*border-color:\s*var\(--chip-active-border,\s*transparent\);[^}]*background:\s*var\(--chip-active-bg,/s
    );
    expect(css).toMatch(
      /\.chat-tool-approval-btn-primary,\s*\.chat-note-draft-btn-primary\s*\{[^}]*background:\s*var\(--btn-primary-bg,[^}]*color:\s*var\(--btn-primary-text,/s
    );
    expect(css).toMatch(
      /\.chat-msg-edit-submit-btn\s*\{[^}]*background:\s*var\(--btn-primary-bg,[^}]*color:\s*var\(--btn-primary-text,/s
    );
    expect(css).not.toContain("--biliscript-reader-on-accent");
    expect(css).toMatch(
      /\.chat-msg-retry-subtitle-btn,\s*\.chat-msg-grant-permission-btn\s*\{[^}]*background:\s*var\(--btn-secondary-bg,/s
    );
  });

  it("实体按钮与无框图标键严格分层：真禁用态退为平底/透明与 not-allowed，繁忙态保留色相与 wait", () => {
    const css = read(CHAT_CSS).replace(/\/\*[\s\S]*?\*\//g, "");

    const solidDisabledBlock = css.match(
      /:is\([^)]*\.chat-send-btn[^)]*\):disabled:not\(\[aria-busy="true"\]\):not\(\[data-busy="1"\]\):not\(\.is-connecting\)[^\{]*\{[^}]*\}/s
    )?.[0];
    expect(solidDisabledBlock, "缺少实体按钮分层真禁用规则块").toBeTruthy();
    for (const sel of [
      ".chat-send-btn",
      ".chat-msg-edit-submit-btn",
      ".chat-tool-approval-btn",
      ".chat-note-draft-btn",
      ".chat-native-video-toggle"
    ]) {
      expect(solidDisabledBlock).toContain(sel);
    }
    expect(solidDisabledBlock).toContain("background: var(--btn-disabled-bg");
    expect(solidDisabledBlock).toContain("box-shadow: var(--btn-disabled-shadow, none);");
    expect(solidDisabledBlock).toContain("opacity: 1;");
    expect(solidDisabledBlock).toContain("cursor: not-allowed;");

    const solidBusyBlock = css.match(
      /:is\([^)]*\.chat-send-btn[^)]*\):is\(\[aria-busy="true"\],\s*\[data-busy="1"\],\s*\.is-connecting\)\s*\{[^}]*\}/s
    )?.[0];
    expect(solidBusyBlock, "缺少实体按钮繁忙锁定规则块").toBeTruthy();
    expect(solidBusyBlock).toContain("opacity: var(--btn-busy-opacity, 0.72);");
    expect(solidBusyBlock).toContain("cursor: wait;");

    const ghostChatDisabledBlock = css.match(
      /:is\([^)]*\.chat-msg-action-btn[^)]*\):disabled:not\(\[aria-busy="true"\]\):not\(\[data-busy="1"\]\):not\(\.is-loading\)[^\{]*\{[^}]*\}/s
    )?.[0];
    expect(ghostChatDisabledBlock, "缺少消息无框图标键真禁用规则块").toBeTruthy();
    expect(ghostChatDisabledBlock).toContain("background: var(--btn-ghost-disabled-bg, transparent);");
    expect(ghostChatDisabledBlock).toContain("opacity: 1;");
    expect(ghostChatDisabledBlock).toContain("cursor: not-allowed;");

    const ghostMoreDisabledBlock = css.match(
      /:is\([^)]*\.biliscript-slider-reset-btn[^)]*\):disabled\s*\{[^}]*\}/s
    )?.[0];
    expect(ghostMoreDisabledBlock, "缺少排版滑块无框重置键真禁用规则块").toBeTruthy();
    expect(ghostMoreDisabledBlock).toContain("background: var(--btn-ghost-disabled-bg, transparent);");
    expect(ghostMoreDisabledBlock).toContain("opacity: 1;");
    expect(ghostMoreDisabledBlock).toContain("cursor: not-allowed;");
  });

  it("读数防抖、历史视频帧时刻、思考链来源徽标与空态/Markdown 标题排版全部对齐", () => {
    const css = read(CHAT_CSS).replace(/\/\*[\s\S]*?\*\//g, "");

    expect(css).toMatch(
      /\.biliscript-reading-chat-more-typography \.biliscript-slider-badge\s*\{[^}]*min-width:\s*4\.5em;[^}]*font-variant-numeric:\s*tabular-nums;/s
    );
    expect(css).toMatch(
      /\.chat-video-frame-time\s*\{[^}]*font-variant-numeric:\s*tabular-nums;/s
    );
    expect(css).toMatch(
      /\.chat-source-badge\s*\{[^}]*letter-spacing:\s*0\.04em;[^}]*text-transform:\s*uppercase;/s
    );
    expect(css).toMatch(
      /\.chat-hero-title\s*\{[^}]*letter-spacing:\s*-0\.015em;[^}]*text-wrap:\s*balance;/s
    );
    expect(css).toMatch(
      /\.chat-msg-assistant h1,\s*\.chat-msg-assistant h2,\s*\.chat-msg-assistant h3[\s\S]*?text-wrap:\s*pretty;/
    );
    expect(css).toMatch(
      /\.chat-msg-assistant h1,\s*\.chat-msg-assistant h2\s*\{[^}]*letter-spacing:\s*-0\.015em;/s
    );
    expect(css).toMatch(
      /\.chat-msg-assistant h3\s*\{[^}]*letter-spacing:\s*-0\.015em;/s
    );
  });
});
