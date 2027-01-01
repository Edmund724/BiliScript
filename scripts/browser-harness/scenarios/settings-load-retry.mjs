import { clickReader, openReaderSettings } from "../reader-actions.mjs";
import assert from "node:assert/strict";
import { attachPage, createWorkerSession, waitFor, withBrowser } from "../harness.mjs";
import { startMockBilibiliProxy, TEST_VIDEO_URL } from "../../firefox-smoke/detached-reader-smoke.mjs";

async function click(cdp, selector) {
  const pos = await waitFor(selector, () => cdp.evaluate(`(async () => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el || el.disabled) return;
    await new Promise(requestAnimationFrame);
    const before = el.getBoundingClientRect();
    await new Promise(requestAnimationFrame);
    const box = el.getBoundingClientRect();
    if (before.x !== box.x || before.y !== box.y || before.width !== box.width || before.height !== box.height) return;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    if (box.width && box.height && el.contains(document.elementFromPoint(x, y))) return { x, y };
  })()`));
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...pos });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...pos, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...pos, button: "left", clickCount: 1 });
}

async function checkReadingMode(cdp, name) {
  const state = await waitFor("当前内容为" + name, () => cdp.evaluate(`(() => {
    const panel = document.getElementById("biliscript-reading-script-panel");
    const body = panel.querySelector("#biliscript-reading-tabbody-${name}");
    const back = panel.querySelector("#biliscript-reading-tab-chat");
    if (panel.dataset.activeTab !== "${name}" || !body.offsetHeight) return null;
    const tabs = [...panel.querySelectorAll(".biliscript-reading-header .biliscript-reading-tabs button")];
    const capsule = panel.querySelector(".biliscript-reading-tabs");
    const indicator = capsule.querySelector(".biliscript-seg-indicator");
    return {
      selected: capsule.dataset.activeIndex ?? null,
      neutral: getComputedStyle(indicator).visibility === "hidden",
      labels: tabs.map(b => b.innerText.trim()),
      icons: tabs.some(b => b.querySelector("svg, img")),
      pressed: tabs.map(b => b.getAttribute("aria-pressed")),
      backVisible: !!back.offsetWidth,
      backFits: !back.offsetWidth || back.offsetHeight < body.offsetHeight,
      backBelow: !back.offsetWidth || back.getBoundingClientRect().top >= body.getBoundingClientRect().bottom - 1
    };
  })()`));
  assert.deepEqual(state.labels, ["字幕", "概览"]);
  assert.equal(state.icons, false);
  assert.equal(state.selected, { chat: null, subtitle: "0", overview: "1" }[name]);
  assert.equal(state.neutral, name === "chat");
  assert.deepEqual(state.pressed, [String(name === "subtitle"), String(name === "overview")]);
  assert.equal(state.backVisible, name !== "chat");
  assert.equal(state.backBelow, true);
  assert.equal(state.backFits, true);
}

async function checkReaderNavigation(cdp) {
  await checkReadingMode(cdp, "chat");
  const input = "#biliscript-reading-chat-input";
  await clickReader(cdp, ".chat-video-context");
  await waitFor("移除字幕", () => cdp.evaluate('!!document.querySelector(\'.chat-video-context[aria-pressed="false"]\')'));
  await clickReader(cdp, "#biliscript-reading-chat-history-btn");
  await clickReader(cdp, "#biliscript-reading-chat-history-new-btn");
  await waitFor("视频新聊天恢复字幕", () => cdp.evaluate('!!document.querySelector(\'.chat-video-context[aria-pressed="true"]\')'));
  await checkReadingMode(cdp, "chat");
  await clickReader(cdp, input);
  const draft = "切换时保留这段草稿";
  await cdp.send("Input.insertText", { text: draft });
  await clickReader(cdp, "#biliscript-reading-tab-subtitle");
  await checkReadingMode(cdp, "subtitle");
  const [from, to] = await cdp.evaluate(`[...document.querySelectorAll(".biliscript-reading-tabs button")].map(button => {
    const { left, top, width, height } = button.getBoundingClientRect();
    const x = left + width / 2, y = top + height / 2;
    if (!button.contains(document.elementFromPoint(x, y))) throw new Error("胶囊按钮被遮挡");
    return { x, y };
  })`);
  await cdp.send("Input.dispatchMouseEvent", { ...from, type: "mousePressed", button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { ...to, type: "mouseMoved", button: "left", buttons: 1 });
  assert.equal(await cdp.evaluate('document.querySelector(".biliscript-reading-tabs").dataset.segDragging'), "1");
  await cdp.send("Input.dispatchMouseEvent", { ...to, type: "mouseReleased", button: "left", clickCount: 1 });
  await checkReadingMode(cdp, "overview");
  await clickReader(cdp, "#biliscript-reading-tab-overview");
  await checkReadingMode(cdp, "chat");
  await clickReader(cdp, "#biliscript-reading-tab-subtitle");
  await checkReadingMode(cdp, "subtitle");
  await clickReader(cdp, "#biliscript-reading-tab-chat");
  await checkReadingMode(cdp, "chat");
  assert.equal(await cdp.evaluate(`document.querySelector("${input}").value`), draft);
  async function visitPage(button, section) {
    await clickReader(cdp, "#biliscript-reading-chat-history-btn");
    await clickReader(cdp, "#biliscript-reading-chat-history-" + button + "-btn");
    await clickReader(cdp, `[data-workspace-id="${section}"] .workspace-drawer-btn`);
    await waitFor("页头抽屉打开历史", () => cdp.evaluate(
      '!document.querySelector(".biliscript-workspace-pages:not([hidden])") && !document.querySelector("#biliscript-reading-chat-history-popover").hidden'));
    await clickReader(cdp, "#biliscript-reading-chat-history-back-btn");
    await checkReadingMode(cdp, "chat");
    assert.equal(await cdp.evaluate(`document.querySelector("${input}").value`), draft);
  }
  await visitPage("library", "materials");
  await visitPage("tasks", "jobs");
  console.log("PASS 视频面板内打开资料和任务，返回保留草稿");
  const more = "#biliscript-reading-chat-more-btn";
  await clickReader(cdp, more);
  const controls = await waitFor("更多菜单展开", () => cdp.evaluate(`(() => {
    const menu = document.querySelector("#biliscript-reading-chat-more-menu");
    if (!menu?.offsetWidth) return null;
    const drawer = document.querySelector("#biliscript-reading-chat-history-popover");
    return {
      more: ["chat-new-btn", "theme-select", "detach-btn", "chat-note-draft-btn"].every(id =>
        menu.querySelector("#biliscript-reading-" + id)?.offsetWidth > 0),
      settings: !!drawer.querySelector("#biliscript-reading-settings-btn"),
      newChat: !!drawer.querySelector("#biliscript-reading-chat-history-new-btn"),
      close: !!document.querySelector(".biliscript-reading-header .biliscript-reading-actions #biliscript-reading-close-btn")?.offsetWidth
    };
  })()`));
  assert.deepEqual(controls, { more: true, settings: true, newChat: true, close: true });
  await clickReader(cdp, more);
  console.log("PASS 视频默认对话，字幕和概览可切换、再按返回，底部返回保留草稿，操作入口归位");
}

const proxy = await startMockBilibiliProxy();
try {
  await withBrowser({
    extraArgs: ["--proxy-server=http://127.0.0.1:" + proxy.port, "--ignore-certificate-errors-spki-list=" + proxy.spki]
  }, async ctx => {
    const { cdp } = await attachPage(ctx.browser);
    ctx.cdps = [cdp];
    const worker = createWorkerSession({ pageCdp: cdp, browser: ctx.browser });
    await worker.ensureAlive();
    ctx.cdps.push(worker.handle.cdp);
    await worker.evaluate(`(() => {
      const execute = chrome.scripting.executeScript.bind(chrome.scripting);
      const probe = globalThis.settingsProbe = { blocked: true, attempts: 0, successes: 0 };
      chrome.scripting.executeScript = async injection => {
        if (!injection.files?.includes("entry/chunks/g-settings.iife.js")) return execute(injection);
        probe.attempts++;
        if (probe.blocked) throw new Error("模拟浏览器拒绝注入设置脚本");
        const result = await execute(injection);
        probe.successes++;
        return result;
      };
    })()`);
    await cdp.send("Page.navigate", { url: TEST_VIDEO_URL });
    await click(cdp, "#biliscript-script-button");
    const back = 'body[data-biliscript-reader-mode="1"] #biliscript-reading-settings-back-btn';
    await waitFor("打开阅读器", () => cdp.evaluate(`!!document.querySelector('#biliscript-reading-view.open[data-biliscript-reader-ready="1"]')`));
    await checkReaderNavigation(cdp);
    assert.equal(await worker.evaluate("settingsProbe.attempts"), 0);
    await openReaderSettings(cdp);
    await waitFor("注入失败后返回原页并显示重试提示", () => cdp.evaluate(`
      document.querySelector('#biliscript-panel-toast')?.textContent.includes("设置面板加载失败") &&
      !document.querySelector("#biliscript-reading-script-panel").hasAttribute("data-biliscript-settings-open")`));
    await worker.evaluate("settingsProbe.blocked = false");
    await openReaderSettings(cdp);
    await click(cdp, "body[data-biliscript-reader-mode='1'] #openAiProvidersBtn");
    assert.equal(await worker.evaluate("settingsProbe.successes"), 1);
    console.log("PASS 阅读器首次打开不注入设置，注入失败后重新打开可操作");
    await click(cdp, back);
    await waitFor("返回设置主页", () => cdp.evaluate(`!document.getElementById("biliscriptSettingsRootView").hidden`));
    await cdp.evaluate(`document.querySelector(${JSON.stringify(back)}).addEventListener("click", () => {
      requestAnimationFrame(() => {
        const panel = document.querySelector("[data-biliscript-settings-leaving]");
        const tab = document.querySelector(".biliscript-reading-tab-body.is-active");
        performance.mark("settings-exit", { detail: {
          leaving: Boolean(panel),
          inert: panel?.inert,
          height: tab.getBoundingClientRect().height
        } });
      });
    }, { once: true, capture: true })`);
    await click(cdp, back);
    const exit = await waitFor("设置退场首帧", () => cdp.evaluate('performance.getEntriesByName("settings-exit").at(-1)?.detail'));
    await waitFor("设置退场结束", () => cdp.evaluate('!document.querySelector("[data-biliscript-settings-motion]")'));
    const height = await cdp.evaluate('document.querySelector(".biliscript-reading-tab-body.is-active").getBoundingClientRect().height');
    assert.equal(exit.leaving, true);
    assert.equal(exit.height, height, "设置退场时挤压了当前标签");
    assert.equal(exit.inert, true, "设置退场时仍接受焦点");
    console.log("PASS 设置退场期间释放交互并保留主面板高度");
  });
} finally {
  await proxy.close();
}
