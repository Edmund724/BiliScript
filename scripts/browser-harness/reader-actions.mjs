import { waitFor } from "./harness.mjs";

const panel = 'body[data-biliscript-reader-mode="1"] #biliscript-reading-script-panel';
const ready = { intervalMs: 50, timeoutMs: 15000 };

export async function clickReader(cdp, selector, sessionId) {
  const point = await waitFor("阅读器可点击 " + selector, () => cdp.evaluate(`(async () => {
    const button = document.querySelector(${JSON.stringify(panel + " " + selector)});
    if (!button || button.disabled || button.closest("[inert]")) return null;
    if (!button.getClientRects().length) return null;
    const before = button.getBoundingClientRect();
    await new Promise(requestAnimationFrame);
    const rect = button.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.x !== before.x || rect.y !== before.y) return null;
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    if (!button.contains(document.elementFromPoint(x, y))) {
      button.scrollIntoView({ block: "nearest", behavior: "instant" });
      return null;
    }
    return { x, y };
  })()`, { sessionId }), ready);
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", buttons: 1, clickCount: 1 }, sessionId);
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 }, sessionId);
}

export async function showReaderTab(cdp, name, sessionId) {
  const state = `document.querySelector('#biliscript-reading-view.open[data-biliscript-reader-ready="1"] #biliscript-reading-script-panel')?.dataset.activeTab`;
  const current = await waitFor("阅读器已打开", () => cdp.evaluate(state, { sessionId }), ready);
  if (current !== name) await clickReader(cdp, "#biliscript-reading-tab-" + name, sessionId);
  await waitFor("切换到 " + name, () => cdp.evaluate(`
    ${state} === ${JSON.stringify(name)} &&
    document.getElementById(${JSON.stringify("biliscript-reading-tabbody-" + name)})?.offsetHeight > 0
  `, { sessionId }), ready);
}

export async function openReaderSettings(cdp, sessionId) {
  await clickReader(cdp, "#biliscript-reading-chat-history-btn", sessionId);
  await clickReader(cdp, "#biliscript-reading-settings-btn", sessionId);
}

export async function closeReaderSettings(cdp, sessionId) {
  const depth = () => cdp.evaluate(`(() => {
    if (!document.querySelector('${panel}[data-biliscript-settings-open]')) return "closed";
    return document.querySelector("#biliscriptSettingsRootView")?.hidden === false ? "root" :
      document.querySelector(".biliscript-settings-view:not([hidden])")?.id;
  })()`, { sessionId });
  let current = await depth();
  while (current !== "closed") {
    await clickReader(cdp, "#biliscript-reading-settings-back-btn", sessionId);
    current = await waitFor("设置返回上一级", async () => {
      const next = await depth();
      return next && next !== current && next;
    }, ready);
  }
}

export async function clickReaderAction(cdp, selector, sessionId) {
  await clickReader(cdp, "#biliscript-reading-chat-more-btn", sessionId);
  await clickReader(cdp, selector, sessionId);
}
