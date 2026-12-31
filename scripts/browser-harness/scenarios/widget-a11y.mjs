#!/usr/bin/env node
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import {
  DEFAULT_DIST,
  REPO_ROOT,
  artifactDir,
  attachPage,
  log,
  screenshot,
  waitFor,
  watchPage,
  withBrowser,
  writeEvidence
} from "../harness.mjs";

const NAME = "widget-a11y";
const OUT_DIR = artifactDir(path.join("scenarios", NAME));
const VISION_MODES = [
  "none",
  "deuteranopia",
  "protanopia",
  "tritanopia",
  "achromatopsia",
  "blurredVision"
];

const css = [
  "tokens-primitive",
  "reader",
  "reader-gate",
  "github-markdown",
  "reader-chat"
]
  .map((name) => readFileSync(path.join(DEFAULT_DIST, "entry", "styles", `${name}.css`), "utf8"))
  .join("\n");

const { outputFiles } = await build({
  stdin: {
    resolveDir: REPO_ROOT,
    contents: `
      import { setWidgetHost } from "@biliscript/reader/ui/widget-player";
      import { hydrateWidgetPlaceholders } from "./apps/extension/src/ui/widget-render.ts";
      setWidgetHost({ hydrateWidget: hydrateWidgetPlaceholders });
      export { createChatStreamRenderer } from "@biliscript/reader/chat/chat-stream-render";
      export { hydrateWidgetPlaceholders };
    `
  },
  bundle: true,
  write: false,
  globalName: "WidgetA11y",
  platform: "browser"
});

const chartMarkdown = [
  "```biliscript-chart",
  JSON.stringify({
    title: "模型延迟对比",
    unit: "ms",
    sample: true,
    x: ["冷启动", "稳态", "高并发", "长上下文"],
    series: [
      { type: "bar", name: "方案甲", values: [120, 48, 95, 160] },
      { type: "line", name: "方案乙", values: [90, 62, 110, 140] },
      { type: "rule", name: "预算阈值", value: 125 }
    ]
  }),
  "```"
].join("\n");

const svgMarkdown = [
  "```svg",
  `<svg viewBox="0 0 320 96" role="img" aria-label="缓存命中路径图">
    <title>缓存命中路径图</title>
    <rect x="8" y="20" width="84" height="56" rx="8" fill="#2563eb" fill-opacity="0.18" stroke="#2563eb" stroke-width="2"/>
    <text x="50" y="53" text-anchor="middle" fill="currentColor" font-size="13">客户端</text>
    <line x1="92" y1="48" x2="118" y2="48" stroke="#16a34a" stroke-width="2.5"/>
    <rect x="118" y="20" width="84" height="56" rx="8" fill="#16a34a" fill-opacity="0.18" stroke="#16a34a" stroke-width="2"/>
    <text x="160" y="53" text-anchor="middle" fill="currentColor" font-size="13">缓存层</text>
    <line x1="202" y1="48" x2="228" y2="48" stroke="#dc2626" stroke-width="2.5" stroke-dasharray="5 3"/>
    <rect x="228" y="20" width="84" height="56" rx="8" fill="#dc2626" fill-opacity="0.16" stroke="#dc2626" stroke-width="2"/>
    <text x="270" y="53" text-anchor="middle" fill="currentColor" font-size="13">源站</text>
  </svg>`,
  "```"
].join("\n");

const widgetHtml = [
  "<style>",
  "@keyframes bsPulse { from { opacity: 0.45; } to { opacity: 1; } }",
  "#pulse-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--success); animation: bsPulse 1.2s ease-in-out infinite alternate; }",
  "</style>",
  '<div class="card col" id="a11y-widget-root">',
  '  <div class="row between">',
  '    <div class="row"><span id="pulse-dot" aria-hidden="true"></span><strong>微件状态面板</strong></div>',
  '    <span id="vis-badge" class="badge badge-success">visible</span>',
  "  </div>",
  '  <div class="row">',
  '    <span class="badge badge-primary">主通道</span>',
  '    <span class="badge badge-warning">阈值告警</span>',
  '    <span class="badge badge-error">错误计数 2</span>',
  "  </div>",
  '  <label class="row between" for="gain-slider">',
  '    <span class="muted">采样频率</span>',
  '    <input id="gain-slider" type="range" min="1" max="10" value="5" aria-label="采样频率">',
  "  </label>",
  '  <div class="row">',
  '    <button id="primary-action" type="button" class="btn-primary">应用参数</button>',
  '    <button id="secondary-action" type="button" class="btn">重置</button>',
  "  </div>",
  '  <canvas id="dpi-canvas" width="240" height="40" aria-label="响应波形画布"></canvas>',
  "</div>",
  "<script>",
  "const badge = document.getElementById('vis-badge');",
  "window.__bsVisEvents = [];",
  "window.addEventListener('biliscript:visibility', (ev) => {",
  "  window.__bsVisEvents.push(ev.detail);",
  "});",
  "window.biliscript.onVisibilityChange(({ visibility, paused }) => {",
  "  badge.textContent = visibility;",
  "  badge.className = paused ? 'badge badge-warning' : 'badge badge-success';",
  "});",
  "const dpiCanvas = document.getElementById('dpi-canvas');",
  "window.biliscript.observeCanvas(dpiCanvas, (ctx, { width, height }) => {",
  "  ctx.clearRect(0, 0, width, height);",
  "  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--primary') || '#3b82f6';",
  "  ctx.fillRect(0, height / 2 - 2, width, 4);",
  "});",
  "</script>"
].join("\n");

const widgetMarkdown = ["```widget", widgetHtml, "```"].join("\n");

const checks = [];
function check(name, ok, detail = null) {
  const entry = { name, ok: Boolean(ok), detail };
  checks.push(entry);
  log(`${entry.ok ? "PASS" : "FAIL"} ${name}${detail === null ? "" : ` ${JSON.stringify(detail)}`}`);
  if (!ok) process.exitCode = 1;
  return entry.ok;
}

function createSandboxContextTracker(cdp) {
  const contextsByFrame = new Map();
  cdp.on("Runtime.executionContextCreated", (params) => {
    const ctx = params?.context;
    const frameId = ctx?.auxData?.frameId;
    if (frameId && ctx?.auxData?.isDefault) {
      contextsByFrame.set(frameId, ctx.id);
    }
  });
  cdp.on("Runtime.executionContextDestroyed", (params) => {
    for (const [frameId, id] of contextsByFrame.entries()) {
      if (id === params?.executionContextId) {
        contextsByFrame.delete(frameId);
      }
    }
  });

  function findChildFrameId(node, rootId) {
    if (!node) return null;
    if (node.frame?.id && node.frame.id !== rootId) {
      return node.frame.id;
    }
    for (const child of node.childFrames || []) {
      const hit = findChildFrameId(child, rootId);
      if (hit) return hit;
    }
    return null;
  }

  let cachedIframeSession = null;

  async function findIframeTarget() {
    const targetsRes = await cdp.send("Target.getTargets").catch(() => ({ targetInfos: [] }));
    return (targetsRes.targetInfos || []).find(
      (info) =>
        info.type === "iframe" &&
        (String(info.url || "").includes("srcdoc") ||
          String(info.url || "").includes("widget-sandbox"))
    );
  }

  async function ensureIframeSession() {
    if (cachedIframeSession) return cachedIframeSession;
    const hit = await findIframeTarget();
    if (!hit) return null;
    const attached = await cdp
      .send("Target.attachToTarget", { targetId: hit.targetId, flatten: true })
      .catch(() => null);
    if (!attached?.sessionId) return null;
    cachedIframeSession = attached.sessionId;
    return cachedIframeSession;
  }

  async function withIframeSession(fn) {
    const sessionId = await ensureIframeSession();
    if (!sessionId) return { matched: false, value: null };
    return { matched: true, value: await fn(sessionId) };
  }

  return {
    async close() {
      if (!cachedIframeSession) return;
      const sid = cachedIframeSession;
      cachedIframeSession = null;
      await cdp.send("Target.detachFromTarget", { sessionId: sid }).catch(() => {});
    },
    async setVisionDeficiency(type) {
      await cdp.send("Emulation.setEmulatedVisionDeficiency", { type });
      const res = await withIframeSession((sessionId) =>
        cdp.send("Emulation.setEmulatedVisionDeficiency", { type }, sessionId)
      );
      return { page: true, sandboxOopif: res.matched };
    },
    async evalInSandbox(rootFrameId, expression) {
      const oopif = await withIframeSession(async (sessionId) => {
        const result = await cdp.send(
          "Runtime.evaluate",
          { expression, awaitPromise: true, returnByValue: true },
          sessionId
        );
        if (result?.exceptionDetails) {
          throw new Error(
            result.exceptionDetails.exception?.description || result.exceptionDetails.text
          );
        }
        return result?.result?.value ?? null;
      });
      if (oopif.matched) return oopif.value;
      const tree = await cdp.send("Page.getFrameTree");
      const frameId = findChildFrameId(tree?.frameTree, rootFrameId);
      if (!frameId) return null;
      let contextId = contextsByFrame.get(frameId);
      if (contextId === undefined) {
        const created = await cdp
          .send("Page.createIsolatedWorld", {
            frameId,
            worldName: "widget-a11y-probe",
            grantUniveralAccess: false
          })
          .catch(() => null);
        contextId = created?.executionContextId;
      }
      if (contextId === undefined) return null;
      const result = await cdp.send("Runtime.evaluate", {
        expression,
        contextId,
        awaitPromise: true,
        returnByValue: true
      });
      if (result?.exceptionDetails) {
        throw new Error(
          result.exceptionDetails.exception?.description || result.exceptionDetails.text
        );
      }
      return result?.result?.value ?? null;
    }
  };
}

await withBrowser({ loadExtension: false }, async (ctx) => {
  const viewport = { width: 760, height: 1040, deviceScaleFactor: 1, mobile: false };
  const { cdp, target } = await attachPage(ctx.browser, { viewport });
  ctx.cdps = [cdp];
  const watcher = watchPage(cdp);
  const tracker = createSandboxContextTracker(cdp);
  const run = (expression) => cdp.evaluate(expression);
  const until = (label, condition, timeoutMs = 10000) =>
    waitFor(label, () => run(condition), { timeoutMs, intervalMs: 150 });

  const visionResults = [];
  let semantics = null;
  let sandboxInitial = null;
  let sandboxPaused = null;
  let sandboxResumed = null;
  let visionResetOk = false;

  try {
    const pageUrl = "https://widget-a11y.biliscript.invalid/";
    const pageHtml = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${css}</style>
        <body data-biliscript-reader-mode="1" style="margin:0;background:var(--biliscript-reader-surface,#fff)">
          <div id="biliscript-reading-view" class="open" data-palette="flyme" data-theme="light"
            data-biliscript-reader-ready="1" data-biliscript-reader-restore="1"
            style="position:static;translate:none;width:100%;height:1040px;padding:0;border:0;border-radius:0;box-shadow:none">
            <div class="biliscript-reading-tab-body is-active" style="height:100%">
              <div class="biliscript-reading-chat" style="height:100%">
                <main class="chat-messages" style="height:100%;overflow-y:auto;padding:16px;box-sizing:border-box"></main>
              </div>
            </div>
          </div>
        </body></html>`;

    await cdp.send("Fetch.enable", {
      patterns: [{ urlPattern: "https://widget-a11y.biliscript.invalid/*", requestStage: "Request" }]
    });
    cdp.on("Fetch.requestPaused", async (params) => {
      try {
        if (params.resourceType === "Document") {
          await cdp.send("Fetch.fulfillRequest", {
            requestId: params.requestId,
            responseCode: 200,
            responseHeaders: [{ name: "content-type", value: "text/html; charset=utf-8" }],
            body: Buffer.from(pageHtml).toString("base64")
          });
          return;
        }
        await cdp.send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 204,
          responseHeaders: [],
          body: ""
        });
      } catch {}
    });

    await cdp.send("Page.navigate", { url: pageUrl });
    await until("页面宿主就绪", 'Boolean(document.getElementById("biliscript-reading-view"))', 10000);

    await run(outputFiles[0].text);
    await run(`
      const messages = document.querySelector(".chat-messages");
      const renderer = WidgetA11y.createChatStreamRenderer({
        messages,
        getTimestampNavDeps: () => ({})
      });
      const turn = renderer.messageArea.appendAssistantMessage();
      turn.appendToken(${JSON.stringify([chartMarkdown, svgMarkdown, widgetMarkdown].join("\n\n"))});
      turn.finish();
    `);

    await until(
      "chart/svg/widget 全部渲染完成",
      `Boolean(
        document.querySelector(".biliscript-md-native-chart .biliscript-nw-plot") &&
        document.querySelector('.biliscript-md-svg[data-biliscript-svg="done"] svg') &&
        document.querySelector('.biliscript-md-widget[data-biliscript-widget="done"] iframe.biliscript-md-widget-frame')
      )`,
      12000
    );

    await run("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");

    semantics = await run(`(() => {
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { width: Number(r.width.toFixed(1)), height: Number(r.height.toFixed(1)) };
      };
      const chartRoot = document.querySelector(".biliscript-md-native-chart");
      const chartPlot = chartRoot?.querySelector(".biliscript-nw-plot");
      const chartSeries = Array.from(chartRoot?.querySelectorAll(".biliscript-nw-series") || []).map((btn) => ({
        label: btn.getAttribute("aria-label") || "",
        pressed: btn.getAttribute("aria-pressed"),
        touchAction: getComputedStyle(btn).touchAction
      }));
      const svgCard = document.querySelector('.biliscript-md-svg[data-biliscript-svg="done"]');
      const svgEl = svgCard?.querySelector(".biliscript-md-svg-stage svg");
      const svgTitle = svgEl?.querySelector("title")?.textContent?.trim() || "";
      const widgetCard = document.querySelector('.biliscript-md-widget[data-biliscript-widget="done"]');
      const widgetFrame = widgetCard?.querySelector("iframe.biliscript-md-widget-frame");
      return {
        chart: {
          present: Boolean(chartPlot),
          role: chartPlot?.getAttribute("role") || null,
          ariaLabel: chartPlot?.getAttribute("aria-label") || "",
          valueText: chartPlot?.getAttribute("aria-valuetext") || "",
          rect: box(chartPlot),
          series: chartSeries
        },
        svg: {
          present: Boolean(svgEl),
          role: svgEl?.getAttribute("role") || null,
          ariaLabel: svgEl?.getAttribute("aria-label") || "",
          titleText: svgTitle,
          rect: box(svgEl)
        },
        widgetIframe: {
          present: Boolean(widgetFrame),
          title: widgetFrame?.getAttribute("title") || "",
          ariaLabel: widgetFrame?.getAttribute("aria-label") || "",
          sandbox: widgetFrame?.getAttribute("sandbox") || "",
          referrerPolicy: widgetFrame?.getAttribute("referrerpolicy") || "",
          rect: box(widgetFrame)
        }
      };
    })()`);

    check(
      "chart-semantics-and-geometry",
      Boolean(
        semantics?.chart?.present &&
          semantics.chart.role &&
          semantics.chart.ariaLabel.trim().length > 0 &&
          semantics.chart.rect?.width > 0 &&
          semantics.chart.rect?.height > 0 &&
          semantics.chart.series.length >= 2 &&
          semantics.chart.series.every((s) => s.label.trim().length > 0 && s.touchAction === "manipulation")
      ),
      semantics?.chart
    );

    check(
      "svg-semantics-and-geometry",
      Boolean(
        semantics?.svg?.present &&
          semantics.svg.role &&
          (semantics.svg.ariaLabel.trim().length > 0 || semantics.svg.titleText.length > 0) &&
          semantics.svg.rect?.width > 0 &&
          semantics.svg.rect?.height > 0
      ),
      semantics?.svg
    );

    check(
      "widget-iframe-a11y-and-sandbox-attrs",
      Boolean(
        semantics?.widgetIframe?.present &&
          (semantics.widgetIframe.title.trim().length > 0 ||
            semantics.widgetIframe.ariaLabel.trim().length > 0) &&
          semantics.widgetIframe.sandbox === "allow-scripts" &&
          semantics.widgetIframe.rect?.width > 0 &&
          semantics.widgetIframe.rect?.height > 0
      ),
      semantics?.widgetIframe
    );

    sandboxInitial = await waitFor(
      "沙箱内部 button 可读",
      () =>
        tracker.evalInSandbox(
          target.id,
          `(() => {
            const buttons = Array.from(document.querySelectorAll("button"));
            const dot = document.getElementById("pulse-dot");
            const badge = document.getElementById("vis-badge");
            if (!buttons.length || !dot || !badge) return null;
            return {
              buttonCount: buttons.length,
              buttons: buttons.map((btn) => ({
                id: btn.id || null,
                text: btn.textContent?.trim() || "",
                touchAction: getComputedStyle(btn).touchAction
              })),
              origin: String(window.origin),
              hasBsPaused: document.documentElement.classList.contains("bs-paused"),
              dataVisibility: document.documentElement.dataset.visibility ?? null,
              animationPlayState: getComputedStyle(dot).animationPlayState,
              badgeText: badge.textContent?.trim() || "",
              canvas: (() => {
                const c = document.getElementById("dpi-canvas");
                if (!c) return null;
                const r = c.getBoundingClientRect();
                return {
                  attrW: c.width,
                  attrH: c.height,
                  rectW: Number(r.width.toFixed(1)),
                  rectH: Number(r.height.toFixed(1))
                };
              })()
            };
          })()`
        ),
      { timeoutMs: 10000, intervalMs: 150 }
    );

    check(
      "widget-sandbox-button-touch-action",
      Boolean(
        sandboxInitial?.buttonCount >= 2 &&
          sandboxInitial.buttons.every((b) => b.touchAction === "manipulation")
      ),
      sandboxInitial?.buttons
    );

    check(
      "widget-sandbox-initial-visible",
      Boolean(
        sandboxInitial &&
          sandboxInitial.origin === "null" &&
          sandboxInitial.hasBsPaused === false &&
          sandboxInitial.dataVisibility === "visible" &&
          sandboxInitial.canvas?.attrW > 0 &&
          sandboxInitial.canvas?.rectW > 0 &&
          sandboxInitial.canvas?.rectH > 0
      ),
      {
        origin: sandboxInitial?.origin,
        hasBsPaused: sandboxInitial?.hasBsPaused,
        dataVisibility: sandboxInitial?.dataVisibility,
        animationPlayState: sandboxInitial?.animationPlayState,
        canvas: sandboxInitial?.canvas
      }
    );

    await run(`
      document.querySelector(".chat-messages").scrollTo({ top: 0, behavior: "instant" });
      new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    `);

    for (const mode of VISION_MODES) {
      const filePath = path.join(OUT_DIR, `${mode}.png`);
      try {
        const applied = await tracker.setVisionDeficiency(mode);
        await run("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
        await screenshot(cdp, filePath);
        const bytes = statSync(filePath).size;
        visionResults.push({
          mode,
          ok: bytes > 0,
          sandboxOopifApplied: applied.sandboxOopif,
          file: path.relative(REPO_ROOT, filePath),
          bytes,
          error: null
        });
      } catch (error) {
        visionResults.push({
          mode,
          ok: false,
          sandboxOopifApplied: false,
          file: path.relative(REPO_ROOT, filePath),
          bytes: 0,
          error: error.message
        });
      }
    }

    try {
      await tracker.setVisionDeficiency("none");
      visionResetOk = true;
    } catch (error) {
      visionResetOk = false;
      log(`FAIL vision-deficiency-reset ${error.message}`);
    }

    check(
      "vision-deficiency-modes-captured",
      visionResults.length === VISION_MODES.length &&
        visionResults.every((item) => item.ok && item.sandboxOopifApplied === true) &&
        visionResetOk,
      {
        visionResetOk,
        modes: visionResults.map(({ mode, ok, sandboxOopifApplied, bytes, error }) => ({
          mode,
          ok,
          sandboxOopifApplied,
          bytes,
          error
        }))
      }
    );

    await run(`(() => {
      const scroller = document.querySelector(".chat-messages");
      const spacer = document.createElement("div");
      spacer.id = "scroll-spacer";
      spacer.style.cssText = "height:2000px;flex:none";
      scroller.appendChild(spacer);
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: "instant" });
      return { scrollTop: scroller.scrollTop, scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight };
    })()`);

    sandboxPaused = await waitFor(
      "微件离屏后暂停",
      async () => {
        const snap = await tracker.evalInSandbox(
          target.id,
          `(() => {
            const dot = document.getElementById("pulse-dot");
            const badge = document.getElementById("vis-badge");
            const hasBsPaused = document.documentElement.classList.contains("bs-paused");
            const dataVisibility = document.documentElement.dataset.visibility ?? null;
            if (!hasBsPaused || dataVisibility !== "paused") return null;
            return {
              hasBsPaused,
              dataVisibility,
              animationPlayState: dot ? getComputedStyle(dot).animationPlayState : null,
              badgeText: badge?.textContent?.trim() || "",
              visEvents: Array.isArray(window.__bsVisEvents) ? window.__bsVisEvents : []
            };
          })()`
        );
        return snap;
      },
      { timeoutMs: 8000, intervalMs: 120 }
    );

    check(
      "widget-sandbox-offscreen-paused",
      Boolean(
        sandboxPaused?.hasBsPaused === true &&
          sandboxPaused.dataVisibility === "paused" &&
          sandboxPaused.animationPlayState === "paused" &&
          sandboxPaused.badgeText === "paused" &&
          sandboxPaused.visEvents.some((e) => e?.visibility === "paused" && e?.paused === true)
      ),
      sandboxPaused
    );

    await run(`document.querySelector(".chat-messages").scrollTo({ top: 0, behavior: "instant" });`);

    sandboxResumed = await waitFor(
      "微件回视口后恢复",
      async () => {
        const snap = await tracker.evalInSandbox(
          target.id,
          `(() => {
            const dot = document.getElementById("pulse-dot");
            const badge = document.getElementById("vis-badge");
            const hasBsPaused = document.documentElement.classList.contains("bs-paused");
            const dataVisibility = document.documentElement.dataset.visibility ?? null;
            if (hasBsPaused || dataVisibility !== "visible") return null;
            return {
              hasBsPaused,
              dataVisibility,
              animationPlayState: dot ? getComputedStyle(dot).animationPlayState : null,
              badgeText: badge?.textContent?.trim() || "",
              visEvents: Array.isArray(window.__bsVisEvents) ? window.__bsVisEvents : []
            };
          })()`
        );
        return snap;
      },
      { timeoutMs: 8000, intervalMs: 120 }
    );

    check(
      "widget-sandbox-inview-resumed",
      Boolean(
        sandboxResumed?.hasBsPaused === false &&
          sandboxResumed.dataVisibility === "visible" &&
          sandboxResumed.animationPlayState === "running" &&
          sandboxResumed.badgeText === "visible" &&
          sandboxResumed.visEvents.length >= 2 &&
          sandboxResumed.visEvents.at(-1)?.visibility === "visible" &&
          sandboxResumed.visEvents.at(-1)?.paused === false
      ),
      sandboxResumed
    );
  } catch (error) {
    check("scenario-execution", false, error.message);
    await screenshot(cdp, path.join(OUT_DIR, "failure.png")).catch(() => {});
  } finally {
    if (!visionResetOk) {
      await tracker.setVisionDeficiency("none").catch(() => {});
    }
    await tracker.close().catch(() => {});
    const consoleErrors = watcher.consoleLog.filter(
      (entry) => entry.type === "error" || entry.type === "log:error"
    );
    check("zero-console-errors", consoleErrors.length === 0, {
      count: consoleErrors.length,
      samples: consoleErrors.slice(0, 5)
    });
    await writeEvidence(OUT_DIR, {
      scenario: NAME,
      browser: ctx.browser.version?.Browser || null,
      timestamp: new Date().toISOString(),
      visionResetOk,
      visionModes: visionResults,
      semantics,
      sandboxLifecycle: {
        initial: sandboxInitial,
        paused: sandboxPaused,
        resumed: sandboxResumed
      },
      consoleErrorCount: consoleErrors.length,
      consoleErrors,
      checks
    });
  }
});
