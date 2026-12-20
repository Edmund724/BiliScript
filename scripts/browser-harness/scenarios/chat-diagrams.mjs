#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import {
  DEFAULT_DIST, REPO_ROOT, artifactDir, attachPage, log, screenshot, waitFor, withBrowser, writeEvidence
} from "../harness.mjs";

const out = artifactDir(path.join("scenarios", "chat-diagrams"));
const css = ["tokens-primitive", "reader", "reader-gate", "github-markdown", "reader-chat"]
  .map(name => readFileSync(path.join(DEFAULT_DIST, "entry", "styles", name + ".css"), "utf8"))
  .join("\n");
const { outputFiles } = await build({
  entryPoints: [path.join(REPO_ROOT, "packages/reader/src/chat/chat-stream-render.ts")],
  bundle: true, write: false, globalName: "Chat", platform: "browser"
});
const chart = [
  "```biliscript-chart",
  '{"title":"负载","unit":"次","sample":true,"x":["甲","乙","丙"],"series":[{"type":"bar","name":"请求","values":[2,4,1]},{"type":"line","name":"均值","values":[3,6,3]},{"type":"rule","name":"基准","value":3}]}',
  "```"
].join("\n");
const flow = [
  "```biliscript-flow",
  '{"title":"请求","nodes":["浏览器","服务器","缓存"],"steps":[{"label":"发送","detail":"访问服务器","path":[0,1]},{"label":"读取","detail":"查缓存","path":[1,2],"timestamp":125}]}',
  "```"
].join("\n");

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail });
  log(`${ok ? "PASS" : "FAIL"} ${name} ${JSON.stringify(detail)}`);
  if (!ok) process.exitCode = 1;
}

await withBrowser({ loadExtension: false }, async ctx => {
  const viewport = { width: 360, height: 860, deviceScaleFactor: 1, mobile: false };
  const { cdp, target } = await attachPage(ctx.browser, { viewport });
  ctx.cdps = [cdp];
  const run = expression => cdp.evaluate(expression);
  const until = (name, condition) => waitFor(name, () => run(condition));
  async function click(selector) {
    const point = await until(selector, `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || el.disabled) return null;
      const box = el.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      return box.width > 0 && box.height > 0 && el.contains(document.elementFromPoint(x, y)) && { x, y };
    })()`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", buttons: 1, clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
  }

  try {
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await cdp.send("Page.setDocumentContent", {
      frameId: target.id,
      html: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${css}</style>
        <body style="margin:0">
          <div id="biliscript-reading-view" class="open" data-palette="flyme" data-theme="light"
            style="position:static;translate:none;width:min(100%,360px);height:auto;padding:0;border:0">
            <div class="biliscript-reading-tab-body is-active">
              <div class="biliscript-reading-chat"><main class="chat-messages"></main></div>
            </div>
          </div>
        </body></html>`
    });
    await run(outputFiles[0].text);
    await run(`
      const find = selector => document.querySelector(selector);
      const panel = find("#biliscript-reading-view");
      const messages = find(".chat-messages");
      const renderer = Chat.createChatStreamRenderer({ messages, getTimestampNavDeps: () => ({}) });
      const turn = renderer.messageArea.appendAssistantMessage();
      const widthOfPlot = () => find(".biliscript-nw-plot").getBoundingClientRect().width;
      const readout = () => find(".biliscript-nw-readout").textContent;
      const layout = () => ({
        width: panel.clientWidth,
        plot: widthOfPlot(),
        overflow: Math.max(...[panel, messages, ...document.querySelectorAll(".biliscript-md-native, dialog[open]")]
          .map(el => el.scrollWidth - el.clientWidth))
      });
      turn.appendToken(${JSON.stringify(chart)});
    `);
    await until("流式图表可用", 'find(".biliscript-nw-readout") && readout().includes("甲")');
    await click(".biliscript-md-native-chart .biliscript-nw-plot");
    const selected = await run("readout()");
    check("点选中间一列联动两组数值", ["乙", "4", "6"].every(value => selected.includes(value)), selected);

    await run(`turn.appendToken(${JSON.stringify("\n\n" + flow)})`);
    await until("流程图可用", 'find(".biliscript-md-native-flow .biliscript-nw-next") !== null');
    await run("turn.finish()");
    await click(".biliscript-md-native-flow .biliscript-nw-next");
    const step = await run(`({
      node: find(".biliscript-nw-node[aria-current=step]")?.textContent,
      detail: find(".biliscript-md-native-flow").innerText,
      selected: readout()
    })`);
    check("回复结束后保留图表选择，下一步高亮缓存并显示详情",
      step.selected.includes("乙") && step.node?.includes("缓存") && step.detail.includes("查缓存"), step);
    const narrow = await run("layout()");
    check("窄栏图表与流程无横向溢出", narrow.width === 360 && narrow.plot > 0 && narrow.overflow === 0, narrow);
    await screenshot(cdp, path.join(out, "inline.png"));

    await cdp.send("Emulation.setDeviceMetricsOverride", { ...viewport, width: 960 });
    await click(".biliscript-md-native-chart .biliscript-md-graphic-expand");
    await until("放大后重绘图表", `widthOfPlot() > ${narrow.plot}`);
    await click("dialog.biliscript-nw-dialog[open] .biliscript-nw-series[aria-pressed=true]");
    const expanded = await run("layout()");
    check("放大视图可切换系列且无横向溢出",
      await run('!!find("dialog[open] .biliscript-nw-series[aria-pressed=false]")') && expanded.overflow === 0, expanded);
    await screenshot(cdp, path.join(out, "expanded.png"));
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await until("返回对话", '!find("dialog[open]") && !!find(".biliscript-md-native-chart .biliscript-nw-plot")');
    const restored = await run(`({
      selected: readout(), hidden: !!find(".biliscript-md-native-chart .biliscript-nw-series[aria-pressed=false]")
    })`);
    check("关闭放大视图保留选中列和系列状态", restored.selected.includes("乙") && restored.hidden, restored);
    await cdp.send("Emulation.setDeviceMetricsOverride", { ...viewport, width: 320 });
    await run('panel.dataset.theme = "dark"');
    await click(".biliscript-md-native-flow .biliscript-nw-prev");
    const compact = await run(`({
      ...layout(), detail: find(".biliscript-md-native-flow").innerText, selected: readout()
    })`);
    check("缩窄并切换主题后仍可返回上一步",
      compact.detail.includes("访问服务器") && compact.selected.includes("乙") &&
      compact.plot > 0 && compact.plot < narrow.plot && compact.overflow === 0, compact);
    await screenshot(cdp, path.join(out, "compact-dark.png"));
  } catch (error) {
    check("浏览器场景执行", false, error.message);
    await screenshot(cdp, path.join(out, "failure.png"));
  } finally {
    await writeEvidence(out, { checks });
  }
});
