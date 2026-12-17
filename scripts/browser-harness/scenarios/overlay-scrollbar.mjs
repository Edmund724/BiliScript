import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import {
  DEFAULT_DIST, REPO_ROOT, artifactDir, attachPage, log, screenshot, waitFor, withBrowser, writeEvidence
} from "../harness.mjs";

const out = artifactDir(path.join("scenarios", "overlay-scrollbar"));
const css = [
  "tokens-primitive", "reader", "reader-gate", "custom-select", "reader-settings-shell",
  "reader-settings-providers", "github-markdown", "reader-chat"
].map(name => readFileSync(path.join(DEFAULT_DIST, "entry", "styles", name + ".css"), "utf8")).join("\n");
const { outputFiles } = await build({
  stdin: {
    resolveDir: REPO_ROOT,
    contents: `
      export { bindReaderScrollbars } from "./packages/reader/src/reader/scroll-areas.ts";
      export { createScrollFollowController } from "./apps/extension/src/reader/chat-scroll-follow.ts";
    `
  },
  bundle: true, write: false, globalName: "ScrollUI", platform: "browser"
});

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok, detail });
  log(`${ok ? "PASS" : "FAIL"} ${name} ${JSON.stringify(detail)}`);
  if (!ok) process.exitCode = 1;
}

await withBrowser({ loadExtension: false }, async ctx => {
  const { cdp, target } = await attachPage(ctx.browser, {
    viewport: { width: 940, height: 590, deviceScaleFactor: 1, mobile: false }
  });
  ctx.cdps = [cdp];
  const run = expression => cdp.evaluate(expression);
  const until = (name, condition) => waitFor(name, () => run(condition), { timeoutMs: 4000 });
  const pointer = (type, x, y, buttons = 0) => cdp.send("Input.dispatchMouseEvent", {
    type, x, y, buttons, button: buttons || type === "mouseReleased" ? "left" : "none",
    clickCount: type === "mouseMoved" ? 0 : 1
  });

  try {
    await cdp.send("Page.setDocumentContent", {
      frameId: target.id,
      html: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${css}</style>
        <body style="margin:0">
          <div id="biliscript-reading-view" data-theme="light" data-palette="flyme" class="open"
            style="position:static;display:block;translate:none;transition:none;width:900px;height:550px">
            <div style="display:flex;gap:32px;align-items:start">
              <div class="biliscript-reading-chat" style="height:300px;width:370px;flex:none">
                <main class="chat-messages" style="margin:0"><div style="flex:none;height:2100px">对话记录</div></main>
              </div>
              <div style="position:relative;width:220px">
                <div class="custom-select-dropdown" style="top:0;width:220px;box-sizing:border-box">
                  ${Array.from({length: 9}, (_, i) => '<button class="custom-select-option">选项 '+(i+1)+'</button>').join("")}
                </div>
              </div>
              <div style="position:relative;width:200px;height:200px">
                <div class="biliscript-reading-settings-panel" style="height:180px;box-sizing:border-box">
                  <div style="height:14000px">设置</div>
                </div>
              </div>
            </div>
            <div class="markdown-body" style="width:400px;position:relative;margin-top:48px">
              <pre tabindex="0"><code>${"abcdefgh ".repeat(40)}</code></pre>
            </div>
          </div>
        </body>`
    });
    await run(outputFiles[0].text);
    await run(`
      const root = document.getElementById("biliscript-reading-view");
      const chat = root.querySelector(".chat-messages");
      const menu = root.querySelector(".custom-select-dropdown");
      const settings = root.querySelector(".biliscript-reading-settings-panel");
      const code = root.querySelector("pre");
      let auto = true, clicks = 0;
      menu.addEventListener("click", () => clicks++);
      const follow = ScrollUI.createScrollFollowController({
        messages: chat, scrollBottomBtn: document.createElement("button"),
        setAutoScroll: enabled => { auto = enabled }, scrollToBottom: () => {}
      });
      follow.bind();
      const dispose = ScrollUI.bindReaderScrollbars(root);
      function bar(el) {
        const rail = el.nextElementSibling;
        if (!rail?.hasAttribute("data-biliscript-rail")) return null;
        const box = rail.getBoundingClientRect(), owner = el.getBoundingClientRect();
        const thumb = getComputedStyle(rail, "::before"), axis = rail.dataset.biliscriptRail;
        const x = box.left + 6, y = box.top + 6;
        return {
          axis, x, y, track: axis === "y" ? box.height : box.width,
          length: parseFloat(axis === "y" ? thumb.height : thumb.width),
          gap: axis === "y" ? owner.right - box.right - el.clientLeft : owner.bottom - box.bottom - el.clientTop,
          gutter: axis === "y" ? el.offsetWidth - el.clientWidth - 2 * el.clientLeft
                              : el.offsetHeight - el.clientHeight - 2 * el.clientTop,
          hit: el.contains(document.elementFromPoint(x, y)), scale: thumb.scale,
          opacity: Number(thumb.opacity), color: getComputedStyle(rail).backgroundColor
        };
      }
    `);
    await until("显示两轴滚动条", "[chat, menu, settings, code].every(el => bar(el)?.track > 0)");
    const [chatBar, menuBar, longBar, codeBar] = await run("[chat,menu,settings,code].map(bar)");
    check("纵横条不占空间且靠边", [chatBar, menuBar, longBar, codeBar].every(m => m.gutter === 0 && Math.abs(m.gap) <= 1 && m.hit), [chatBar,menuBar,longBar,codeBar]);
    check("菜单上限与长列表下限", menuBar.length === menuBar.track / 2 && longBar.length === 24, { menuBar, longBar });
    await screenshot(cdp, path.join(out, "idle.png"));
    await pointer("mouseMoved", chatBar.x - 8, chatBar.y + 6);
    await until("靠边加粗", 'bar(chat).scale === "1"');
    const hover = await run("bar(chat)");
    check("靠近边缘显示底槽", hover.color !== chatBar.color && hover.opacity > chatBar.opacity, hover);
    await pointer("mousePressed", chatBar.x, chatBar.y + 6, 1);
    await until("拖动加深", "bar(chat).opacity > 0.7");
    check("按下立即退出追底", !(await run("auto")), await run("bar(chat)"));
    await pointer("mouseMoved", chatBar.x - 110, chatBar.y + chatBar.track + 30, 1);
    await screenshot(cdp, path.join(out, "drag.png"));
    await pointer("mouseReleased", chatBar.x - 110, chatBar.y + chatBar.track + 30);
    const remaining = await run("chat.scrollHeight - chat.scrollTop - chat.clientHeight");
    check("拖出轨道仍能滚到底部", remaining <= 1, remaining);
    await pointer("mousePressed", codeBar.x + 12, codeBar.y, 1);
    await pointer("mouseMoved", codeBar.x + codeBar.track, codeBar.y, 1);
    await pointer("mouseReleased", codeBar.x + codeBar.track, codeBar.y);
    const rest = await run("code.scrollWidth - code.scrollLeft - code.clientWidth");
    check("水平拖动到达末端", rest <= 1, rest);
    await run(`
      menu.popover="manual"; menu.dataset.floating="true";
      menu.style.minWidth="220px"; menu.style.left="460px"; menu.style.top="50px"; menu.showPopover();
    `);
    await until("顶层菜单定位", 'menu.nextElementSibling?.matches(":popover-open") && Math.abs(bar(menu).gap) <= 1');
    const floating = await run("bar(menu)");
    check("浮动菜单轨道可操作", floating.hit, floating);
    await pointer("mousePressed", floating.x, floating.y + 12, 1);
    await pointer("mouseMoved", floating.x, floating.y + 240, 1);
    await pointer("mouseReleased", floating.x, floating.y + 240);
    check("拖动不触发选项", await run("menu.scrollTop > 0 && clicks === 0"), await run("({clicks, top:menu.scrollTop})"));
    await run("menu.hidePopover(); chat.replaceChildren(); settings.remove();");
    await until("隐藏或移除时清理", "root.querySelectorAll('[data-biliscript-rail]').length === 1");
    check("内容缩短后释放轨道", await run("!bar(chat) && !!bar(code)"));
    await run("dispose(); follow.destroy()");
    check("卸载恢复原生滚动", await run("!root.querySelector('[data-biliscript-scrollarea], [data-biliscript-rail]')"));
  } finally {
    await screenshot(cdp, path.join(out, "end.png"));
    await writeEvidence(out, {checks});
  }
});
