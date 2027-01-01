import { readFileSync } from "node:fs";
import { TEST_VIDEO_URL, startMockBilibiliProxy } from "../../firefox-smoke/detached-reader-smoke.mjs";
import { artifactDir, attachPage, createWorkerSession, waitFor, withBrowser, writeEvidence } from "../harness.mjs";
import { setHistory } from "../reader-performance.mjs";

const media = readFileSync(new URL("../../../tests/fixtures/bilibili/reader.webm", import.meta.url)).toString("base64");
const results = [];

async function hitPoint(selector) {
  const el = document.querySelector(selector);
  if (!el || el.disabled || el.closest("[inert]")) return null;
  const before = el.getBoundingClientRect();
  await new Promise(requestAnimationFrame);
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height || rect.x !== before.x || rect.y !== before.y) return null;
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
}

async function appearance(selector, pseudo) {
  const el = document.querySelector(selector);
  await new Promise(requestAnimationFrame);
  await Promise.allSettled(el.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished));
  const style = getComputedStyle(el, pseudo);
  const rect = el.getBoundingClientRect();
  return {
    active: el.matches(":active"), reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
    background: style.backgroundColor, opacity: style.opacity, color: style.color,
    width: rect.width, x: rect.x, transform: style.transform
  };
}

async function run(ctx) {
  const { cdp } = await attachPage(ctx.browser);
  ctx.cdps = [cdp];
  const worker = createWorkerSession({ pageCdp: cdp, browser: ctx.browser });
  await worker.ensureAlive();
  ctx.cdps.push(worker.handle.cdp);
  const base = await worker.evaluate('chrome.runtime.getURL("")');
  const evaluate = expr => cdp.evaluate(expr);
  async function open(url) {
    await cdp.send("Page.navigate", { url });
    await waitFor("页面加载", () => evaluate(`location.href === ${JSON.stringify(url)} && document.readyState === "complete"`).catch(() => false));
  }
  const hit = selector => waitFor(selector, () => evaluate(`(${hitPoint})(${JSON.stringify(selector)})`), { intervalMs: 40 });
  const read = (selector, pseudo = null) => evaluate(`(${appearance})(${JSON.stringify(selector)}, ${JSON.stringify(pseudo)})`);
  const move = (point, buttons = 0) => cdp.send("Input.dispatchMouseEvent", {
    type: "mouseMoved", ...point, buttons, button: buttons ? "left" : "none"
  });
  const press = (point, down) => cdp.send("Input.dispatchMouseEvent", {
    type: down ? "mousePressed" : "mouseReleased", ...point, button: "left", buttons: down ? 1 : 0, clickCount: 1
  });
  function record(selector, before, during, ok) {
    results.push({ selector, before, during, ok });
    console.log(ok ? "通过" : "失败", selector, during.reduced ? "减少动态" : "常规");
  }
  async function check(selector, activate = false) {
    await move(await hit(selector));
    const before = await read(selector);
    const p = await hit(selector);
    await press(p, true);
    const during = await read(selector);
    const changed = before.background !== during.background || before.opacity !== during.opacity || before.color !== during.color;
    const scaled = during.width < before.width - 0.5;
    record(selector, before, during, during.active && (during.reduced ? changed && !scaled : changed || scaled));
    const end = activate ? p : { x: 1, y: 1 };
    if (!activate) await move(end, 1);
    await press(end, false);
  }

  await open(base + "onboarding.html");
  await check('.palette-btn[aria-pressed="false"]');
  await check(".advanced-summary");
  if (!await evaluate(`(${setHistory})("${TEST_VIDEO_URL}", 2)`)) throw new Error("写入最近对话失败");
  await open(base + "workbench.html");
  await hit("#settings:enabled");
  await check("#search");
  await check("#collapse");
  await check("#start");
  await check("#tasks");
  await check("#settings");
  const recent = ".biliscript-sidebar-recent-item";
  const recentButton = recent + " .biliscript-sidebar-recent-open";
  await move(await hit(recentButton));
  const initial = await read(recent);
  const title = await read(recentButton);
  await press(await hit(recentButton), true);
  const pressed = await read(recent);
  const pressedTitle = await read(recentButton);
  await move({ x: 1, y: 1 }, 1);
  await press({ x: 1, y: 1 }, false);
  record(recent, initial, pressed, pressedTitle.active && pressed.background !== initial.background && title.width === pressedTitle.width);

  await evaluate('document.querySelector("#tasks").focus()');
  const focused = await read("#tasks");
  const space = { key: " ", code: "Space", windowsVirtualKeyCode: 32 };
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...space });
  const keyboard = await read("#tasks");
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...space });
  record("#tasks Space", focused, keyboard, keyboard.active && focused.background !== keyboard.background);
  const grip = "#sidebar-resizer";
  const origin = await hit(grip);
  const end = { ...origin, x: origin.x + 50 };
  await move(origin);
  const rest = await read(grip, "::after");
  await press(origin, true);
  const held = await read(grip, "::after");
  await move(end, 1);
  const shifted = await read(grip, "::after");
  await press(end, false);
  const released = await read(grip, "::after");
  record(grip, rest, held, rest.background !== held.background && shifted.x - rest.x === 50 && released.background === rest.background);
  await check("#library", true);
  await check("#refresh");
  await check("#create", true);
  await check("#submit-topic");

  await open(TEST_VIDEO_URL);
  await evaluate(`(() => {
    const video = document.querySelector("video");
    video.pause();
    video.muted = true;
    video.preload = "metadata";
    video.src = "data:video/webm;base64,${media}";
  })()`);
  await waitFor("视频元数据", () => evaluate('document.querySelector("video").duration > 0'));
  await check("#biliscript-script-button", true);
  await hit('body[data-biliscript-reader-mode="1"] #biliscript-reading-chat-history-btn');
  await check("#biliscript-reading-tab-subtitle", true);
  await check(".biliscript-reading-item .biliscript-reading-time");
  const row = ".biliscript-reading-item";
  const text = row + " .biliscript-reading-text";
  const point = await hit(text);
  await move(point);
  const idle = await read(row);
  const left = (await read(text)).x;
  const start = { x: left + 12, y: point.y };
  if (!await evaluate(`document.querySelector("${text}").contains(document.elementFromPoint(${start.x}, ${start.y}))`)) {
    throw new Error("拖选起点没有命中字幕正文");
  }
  await move(start);
  await press(start, true);
  await move({ ...start, x: start.x + 10 }, 1);
  const to = { ...start, x: start.x + 45 };
  await move(to, 1);
  const selecting = await read(row);
  const delta = (await read(text)).x - left;
  await press(to, false);
  const selection = await evaluate("document.getSelection().toString()");
  record(row, idle, { ...selecting, delta, selectedLength: selection.length },
    selection.length > 0 && Math.abs(delta) < 0.5 && Math.abs(selecting.width - idle.width) < 0.5 && selecting.background !== idle.background);
  await check("#biliscript-reading-tab-chat", true);
  await check("#biliscript-reading-chat-more-btn", true);
  await check("#biliscript-reading-chat-note-draft-btn");
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  if (!await evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches')) throw new Error("减少动态未生效");
  await check("#biliscript-reading-chat-tools-btn");
  await check("#biliscript-reading-chat-model-chip");
  await check("#biliscript-reading-tab-subtitle");
  await check("#biliscript-reading-chat-more-btn");
  await check("#biliscript-reading-chat-history-btn", true);
  await check("#biliscript-reading-settings-btn", true);
  await check("#openAiProvidersBtn", true);
  await check("#biliscript-reading-settings-back-btn", true);
}

const proxy = await startMockBilibiliProxy();
try {
  await withBrowser({ extraArgs: [
    "--proxy-server=http://127.0.0.1:" + proxy.port,
    "--ignore-certificate-errors-spki-list=" + proxy.spki
  ] }, run);
} finally {
  await proxy.close();
  await writeEvidence(artifactDir("scenarios/press-feedback"), { results });
}
const failures = results.filter(r => !r.ok);
if (failures.length) throw new Error("按压反馈异常：" + failures.map(r => r.selector).join("、"));
