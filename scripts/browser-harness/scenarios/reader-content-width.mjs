#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import {
  DEFAULT_DIST, REPO_ROOT, artifactDir, attachPage, log, screenshot, withBrowser, writeEvidence
} from "../harness.mjs";

const out = artifactDir(path.join("scenarios", "reader-content-width"));
const cssNames = [
  "tokens-primitive",
  "reader",
  "reader-gate",
  "toggle-switch",
  "reader-settings-shell",
  "reader-settings-rows",
  "reader-chat"
];
const css = cssNames
  .map((name) => readFileSync(path.join(DEFAULT_DIST, "entry", "styles", `${name}.css`), "utf8"))
  .join("\n");

const { outputFiles } = await build({
  stdin: {
    resolveDir: REPO_ROOT,
    contents: `
      export { buildReaderTabsHtml } from "@biliscript/reader/views/tabs";
      export { buildResultSectionsHtml } from "@biliscript/reader/views/overview-ui";
      export { buildChatTabBodyHtml } from "./apps/extension/src/reader/chat/template";
      export { buildSystemPagesHtml } from "@biliscript/reader/ui/settings/templates/system-pages";
      export { buildOverviewPreferencesHtml } from "@biliscript/reader/ui/settings/templates/content-pages";
      export { attachSegmentedControl } from "@biliscript/reader/ui/segmented-control";
    `
  },
  bundle: true,
  write: false,
  globalName: "ContentWidthHarness",
  platform: "browser"
});

await withBrowser({ muted: true, loadExtension: false }, async (ctx) => {
  const { cdp, target } = await attachPage(ctx.browser);
  ctx.cdps = [cdp];
  await cdp.send("Page.setDocumentContent", {
    frameId: target.id,
    html: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${css}</style></head>
      <body style="margin:0;background:#dfe7f0">
        <div id="biliscript-reading-view" class="open" data-palette="flyme" data-theme="light" data-biliscript-content-width="standard"
          style="position:fixed;inset:0;display:block;padding:0;border:0;translate:none;height:960px">
          <div class="biliscript-reading-script-panel" style="height:100%">
            <header class="biliscript-reading-header">
              <button class="biliscript-reading-icon-btn" aria-label="全部对话"></button>
              <div class="biliscript-reading-tabs-slot"></div>
              <div class="biliscript-reading-actions">
                <button class="biliscript-reading-icon-btn" aria-label="更多"></button>
                <button class="biliscript-reading-icon-btn" aria-label="关闭"></button>
              </div>
            </header>
            <div id="biliscript-reading-tabbody-subtitle" class="biliscript-reading-tab-body is-active"></div>
            <div id="biliscript-reading-tabbody-overview" class="biliscript-reading-tab-body" hidden></div>
            <div id="biliscript-reading-tabbody-chat" class="biliscript-reading-tab-body" hidden></div>
            <div class="biliscript-reading-settings-host" hidden></div>
          </div>
        </div>
      </body></html>`
  });
  await cdp.evaluate(outputFiles[0].text);
  await cdp.evaluate(`(() => {
    const H = ContentWidthHarness;
    document.querySelector(".biliscript-reading-tabs-slot").outerHTML = H.buildReaderTabsHtml();
    document.getElementById("biliscript-reading-tabbody-subtitle").innerHTML = \`
      <div class="biliscript-reading-sub-toolbar">
        <div class="biliscript-reading-search"><input class="biliscript-reading-search-input" placeholder="搜索字幕..." /></div>
        <select class="biliscript-reading-track-select"><option>中文</option></select>
        <button type="button" class="biliscript-reading-icon-btn">复制</button>
        <button type="button" class="biliscript-reading-icon-btn">导出</button>
      </div>
      <section class="biliscript-reading-main"><div class="biliscript-reading-subtitle">\${Array.from({ length: 24 }, (_, i) => \`<div class="biliscript-reading-item"><span>0:\${String(i).padStart(2, "0")}</span><div>统一内容列左边缘与工具栏右边缘对齐检查文本</div><span></span></div>\`).join("")}</div></section>\`;
    const overviewBody = document.getElementById("biliscript-reading-tabbody-overview");
    overviewBody.innerHTML = \`
      <div class="biliscript-reading-ov-toolbar"><div class="biliscript-reading-ov-toolbar-inner"><button type="button">原生看片</button></div></div>
      <div class="biliscript-reading-overview">\${H.buildResultSectionsHtml({
        phase: "ready", aiChapters: true,
        analysis: {
          hasConclusion: true,
          summary: "宽屏下概览正文必须与字幕和对话共用同一个内容列宽，不能再单独收缩。",
          chapters: [
            { from: 0, to: 60, title: "具体图标：不再强求四色齐全", summary: "叠加渐变产生新的颜色，同时检查左右边界是否严格一致。" }
          ]
        }
      })}</div>\`;
    const ovScroll = overviewBody.querySelector(".biliscript-reading-overview");
    if (!ovScroll.querySelector(".biliscript-reading-ov-footer")) {
      ovScroll.insertAdjacentHTML("beforeend", '<div class="biliscript-reading-ov-footer"><span>社区补充</span><div class="biliscript-reading-ov-footer-actions"><button type="button">重新生成概览</button></div></div>');
    }
    overviewBody.querySelector(".biliscript-reading-ov-toolbar").hidden = false;
    const chatBody = document.getElementById("biliscript-reading-tabbody-chat");
    chatBody.innerHTML = H.buildChatTabBodyHtml();
    chatBody.querySelector(".chat-messages").innerHTML = \`
      <div class="chat-msg-assistant"><div class="chat-msg-assistant-body"><p>助手回复内容宽度应与字幕和概览保持一致。</p></div></div>
      <div class="chat-msg-user"><div class="chat-msg-user-body">用户提问气泡外层条目同样对齐到统一内容列。</div></div>\`;
    const segHost = document.querySelector(".biliscript-reading-settings-host");
    segHost.innerHTML = H.buildSystemPagesHtml("2 空格", () => "");
    window.__segments = [...segHost.querySelectorAll(".biliscript-settings-segmented")].map(tablist => {
      const tabs = [...tablist.querySelectorAll('button[role="tab"]')];
      const syncTabs = (index) => {
        tabs.forEach((btn, i) => {
          btn.setAttribute("aria-selected", String(i === index));
          btn.tabIndex = i === index ? 0 : -1;
          btn.classList.toggle("is-active", i === index);
        });
        handle.sync({ animate: false });
      };
      const handle = H.attachSegmentedControl({
        tablist, glass: false,
        getTabs: () => tabs,
        getActiveIndex: () => tabs.findIndex(btn => btn.ariaSelected === "true"),
        onSelect: syncTabs
      });
      tabs.forEach((btn, index) => btn.addEventListener("click", () => syncTabs(index)));
      return handle;
    });
  })()`);

  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });

  const tabsToMeasure = ["subtitle", "overview", "chat"];
  const selectorsByTab = {
    subtitle: [".biliscript-reading-sub-toolbar", ".biliscript-reading-main"],
    overview: [".biliscript-reading-ov-toolbar", ".biliscript-reading-ov-section", ".biliscript-reading-ov-footer"],
    chat: [".chat-msg-assistant", ".chat-msg-user", ".chat-footer", ".chat-input-card"]
  };
  const checks = [];

  for (const [panelWidth, mode, scale] of [
    [1280, "standard", 1],
    [1280, "fill", 1],
    [1280, "standard", 1.3],
    [960, "standard", 1],
    [540, "standard", 1],
    [360, "standard", 1],
    [360, "fill", 1],
    [320, "standard", 1],
    [216, "standard", 1]
  ]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: Math.max(panelWidth, 360),
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false
    });
    const result = await cdp.evaluate(`(async () => {
      const view = document.getElementById("biliscript-reading-view");
      view.style.width = "${panelWidth}px";
      view.dataset.biliscriptContentWidth = "${mode}";
      view.style.setProperty("--biliscript-reader-font-scale", "${scale}");
      document.querySelector(".biliscript-reading-settings-host").style.display = "none";
      document.querySelector(".biliscript-reading-header").style.display = "";
      document.querySelector('.biliscript-reading-actions [aria-label="关闭"]').hidden = ${panelWidth === 216};
      const bodies = {
        subtitle: document.getElementById("biliscript-reading-tabbody-subtitle"),
        overview: document.getElementById("biliscript-reading-tabbody-overview"),
        chat: document.getElementById("biliscript-reading-tabbody-chat")
      };
      for (const b of Object.values(bodies)) { b.classList.remove("is-active"); b.hidden = true; }
      const selectors = ${JSON.stringify(selectorsByTab)};
      const perTab = {};
      const expectedWidths = [];
      const capsuleWidths = [];
      const measureRects = (body, sels) => {
        const bodyRect = body.getBoundingClientRect();
        const out = {};
        for (const sel of sels) {
          const el = body.querySelector(sel);
          if (!el) { out[sel] = null; continue; }
          const r = el.getBoundingClientRect();
          out[sel] = { left: +(r.left - bodyRect.left).toFixed(2), right: +(r.right - bodyRect.left).toFixed(2), width: +r.width.toFixed(2) };
        }
        return out;
      };
      for (const name of ${JSON.stringify(tabsToMeasure)}) {
        const body = bodies[name];
        body.hidden = false;
        body.classList.add("is-active");
        view.dataset.biliscriptContentWidth = "fill";
        const natural = measureRects(body, selectors[name]);
        view.dataset.biliscriptContentWidth = "${mode}";
        body.getBoundingClientRect();
        const rects = measureRects(body, selectors[name]);
        for (const sel of selectors[name]) {
          if (natural[sel]) expectedWidths.push(+Math.min(natural[sel].width, ${656} * ${scale} * ("${mode}" === "standard" ? 1 : 1000000)).toFixed(2));
        }
        perTab[name] = rects;
        capsuleWidths.push(+document.querySelector(".biliscript-reading-tabs").getBoundingClientRect().width.toFixed(2));
        body.classList.remove("is-active");
        body.hidden = true;
      }
      document.querySelector(".biliscript-reading-tab-body").classList.add("is-active");
      bodies.subtitle.hidden = false;
      const tabs = document.querySelector(".biliscript-reading-tabs");
      const buttons = [...tabs.querySelectorAll("button")];
      const fitsHeader = buttons.length === 2 && buttons.every(button => {
        const style = getComputedStyle(button);
        const available = button.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const text = document.createRange();
        text.selectNodeContents(button);
        return available >= text.getBoundingClientRect().width && button.scrollWidth <= button.clientWidth;
      }) &&
        tabs.getBoundingClientRect().left >= tabs.previousElementSibling.getBoundingClientRect().right &&
        tabs.getBoundingClientRect().right <= tabs.nextElementSibling.getBoundingClientRect().left;
      return { perTab, expectedWidths, fitsHeader, capsuleWidths: [...new Set(capsuleWidths)] };
    })()`);

    const lefts = [];
    const rights = [];
    const missing = [];
    const withinTabMismatch = [];
    for (const [tab, rects] of Object.entries(result.perTab)) {
      const entries = Object.entries(rects);
      for (const [sel, rect] of entries) {
        if (!rect || rect.width <= 0) missing.push(`${tab}:${sel}`);
      }
      const valid = entries.map(([, r]) => r).filter(Boolean);
      const minL = Math.min(...valid.map((r) => r.left));
      const maxL = Math.max(...valid.map((r) => r.left));
      const minR = Math.min(...valid.map((r) => r.right));
      const maxR = Math.max(...valid.map((r) => r.right));
      if (maxL - minL > 1 || maxR - minR > 1) withinTabMismatch.push({ tab, minL, maxL, minR, maxR });
      lefts.push(minL);
      rights.push(maxR);
    }
    const crossLeftSpread = +(Math.max(...lefts) - Math.min(...lefts)).toFixed(2);
    const crossRightSpread = +(Math.max(...rights) - Math.min(...rights)).toFixed(2);
    const actualWidths = Object.values(result.perTab).flatMap((rects) => Object.values(rects).filter(Boolean).map((r) => r.width));
    const widthMatches = actualWidths.length === result.expectedWidths.length &&
      actualWidths.every((w, i) => Math.abs(w - result.expectedWidths[i]) <= 0.5);
    const ok = missing.length === 0 &&
      withinTabMismatch.length === 0 &&
      crossLeftSpread <= 1 &&
      crossRightSpread <= 1 &&
      widthMatches &&
      result.capsuleWidths.length === 1 &&
      result.fitsHeader;
    const entry = {
      panelWidth, mode, scale, ok, expectedWidths: result.expectedWidths, crossLeftSpread, crossRightSpread,
      missing, withinTabMismatch, fitsHeader: result.fitsHeader, capsuleWidths: result.capsuleWidths, perTab: result.perTab
    };
    checks.push(entry);
    log(`${ok ? "PASS" : "FAIL"} ${panelWidth}px ${mode} scale=${scale} spreadL=${crossLeftSpread} spreadR=${crossRightSpread} widths=${JSON.stringify(actualWidths)}`);
  }

  for (const [panelWidth, scale, inline] of [[1280, 1, true], [520, 1, true], [520, 1.6, true], [360, 1, true], [320, 1, true], [320, 1.6, false]]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: Math.max(panelWidth, 360),
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false
    });
    const segMetric = await cdp.evaluate(`(async () => {
      const view = document.getElementById("biliscript-reading-view");
      view.style.width = "${panelWidth}px";
      view.style.setProperty("--biliscript-reader-font-scale", "${scale}");
      for (const body of view.querySelectorAll(".biliscript-reading-tab-body")) { body.classList.remove("is-active"); body.hidden = true; }
      document.querySelector(".biliscript-reading-header").style.display = "none";
      const host = document.querySelector(".biliscript-reading-settings-host");
      host.style.display = "grid";
      for (const v of host.querySelectorAll(".biliscript-settings-view")) v.hidden = true;
      const seg = host.querySelector("#readerContentWidth");
      for (let p = seg.parentElement; p && p !== host; p = p.parentElement) p.hidden = false;
      seg.querySelector('[data-value="fill"]').click();
      await document.fonts.ready;
      window.__segments.forEach(handle => handle.sync({ animate: false }));
      const fillBtn = seg.querySelector('[data-value="fill"]');
      const stdBtn = seg.querySelector('[data-value="standard"]');
      const indicator = seg.querySelector(".biliscript-seg-indicator");
      const sr = seg.getBoundingClientRect();
      const ir = indicator.getBoundingClientRect();
      const fr = fillBtn.getBoundingClientRect();
      const row = seg.closest(".biliscript-set-row");
      const controls = host.querySelectorAll('[data-settings-section="appearance"] :is(.biliscript-settings-segmented, .biliscript-setting-chips)');
      const layout = [...controls].map(control => {
        const parent = control.closest(".biliscript-set-row");
        const label = parent.querySelector(".biliscript-set-label").getBoundingClientRect();
        const rect = control.getBoundingClientRect();
        return {
          label: parent.ariaLabel,
          segmented: control.matches(".biliscript-settings-segmented"),
          wide: control.id === "generalChatMode",
          inline: label.right <= rect.left && label.bottom > rect.top,
          left: rect.left, right: rect.right,
          fits: [parent, control, ...control.querySelectorAll("button, label")].every(el =>
            el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1)
        };
      });
      return {
        twoTabsEqual: Math.abs(fr.width - stdBtn.getBoundingClientRect().width) < 0.5,
        indicatorFitsFill: Math.abs(ir.left - fr.left) < 1.5 && Math.abs(ir.width - fr.width) < 1.5 && Math.abs(ir.top - fr.top) < 1.5,
        ir: { left: +ir.left.toFixed(2), width: +ir.width.toFixed(2), top: +ir.top.toFixed(2), transform: indicator.style.transform },
        fr: { left: +fr.left.toFixed(2), width: +fr.width.toFixed(2), top: +fr.top.toFixed(2) },
        ariaSelected: fillBtn.getAttribute("aria-selected"),
        layout,
        rowOverflow: row.scrollWidth - row.clientWidth,
        segLeftInRow: +(sr.left - row.getBoundingClientRect().left).toFixed(2),
        segTop: +sr.top.toFixed(2),
        segHeight: +sr.height.toFixed(2),
        display: getComputedStyle(seg).display,
        cols: getComputedStyle(seg).gridTemplateColumns,
        rows: getComputedStyle(seg).gridTemplateRows,
        kids: [...seg.children].map((el) => ({ tag: el.tagName, cls: el.className, pos: getComputedStyle(el).position, top: +el.getBoundingClientRect().top.toFixed(1), left: +el.getBoundingClientRect().left.toFixed(1) }))
      };
    })()`);
    const layout = segMetric.layout;
    const ok = segMetric.twoTabsEqual && segMetric.indicatorFitsFill && segMetric.ariaSelected === "true" &&
      layout.every(item => item.fits && item.inline === (item.wide ? panelWidth === 1280 : inline) && Math.abs(item.right - layout[0].right) < 1) &&
      layout.filter(item => item.segmented && !item.wide).every(item => Math.abs(item.left - layout[0].left) < 1);
    checks.push({ kind: "segmented", panelWidth, scale, ok, ...segMetric });
    log(`${ok ? "PASS" : "FAIL"} segmented ${panelWidth}px × ${scale} ${JSON.stringify(layout)}`);
    await screenshot(cdp, path.join(out, `settings-segmented-${panelWidth}-${scale}.png`));
  }

  await cdp.evaluate(`(() => {
    window.__segments.forEach(handle => handle.destroy());
    const host = document.querySelector(".biliscript-reading-settings-host");
    host.hidden = false;
    host.style.padding = "var(--biliscript-space-lg)";
    host.innerHTML = ContentWidthHarness.buildOverviewPreferencesHtml();
    const seg = host.querySelector("#chatSendOnEnter");
    const card = seg.closest(".biliscript-set-card");
    card.replaceChildren(seg.closest(".biliscript-set-row"));
    host.replaceChildren(card);
    window.__segHandle = ContentWidthHarness.attachSegmentedControl({
      tablist: seg, glass: false, getTabs: () => [...seg.querySelectorAll('[role="tab"]')], getActiveIndex: () => 0, onSelect: () => {}
    });
  })()`);
  for (const [width, scale] of [[540, 1], [320, 1], [320, 1.6]]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 400, deviceScaleFactor: 1, mobile: false });
    const metric = await cdp.evaluate(`(async () => {
      const view = document.getElementById("biliscript-reading-view");
      view.style.width = "${width}px";
      view.style.setProperty("--biliscript-reader-font-scale", "${scale}");
      const seg = view.querySelector("#chatSendOnEnter");
      const row = seg.closest(".biliscript-set-row");
      const tabs = [...seg.querySelectorAll('[role="tab"]')];
      await document.fonts.ready;
      window.__segHandle.sync({ animate: false });
      const label = row.querySelector(".biliscript-entry-copy").getBoundingClientRect();
      return {
        stacked: label.bottom <= seg.getBoundingClientRect().top,
        fits: [row, ...tabs].every(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth)
      };
    })()`);
    const ok = metric.fits && metric.stacked === (width === 320);
    checks.push({ kind: "chat-send-key", width, scale, ok, ...metric });
    log(`${ok ? "PASS" : "FAIL"} chat-send-key ${width}px × ${scale} ${JSON.stringify(metric)}`);
    await screenshot(cdp, path.join(out, `chat-send-key-${width}-${scale}.png`));
  }

  for (const mode of ["standard", "fill"]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false
    });
    await cdp.evaluate(`(() => {
      const view = document.getElementById("biliscript-reading-view");
      view.style.width = "1280px";
      view.style.removeProperty("--biliscript-reader-font-scale");
      view.dataset.biliscriptContentWidth = "${mode}";
      const host = document.querySelector(".biliscript-reading-settings-host");
      host.style.display = "none";
      document.querySelector(".biliscript-reading-header").style.display = "";
      document.getElementById("biliscript-reading-tabbody-overview").hidden = false;
      document.getElementById("biliscript-reading-tabbody-overview").classList.add("is-active");
    })()`);
    await screenshot(cdp, path.join(out, `overview-1280-${mode}.png`));
  }

  await writeEvidence(out, { checks });
  if (checks.some((entry) => !entry.ok)) process.exitCode = 1;
});
