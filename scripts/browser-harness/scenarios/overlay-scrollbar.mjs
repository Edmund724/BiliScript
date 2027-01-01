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
      export { bindReaderScrollbars } from "@biliscript/reader/views/scroll-areas";
      export { createChatStreamRenderer } from "@biliscript/reader/chat/chat-stream-render";
      export { buildReadingSubtitleItemHtml } from "@biliscript/reader/views/batched-render";
      export { confirmDialog } from "@biliscript/reader/ui/confirm-dialog";
      export { linkifyAssistantTimestamps, findSubtitlePreviewAtTime } from "@biliscript/reader/ui/timestamp-nav";
      export { createScrollFollowController } from "./apps/extension/src/reader/chat/scroll-follow.ts";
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
  const key = async (key, windowsVirtualKeyCode) => {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, windowsVirtualKeyCode, text: key === "Enter" ? "\r" : undefined });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, windowsVirtualKeyCode });
  };

  try {
    await cdp.send("Page.setDocumentContent", {
      frameId: target.id,
      html: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${css}</style>
      <body data-biliscript-reader-mode="1" style="margin:0">
        <div id="biliscript-reading-view" data-theme="light" data-palette="flyme" class="open"
          data-biliscript-reader-restore="1" data-biliscript-reader-ready="1"
          style="--biliscript-script-left:0px;--biliscript-script-top:0px;--biliscript-script-width:900px;--biliscript-script-height:550px">
          <div class="biliscript-reading-resize-handle"></div>
          <div class="biliscript-reading-script-panel">
            <div style="display:flex;gap:32px;align-items:start;padding-left:var(--bs-gutter)">
              <div class="biliscript-reading-chat" style="height:300px;width:354px;flex:none">
                <main class="chat-messages"><div style="flex:none;height:2100px">对话记录</div></main>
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
        </div>
      </body>`
    });
    await run(`
      const storageListeners = new Set();
      window.chrome = {
        storage: {
          onChanged: {
            addListener: fn => storageListeners.add(fn),
            removeListener: fn => storageListeners.delete(fn)
          }
        }
      };
      window.__emitSync = changes => {
        for (const fn of storageListeners) fn(changes, "sync");
      };
    `);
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
    await run('document.documentElement.style.scrollbarColor = "#606060 transparent"');
    const hostGutters = await run("[chat, menu, settings, code].map(el => bar(el).gutter)");
    check("继承宿主滚动条配色时原生条仍不占位", hostGutters.every(width => width === 0), hostGutters);
    await run('document.documentElement.style.removeProperty("scrollbar-color")');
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
    await run(`
      const user = text => '<div class="chat-msg chat-msg-user"><div class="chat-msg-user-body">'+text+'</div></div>';
      const reply = body => '<div class="chat-msg chat-msg-assistant" style="flex:none"><div class="markdown-body">'+body+'</div></div>';
      chat.innerHTML = user("中国大学的 QS 排名前三") +
        reply('<div class="biliscript-md-code"><pre><code>'+('abcdefgh '.repeat(18)+'\\n').repeat(50)+'</code></pre></div>') +
        user("前十") + reply('<div class="biliscript-md-table" data-table-layout="scroll"><div class="biliscript-md-table-scroll"><table style="width:1200px;height:900px"><tbody><tr><td>大学排名</td></tr></tbody></table></div></div>') +
        user("上海大学在中国大学里排名第几？") + reply('<p style="height:500px">最后一轮</p>');
      const block = chat.querySelector("pre"), table = chat.querySelector(".biliscript-md-table-scroll");
      const gap = el => Math.round(chat.getBoundingClientRect().bottom - el.nextElementSibling.getBoundingClientRect().bottom);
      const jump = (el, offset) => chat.scrollBy({top:el.getBoundingClientRect().top-chat.getBoundingClientRect().top+offset,behavior:"instant"});
    `);
    await until("长代码出现横条", "bar(block)?.axis === 'x'");
    check("代码横条贴合可见底边", await run("Math.abs(gap(block)) < 2 && bar(block).hit"), await run("gap(block)"));
    await run("jump(block,230)");
    await until("纵向滚动后保持吸底", "Math.abs(gap(block)) < 2");
    const clipped = await run("bar(block)");
    await pointer("mousePressed", clipped.x, clipped.y, 1);
    await pointer("mouseMoved", clipped.x + clipped.track, clipped.y, 1);
    await pointer("mouseReleased", clipped.x + clipped.track, clipped.y);
    check("长代码在可视底边拖到末端", await run("block.scrollWidth-block.scrollLeft-block.clientWidth <= 1"));
    await run("jump(block,block.offsetHeight-120)");
    await until("代码末端进入视口后横条归位", "bar(block) && Math.abs(bar(block).gap) < 2 && gap(block)>100");
    await run("jump(table,170)");
    await until("宽表格横条吸底", "bar(table)?.axis==='x' && Math.abs(gap(table)) < 2");
    check("宽表格横条贴合可见底边", await run("bar(table).hit"));
    await screenshot(cdp, path.join(out, "table.png"));
    await run(`
      const nav = root.querySelector(".chat-turns");
      const activeTurn = () => turns.querySelector("[aria-current]")?.textContent;
      const turns = nav.querySelector(".chat-turn-list");
      const marksOnly = () => !nav.hidden && !nav.hasAttribute("data-open") &&
        turns.children.length === 3 && turns.offsetHeight > 0 &&
        getComputedStyle(turns.querySelector("[aria-current]"), "::after").scale > 1 &&
        !turns.querySelector("span").offsetWidth;
      const center = el => {
        const r = el.getBoundingClientRect();
        return { x:r.left+r.width/2, y:r.top+r.height/2 };
      };
      const hitAt = (el,x,y) => el.offsetWidth > 0 && el.offsetHeight > 0 && el.contains(document.elementFromPoint(x,y));
      const firstQuestion = chat.querySelector(".chat-msg-user");
      const idleTop = chat.scrollTop;
    `);
    check("左侧节点避开调宽手柄和正文，右侧保留滚动条", await run(`marksOnly() && !!bar(chat) &&
      nav.getBoundingClientRect().left >= root.querySelector(".biliscript-reading-resize-handle").getBoundingClientRect().right &&
      nav.getBoundingClientRect().right <= table.getBoundingClientRect().left`));
    await screenshot(cdp, path.join(out, "turns.png"));
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    const touch = await run("center(turns.children[0])");
    await cdp.send("Input.dispatchTouchEvent", {type:"touchStart", touchPoints:[touch]});
    await cdp.send("Input.dispatchTouchEvent", {type:"touchMove", touchPoints:[{...touch, y:touch.y+12}]});
    await cdp.send("Input.dispatchTouchEvent", {type:"touchCancel", touchPoints:[]});
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    check("触屏操作不展开摘要", await run("marksOnly() && nav.querySelector('.chat-turn-preview').hidden && chat.scrollTop === idleTop"));
    await pointer("mouseMoved", chatBar.x - 40, chatBar.y + 45);
    check("显示三个节点，当前为第二轮", await run("marksOnly() && activeTurn() === '前十'"));
    const dot = await run("center(nav.querySelector('.chat-turn-list button'))");
    await pointer("mouseMoved", dot.x, dot.y);
    await until("悬停显示单个节点预览", "!nav.querySelector('.chat-turn-preview').hidden");
    const firstPreview = await run(`(() => {
      const tip = nav.querySelector('.chat-turn-preview');
      const r = tip.getBoundingClientRect();
      return {
        open: nav.hasAttribute('data-open'),
        text: tip.textContent,
        width: r.width,
        left: r.left,
        right: r.right,
        chatRight: chat.getBoundingClientRect().right
      };
    })()`);
    check("悬停节点仅显示当前节点预览且不展开全部列表",
      !firstPreview.open &&
      firstPreview.text === '中国大学的 QS 排名前三' &&
      firstPreview.right <= firstPreview.chatRight &&
      await run("chat.scrollTop === idleTop"),
      firstPreview);
    await screenshot(cdp, path.join(out, "preview.png"));
    await pointer("mouseMoved", chatBar.x - 24, dot.y);
    await until("移出节点隐藏预览", "nav.querySelector('.chat-turn-preview').hidden");
    check("移出预览后保留节点且不改变阅读位置", await run("marksOnly() && chat.scrollTop === idleTop"));
    await pointer("mouseMoved", dot.x, dot.y);
    await until("再次悬停显示预览", "!nav.querySelector('.chat-turn-preview').hidden");
    check("悬停预览不遮挡原节点热区", await run(`hitAt(turns.children[0], ${dot.x}, ${dot.y})`));
    await run("auto = true");
    await pointer("mousePressed", dot.x, dot.y, 1);
    await pointer("mouseReleased", dot.x, dot.y);
    await until("点击跳转", "Math.abs(chat.scrollTop - Math.max(0, firstQuestion.offsetTop - 12)) < 2");
    await until("跳转后更新当前节点", "activeTurn() === firstQuestion.textContent");
    check("跳转暂停跟随且保留节点", await run("!auto && marksOnly()"), await run("({ auto, active:activeTurn(), width:nav.offsetWidth })"));
    await pointer("mouseMoved", 2, 2);
    await run("nav.focus()");
    await key("End", 35);
    check("键盘选择末轮", await run("document.activeElement.textContent.includes('上海大学') && nav.contains(document.activeElement)"));
    await key("ArrowUp", 38);
    await key("Enter", 13);
    await until("按回车定位第二轮", "Math.abs(chat.scrollTop - chat.querySelectorAll('.chat-msg-user')[1].offsetTop + 12) < 2");
    await run("nav.focus()");
    await key("Escape", 27);
    check("键盘退出后保留第二轮高亮并恢复对话焦点", await run("marksOnly() && activeTurn() === '前十' && document.activeElement === chat"), await run("({focus:document.activeElement.className, active:activeTurn(), width:nav.offsetWidth})"));
    await run("nav.focus()");
    await key("Home", 36);
    await run("const started = new Promise(resolve => chat.addEventListener('scroll', () => resolve(true), {once:true}))");
    await key("Enter", 13);
    await run("started");
    await pointer("mousePressed", chatBar.x - 60, chatBar.y + 65, 1);
    await pointer("mouseReleased", chatBar.x - 60, chatBar.y + 65);
    const interrupted = await run(`new Promise(resolve => {
      const top = chat.scrollTop;
      requestAnimationFrame(() => requestAnimationFrame(() => resolve({top, after:chat.scrollTop})));
    })`);
    check("指针操作中断跳转动画", interrupted.top > 0 && interrupted.top === interrupted.after, interrupted);
    await cdp.send("Emulation.setEmulatedMedia", { features: [{name:"prefers-reduced-motion",value:"reduce"}] });
    await run("nav.focus()");
    await key("Home", 36);
    await key("Enter", 13);
    check("减少动态时直接定位", await run("chat.scrollTop === 0 && activeTurn() === firstQuestion.textContent"));
    await cdp.send("Emulation.setEmulatedMedia", { features: [] });
    await run(`
      chat.innerHTML = Array.from({length:42}, (_, i) => user("提问" + (i+1)) + reply("<p>回答</p>")).join("");
      chat.scrollTo({ top:chat.scrollHeight, behavior:"instant" });
    `);
    await until("长会话加载", "chat.scrollTop > 0 && !nav.hidden");
    await run("nav.focus()");
    const longChat = await run(`({
      current: activeTurn(), scroll: turns.scrollTop,
      bottom: nav.getBoundingClientRect().bottom, viewport: chat.getBoundingClientRect().bottom,
      currentBottom: nav.querySelector('[aria-current]')?.getBoundingClientRect().bottom,
      last: chat.scrollHeight - chat.clientHeight - chat.scrollTop
    })`);
    check("当前轮次在长会话预览中可见", longChat.current === "提问42" && longChat.scroll > 0 &&
      longChat.bottom <= longChat.viewport && longChat.currentBottom <= longChat.bottom, longChat);
    await screenshot(cdp, path.join(out, "long.png"));
    await key("Escape", 27);
    const hoverPoint = await run("center(turns.children[39])");
    await pointer("mouseMoved", hoverPoint.x, hoverPoint.y);
    await until("长会话悬停单个节点预览", "!nav.querySelector('.chat-turn-preview').hidden && nav.querySelector('.chat-turn-preview').textContent.includes('40')");
    check("长会话悬停仅显示单个节点且保持命中", await run(`!nav.hasAttribute('data-open') && hitAt(turns.children[39],${hoverPoint.x},${hoverPoint.y})`));
    await run("nav.focus()");
    await until("展开全部轮次面板", "nav.hasAttribute('data-open')");
    check("节点导轨无底部三点按钮、无 1/n 顶栏且无数字序号", await run(`(() => {
      const labelStyle = getComputedStyle(turns.querySelector('button span'), '::before');
      return !nav.querySelector('.chat-turn-toggle') &&
        !nav.querySelector('.chat-turn-header') &&
        !nav.textContent.includes('紧凑索引') &&
        (labelStyle.content === 'none' || labelStyle.content === '');
    })()`));
    await pointer("mouseMoved", 2, 2);
    await run("window.__emitSync({ chatTimelineCompact: { newValue: true } })");
    await until("显示紧凑索引刻度", "nav.querySelector('.chat-turn-ticks').offsetHeight > 0 && !nav.hasAttribute('data-open')");
    check("紧凑索引为短横线刻度且无计数胶囊", await run("nav.querySelectorAll('.chat-turn-tick').length === 42 && !!nav.querySelector('.chat-turn-tick[aria-current]') && !nav.querySelector('.chat-turn-counter') && !turns.offsetHeight"));
    await screenshot(cdp, path.join(out, "compact.png"));
    const indexPoint = await run("center(nav.querySelector('.chat-turn-ticks'))");
    await pointer("mouseMoved", indexPoint.x, indexPoint.y);
    await until("悬停紧凑索引刻度弹出列表", "turns.scrollTop > 0 && nav.hasAttribute('data-open') && nav.querySelector('.chat-turn-ticks').offsetHeight > 0");
    await pointer("mouseMoved", 2, 2);
    await run("window.__emitSync({ chatTimelineRight: { newValue: true } })");
    await until("右侧紧凑索引", "nav.hasAttribute('data-right') && !nav.hasAttribute('data-open')");
    check("右侧紧凑索引避开滚动条", await run("nav.getBoundingClientRect().right === chat.getBoundingClientRect().right - 12 && bar(chat).hit"));
    const rightTicksPoint = await run("center(nav.querySelector('.chat-turn-ticks'))");
    await pointer("mouseMoved", rightTicksPoint.x, rightTicksPoint.y);
    await until("右侧悬停弹出紧凑列表", "nav.hasAttribute('data-open')");
    check("右侧紧凑列表无序号且刻度保持可见", await run(`(() => {
      const listRect = turns.getBoundingClientRect();
      const ticksRect = nav.querySelector('.chat-turn-ticks').getBoundingClientRect();
      const labelStyle = getComputedStyle(turns.querySelector('button span'), '::before');
      return listRect.right < ticksRect.left && (labelStyle.content === 'none' || labelStyle.content === '');
    })()`));
    await screenshot(cdp, path.join(out, "right.png"));
    await run("window.__emitSync({ chatTimelineCompact: { newValue: false } })");
    await pointer("mouseMoved", 2, 2);
    await until("切回右侧节点", "!nav.hasAttribute('data-compact') && !nav.hasAttribute('data-open')");
    const rightDot = await run("center(turns.children[40])");
    await pointer("mouseMoved", rightDot.x, rightDot.y);
    await until("右侧节点悬停显示单个预览", "!nav.querySelector('.chat-turn-preview').hidden && nav.querySelector('.chat-turn-preview').textContent.includes('提问41')");
    check("右侧悬停不展开列表且保持节点命中", await run(`!nav.hasAttribute('data-open') && hitAt(turns.children[40],${rightDot.x},${rightDot.y})`));
    await run("nav.focus()");
    await until("右侧面板展开", "nav.hasAttribute('data-open')");
    await run("window.__emitSync({ chatTimelineRight: { newValue: false } })");
    await until("切回左侧节点", "!nav.hasAttribute('data-right') && !nav.hasAttribute('data-open')");
    await run("chat.replaceChildren()");
    await until("清空轮次", "nav.hidden && chat.scrollTop === 0");
    check("切换会话清除历史预览", await run("!turns.textContent"));
    await run(`chat.innerHTML = user("WASM是什么") + reply("<p>回答</p>")`);
    await until("单轮消息同步", "turns.children.length === 1");
    check("单轮消息隐藏时间线", await run("nav.hidden && nav.offsetWidth === 0"));
    await run(`chat.insertAdjacentHTML("beforeend", user("S3又是什么") + reply("<p>回答</p>"))`);
    await until("双轮消息显示时间线", "!nav.hidden && turns.children.length === 2");
    check("双轮消息显示时间线", await run("turns.offsetHeight > 0 && !!turns.querySelector('[aria-current]')"));
    await run("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    const shortDot = await run("center(nav.querySelector('.chat-turn-list button'))");
    await pointer("mouseMoved", shortDot.x, shortDot.y);
    await until("悬停短问题节点预览", "!nav.querySelector('.chat-turn-preview').hidden");
    await run("nav.focus()");
    await until("展开短问题预览", "nav.hasAttribute('data-open')");
    const short = await run(`
      const labels = [...nav.querySelectorAll(".chat-turn-list button span")];
      const first = labels[0].parentElement;
      ({
        width: nav.offsetWidth,
        fits: labels.every(el => el.scrollWidth === el.clientWidth),
        hit: first.contains(document.elementFromPoint(${shortDot.x}, ${shortDot.y}))
      })
    `);
    check("短问题预览按内容收窄且保留左侧热区", short.width < 264 && short.fits && short.hit, short);
    await screenshot(cdp, path.join(out, "short-turns.png"));
    await pointer("mouseMoved", 2, 2);
    await run(`chat.insertAdjacentHTML("beforeend", user("请详细说明".repeat(12)))`);
    await until("长问题同步", "turns.children.length === 3");
    await run("nav.focus()");
    const wide = await run(`
      const lastLabel = nav.querySelector(".chat-turn-list button:last-child span");
      ({ width: nav.offsetWidth, clipped: lastLabel.scrollWidth > lastLabel.clientWidth })
    `);
    check("长问题预览限制宽度并截断文本", wide.width === 264 && wide.clipped, wide);
    await run("chat.parentElement.style.width = '216px'");
    await until("窄容器自动隐藏时间线", "nav.hidden && nav.offsetWidth === 0");
    check("窄容器隐藏时间线并释放文字宽度", await run("getComputedStyle(chat).paddingLeft === '0px'"));
    await run("chat.parentElement.style.width = '354px'");
    await until("恢复宽度后重新显示时间线", "!nav.hidden && nav.offsetWidth > 0");
    await key("Escape", 27);
    const stamp = await run(`
      chat.innerHTML = reply('<p style="padding:130px 0 500px">重点见 [01:15]</p>');
      const subtitles = [{ from: 70, to: 80, content: "滚动后的字幕" }];
      ScrollUI.linkifyAssistantTimestamps(chat.querySelector(".markdown-body"), {
        tooltipContainer: chat,
        getSubtitlePreview: seconds => ScrollUI.findSubtitlePreviewAtTime(subtitles, seconds),
        getDanmakuPreview: () => [{
          timeSec: 75, time: "1:15", content: "这个公式少了负号", count: 8, likes: 36, isUp: false,
          variants: [{ timeSec: 76, content: "这里的公式少了负号！" }]
        }]
      });
      const timestamp = chat.querySelector(".chat-timestamp-link");
      const preview = () => chat.querySelector(".chat-timestamp-tooltip-text")?.textContent;
      const nextPaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
      nextPaint().then(() => {
        const rect = timestamp.getBoundingClientRect();
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        return { x, y, hit: rect.width > 0 && rect.height > 0 && document.elementFromPoint(x, y) === timestamp };
      })
    `);
    check("时间戳中心可悬停", stamp.hit, stamp);
    await pointer("mouseMoved", stamp.x, stamp.y);
    await until("时间戳显示字幕", 'preview() === "滚动后的字幕"');
    const scroll = pixels => run(`chat.scrollBy({ top: ${pixels}, behavior: "instant" }); nextPaint()`);
    await scroll(4);
    check("滚动后指针仍在时间戳上时保留字幕", await run('chat.scrollTop === 4 && timestamp.matches(":hover") && preview() === "滚动后的字幕"'));
    await scroll(180);
    await until("时间戳滚出视口后关闭字幕", '!timestamp.matches(":hover") && !preview()');
    await scroll(-184);
    await pointer("mouseMoved", stamp.x, stamp.y);
    await until("时间戳预览可展开", 'chat.querySelector(".chat-timestamp-tooltip summary")?.offsetWidth > 0');
    const toggle = await run(`
      const originals = chat.querySelector(".chat-timestamp-tooltip details");
      const toggleRect = originals.querySelector("summary").getBoundingClientRect();
      ({x: toggleRect.left + toggleRect.width / 2, y: toggleRect.top + toggleRect.height / 2})
    `);
    await pointer("mouseMoved", toggle.x, toggle.y);
    await pointer("mousePressed", toggle.x, toggle.y, 1);
    await pointer("mouseReleased", toggle.x, toggle.y);
    await until("展开差异原文", "originals.open && originals.isConnected");
    await run("nextPaint()");
    const original = await run(`
      const row = originals.querySelector("div");
      const rowRect = row.getBoundingClientRect(), bounds = chat.getBoundingClientRect();
      const tipRect = originals.closest("[data-chat-timestamp-tooltip]").getBoundingClientRect();
      ({text: row.textContent, visible: rowRect.height > 0 && rowRect.top >= bounds.top &&
        rowRect.bottom <= Math.min(bounds.bottom, tipRect.bottom) && tipRect.bottom <= timestamp.getBoundingClientRect().top})
    `);
    check("展开后合并原文位于对话视口内", original.visible && original.text.includes("1:16 这里的公式少了负号！"), original);
    await screenshot(cdp, path.join(out, "danmaku.png"));
    const notice = await run(`
      void ScrollUI.confirmDialog({ message: "录音将发送给 longdictationservicewithoutwordbreaks.voice.test.invalid 转成文字，可能收费。" });
      const dialog = root.querySelector(".confirm-dialog");
      const dialogHost = dialog.parentElement;
      Promise.all(dialog.getAnimations().map(animation => animation.finished)).then(() => ({
        width: dialog.clientWidth, height: dialog.clientHeight, scrollWidth: dialog.scrollWidth, scrollHeight: dialog.scrollHeight
      }))
    `);
    check("确认框完整显示长域名", notice.width === notice.scrollWidth && notice.height === notice.scrollHeight, notice);
    await screenshot(cdp, path.join(out, "confirm.png"));
    await run(`
      dialog.style.maxHeight = dialog.offsetHeight - 20 + "px";
      dialog.scrollTop = dialog.scrollHeight;
    `);
    await until("限高后出现纵向滚动条", 'dialogHost.querySelector("[data-biliscript-rail=y]")?.offsetHeight > 0');
    const cancel = await run(`
      const cancelButton = dialog.querySelector(".confirm-dialog-cancel");
      const rail = dialogHost.querySelector("[data-biliscript-rail=y]");
      const exitFrames = [];
      let frame;
      function sampleExit() {
        exitFrames.push({ opacity: getComputedStyle(dialog).opacity, railWidth: rail.offsetWidth });
        frame = requestAnimationFrame(sampleExit);
      }
      cancelButton.addEventListener("click", () => requestAnimationFrame(sampleExit), { once: true });
      const rect = cancelButton.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      ({ x, y, hit: rect.width > 0 && rect.height > 0 && document.elementFromPoint(x, y) === cancelButton })
    `);
    check("取消按钮可点击", cancel.hit, cancel);
    await pointer("mouseMoved", cancel.x, cancel.y);
    await pointer("mousePressed", cancel.x, cancel.y, 1);
    await pointer("mouseReleased", cancel.x, cancel.y);
    await until("确认框关闭", "!dialog.isConnected");
    const exit = await run("cancelAnimationFrame(frame); exitFrames");
    check("取消确认时滚动条不滞留", exit.length > 0 && exit.every(sample => sample.railWidth === 0), exit);
    await run(`
      const summary = '<ol>' + ('<li>' + '选购建议和性能分析，结合评论区的实际反馈。'.repeat(6) + '</li>').repeat(32) + '</ol>';
      chat.innerHTML = user("总结") + reply(summary) + user("补充评论") + reply(summary)
        + user("A 级") + reply(summary) + user("S 级") + reply(summary);
      chat.scrollTo({ top: 0, behavior: "instant" });
      const lastQuestion = chat.querySelectorAll(".chat-msg-user")[3];
      nextPaint()
    `);
    await until("四轮索引可见", "turns.children.length === 4 && !nav.hidden");
    const beforeJump = await run("chat.scrollHeight");
    const lastDot = await run("center(turns.lastElementChild)");
    await pointer("mouseMoved", lastDot.x, lastDot.y);
    check("末轮索引可点击", await run(`hitAt(turns.lastElementChild, ${lastDot.x}, ${lastDot.y})`));
    await pointer("mousePressed", lastDot.x, lastDot.y, 1);
    await pointer("mouseReleased", lastDot.x, lastDot.y);
    await until("跳转至末轮", "activeTurn() === 'S 级'");
    await run("nextPaint()");
    const landed = await run(`({
      height: chat.scrollHeight, inset: lastQuestion.offsetTop - chat.scrollTop,
      thumb: parseFloat(getComputedStyle(chat.nextElementSibling, "::before").translate.split(" ")[1]),
      travel: bar(chat).track - bar(chat).length
    })`);
    check("四轮等长总结跳转保持总高度和末轮位置", beforeJump === landed.height &&
      Math.abs(landed.inset - 12) <= 1 && Math.abs(landed.thumb / landed.travel - 0.75) < 0.02, {beforeJump, landed});
    await run(`
      follow.destroy();
      const renderer = ScrollUI.createChatStreamRenderer({
        messages: chat, getTimestampNavDeps: () => ({}), onAutoScrollReset: () => streamFollow.reset()
      });
      const streamFollow = ScrollUI.createScrollFollowController({
        messages: chat, scrollBottomBtn: document.createElement("button"),
        setAutoScroll: renderer.setAutoScroll, scrollToBottom: renderer.scrollToBottom,
        isProgrammaticFollowActive: renderer.isScrollFollowActive
      });
      streamFollow.bind();
      const bottomGap = () => chat.scrollHeight - chat.scrollTop - chat.clientHeight;
      renderer.messageArea.appendUserMessage("一键 AI 总结");
      const live = renderer.messageArea.appendAssistantMessage();
      live.setSubtitleContextCount(1955);
      live.appendThinking("阅读字幕和评论，整理要点。".repeat(90));
      nextPaint()
    `);
    await until("思考内容贴底", "chat.textContent.includes('阅读字幕和评论') && Math.abs(bottomGap()) <= 1");
    await run(`live.appendToken("正文开始"); nextPaint()`);
    await until("首段正文贴底", "chat.textContent.includes('正文开始') && Math.abs(bottomGap()) <= 1");
    await run(`live.appendToken("继续输出。".repeat(120) + "最后一段"); nextPaint()`);
    await until("思考折叠后继续跟随流式正文", "chat.textContent.includes('最后一段') && Math.abs(bottomGap()) <= 1");
    const beforeWrap = await run("live.node.offsetHeight");
    await run(`chat.parentElement.style.width = "288px"; nextPaint()`);
    await until("流式正文重新排版并贴底", "Math.abs(bottomGap()) <= 1");
    check("流式等待期间换行后仍贴底", await run("live.node.offsetHeight") > beforeWrap, await run("bottomGap()"));
    await run(`live.appendToken("后续内容".repeat(64) + "本轮结束"); nextPaint()`);
    await until("后续内容渲染结束", "chat.textContent.includes('本轮结束') && Math.abs(bottomGap()) <= 1");
    check("重新排版后继续跟随流式正文", await run("Math.abs(bottomGap()) <= 1"), await run("bottomGap()"));
    const readingPoint = await run("center(chat)");
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...readingPoint, deltaX: 0, deltaY: -240 });
    await until("上翻离开底部", "bottomGap() > 160");
    const readingTop = await run("chat.scrollTop");
    await run(`live.appendToken("手动阅读期间".repeat(64)); nextPaint()`);
    await until("上翻后新文字继续渲染", "chat.textContent.includes('手动阅读期间')");
    await run("nextPaint()");
    check("手动上翻后新文字不抢位置", await run("chat.scrollTop") === readingTop && !(await run("renderer.isScrollFollowActive()")));
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...readingPoint, deltaX: 0, deltaY: await run("chat.clientHeight + bottomGap()") });
    await until("手动滚回底部", "Math.abs(bottomGap()) <= 1");
    await run(`live.appendToken("恢复跟随".repeat(64)); nextPaint()`);
    await until("回到底部后恢复跟随", "chat.textContent.includes('恢复跟随') && Math.abs(bottomGap()) <= 1");
    check("回到底部后恢复跟随", await run("Math.abs(bottomGap()) <= 1"), await run("bottomGap()"));
    await run("streamFollow.destroy(); renderer.messageArea.clear()");
    await run(`
      const list = document.createElement("div");
      list.className = "biliscript-reading-subtitle";
      list.style.cssText = "width:360px;height:400px;flex:none";
      list.innerHTML = Array.from({ length: 1955 }, (_, index) => ScrollUI.buildReadingSubtitleItemHtml({
        index, from: index, to: index + 1, content: ("第" + index + "条字幕").repeat(1 + index % 12)
      }, false)).join("");
      root.querySelector(".biliscript-reading-script-panel").replaceChildren(list);
      const bottomGaps = () => {
        const rail = list.nextElementSibling;
        const thumb = getComputedStyle(rail, "::before");
        return {
          content: list.scrollHeight - list.clientHeight - list.scrollTop,
          thumb: rail.clientHeight - parseFloat(thumb.height) - parseFloat(thumb.translate.split(" ")[1])
        };
      };
    `);
    await until("字幕滚动条就绪", "bar(list)?.track > 0");
    await run("nextPaint()");
    const initialHeight = await run("list.scrollHeight");
    await run("list.scrollTo({ top: list.scrollHeight / 2, behavior: 'instant' }); nextPaint()");
    const track = await run("bar(list)");
    const middle = track.y - 6 + track.track / 2;
    check("字幕滑块中心可拖动", await run(`hitAt(list, ${track.x}, ${middle})`));
    await pointer("mousePressed", track.x, middle, 1);
    await pointer("mouseMoved", track.x, track.y + track.track, 1);
    await pointer("mouseReleased", track.x, track.y + track.track);
    await run("nextPaint()");
    const gaps = await run("bottomGaps()");
    const endHeight = await run("list.scrollHeight");
    check("长短字幕混排时滚动范围稳定", initialHeight === endHeight, {initialHeight, endHeight});
    check("滚到字幕末尾时滑块同步到底", Math.abs(gaps.content) <= 1 && Math.abs(gaps.thumb) <= 1, gaps);
    await run("dispose()");
    check("卸载恢复原生滚动", await run("!root.querySelector('.chat-turns, [data-biliscript-scrollarea], [data-biliscript-rail]')"));
  } finally {
    await screenshot(cdp, path.join(out, "end.png"));
    await writeEvidence(out, {checks});
  }
});
