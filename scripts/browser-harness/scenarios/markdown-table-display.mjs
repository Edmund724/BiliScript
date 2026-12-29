#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import {
  DEFAULT_DIST, REPO_ROOT, CDP, artifactDir, attachPage, log, readWorkerEntry, screenshot, waitFor, withBrowser, writeEvidence
} from "../harness.mjs";

const out = artifactDir(path.join("scenarios", "markdown-table-display"));
const cssNames = [
  "tokens-primitive",
  "reader",
  "reader-gate",
  "github-markdown",
  "github-markdown-theme",
  "reader-chat",
  "reader-settings-shell",
  "reader-settings-rows",
  "table-viewer"
];
const css = cssNames
  .map((name) => readFileSync(path.join(DEFAULT_DIST, "entry", "styles", `${name}.css`), "utf8"))
  .join("\n");

const checks = [];
function record(entry) {
  checks.push(entry);
  log(`${entry.ok ? "PASS" : "FAIL"} ${entry.name}${entry.detail ? ` ${entry.detail}` : ""}`);
}

const { outputFiles } = await build({
  stdin: {
    resolveDir: REPO_ROOT,
    contents: `
      export { renderMarkdown } from "@biliscript/reader/ui/markdown";
      export { enhanceMarkdownTables, refreshMarkdownTableLayouts, setMarkdownTableWindowOpener } from "@biliscript/reader/ui/markdown-table";
      export { bindReaderScrollbars } from "@biliscript/reader/views/scroll-areas";
      export { buildSystemPagesHtml } from "@biliscript/reader/ui/settings/templates/system-pages";
    `
  },
  bundle: true,
  write: false,
  globalName: "TableHarness",
  platform: "browser"
});

async function dispatchRealClick(cdp, x, y) {
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

async function buttonCenter(cdp, selector) {
  return waitFor(`按钮中心命中 ${selector}`, () => cdp.evaluate(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)});
    const rect = button.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    return rect.width > 0 && rect.height > 0 && button.contains(hit) && { x, y };
  })()`), { timeoutMs: 3000 });
}

async function waitForTableMode(cdp, roots, mode) {
  return waitFor(`表格分段滑块对齐 ${mode}`, async () => {
    const groups = await cdp.evaluate(`${JSON.stringify(roots)}.map(selector => {
      const group = document.querySelector(selector + " .biliscript-md-table-mode-group");
      const selected = group.querySelector('[role="radio"][aria-checked="true"]');
      const indicator = group.querySelector(".biliscript-seg-indicator");
      const target = selected.getBoundingClientRect();
      const rect = indicator.getBoundingClientRect();
      return {
        selector, mode: selected.dataset.tableDisplayMode, height: group.offsetHeight,
        dx: rect.left - target.left, dw: rect.width - target.width, glass: group.dataset.segGlActive, visible: document.visibilityState,
        single: group.querySelectorAll('[aria-checked="true"], [tabindex="0"]').length === 1 && selected.tabIndex === 0,
        aligned: getComputedStyle(indicator).visibility === "visible" && rect.height > 0 &&
          Math.abs(rect.left - target.left) < 1 && Math.abs(rect.width - target.width) < 1
      };
    })`);
    if (!groups.every(group => group.mode === mode && group.single && group.aligned)) {
      throw new Error(JSON.stringify(groups));
    }
    return groups;
  }, { timeoutMs: 3000 });
}

async function checkToolbarFocus(cdp, label, key = "Tab") {
  const input = { key, code: key, windowsVirtualKeyCode: { Tab: 9, ArrowRight: 39 }[key] };
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...input });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...input });
  const focus = await cdp.evaluate(`(() => {
    const button = document.querySelector("#fixture .biliscript-md-table-tools button:focus-visible");
    if (!button) return null;
    const style = getComputedStyle(button);
    const rect = button.getBoundingClientRect();
    const shell = button.closest(".biliscript-md-table").getBoundingClientRect();
    const clearance = Math.min(rect.top - shell.top, shell.right - rect.right,
      shell.bottom - rect.bottom, rect.left - shell.left);
    return { label: button.textContent.trim() || button.ariaLabel, clearance, checked: button.ariaChecked,
      width: parseFloat(style.outlineWidth), offset: parseFloat(style.outlineOffset) };
  })()`);
  record({
    name: `表格工具栏「${label}」的键盘焦点环不被裁切`,
    ok: focus?.label === label && focus.checked !== "false" && focus.width > 0 && focus.width + focus.offset <= focus.clearance,
    focus
  });
}

await withBrowser({ muted: true, loadExtension: false }, async (ctx) => {
  const { cdp, target } = await attachPage(ctx.browser);
  ctx.cdps = [cdp];
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.setDocumentContent", {
    frameId: target.id,
    html: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${css}</style></head>
      <body data-biliscript-reader-mode="1" style="margin:0">
        <div id="biliscript-reading-view" class="open" data-palette="flyme" data-theme="light" data-biliscript-content-width="standard" style="--biliscript-script-left:0px;--biliscript-script-top:0px;--biliscript-script-width:360px;--biliscript-script-height:900px;width:360px;height:900px">
          <div class="biliscript-reading-script-panel"><div class="biliscript-reading-chat"><div class="chat-messages"><div class="chat-msg-assistant"><div class="chat-msg-assistant-body markdown-body" id="fixture"></div></div></div></div></div>
        </div>
      </body></html>`
  });
  await cdp.evaluate(outputFiles[0].text);

  await cdp.evaluate(`(() => {
    const H = window.TableHarness;
    H.bindReaderScrollbars(document.getElementById("biliscript-reading-view"));
    window.__renderTableFixture = (md, width) => {
      const view = document.getElementById("biliscript-reading-view");
      view.style.width = width + "px";
      const host = document.getElementById("fixture");
      host.innerHTML = H.renderMarkdown(md);
      H.enhanceMarkdownTables(host);
      H.refreshMarkdownTableLayouts(view);
      return host.querySelector(".biliscript-md-table");
    };
    window.__measureTableLines = (md, width) => {
      const shell = window.__renderTableFixture(md, width);
      const scroll = shell.querySelector(".biliscript-md-table-scroll");
      const range = document.createRange();
      const lines = [...shell.querySelectorAll("tbody td:first-child")].map((cell) => {
        range.selectNodeContents(cell);
        return range.getClientRects().length;
      });
      range.selectNodeContents(shell.querySelector("tbody tr:last-child td:last-child"));
      return {
        layout: shell.dataset.tableLayout,
        lines,
        lastCellLines: range.getClientRects().length,
        scrollW: scroll.scrollWidth,
        clientW: scroll.clientWidth
      };
    };
  })()`);

  const numberedMd = [
    "| # | 主题 | 说明 |",
    "| --- | --- | --- |",
    "| 12 | 挑战一：快照长链与死块 | 高频 CoW 会叠加上百代增量快照，增加读取和垃圾回收的成本。每卷和每份快照都持有扁平索引，将数据块映射到存储包。包数量或死块率超过阈值时，按块合并。 |",
    "| 13 | 挑战二：离线写块设备 | 没有虚拟机时，宿主机要在用户态响应读写请求，离线写入还要维护目录项、块分配位图、日志和页缓存的一致性。 |"
  ].join("\n");
  const numbered = await cdp.evaluate(`window.__measureTableLines(${JSON.stringify(numberedMd)}, 640)`);
  record({
    name: "自动模式长说明表的两位序号保持单行",
    ok: numbered.layout === "wrap" && numbered.lines.length === 2 && numbered.lines.every((n) => n === 1) &&
      numbered.scrollW <= numbered.clientW + 1,
    detail: `layout=${numbered.layout} lines=${numbered.lines} width=${numbered.clientW}`,
    ...numbered
  });
  await screenshot(cdp, path.join(out, "numbered-table-640-auto.png"));

  const conceptsMd = [
    "| 概念 | 说明 |",
    "| --- | --- |",
    "| Bucket | 类似顶层命名空间或账号级容器，名字全局唯一 |",
    "| Object | 一个 key、一段不可变字节、一组元数据（Content-Type、自定义 tags 等） |",
    "| Key | 就是一段字符串，例如 logs/2026/12/a.txt。目录是按前缀模拟出来的层级视图 |",
    "| 1048576 | 每个分片的字节数 |",
    "| ID | " + "abcdef0123456789".repeat(6) + " |"
  ].join("\n");
  const concepts = await cdp.evaluate(`window.__measureTableLines(${JSON.stringify(conceptsMd)}, 420)`);
  record({
    name: "自动模式下单词和独立数字保持单行，超长标识符可折行",
    ok: concepts.layout === "wrap" && concepts.lines.length === 5 && concepts.lines.every((n) => n === 1) &&
      concepts.lastCellLines > 1 && concepts.scrollW <= concepts.clientW + 1,
    detail: `layout=${concepts.layout} lines=${concepts.lines} width=${concepts.clientW}`,
    ...concepts
  });
  await screenshot(cdp, path.join(out, "concepts-table-420-auto.png"));

  const wideTextMd = [
    "| 维度 | 核心机制 | 代表方案 | 适用场景 | 主要限制 |",
    "| --- | --- | --- | --- | --- |",
    "| 视频生成 | 基于扩散模型逐帧生成像素序列，保持时空一致性 | Sora、可灵、Vidu 等长视频生成模型 | 影视预演、广告分镜、短视频创意验证 | 长时序一致性与物理规律模拟仍有挑战 |",
    "| 三维几何 | 高斯泼溅与网格重建恢复场景空间结构 | Marble、Atlas 等三维世界模型 | 空间计算、具身智能训练场、数字孪生 | 对输入视角覆盖度与算力要求较高 |",
    "| 潜空间交互 | 在压缩潜空间中学习状态转移与动作条件预测 | JEPA、Genie 系列交互世界模型 | 游戏生成、机器人策略预训练与规划 | 抽象表征的可解释性与精细控制难度 |"
  ].join("\n");

  for (const [width, mode, expectedLayout] of [
    [360, "auto", "cards"],
    [390, "wrap", "cards"],
    [1280, "auto", "wrap"],
    [1280, "wrap", "wrap"]
  ]) {
    const r = await cdp.evaluate(`(() => {
      const shell = window.__renderTableFixture(${JSON.stringify(wideTextMd)}, ${width});
      const view = document.getElementById("biliscript-reading-view");
      view.dataset.biliscriptTableDisplay = "${mode}";
      window.TableHarness.refreshMarkdownTableLayouts(view);
      const scroll = shell.querySelector(".biliscript-md-table-scroll");
      const table = shell.querySelector("table");
      const thead = shell.querySelector("thead");
      const label = shell.querySelector(".biliscript-md-table-cell-label");
      const firstTd = shell.querySelector("tbody td");
      const shellRect = shell.getBoundingClientRect();
      const tableRect = table.getBoundingClientRect();
      return {
        layout: shell.dataset.tableLayout,
        expectedLayout: "${expectedLayout}",
        shellWidth: shell.clientWidth,
        tableWidth: tableRect.width,
        scrollClient: scroll.clientWidth,
        scrollWidth: scroll.scrollWidth,
        overflowX: getComputedStyle(scroll).overflowX,
        theadDisplay: getComputedStyle(thead).display,
        labelDisplay: label ? getComputedStyle(label).display : null,
        labelFontSize: label ? parseFloat(getComputedStyle(label).fontSize) : null,
        tdVertical: getComputedStyle(firstTd).verticalAlign,
        role: scroll.getAttribute("role"),
        tabindex: scroll.getAttribute("tabindex"),
        checkedMode: shell.querySelector('[aria-checked="true"]')?.dataset.tableDisplayMode,
        labelText: label?.textContent || ""
      };
    })()`);
    const noHScroll = r.scrollWidth <= r.scrollClient + 1 && r.tableWidth <= r.shellWidth + 1;
    const ok = r.layout === expectedLayout && noHScroll && r.checkedMode === mode &&
      (expectedLayout !== "cards" || (r.theadDisplay === "none" && r.labelDisplay === "block" && r.labelFontSize >= 12 && r.labelText === "维度")) &&
      (expectedLayout !== "wrap" || (r.tdVertical === "top" && r.role === null && r.tabindex === null));
    record({ name: `文本宽表 width=${width} mode=${mode}`, ok, detail: `layout=${r.layout} table=${r.tableWidth.toFixed(1)} shell=${r.shellWidth} scrollW=${r.scrollWidth}`, ...r });
    if (width === 360 && mode === "auto") {
      await screenshot(cdp, path.join(out, "text-table-360-cards.png"));
      await checkToolbarFocus(cdp, "自动");
      await screenshot(cdp, path.join(out, "table-focus-auto.png"));
      await checkToolbarFocus(cdp, "换行", "ArrowRight");
      await checkToolbarFocus(cdp, "横滚", "ArrowRight");
      await checkToolbarFocus(cdp, "复制表格 Markdown 源码");
      await checkToolbarFocus(cdp, "展开表格");
      await screenshot(cdp, path.join(out, "table-focus-expand.png"));
    }
  }

  const matrixMd = (() => {
    const headers = Array.from({ length: 10 }, (_, i) => `Q${i + 1}`).join(" | ");
    const row = () => Array.from({ length: 10 }, (_, i) => `${(80 + i * 1.3).toFixed(1)}%`).join(" | ");
    return `| ${headers} |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n| ${row()} |\n| ${row()} |\n| ${row()} |`;
  })();

  const matrixResult = await cdp.evaluate(`(async () => {
    const shell = window.__renderTableFixture(${JSON.stringify(matrixMd)}, 360);
    document.getElementById("biliscript-reading-view").dataset.biliscriptTableDisplay = "auto";
    window.TableHarness.refreshMarkdownTableLayouts(shell);
    const scroll = shell.querySelector(".biliscript-md-table-scroll");
    const autoBefore = {
      layout: shell.dataset.tableLayout,
      hasMore: shell.getAttribute("data-table-scroll-more"),
      fadeMask: getComputedStyle(scroll).maskImage,
      role: scroll.getAttribute("role"),
      aria: scroll.getAttribute("aria-label"),
      tabindex: scroll.getAttribute("tabindex"),
      scrollW: scroll.scrollWidth,
      clientW: scroll.clientWidth
    };
    scroll.scrollLeft = scroll.scrollWidth;
    scroll.dispatchEvent(new Event("scroll"));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const afterEnd = { hasMore: shell.getAttribute("data-table-scroll-more"), fadeMask: getComputedStyle(scroll).maskImage, scrollLeft: scroll.scrollLeft };
    scroll.scrollLeft = 0;
    scroll.dispatchEvent(new Event("scroll"));

    shell.querySelector('[data-table-display-mode="wrap"]').click();
    const wrapOverride = {
      layout: shell.dataset.tableLayout,
      override: shell.dataset.tableDisplayOverride,
      scrollW: scroll.scrollWidth,
      clientW: scroll.clientWidth,
      role: scroll.getAttribute("role")
    };

    document.getElementById("biliscript-reading-view").dataset.biliscriptTableDisplay = "scroll";
    window.TableHarness.refreshMarkdownTableLayouts(document.getElementById("biliscript-reading-view"));
    const afterGlobalScroll = shell.dataset.tableLayout;

    shell.querySelector('[data-table-display-mode="auto"]').click();
    const backAuto = { layout: shell.dataset.tableLayout, override: shell.dataset.tableDisplayOverride };
    return { autoBefore, afterEnd, wrapOverride, afterGlobalScroll, backAuto };
  })()`);
  const matrixOk =
    matrixResult.autoBefore.layout === "scroll" &&
    matrixResult.autoBefore.scrollW > matrixResult.autoBefore.clientW &&
    matrixResult.autoBefore.hasMore === "1" &&
    matrixResult.autoBefore.fadeMask.includes("linear-gradient") &&
    matrixResult.autoBefore.role === "region" &&
    matrixResult.autoBefore.aria === "表格，可横向滚动" &&
    matrixResult.autoBefore.tabindex === "0" &&
    matrixResult.afterEnd.hasMore === null &&
    matrixResult.afterEnd.fadeMask === "none" &&
    matrixResult.wrapOverride.layout === "cards" &&
    matrixResult.wrapOverride.scrollW <= matrixResult.wrapOverride.clientW + 1 &&
    matrixResult.wrapOverride.role === null &&
    matrixResult.afterGlobalScroll === "cards" &&
    matrixResult.backAuto.layout === "scroll" &&
    matrixResult.backAuto.override === "auto";
  record({ name: "数值矩阵 auto 横滚与渐隐/滚到底消失/单表覆盖与全局优先级", ok: matrixOk });
  await cdp.evaluate(`(() => {
    const shell = document.querySelector("#fixture .biliscript-md-table");
    shell.querySelector('[data-table-display-mode="auto"]').click();
  })()`);
  await screenshot(cdp, path.join(out, "matrix-360-auto-scroll.png"));

  const preFixtureMd = [
    "| 名称 | 示例 |",
    "| --- | --- |",
    "| 长串 | https://example.com/a/very/long/unbroken/path/segment/that/should/wrap/inside/a/narrow/table/cell/without/overflowing |",
    "| 代码 | " + String.fromCharCode(96, 96, 96) + "\nconst answer = computeSomethingWithAVeryLongIdentifierName(42);\n" + String.fromCharCode(96, 96, 96) + " |"
  ].join("\n");
  const preResult = await cdp.evaluate(`(() => {
    const md = ${JSON.stringify(preFixtureMd)};
    const shell = window.__renderTableFixture(md, 320);
    shell.querySelector('[data-table-display-mode="wrap"]').click();
    const table = shell.querySelector("table");
    const pre = shell.querySelector("pre");
    const scroll = shell.querySelector(".biliscript-md-table-scroll");
    return {
      layout: shell.dataset.tableLayout,
      tableWidth: table.getBoundingClientRect().width,
      shellWidth: shell.getBoundingClientRect().width,
      scrollW: scroll.scrollWidth,
      clientW: scroll.clientWidth,
      preWrap: pre ? getComputedStyle(pre).overflowWrap : "no-pre"
    };
  })()`);
  record({
    name: "窄容器超长 token 强制换行且块级代码例外",
    ok: preResult.scrollW <= preResult.clientW + 1 && preResult.tableWidth <= preResult.shellWidth + 1 && preResult.preWrap !== "anywhere",
    ...preResult
  });

  const contentWidthResult = await cdp.evaluate(`(() => {
    const view = document.getElementById("biliscript-reading-view");
    view.style.width = "1280px";
    view.dataset.biliscriptContentWidth = "standard";
    const host = document.getElementById("fixture");
    host.innerHTML = window.TableHarness.renderMarkdown(${JSON.stringify(wideTextMd)});
    window.TableHarness.enhanceMarkdownTables(host);
    const stdW = host.querySelector(".biliscript-md-table").clientWidth;
    view.dataset.biliscriptContentWidth = "fill";
    const fillW = host.querySelector(".biliscript-md-table").clientWidth;
    view.dataset.biliscriptContentWidth = "standard";
    return { stdW, fillW };
  })()`);
  record({
    name: "正文表格服从 readerContentWidth standard/fill",
    ok: contentWidthResult.fillW > contentWidthResult.stdW + 100,
    ...contentWidthResult
  });

  const hostPointerEvents = await cdp.evaluate(`(() => {
    const view = document.getElementById("biliscript-reading-view");
    view.dataset.biliscriptTableDisplay = "scroll";
    window.__renderTableFixture(${JSON.stringify(wideTextMd)}, 360);
    return getComputedStyle(view).pointerEvents;
  })()`);
  const expandCenter = await buttonCenter(cdp, "#fixture .biliscript-md-table-expand");
  await dispatchRealClick(cdp, expandCenter.x, expandCenter.y);
  await cdp.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);

  const dialogMetrics = await cdp.evaluate(`(() => {
    const view = document.getElementById("biliscript-reading-view");
    const dialog = view.querySelector("dialog.biliscript-md-table-dialog");
    if (!dialog) return { missing: true };
    const rect = dialog.getBoundingClientRect();
    const card = dialog.querySelector(".biliscript-md-table-dialog-card").getBoundingClientRect();
    const scrollBtn = dialog.querySelector('[data-table-display-mode="scroll"]');
    const closeBtn = dialog.querySelector(".biliscript-md-table-dialog-close");
    const sr = scrollBtn.getBoundingClientRect();
    const cr = closeBtn.getBoundingClientRect();
    const scrollCenter = { x: sr.left + sr.width / 2, y: sr.top + sr.height / 2 };
    const closeCenter = { x: cr.left + cr.width / 2, y: cr.top + cr.height / 2 };
    const hitScroll = document.elementFromPoint(scrollCenter.x, scrollCenter.y);
    const hitClose = document.elementFromPoint(closeCenter.x, closeCenter.y);
    return {
      opened: dialog.open,
      dialogPointerEvents: getComputedStyle(dialog).pointerEvents,
      vw: window.innerWidth,
      vh: window.innerHeight,
      rect: { width: rect.width, height: rect.height },
      card: { left: card.left, right: card.right, top: card.top, bottom: card.bottom, width: card.width, height: card.height },
      scrollBtnHit: Boolean(hitScroll && scrollBtn.contains(hitScroll)),
      closeBtnHit: Boolean(hitClose && closeBtn.contains(hitClose)),
      scrollCenter,
      closeCenter
    };
  })()`);

  await dispatchRealClick(cdp, dialogMetrics.scrollCenter.x, dialogMetrics.scrollCenter.y);
  const afterModeClick = await cdp.evaluate(`(() => {
    const view = document.getElementById("biliscript-reading-view");
    const shell = document.querySelector("#fixture .biliscript-md-table");
    const dialog = view.querySelector("dialog.biliscript-md-table-dialog");
    return {
      sourceLayoutAfterViewerSwitch: shell?.dataset.tableLayout ?? null,
      viewerLayoutAfterSwitch: dialog?.querySelector(".biliscript-md-table")?.dataset.tableLayout ?? null
    };
  })()`);

  await screenshot(cdp, path.join(out, "dialog-1280-centered.png"));

  await dispatchRealClick(cdp, dialogMetrics.closeCenter.x, dialogMetrics.closeCenter.y);
  await cdp.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  const afterCloseClick = await cdp.evaluate(`(() => {
    const view = document.getElementById("biliscript-reading-view");
    const expand = document.querySelector("#fixture .biliscript-md-table-expand");
    return {
      removedAfterClose: !view.querySelector("dialog.biliscript-md-table-dialog"),
      activeIsExpand: document.activeElement === expand
    };
  })()`);

  const shortMd = "| 级别 | 做法 | 判定标志 |\n| --- | --- | --- |\n| L1 | 搜索 | 完成 |";
  await cdp.evaluate(`(() => {
    document.getElementById("biliscript-reading-view").dataset.biliscriptTableDisplay = "auto";
    window.__renderTableFixture(${JSON.stringify(shortMd)}, 360);
  })()`);
  const shortExpand = await buttonCenter(cdp, "#fixture .biliscript-md-table-expand");
  await dispatchRealClick(cdp, shortExpand.x, shortExpand.y);
  await cdp.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  const backdropPoint = await cdp.evaluate(`(() => {
    const card = document.querySelector("dialog.biliscript-md-table-dialog .biliscript-md-table-dialog-card").getBoundingClientRect();
    const shell = document.querySelector("dialog.biliscript-md-table-dialog .biliscript-md-table");
    const x = card.left / 2;
    const y = window.innerHeight / 2;
    return { x, y, width: card.width, layout: shell.dataset.tableLayout,
      centered: Math.abs(card.left + card.right - window.innerWidth) <= 2,
      hit: document.elementFromPoint(x, y) === shell.closest("dialog") };
  })()`);
  record({
    name: "短表弹窗按内容收窄、居中并保留平铺布局",
    ok: backdropPoint.width < dialogMetrics.vw / 2 && backdropPoint.layout === "wrap" && backdropPoint.centered && backdropPoint.hit,
    ...backdropPoint
  });
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  const roots = ["#fixture", "dialog.biliscript-md-table-dialog"];
  const initial = await waitForTableMode(cdp, roots, "auto");
  const autoPoint = await buttonCenter(cdp, 'dialog.biliscript-md-table-dialog [data-table-display-mode="auto"]');
  const scrollPoint = await buttonCenter(cdp, 'dialog.biliscript-md-table-dialog [data-table-display-mode="scroll"]');
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...autoPoint, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...scrollPoint, button: "left", buttons: 1 });
  const preview = await cdp.evaluate(`document.querySelector('dialog .is-seg-preview')?.dataset.tableDisplayMode`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...scrollPoint, button: "left", clickCount: 1 });
  const slides = await waitForTableMode(cdp, roots, "scroll");
  record({
    name: "弹窗从自动拖到横滚，正文与弹窗的分段滑块同步对齐选项",
    ok: preview === "scroll" && slides.every(group => group.height === 32),
    initial, preview, slides
  });
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await dispatchRealClick(cdp, backdropPoint.x, backdropPoint.y);
  await cdp.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  const closedByBackdrop = await cdp.evaluate(`!document.querySelector("dialog.biliscript-md-table-dialog")`);

  const tallRows = Array.from({ length: 30 }, (_, i) => `| 项目 ${i + 1} | 关键过程记录第 ${i + 1} 行内容用于验证长表格滚动 | 学到什么与结局说明 ${i + 1} |`).join("\n");
  const tallMd = `| 产品 | 关键过程 | 学到什么 / 结局 |\n| --- | --- | --- |\n${tallRows}`;
  await cdp.evaluate(`void window.__renderTableFixture(${JSON.stringify(tallMd)}, 360)`);
  const tallExpand = await buttonCenter(cdp, "#fixture .biliscript-md-table-expand");
  await dispatchRealClick(cdp, tallExpand.x, tallExpand.y);
  const tallDialogCheck = await waitFor("长表 dialog 覆盖滚动条挂载", async () => {
    return cdp.evaluate(`(() => {
      const dialog = document.querySelector("dialog.biliscript-md-table-dialog");
      if (!dialog) return null;
      const cardEl = dialog.querySelector(".biliscript-md-table-dialog-card");
      const body = dialog.querySelector(".biliscript-md-table-dialog-body");
      const railY = cardEl?.querySelector(':scope > span[data-biliscript-rail="y"]');
      if (!cardEl || !body || !railY) return null;
      const card = cardEl.getBoundingClientRect();
      const railRect = railY.getBoundingClientRect();
      return {
        cardHeight: card.height,
        vh: window.innerHeight,
        bodyScrollable: body.scrollHeight > body.clientHeight + 20,
        hasOverlayScrollAttr: body.hasAttribute("data-biliscript-scrollarea"),
        nativeBarZeroWidth: body.offsetWidth - body.clientWidth === 0,
        hasOverlayRailY: true,
        railInsideCardRight: railRect.right <= card.right + 1 && railRect.left >= card.right - 20
      };
    })()`);
  }, { timeoutMs: 2000 });
  await screenshot(cdp, path.join(out, "dialog-1280-tall-scroll.png"));
  await cdp.evaluate(`(() => {
    const d = document.querySelector("dialog.biliscript-md-table-dialog");
    if (d) { d.close(); d.remove(); }
  })()`);

  const verticalCenterDiff = Math.abs(dialogMetrics.card.top - (dialogMetrics.vh - dialogMetrics.card.bottom));
  const horizontalCenterDiff = Math.abs(dialogMetrics.card.left - (dialogMetrics.vw - dialogMetrics.card.right));
  const dialogOk =
    hostPointerEvents === "none" &&
    dialogMetrics.opened === true &&
    dialogMetrics.dialogPointerEvents === "auto" &&
    dialogMetrics.scrollBtnHit === true &&
    dialogMetrics.closeBtnHit === true &&
    Math.abs(dialogMetrics.rect.width - dialogMetrics.vw) <= 1 &&
    Math.abs(dialogMetrics.rect.height - dialogMetrics.vh) <= 1 &&
    dialogMetrics.card.width > 1100 &&
    dialogMetrics.card.height < dialogMetrics.vh * 0.6 &&
    verticalCenterDiff <= 2 &&
    horizontalCenterDiff <= 2 &&
    afterModeClick.sourceLayoutAfterViewerSwitch === "scroll" &&
    afterModeClick.viewerLayoutAfterSwitch === "scroll" &&
    afterCloseClick.removedAfterClose === true &&
    afterCloseClick.activeIsExpand === true &&
    closedByBackdrop === true &&
    tallDialogCheck.cardHeight <= tallDialogCheck.vh - 40 &&
    tallDialogCheck.bodyScrollable === true &&
    tallDialogCheck.hasOverlayScrollAttr === true &&
    tallDialogCheck.nativeBarZeroWidth === true &&
    tallDialogCheck.hasOverlayRailY === true &&
    tallDialogCheck.railInsideCardRight === true;
  record({
    name: "页内表格 dialog 真实鼠标命中/居中自适应高度/遮罩关闭与长表滚动",
    ok: dialogOk,
    hostPointerEvents,
    dialogMetrics,
    verticalCenterDiff,
    horizontalCenterDiff,
    afterModeClick,
    afterCloseClick,
    closedByBackdrop,
    tallDialogCheck
  });

  const modalSpecs = [
    { className: "chat-image-viewer", closeClass: "chat-image-viewer-close" },
    { className: "chat-text-viewer", closeClass: "chat-text-viewer-close" },
    { className: "biliscript-cmd-palette", closeClass: "biliscript-cmd-close" },
    { className: "biliscript-md-svg-dialog", closeClass: "biliscript-md-svg-dialog-close" }
  ];
  const siblingModalResults = [];
  for (const spec of modalSpecs) {
    const prepared = await cdp.evaluate(`(() => {
      const view = document.getElementById("biliscript-reading-view");
      const dialog = document.createElement("dialog");
      dialog.className = ${JSON.stringify(spec.className)};
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = ${JSON.stringify(spec.closeClass)};
      btn.textContent = "关闭";
      btn.style.minWidth = "32px";
      btn.style.minHeight = "32px";
      window.__siblingModalClicked = false;
      btn.addEventListener("click", () => {
        window.__siblingModalClicked = true;
      });
      dialog.appendChild(btn);
      view.appendChild(dialog);
      dialog.showModal();
      const r = btn.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      return {
        className: ${JSON.stringify(spec.className)},
        dialogPointerEvents: getComputedStyle(dialog).pointerEvents,
        btnHit: Boolean(hit && btn.contains(hit)),
        cx,
        cy
      };
    })()`);
    await dispatchRealClick(cdp, prepared.cx, prepared.cy);
    const clicked = await cdp.evaluate(`(() => {
      const ok = Boolean(window.__siblingModalClicked);
      const d = document.querySelector("dialog." + ${JSON.stringify(spec.className)});
      if (d) { d.close(); d.remove(); }
      return ok;
    })()`);
    siblingModalResults.push({ ...prepared, clicked });
  }
  const siblingModalsOk =
    siblingModalResults.length === modalSpecs.length &&
    siblingModalResults.every((item) => item.dialogPointerEvents === "auto" && item.btnHit && item.clicked);
  record({
    name: "同宿主 #biliscript-reading-view 下其余模态 dialog（图片/文本/命令面板/矢量图）真实鼠标可点",
    ok: siblingModalsOk,
    siblingModalResults
  });

  const settingsCheck = await cdp.evaluate(`(() => {
    const host = document.createElement("div");
    host.innerHTML = window.TableHarness.buildSystemPagesHtml("2 空格", () => "");
    const seg = host.querySelector("#readerTableDisplay");
    const widthSeg = host.querySelector("#readerContentWidth");
    if (!seg || !widthSeg) return { seg: Boolean(seg), widthSeg: Boolean(widthSeg) };
    const values = [...seg.querySelectorAll("button")].map((b) => b.dataset.value);
    const label = seg.closest(".biliscript-set-row")?.querySelector(".biliscript-set-label")?.textContent;
    const settingKey = seg.closest("[data-setting-key]")?.dataset.settingKey;
    const allRows = [...host.querySelectorAll(".biliscript-set-row")];
    return {
      seg: true,
      values,
      label,
      settingKey,
      afterContentWidth: allRows.indexOf(seg.closest(".biliscript-set-row")) > allRows.indexOf(widthSeg.closest(".biliscript-set-row"))
    };
  })()`);
  record({
    name: "设置页外观「表格显示」分段项与位置",
    ok: settingsCheck.seg && JSON.stringify(settingsCheck.values) === JSON.stringify(["auto", "wrap", "scroll"]) &&
      settingsCheck.label === "表格显示" && settingsCheck.settingKey === "appearance.tableDisplay" && settingsCheck.afterContentWidth,
    ...settingsCheck
  });

  await writeEvidence(out, { part: "reader-layout", checks });
  if (checks.some((entry) => !entry.ok)) process.exitCode = 1;
});

if (!process.exitCode) {
  const pageViewerScript = readFileSync(path.join(DEFAULT_DIST, "general", "page-table-viewer.js"), "utf8");
  const pageViewerCssTexts = [
    "tokens-primitive",
    "reader-gate",
    "github-markdown",
    "github-markdown-theme",
    "reader-chat"
  ].map((name) => readFileSync(path.join(DEFAULT_DIST, "entry", "styles", `${name}.css`), "utf8"));

  await withBrowser({ muted: true, loadExtension: false }, async (ctx) => {
    const { cdp } = await attachPage(ctx.browser);
    ctx.cdps = [cdp];
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    await cdp.evaluate(`(() => {
      document.documentElement.lang = "zh-CN";
      document.head.innerHTML = "<style>body{margin:0;background:#fafafa;color:#111;font-size:28px;} table{display:block !important;color:rgb(255,0,0) !important;} dialog{background:rgb(0,255,0) !important;}</style>";
      document.body.innerHTML = "<main><h1>Host Page</h1><p>Content behind modal</p></main>";
      window.__sentMessages = [];
      window.chrome = {
        runtime: {
          sendMessage(msg, cb) {
            window.__sentMessages.push(msg);
            if (typeof cb === "function") cb({ ok: true });
          }
        }
      };
    })()`);
    await cdp.evaluate(pageViewerScript);

    const wideTableHtml = `<table><thead><tr><th>阶段</th><th>核心指标与方案说明</th><th>跨端策略与实现细节</th><th>交互一致性要求</th><th>风险与边界约束</th></tr></thead><tbody><tr><td>1</td><td>对比网页视口宽度与原生侧边栏宽度，选更宽一侧展开避免窄卡片化</td><td>视频文摘、通用对话、独立窗口统一复用同一套裁决与隔离宿主</td><td>自动/换行/横滚三态切换实时回写原表，复制源码一致</td><td>受限页或双侧过窄自动降级全屏独立窗口，不局限于窄侧栏</td></tr><tr><td>2</td><td>使用隔离 Shadow DOM 宿主承载全视口表格查看器，零宿主样式污染</td><td>按需加载轻量脚本与已构样式文本，免重复打包 CSS 体积</td><td>居中自适应高度、覆盖滚动条与遮罩点击防拖选误关</td><td>关闭即移除宿主节点，不搬移不修改任何宿主页面 DOM</td></tr></tbody></table>`;

    const opened = await cdp.evaluate(`(() => {
      return window.__BILISCRIPT_PAGE_TABLE_VIEWER__.open({
        owner: "harness-owner",
        html: ${JSON.stringify(wideTableHtml)},
        mode: "auto",
        theme: "dark",
        palette: "flyme",
        fontSizeScale: 100,
        reduceTransparency: false,
        cssTexts: ${JSON.stringify(pageViewerCssTexts)}
      });
    })()`);
    await cdp.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);

    const metrics = await cdp.evaluate(`(() => {
      const host = document.documentElement.querySelector("[data-biliscript-table-viewer-host]");
      const sr = host?.shadowRoot;
      const root = sr?.querySelector(".biliscript-table-viewer-shadow-root");
      const dialog = sr?.querySelector("dialog.biliscript-md-table-dialog");
      const card = sr?.querySelector(".biliscript-md-table-dialog-card");
      const table = sr?.querySelector("table");
      const shell = sr?.querySelector(".biliscript-md-table");
      const scrollBtn = sr?.querySelector('[data-table-display-mode="scroll"]');
      const copyBtn = sr?.querySelector(".biliscript-md-graphic-copy");
      const closeBtn = sr?.querySelector(".biliscript-md-table-dialog-close");
      if (!host || !sr || !root || !dialog || !card || !table || !shell || !scrollBtn || !copyBtn || !closeBtn) return { missing: true };
      const cardRect = card.getBoundingClientRect();
      const scrollRect = scrollBtn.getBoundingClientRect();
      const copyRect = copyBtn.getBoundingClientRect();
      const closeRect = closeBtn.getBoundingClientRect();
      return {
        opened: dialog.open,
        theme: root.getAttribute("data-theme"),
        layout: shell.dataset.tableLayout,
        tableDisplay: getComputedStyle(table).display,
        tableColor: getComputedStyle(table).color,
        dialogBg: getComputedStyle(dialog).backgroundColor,
        copyWidth: copyRect.width,
        copyHeight: copyRect.height,
        copyBg: getComputedStyle(copyBtn).backgroundColor,
        cardWidth: cardRect.width,
        centeredX: Math.abs(cardRect.left + cardRect.right - window.innerWidth) <= 2,
        centeredY: Math.abs(cardRect.top + cardRect.bottom - window.innerHeight) <= 2,
        scrollCenter: { x: scrollRect.left + scrollRect.width / 2, y: scrollRect.top + scrollRect.height / 2 },
        closeCenter: { x: closeRect.left + closeRect.width / 2, y: closeRect.top + closeRect.height / 2 }
      };
    })()`);

    await screenshot(cdp, path.join(out, "page-shadow-viewer-dark.png"));

    await dispatchRealClick(cdp, metrics.scrollCenter.x, metrics.scrollCenter.y);
    await cdp.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const afterMode = await cdp.evaluate(`(() => {
      const host = document.documentElement.querySelector("[data-biliscript-table-viewer-host]");
      return {
        layout: host?.shadowRoot?.querySelector(".biliscript-md-table")?.dataset.tableLayout ?? null,
        messages: window.__sentMessages
      };
    })()`);

    const reused = await cdp.evaluate(`(() => {
      const ok = window.__BILISCRIPT_PAGE_TABLE_VIEWER__.open({
        owner: "harness-owner",
        html: "<table><thead><tr><th>复用</th></tr></thead><tbody><tr><td>无重复CSS</td></tr></tbody></table>",
        mode: "wrap",
        theme: "light",
        palette: "editorial",
        fontSizeScale: 100,
        reduceTransparency: false,
        cssTexts: []
      });
      const hosts = document.documentElement.querySelectorAll("[data-biliscript-table-viewer-host]").length;
      const root = document.documentElement.querySelector("[data-biliscript-table-viewer-host]")?.shadowRoot?.querySelector(".biliscript-table-viewer-shadow-root");
      const closeRect = root?.querySelector(".biliscript-md-table-dialog-close")?.getBoundingClientRect();
      return {
        ok,
        hosts,
        theme: root?.getAttribute("data-theme"),
        palette: root?.getAttribute("data-palette"),
        closeCenter: closeRect ? { x: closeRect.left + closeRect.width / 2, y: closeRect.top + closeRect.height / 2 } : null
      };
    })()`);

    await dispatchRealClick(cdp, reused.closeCenter.x, reused.closeCenter.y);
    await cdp.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const removedAfterClose = await cdp.evaluate(`!document.documentElement.querySelector("[data-biliscript-table-viewer-host]")`);

    const colorText = metrics.tableColor || "";
    const oklchMatch = colorText.match(/oklch\(\s*([\d.]+)/i);
    const rgbNums = colorText.match(/^rgba?\(/i) ? (colorText.match(/\d+/g)?.map(Number) ?? []) : [];
    const tableTextBright =
      (oklchMatch ? Number(oklchMatch[1]) > 0.75 : false) ||
      (rgbNums.length >= 3 && rgbNums[0] > 180 && rgbNums[1] > 180 && rgbNums[2] > 180);
    const pageViewerOk =
      opened === true &&
      metrics.opened === true &&
      metrics.theme === "dark" &&
      metrics.layout === "wrap" &&
      metrics.tableDisplay === "table" &&
      tableTextBright &&
      metrics.dialogBg === "rgba(0, 0, 0, 0)" &&
      Math.abs(metrics.copyWidth - 32) <= 1 &&
      Math.abs(metrics.copyHeight - 32) <= 1 &&
      metrics.copyBg === "rgba(0, 0, 0, 0)" &&
      metrics.cardWidth > 950 &&
      metrics.centeredX === true &&
      metrics.centeredY === true &&
      afterMode.layout === "scroll" &&
      afterMode.messages.some((m) => m.type === "biliscript-page-table-viewer-mode" && m.owner === "harness-owner" && m.mode === "scroll") &&
      reused.ok === true &&
      reused.hosts === 1 &&
      reused.theme === "light" &&
      reused.palette === "editorial" &&
      removedAfterClose === true;

    record({
      name: "网页侧 Shadow DOM 表格查看器：强样式隔离/宽表平铺/模式回写/缓存复用/关闭零残留",
      ok: pageViewerOk,
      detail: `cardW=${Math.round(metrics.cardWidth)} layout=${metrics.layout}->${afterMode.layout} hosts=${reused.hosts} removed=${removedAfterClose}`,
      metrics,
      afterMode,
      reused,
      removedAfterClose
    });
    await writeEvidence(out, { part: "page-shadow-viewer", checks });
    if (!pageViewerOk) process.exitCode = 1;
  });
}

if (!process.exitCode) {
  const viewerBundle = await build({
    stdin: {
      resolveDir: REPO_ROOT,
      contents: `
        import { openSidePanelTableViewer } from "./apps/extension/src/reader/table-viewer-window";
        window.__tableViewerWindowHarness = { openSidePanelTableViewer };
      `
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    define: { __BILISCRIPT_TARGET__: '"chromium"' }
  });

  await withBrowser({ muted: true, loadExtension: true, headless: false, viewport: { width: 1280, height: 860 } }, async (ctx) => {
    ctx.cdps = [];
    const browserCdp = await CDP.connect(ctx.browser.version.webSocketDebuggerUrl);
    ctx.cdps.push(browserCdp);
    const { suffix } = readWorkerEntry(DEFAULT_DIST);
    const version = await waitFor("本扩展 service worker target", async () => {
      const res = await browserCdp.send("Target.getTargets");
      return res.targetInfos.find((t) => t.type === "service_worker" && t.url.endsWith(suffix));
    });
    const extId = new URL(version.url).hostname;
    if (!extId) throw new Error("未找到扩展 ID");

    const created = await browserCdp.send("Target.createTarget", { url: `chrome-extension://${extId}/onboarding.html` });
    const sourceWs = await waitFor("源扩展页 CDP 地址", async () => {
      const list = await (await fetch(`http://127.0.0.1:${ctx.browser.port}/json/list`)).json();
      const hit = list.find((t) => t.id === created.targetId && t.webSocketDebuggerUrl);
      return hit ? hit.webSocketDebuggerUrl : null;
    });
    const cdp = await CDP.connect(sourceWs);
    ctx.cdps.push(cdp);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await waitFor("源扩展页加载", async () => {
      try {
        return (await cdp.evaluate("document.readyState !== 'loading' && location.pathname === '/onboarding.html'"));
      } catch {
        return false;
      }
    });
    await cdp.evaluate(viewerBundle.outputFiles[0].text);

    const tableHtml = `<table><thead><tr><th>指标</th><th>说明</th></tr></thead><tbody><tr><td>窗口验证</td><td>原生侧边栏独立窗口快照内容</td></tr></tbody></table>`;
    await cdp.evaluate(`(() => {
      window.__viewerModes = [];
      window.__openViewerResult = window.__tableViewerWindowHarness.openSidePanelTableViewer(
        { tableHtml: ${JSON.stringify(tableHtml)}, mode: "wrap" },
        (mode) => window.__viewerModes.push(mode)
      );
    })()`);

    const viewerTarget = await waitFor("独立查看窗口页面出现", async () => {
      const list = await (await fetch(`http://127.0.0.1:${ctx.browser.port}/json/list`)).json();
      return list.find((t) => t.type === "page" && t.url.includes("table-viewer.html"));
    });
    const viewerCdp = await CDP.connect(viewerTarget.webSocketDebuggerUrl);
    ctx.cdps.push(viewerCdp);
    await viewerCdp.send("Runtime.enable");
    await viewerCdp.send("Page.enable");
    await viewerCdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await viewerCdp.send("Page.bringToFront");

    const openResult = await waitFor("openSidePanelTableViewer 返回 true", async () => {
      const done = await cdp.evaluate("window.__openViewerDone === true");
      if (!done) {
        await cdp.evaluate(`window.__openViewerResult.then((v) => { window.__openViewerResolved = v; window.__openViewerDone = true; })`);
        return null;
      }
      return cdp.evaluate("window.__openViewerResolved");
    });

    const viewerState = await waitFor("查看窗口进入全屏且表格已渲染", async () => {
      return viewerCdp.evaluate(`(async () => {
        const w = await chrome.windows.getCurrent();
        const table = document.querySelector("#biliscriptTableViewerBody table");
        return w.state === "fullscreen" && table ? { state: w.state, width: window.innerWidth, height: window.innerHeight, windowId: w.id } : null;
      })()`).catch(() => null);
    }, { timeoutMs: 15000 });

    const viewerRoots = [".biliscript-table-viewer-toolbar"];
    await waitForTableMode(viewerCdp, viewerRoots, "wrap");
    await screenshot(viewerCdp, path.join(out, "native-viewer-window-fullscreen.png"));

    const scrollPoint = await buttonCenter(viewerCdp, '.biliscript-table-viewer-toolbar [data-table-display-mode="scroll"]');
    await dispatchRealClick(viewerCdp, scrollPoint.x, scrollPoint.y);
    const [viewerMode] = await waitForTableMode(viewerCdp, viewerRoots, "scroll");
    const modeSynced = await waitFor("查看窗口模式回写源页", async () => {
      const modes = await cdp.evaluate("window.__viewerModes");
      return modes.includes("scroll") ? modes : null;
    });
    const sourceOverrideApplied = await viewerCdp.evaluate(`document.querySelector('.biliscript-table-viewer-body .biliscript-md-table')?.dataset.tableLayout`);
    const closeSvgRendered = await viewerCdp.evaluate(`(() => {
      const el = document.getElementById('biliscriptTableViewerClose')?.querySelector('svg');
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return Math.abs(r.width - 16) < 1 && Math.abs(r.height - 16) < 1;
    })()`);
    const viewerOverlayScrollOk = await viewerCdp.evaluate(`(() => {
      const bodyEl = document.getElementById('biliscriptTableViewerBody');
      return Boolean(bodyEl && bodyEl.hasAttribute('data-biliscript-scrollarea') && bodyEl.offsetWidth === bodyEl.clientWidth);
    })()`);

    const reuseResult = await cdp.evaluate(`(async () => {
      await window.__tableViewerWindowHarness.openSidePanelTableViewer(
        { tableHtml: '<table><thead><tr><th>复用</th></tr></thead><tbody><tr><td>第二次打开</td></tr></tbody></table>', mode: 'auto' },
        () => {}
      );
      const all = await chrome.windows.getAll({ populate: true });
      return all.filter((w) => (w.tabs || []).some((t) => (t.url || '').includes('table-viewer.html'))).map((w) => w.id);
    })()`);

    const winBeforeEsc = viewerState.windowId;
    await cdp.evaluate(`chrome.windows.update(${winBeforeEsc}, { focused: true }).then(() => true)`);
    await waitForTableMode(viewerCdp, viewerRoots, "auto");
    await viewerCdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }).catch(() => {});
    await viewerCdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }).catch(() => {});

    const escOutcome = await waitFor("Esc 后查看窗口状态变化", async () => {
      return cdp.evaluate(`(async () => {
        try {
          const w = await chrome.windows.get(${winBeforeEsc});
          return { exists: true, state: w.state };
        } catch {
          return { exists: false };
        }
      })()`).then((s) => (s.exists && s.state === "fullscreen" ? null : s));
    }, { timeoutMs: 5000 }).catch(() => ({ timeout: true }));

    let closedAfterExitFullscreen = null;
    if (escOutcome.exists && escOutcome.state !== "fullscreen") {
      closedAfterExitFullscreen = await waitFor("窗口退出全屏后由回落兜底关闭", async () => {
        try {
          await cdp.evaluate(`chrome.windows.get(${winBeforeEsc})`);
          return null;
        } catch {
          return true;
        }
      }, { timeoutMs: 5000 }).catch(() => false);
    }
    viewerCdp.close();

    await cdp.evaluate(viewerBundle.outputFiles[0].text);
    await cdp.evaluate(`window.__tableViewerWindowHarness.openSidePanelTableViewer(
      { tableHtml: ${JSON.stringify(tableHtml)}, mode: "wrap" },
      () => {}
    ).then((v) => { window.__openSecondDone = v; })`);
    const viewerWinId2 = await waitFor("第二次查看窗口 ID", async () => {
      return cdp.evaluate(`(async () => {
        const all = await chrome.windows.getAll({ populate: true });
        const hit = all.find((w) => w.state === 'fullscreen' && (w.tabs || []).some((t) => (t.url || '').includes('table-viewer.html')));
        return hit?.id ?? null;
      })()`);
    }, { timeoutMs: 10000 });
    const sourceTarget = (await browserCdp.send("Target.getTargets")).targetInfos.find((t) => t.targetId === created.targetId);
    await browserCdp.send("Target.closeTarget", { targetId: sourceTarget.targetId });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const survivesSourceClose = await browserCdp.send("Target.getTargets").then((res) =>
      res.targetInfos.some((t) => t.type === "page" && t.url.includes("table-viewer.html"))
    );

    let exitedFullscreenClosedWindow = false;
    if (survivesSourceClose) {
      const t2 = (await browserCdp.send("Target.getTargets")).targetInfos.find((t) => t.type === "page" && t.url.includes("table-viewer.html"));
      const c2 = await CDP.connect((await (await fetch(`http://127.0.0.1:${ctx.browser.port}/json/list`)).json()).find((x) => x.id === t2.targetId).webSocketDebuggerUrl);
      ctx.cdps.push(c2);
      await c2.send("Runtime.enable").catch(() => {});
      await c2.evaluate(`chrome.windows.getCurrent().then((w) => chrome.windows.update(w.id, { state: "normal" })).catch(() => undefined)`).catch(() => {});
      exitedFullscreenClosedWindow = await waitFor("退出全屏后窗口自动关闭", async () => {
        const stillThere = (await browserCdp.send("Target.getTargets")).targetInfos.some((t) => t.type === "page" && t.url.includes("table-viewer.html"));
        return stillThere ? null : true;
      }, { timeoutMs: 6000 }).catch(() => false);
    }

    const nativeOk =
      openResult === true &&
      viewerState.state === "fullscreen" &&
      viewerState.width >= 1000 &&
      viewerMode.height === 32 &&
      sourceOverrideApplied === "scroll" &&
      reuseResult.length === 1 &&
      (escOutcome.exists === false || (escOutcome.exists === true && escOutcome.state !== "fullscreen" && closedAfterExitFullscreen === true)) &&
      survivesSourceClose === true &&
      closeSvgRendered === true &&
      viewerOverlayScrollOk === true &&
      exitedFullscreenClosedWindow === true;

    record({
      name: "原生侧边栏独立窗口：建窗+全屏+BroadcastChannel 回写+单例复用+Esc/退全屏关窗+源关闭独立存活",
      ok: nativeOk,
      detail: `open=${openResult} state=${viewerState.state} size=${viewerState.width}x${viewerState.height} reuseCount=${reuseResult.length} esc=${JSON.stringify(escOutcome)} closedAfterExitFs=${closedAfterExitFullscreen} survive=${survivesSourceClose}`,
      openResult,
      viewerState,
      modeSynced,
      sourceOverrideApplied,
      reuseResult,
      escOutcome,
      closedAfterExitFullscreen,
      survivesSourceClose,
      closeSvgRendered,
      exitedFullscreenClosedWindow,
      winBeforeEsc,
      viewerWinId2
    });
    await writeEvidence(out, { part: "native-window", checks });
    browserCdp.close();
    if (!nativeOk) process.exitCode = 1;
  });
}
