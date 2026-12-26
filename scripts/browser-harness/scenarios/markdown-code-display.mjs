import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import {
  DEFAULT_DIST, REPO_ROOT, artifactDir, attachPage, log, screenshot, withBrowser, writeEvidence
} from "../harness.mjs";

const out = artifactDir(path.join("scenarios", "markdown-code-display"));
const css = ["tokens-primitive", "reader", "reader-gate", "github-markdown", "github-markdown-theme", "reader-chat"]
  .map(name => readFileSync(path.join(DEFAULT_DIST, "entry", "styles", name + ".css"), "utf8")).join("\n");
const { outputFiles } = await build({
  stdin: {
    resolveDir: REPO_ROOT,
    contents: `export { renderMarkdown, enhanceMarkdownCodeBlocks } from "@biliscript/reader/ui/markdown";
      export { bindReaderScrollbars } from "@biliscript/reader/views/scroll-areas";`
  },
  bundle: true, write: false, globalName: "Markdown", platform: "browser"
});
const code = [
  '应用 open("/workspace/plan.md")',
  '    └─ 系统调用 → VFS',
  '         └─ ext4 / xfs: 路径 → inode → 数据块号      ← 元数据全部在本机文件系统',
  '              └─ 块层 (合并请求、排队、预读)',
  '                   └─ virtio-blk 设备 → 设备"读第 4194304 块"',
  '                        └─ 物理/虚拟磁盘、云盘、chunk 文件'
].join("\n");
const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok, detail });
  log(`${ok ? "PASS" : "FAIL"} ${name} ${JSON.stringify(detail)}`);
  if (!ok) process.exitCode = 1;
}

await withBrowser({ loadExtension: false }, async ctx => {
  const viewport = { width: 572, height: 240, deviceScaleFactor: 1.25, mobile: false };
  const { cdp, target } = await attachPage(ctx.browser, { viewport });
  ctx.cdps = [cdp];
  const run = expression => cdp.evaluate(expression);
  async function click(selector) {
    const point = await run(`(() => {
      const el = find(${JSON.stringify(selector)});
      const box = el.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      return box.width > 0 && box.height > 0 && el.contains(document.elementFromPoint(x, y)) && { x, y };
    })()`);
    if (!point) throw new Error("指针无法命中 " + selector);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", buttons: 1, clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
  }
  try {
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await cdp.send("Page.setDocumentContent", {
      frameId: target.id,
      html: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${css}</style>
        <body data-biliscript-reader-mode="1" style="margin:0">
          <div id="biliscript-reading-view" class="open" data-palette="flyme" data-theme="light"
            style="position:static;translate:none;width:min(100%,572px);height:100dvh;padding:0;border:0">
            <div class="biliscript-reading-script-panel"><div class="biliscript-reading-tab-body is-active">
              <div class="biliscript-reading-chat"><main class="chat-messages"><div class="chat-msg-assistant">
                <div class="chat-msg-assistant-body markdown-body"></div>
              </div></main></div>
            </div></div>
          </div>
        </body></html>`
    });
    await run(outputFiles[0].text);
    await run(`
      const find = selector => document.querySelector(selector);
      const panel = find("#biliscript-reading-view");
      const host = find(".markdown-body");
      Markdown.bindReaderScrollbars(panel);
      const render = md => {
        host.innerHTML = Markdown.renderMarkdown(md);
        Markdown.enhanceMarkdownCodeBlocks(host);
      };
      render(${JSON.stringify("```\n" + code + "\n```")});
      const expand = find(".biliscript-md-code .biliscript-md-graphic-expand");
      const pre = find("pre");
      const measure = el => ({
        width: el.clientWidth, content: el.scrollWidth, size: parseFloat(getComputedStyle(el.querySelector("code")).fontSize),
        overflow: panel.scrollWidth - panel.clientWidth, text: el.textContent.trim() === ${JSON.stringify(code)}
      });
      const ready = () => document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => resolve(true))));
      ready();
    `);
    const inline = await run("measure(pre)");
    check("长行仅在代码块内横向滚动", inline.width > 0 && inline.content > inline.width && !inline.overflow && inline.text, inline);
    await screenshot(cdp, path.join(out, "inline.png"));
    await cdp.send("Emulation.setDeviceMetricsOverride", { ...viewport, width: 940, height: 384 });
    await run("pre.scrollLeft = pre.scrollWidth; const offset = pre.scrollLeft;");
    await click(".biliscript-md-code .biliscript-md-graphic-expand");
    await run("ready()");
    const expanded = await run(`({
      ...measure(find(".biliscript-md-code-dialog[open] pre")),
      copy: !!find("dialog [aria-label=复制代码]")
    })`);
    check("展开后代码保留缩进，可视区域和字号增大", expanded.copy && expanded.text &&
      expanded.width > inline.width && expanded.size > inline.size, expanded);
    await screenshot(cdp, path.join(out, "expanded.png"));
    await click("dialog[open] .biliscript-md-svg-dialog-close");
    const restored = await run(`({
      closed: !find("dialog"), focused: document.activeElement === expand,
      before: offset, after: host.querySelector("pre").scrollLeft
    })`);
    check("关闭后保留阅读位置并恢复焦点", restored.closed && restored.focused &&
      restored.before > 0 && restored.before === restored.after, restored);
    await cdp.send("Emulation.setDeviceMetricsOverride", { ...viewport, width: 320 });
    await run(`panel.dataset.theme = "dark"; render(${JSON.stringify("```typescript\nconst path = '/workspace/plan.md';\nconst text = await readFile(path, 'utf8');\n```")})`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
    await run("ready()");
    await screenshot(cdp, path.join(out, "dark.png"));
    await click(".biliscript-md-code .biliscript-md-graphic-expand");
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    check("窄栏按 Escape 返回代码块", await run('!find("dialog") && !!find(".biliscript-md-code pre") && panel.scrollWidth === panel.clientWidth'));
  } catch (error) {
    check("浏览器场景执行", false, error.message);
    await screenshot(cdp, path.join(out, "failure.png"));
  } finally {
    await writeEvidence(out, { checks });
  }
});
