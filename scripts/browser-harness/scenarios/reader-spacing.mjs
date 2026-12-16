#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import {
  DEFAULT_DIST, REPO_ROOT, artifactDir, attachPage, log, screenshot, withBrowser, writeEvidence
} from "../harness.mjs";

const out = artifactDir(path.join("scenarios", "reader-spacing"));
const css = ["tokens-primitive", "reader", "reader-gate", "reader-settings-rows"]
  .map((name) => readFileSync(path.join(DEFAULT_DIST, "entry", "styles", name + ".css"), "utf8"))
  .join("\n");
const { outputFiles } = await build({
  stdin: {
    resolveDir: REPO_ROOT,
    contents: `
      export { buildResultSectionsHtml } from "./packages/reader/src/reader/overview-ui.ts";
      export { buildReaderTabsHtml } from "./packages/reader/src/reader/tabs.ts";
    `
  },
  bundle: true,
  write: false,
  globalName: "ReaderSpacing",
  platform: "browser"
});

await withBrowser({ muted: true, loadExtension: false }, async (ctx) => {
  const { cdp, target } = await attachPage(ctx.browser);
  ctx.cdps = [cdp];
  await cdp.send("Page.setDocumentContent", {
    frameId: target.id,
    html: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${css}</style></head>
      <body style="margin:0"><div id="biliscript-reading-view" class="open" data-palette="flyme" data-theme="light"
        style="position:static;display:block;padding:0;border:0;translate:none;height:auto">
        <div class="biliscript-reading-tabs-row"></div>
        <div class="biliscript-reading-tab-body is-active">
          <div class="biliscript-reading-overview"></div>
        </div>
        <div class="biliscript-reading-settings-host">
          <div class="biliscript-agent-mcp-item">
            <div class="biliscript-agent-mcp-top">工具列表</div>
            <div class="biliscript-agent-mcp-tools-collapse">
              <div class="biliscript-agent-mcp-tools-inner"><div class="biliscript-agent-mcp-tools">字幕</div></div>
            </div>
          </div>
        </div>
      </div></body></html>`
  });
  await cdp.evaluate(outputFiles[0].text);
  await cdp.evaluate(`(() => {
    const row = document.querySelector(".biliscript-reading-tabs-row");
    row.innerHTML = ReaderSpacing.buildReaderTabsHtml();
    const tabs = row.querySelector("[role=tablist]");
    tabs.dataset.activeTab = "overview";
    tabs.dataset.activeIndex = "1";
    tabs.querySelectorAll("[role=tab]").forEach((tab, index) => {
      tab.classList.toggle("is-active", index === 1);
      tab.setAttribute("aria-selected", String(index === 1));
    });
    document.querySelector(".biliscript-reading-overview").innerHTML = ReaderSpacing.buildResultSectionsHtml({
      phase: "ready", aiChapters: true,
      analysis: {
        summary: "如何根据视频内容整理字幕、对照章节并记录重点。",
        chapters: [
          { from: 0, to: 65, title: "选择字幕轨道", summary: "切换双语字幕，核对原文和译文。" },
          { from: 65, to: 120, title: "查看章节并整理笔记", summary: "从章节标题跳转到对应的播放位置。" }
        ],
        quotes: [{ from: 80, content: "每条笔记都可以回到原视频。" }]
      }
    });
  })()`);

  const checks = [];
  for (const width of [320, 340, 341, 540]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 1024, deviceScaleFactor: 1, mobile: false });
    for (const scale of [1, 1.6]) {
      const metric = await cdp.evaluate(`(() => {
        const view = document.getElementById("biliscript-reading-view");
        view.style.width = "${width}px";
        view.style.setProperty("--biliscript-reader-font-scale", "${scale}");
        const box = selector => view.querySelector(selector).getBoundingClientRect();
        const [first, second] = [...view.querySelectorAll(".biliscript-reading-ov-chapter")].map(el => el.getBoundingClientRect());
        const mcp = view.querySelector(".biliscript-agent-mcp-item");
        const scroll = view.querySelector(".biliscript-reading-overview");
        return {
          gutter: first.left - view.getBoundingClientRect().left,
          detail: box(".biliscript-reading-ov-chapter-desc").top - box(".biliscript-reading-ov-chapter-title").bottom,
          item: second.top - first.bottom,
          section: box(".biliscript-reading-ov-section:has(.biliscript-reading-ov-quote)").top - second.bottom,
          collapsedGap: box(".biliscript-agent-mcp-tools-collapse").top - box(".biliscript-agent-mcp-top").bottom,
          overflow: Math.max(view.scrollWidth - view.clientWidth, scroll.scrollWidth - scroll.clientWidth,
            mcp.scrollWidth - mcp.clientWidth)
        };
      })()`);
      const ok = metric.gutter === (width <= 340 ? 12 : 16) && metric.detail === 4 && metric.item === 12 &&
        metric.section === 24 && metric.collapsedGap === 0 && metric.overflow === 0;
      checks.push({ width, scale, ok, ...metric });
      log(`${ok ? "PASS" : "FAIL"} ${width}px × ${scale} ${JSON.stringify(metric)}`);
      await screenshot(cdp, path.join(out, `reader-${width}-${scale}.png`));
    }
  }
  await writeEvidence(out, { checks });
  if (checks.some((entry) => !entry.ok)) process.exitCode = 1;
});
