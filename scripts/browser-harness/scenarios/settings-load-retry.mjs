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
    const settings = 'body[data-biliscript-reader-mode="1"] #biliscript-reading-settings-btn';
    await waitFor("打开阅读器", () => cdp.evaluate(`!!document.querySelector('#biliscript-reading-view.open[data-biliscript-reader-ready="1"]')`));
    assert.equal(await worker.evaluate("settingsProbe.attempts"), 0);
    await click(cdp, settings);
    await waitFor("注入失败后返回原页并显示重试提示", () => cdp.evaluate(`
      document.querySelector('#biliscript-panel-toast')?.textContent.includes("设置面板加载失败") &&
      !document.querySelector("#biliscript-reading-script-panel").hasAttribute("data-biliscript-settings-open")`));
    await worker.evaluate("settingsProbe.blocked = false");
    await click(cdp, settings);
    await click(cdp, "body[data-biliscript-reader-mode='1'] #openAiProvidersBtn");
    assert.equal(await worker.evaluate("settingsProbe.successes"), 1);
    console.log("PASS 阅读器首次打开不注入设置，注入失败后重新打开可操作");
    await cdp.evaluate(`document.querySelector(${JSON.stringify(settings)}).addEventListener("click", () => {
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
    await click(cdp, settings);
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
