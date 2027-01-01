import assert from "node:assert/strict";
import {
  CDP, artifactDir, attachPage, createWorkerSession, log, screenshot, waitFor, withBrowser, writeEvidence
} from "../harness.mjs";

const idle = process.argv.includes("idle");
const evidence = { idle, checks: [] };
const timeout = { timeoutMs: 6000, intervalMs: 80 };

function video(bvid, title) {
  const url = `https://www.bilibili.com/video/${bvid}/`;
  return {
    id: "conv-" + bvid, kind: "chat", site: "bilibili", bvid, isVideoContext: true,
    contextKey: "video:" + bvid + "|", contextUrl: url, contextTitle: title,
    contextRef: { url, bvid, site: "bilibili", title, isVideoContext: true, pageIndex: 1, pageCount: 1 },
    title, createdAt: 1000, updatedAt: 2000, messageCount: 2,
    messages: [{ role: "user", content: "介绍" + title }, { role: "assistant", content: title + "的历史回答" }]
  };
}

const first = video("BV1xx411c7mD", "视频甲");
const second = video("BV1yy411c7mD", "视频乙");
const other = video("BV1zz411c7mD", "视频丙");

async function check(label, condition) {
  await waitFor(label, condition, timeout);
  evidence.checks.push(label);
  log("PASS " + label);
}

async function loadVideo(page, record, worker) {
  await page.send("Page.enable");
  await page.send("Page.bringToFront");
  const html = `<!doctype html><meta charset="utf-8"><title>${record.title}</title>
    <div class="bpx-player-container"><video muted></video>
      <button id="fullscreen" onclick="document.fullscreenElement ? document.exitFullscreen() : this.parentElement.requestFullscreen()">全屏</button>
    </div>
    <script>document.onfullscreenchange = () => document.querySelector("#fullscreen").textContent = document.fullscreenElement ? "退出全屏" : "全屏";</script>
    <button id="toggle">切换侧栏</button>
    <div id="arc_toolbar_report" class="video-toolbar-container">
      <div class="video-toolbar-right"><span class="video-complaint">稿件举报</span></div>
    </div>`;
  await page.send("Fetch.enable", { patterns: [{ resourceType: "Document" }] });
  page.on("Fetch.requestPaused", ({ requestId }) => page.send("Fetch.fulfillRequest", {
    requestId, responseCode: 200,
    responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
    body: Buffer.from(html).toString("base64")
  }));
  await page.send("Page.navigate", { url: record.contextUrl });
  await waitFor("视频页载入", () => page.evaluate('document.readyState === "complete" && !!document.querySelector("#arc_toolbar_report")'), timeout);
  await worker.evaluate(`(async () => {
    const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        document.querySelector("#toggle").addEventListener("click", () =>
          chrome.runtime.sendMessage({ type: "side-panel-toggle-request" }));
      }
    });
  })()`);
}

async function click(panel, selector, scope = 'body[data-biliscript-reader-mode="1"] ') {
  const point = await waitFor("可点击 " + selector, () => panel.evaluate(`(async () => {
    const el = document.querySelector(${JSON.stringify(scope + selector)});
    if (!el) return null;
    const before = el.getBoundingClientRect();
    await new Promise(requestAnimationFrame);
    const rect = el.getBoundingClientRect();
    if (before.x !== rect.x || before.y !== rect.y) return null;
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    return rect.width && rect.height && el.contains(document.elementFromPoint(x, y)) && { x, y };
  })()`), timeout);
  await panel.send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", clickCount: 1 });
  await panel.send("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 });
}

async function searchHistory(panel) {
  await click(panel, "#biliscript-reading-chat-history-btn");
  await click(panel, "#biliscript-reading-chat-history-search-btn");
  await click(panel, ".chat-history-filters input");
  await panel.send("Input.insertText", { text: "的历史回答" });
  await check("全部对话按回答正文命中三个视频", () => panel.evaluate(`
    document.querySelectorAll(".chat-history-excerpt").length === 3 &&
    document.querySelector(".chat-history-clear-btn").hidden`));
  await screenshot(panel, artifactDir("scenarios/side-panel-navigation/history-search.png"));
  await click(panel, ".chat-history-filters .biliscript-reading-search-clear");
  await panel.send("Input.insertText", { text: "介绍视频乙" });
  await check("按提问命中对应视频", () => panel.evaluate(`
    document.querySelector(".chat-history-excerpt")?.innerText === "介绍视频乙"`));
  await click(panel, ".chat-history-filters .biliscript-reading-search-clear");
  await panel.send("Input.insertText", { text: "bv1xx411c7md" });
  await check("按链接忽略大小写查找会话", () => panel.evaluate(`
    !document.querySelector(".chat-history-search-status") &&
    document.querySelectorAll(".chat-history-open").length === 1 &&
    document.querySelector(".chat-history-title-main")?.innerText === "视频甲"`));
  await click(panel, ".chat-history-open");
  await check("打开结果并退出历史页", () => panel.evaluate('document.querySelector(".chat-history-popover").hidden'));
}

function showsChat(panel, record) {
  return panel.evaluate(`(() => {
    const text = document.querySelector(".chat-messages")?.innerText || "";
    return !document.hidden && text.includes("${record.title}的历史回答") &&
      text.match(/的历史回答/g)?.length === 1;
  })()`);
}

async function switchVideo(page, record) {
  await page.evaluate(`history.pushState({}, "", "${record.contextUrl}"); document.title = "${record.title}"`);
}

try {
  await withBrowser({}, async ctx => {
    const { browser } = ctx;
    evidence.browser = browser.version.Browser;
    const { cdp: page } = await attachPage(browser);
    ctx.cdps = [page];
    const worker = createWorkerSession({
      pageCdp: page, browser, onReconnect: async h => { ctx.cdps.push(h.cdp); }
    });
    assert.ok(await worker.ensureAlive());
    await worker.evaluate(`chrome.declarativeNetRequest.updateSessionRules({addRules:[{
      id: 90001, action: { type: "block" },
      condition: { requestDomains: ["bilibili.com"], resourceTypes: ["xmlhttprequest"] }
    }]})`);
    await worker.evaluate(`chrome.storage.sync.set({
      readerSplitLayout: true, autoOpenReader: false, webSearchEnabled: false,
      aiProviders: [{ id: "side-test", presetId: "custom", name: "测试", baseUrl: "https://api.openai.com/v1",
        enabled: true, requiresKey: false, protocol: "openai", models: ["test"] }],
      defaultAiModel: "side-test::test"
    })`);
    const panelUrl = await worker.evaluate('chrome.runtime.getURL("side-panel.html")');
    const targets = async () => (await fetch(`http://127.0.0.1:${browser.port}/json/list`)).json();
    const panels = async () => (await targets()).filter(t => t.url === panelUrl);
    async function attach(label, match) {
      const target = await waitFor(label, async () => (await targets()).find(match), timeout);
      const cdp = await CDP.connect(target.webSocketDebuggerUrl);
      ctx.cdps.push(cdp);
      return { cdp, id: target.id };
    }

    async function stopWorker(waitForIdle) {
      assert.ok(await worker.ensureAlive());
      const sw = (await targets()).find(t => t.type === "service_worker" && t.url === worker.handle.url);
      assert.ok(sw);
      worker.handle.cdp.close();
      if (!waitForIdle) await page.send("Target.closeTarget", { targetId: sw.id });
      await waitFor("旧后台退出", async () => !(await targets()).some(t => t.id === sw.id),
        { timeoutMs: waitForIdle ? 90000 : 6000, intervalMs: 80 });
    }

    await loadVideo(page, first, worker);
    await waitFor("视频页文摘入口", () => page.evaluate("!!document.querySelector('#biliscript-script-button')"), timeout);
    const [setup] = await worker.evaluate(`(async () => {
      const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
      return chrome.scripting.executeScript({
        target: { tabId: tab.id }, args: [${JSON.stringify([first, second, other])}],
        func: async conversations => {
          const saved = await chrome.runtime.sendMessage({ type:"subtitle-cache", op:"put-conversations", conversations });
          const chat = await chrome.runtime.sendMessage({ type:"ensure-offscreen" });
          return saved.ok && chat.ensured;
        }
      });
    })()`);
    assert.equal(setup.result, true);
    await click(page, "#biliscript-script-button", "");
    const initial = await attach("打开文摘", t => t.url === panelUrl);
    await check("文摘已打开", () => initial.cdp.evaluate('!!document.querySelector("#biliscript-reading-view.open")'));
    async function visitPage(button, section) {
      await click(initial.cdp, "#biliscript-reading-chat-history-btn");
      await click(initial.cdp, "#biliscript-reading-chat-history-" + button + "-btn");
      await click(initial.cdp, `[data-workspace-id="${section}"] .workspace-drawer-btn`);
      await check(button + " 页头抽屉打开历史", () => initial.cdp.evaluate(
        '!document.querySelector(".biliscript-workspace-pages:not([hidden])") && !document.querySelector(".chat-history-popover").hidden'));
      await click(initial.cdp, "#biliscript-reading-chat-history-back-btn");
      await check(button + " 返回原侧栏", async () => !(await targets()).some(t => t.url.includes("/workbench.html")));
    }
    await visitPage("library", "materials");
    await visitPage("tasks", "jobs");
    await click(initial.cdp, "#biliscript-reading-chat-history-btn");
    await click(initial.cdp, "#biliscript-reading-chat-history-library-btn");
    await click(initial.cdp, '[data-workspace-id="entries"] input[type="checkbox"]');
    await click(initial.cdp, '[data-workspace-id="ask"]');
    await check("引用资料回到视频输入框", () => initial.cdp.evaluate(
      'document.querySelector(".chat-file-chip")?.offsetWidth > 0 && document.querySelector(".biliscript-workspace-pages").hidden'
    ));
    await page.send("Page.bringToFront");
    await click(page, "#fullscreen", "");
    await check("播放器进入全屏", () => page.evaluate('!!document.fullscreenElement && document.querySelector("#fullscreen").textContent === "退出全屏"'));
    await check("视频全屏时收起文摘", async () => !(await panels()).length);
    await click(page, "#fullscreen", "");
    await check("播放器退出全屏", () => page.evaluate("!document.fullscreenElement"));
    const original = await attach("退出全屏展开文摘", t => t.url === panelUrl);
    await check("退出全屏后文摘仍显示视频甲的对话", () => showsChat(original.cdp, first));
    await searchHistory(original.cdp);
    await page.send("Page.bringToFront");
    await stopWorker(idle);
    await switchVideo(page, second);
    await check("后台重启后原侧栏改为视频乙的对话", () => showsChat(original.cdp, second));

    const { targetId } = await page.send("Target.createTarget", { url: "about:blank" });
    const { cdp: next } = await attach("第二个标签页", t => t.id === targetId);
    await check("切到普通标签页时不展开通用对话", async () => {
      const hidden = await original.cdp.evaluate("document.hidden");
      return hidden && !(await targets()).some(t => t.url.startsWith(panelUrl + "?general=1"));
    });
    await loadVideo(next, other, worker);
    await click(next, "#biliscript-script-button", "");
    const extra = await attach("第二个文摘", t => t.url === panelUrl && t.id !== original.id);
    await check("第二个标签页独立显示视频丙的对话", () => showsChat(extra.cdp, other));
    await click(extra.cdp, "#biliscript-reading-chat-history-btn");
    await click(extra.cdp, "#biliscript-reading-settings-btn");
    await click(extra.cdp, "#openAppearanceBtn");
    await check("通用对话默认仅当前标签页", () => extra.cdp.evaluate(`
      document.querySelector('#generalChatMode [aria-selected="true"]')?.dataset.value === "tab"`));
    await extra.cdp.evaluate('document.querySelector("#generalChatMode").scrollIntoView({block:"center",behavior:"instant"})');
    await click(extra.cdp, '#generalChatMode [data-value="window"]');
    await check("切换跨标签页后启用窗口侧栏", () => worker.evaluate('chrome.sidePanel.getOptions({}).then(o=>o.enabled)'));
    await screenshot(extra.cdp, artifactDir("scenarios/side-panel-navigation/settings.png"));
    await click(extra.cdp, '#generalChatMode [data-value="off"]');
    await check("关闭通用对话后仍可使用文摘", async () =>
      await worker.evaluate('chrome.storage.sync.get("generalChatMode").then(s=>s.generalChatMode==="off")') &&
      !await worker.evaluate('chrome.sidePanel.getOptions({}).then(o=>o.enabled)') &&
      await extra.cdp.evaluate('!document.hidden && !!document.querySelector("#biliscript-reading-view.open")'));
    await next.send("Page.bringToFront");
    await stopWorker(false);
    await click(next, "#toggle", "");
    await check("后台由切换请求唤醒时一次只收起当前文摘", async () => {
      const remaining = await panels();
      return remaining.length === 1 && remaining[0].id === original.id;
    });

    await switchVideo(page, first);
    await page.send("Page.bringToFront");
    await check("切回首个标签页后补回隐藏期间的换片", () => showsChat(original.cdp, first));
    await click(page, "#toggle", "");
    await check("收起首个标签页的文摘", async () => !(await panels()).length);
    await click(page, "#fullscreen", "");
    await check("收起文摘后进入全屏", () => page.evaluate('document.querySelector("#fullscreen").textContent === "退出全屏"'));
    await click(page, "#fullscreen", "");
    await check("退出全屏后文摘保持关闭", async () =>
      await page.evaluate('document.querySelector("#fullscreen").textContent === "全屏"') && !(await panels()).length);
  });
} finally {
  await writeEvidence(artifactDir("scenarios/side-panel-navigation"), evidence,
    { filename: idle ? "idle.json" : "evidence.json" });
}
