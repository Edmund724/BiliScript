import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { attachPage, createWorkerSession, waitFor, withBrowser, writeEvidence, artifactDir } from "./harness.mjs";
import { TEST_VIDEO_URL, startMockBilibiliProxy, writeTempProfilePrefs } from "../firefox-smoke/detached-reader-smoke.mjs";
import {
  allocateFreePort, EXPECTED_EXTENSION_ID, killFirefoxAndCleanup,
  MarionetteClient, resolveFirefoxBinary, waitForChromeExtensionReady
} from "../firefox-smoke/smoke-firefox.mjs";

const [target, count = "5", directory, mode] = process.argv.slice(2);
if (!["chromium", "firefox"].includes(target) || !/^[1-9]\d?$/.test(count) || ![undefined, "reader", "cold"].includes(mode)) {
  throw new Error("请指定 chromium 或 firefox，再提供 1 至 99 的采样次数、扩展目录和可选模式 reader 或 cold");
}
const dist = path.resolve(directory || (target === "firefox" ? "dist-firefox" : "dist"));
const rows = [];
const appearance = {};
const reader = '#biliscript-reading-view.open[data-biliscript-reader-ready="1"]';
const historyButton = "#biliscript-reading-chat-history-btn";
const settings = "#biliscript-reading-settings-btn";
const input = "#biliscript-reading-chat-input";

function point(selector) {
  const el = document.querySelector(selector);
  if (!el || el.disabled) return null;
  const r = el.getBoundingClientRect();
  const x = Math.floor(r.x + r.width / 2);
  const y = Math.floor(r.y + r.height / 2);
  return r.width && r.height && el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
}

function watch(name, trigger, selector, text, hit) {
  function start(event) {
    const begin = event ? performance.now() : 0;
    function frame() {
      if (performance.now() - begin > 15000) return;
      const el = document.querySelector(selector);
      if (el && hit(selector) && (!text || el.innerText.includes(text))) {
        performance.mark(name, { detail: performance.now() - begin });
      } else {
        requestAnimationFrame(frame);
      }
    }
    requestAnimationFrame(frame);
  }
  performance.clearMarks(name);
  if (trigger) document.querySelector(trigger).addEventListener("click", start, { capture: true, once: true });
  else start();
}

async function seed() {
  const api = globalThis.browser ?? chrome;
  const saved = await api.runtime.sendMessage({
    type: "ai-providers-save",
    providers: [{
      id: "deepseek", presetId: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com",
      models: ["deepseek-chat"], requiresKey: true, enabled: true, protocol: "openai", apiKey: "offline-fixture"
    }]
  });
  const configured = await api.runtime.sendMessage({
    type: "save-settings", settings: { defaultModel: "deepseek", defaultAiModel: "deepseek-chat" }
  });
  return saved?.ok && configured?.ok;
}

async function measure({ evaluate, click, navigate, enter, base, version }, proxy) {
  async function capture(selectors) {
    Object.assign(appearance, await evaluate(`Object.fromEntries(${JSON.stringify(selectors)}.map(s => {
      const el = document.querySelector(s);
      const css = getComputedStyle(el);
      return [s, [css.color, css.backgroundColor, css.borderColor, css.font, css.padding, css.gap,
        css.borderRadius, css.boxShadow, el.offsetWidth, el.offsetHeight]];
    }))`));
  }
  async function hit(selector) {
    return waitFor(selector, () => evaluate(`(${point})(${JSON.stringify(selector)})`), { intervalMs: 30 });
  }
  async function sample(name, trigger, selector, text = "") {
    const position = trigger && await hit(trigger);
    const args = JSON.stringify([name, trigger, selector, text]);
    await evaluate(`(${watch})(...${args}, ${point})`);
    if (trigger) await click(trigger, position);
    try {
      return await waitFor(name, () => evaluate(`performance.getEntriesByName("${name}").at(-1)?.detail`), {
        timeoutMs: 9000, intervalMs: 35
      });
    } catch (error) {
      console.error(name, await evaluate(`JSON.stringify([document.visibilityState, document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(), document.querySelector('#biliscript-reading-script-panel')?.hasAttribute('data-biliscript-settings-open'),document.querySelector('#biliscript-reading-chat-messages')?.innerText?.slice(-160)])`));
      throw error;
    }
  }

  await navigate(base + "onboarding.html");
  if (!await evaluate(`(${seed})()`)) throw new Error("无法写入隔离配置");
  for (let i = 0; i < Number(count); i++) {
    const row = {};
    await navigate(TEST_VIDEO_URL);
    row.button = await sample("button", null, "#biliscript-script-button");
    row.reader = await sample("reader", "#biliscript-script-button", reader + " " + historyButton);
    await hit(input);
    await click(historyButton, await hit(historyButton));
    row.settings = await sample("settings", settings, "#openAiProvidersBtn");
    if (i === 0) await capture([historyButton, "#openAiProvidersBtn", "#biliscript-reading-view"]);
    const back = "#biliscript-reading-settings-back-btn";
    await click(back, await hit(back));
    const subtitle = "#biliscript-reading-tab-subtitle";
    await click(subtitle, await hit(subtitle));
    await waitFor("字幕正文", () => evaluate(`document.querySelector('#biliscript-reading-subtitle')?.innerText.includes('Firefox独立窗口冒烟字幕第一句')`));
    row.chat = await sample("chat", "#biliscript-reading-tab-chat", input);
    await enter(input, await hit(input), "简述这段视频 PERF_QUESTION_" + i);
    const calls = proxy.getDeepseekRequestCount();
    row.reply = await sample("reply", "#biliscript-reading-chat-send-btn", "#biliscript-reading-chat-messages", "测试回复 " + i);
    if (proxy.getDeepseekRequestCount() <= calls) throw new Error("本轮未收到本地对话请求");
    const close = "#biliscript-reading-close-btn";
    await click(close, await hit(close));
    await waitFor("关闭阅读器", () => evaluate(`!document.querySelector('#biliscript-reading-view.open')`));
    await navigate(base + "workbench.html");
    row.workbench = await sample("workbench", null, "#settings:enabled");
    row.library = await sample("library", "#library", "#scope + button", "全部资料");
    if (i === 0) await capture(["#library", "#scope + button", "#query"]);
    rows.push(row);
    console.log(target, i + 1, JSON.stringify(row));
  }
  const median = Object.fromEntries(Object.keys(rows[0]).map(k => {
    const sorted = rows.map(row => row[k]).sort((a,b) => a - b);
    return [k, (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2];
  }));
  console.log("median", JSON.stringify(median));
  await writeEvidence(artifactDir("performance/" + target), { version, rows, median, appearance });
}

async function chromium(proxy, benchmark) {
  await withBrowser({
    distDir: dist, extraArgs: [
      "--proxy-server=http://127.0.0.1:" + proxy.port,
      "--ignore-certificate-errors-spki-list=" + proxy.spki
    ]
  }, async ctx => {
    const { cdp } = await attachPage(ctx.browser);
    ctx.cdps = [cdp];
    const worker = createWorkerSession({ pageCdp: cdp, browser: ctx.browser, distDir: dist });
    await worker.ensureAlive();
    ctx.cdps.push(worker.handle.cdp);
    const click = async (_, p) => {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...p, button: "left", clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...p, button: "left", clickCount: 1 });
    };
    await benchmark({
      version: ctx.browser.version.Browser,
      base: await worker.evaluate('chrome.runtime.getURL("")'),
      evaluate: expr => cdp.evaluate(expr),
      async navigate(url) {
        await cdp.send("Page.navigate", { url });
        await waitFor("页面就绪", () => cdp.evaluate(`location.href === ${JSON.stringify(url)} && document.readyState === "complete"`).catch(() => false), { intervalMs: 10 });
      },
      click,
      async enter(selector, p, text) {
        await click(selector, p);
        await cdp.send("Input.insertText", { text });
      }
    }, proxy);
  });
}

async function firefox(proxy, benchmark) {
  const { bin } = resolveFirefoxBinary();
  if (!bin) throw new Error("未找到 Firefox");
  const port = await allocateFreePort();
  const profile = await mkdtemp(path.join(os.tmpdir(), "biliscript-fx-perf-"));
  writeTempProfilePrefs(profile, port, proxy.port);
  const child = spawn(bin, ["--marionette", "--no-remote", "--profile", profile, "--headless"], {
    windowsHide: true, stdio: "ignore", env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" }
  });
  const client = new MarionetteClient();
  try {
    await client.connect(port, 20000, child);
    const session = await client.send("WebDriver:NewSession", { acceptInsecureCerts: true });
    await client.send("Addon:Install", { path: dist, temporary: true });
    const policy = await waitForChromeExtensionReady(client, EXPECTED_EXTENSION_ID);
    await client.setContext("content");
    const handle = await client.getWindowHandle();
    const click = async (selector, pos) => {
      if (mode === "reader" && pos && (selector === settings || selector.startsWith("#biliscript-reading-tab-"))) {
        await client.send("WebDriver:PerformActions", { actions: [{
          type: "pointer", id: "reader", parameters: { pointerType: "mouse" },
          actions: [
            { type: "pointerMove", origin: "viewport", duration: 0, ...pos },
            { type: "pointerDown", button: 0 },
            { type: "pointerUp", button: 0 }
          ]
        }] });
        return;
      }
      const el = await client.send("WebDriver:FindElement", { using: "css selector", value: selector });
      const id = (el.value ?? el)["element-6066-11e4-a52e-4f735466cecf"];
      await client.send("WebDriver:ElementClick", { id });
      return id;
    };
    await benchmark({
      version: session.capabilities.browserVersion,
      base: "moz-extension://" + policy.uuid + "/",
      async navigate(url) {
        await client.send("WebDriver:SwitchToWindow", { handle, focus: true });
        await client.send("WebDriver:Navigate", { url });
        await client.send("WebDriver:SwitchToWindow", { handle, focus: true });
        await waitFor("Firefox 前台标签页", () => client.executeSync("return !document.hidden"));
      },
      async evaluate(expr) {
        const result = await client.executeAsync(`const done = arguments[arguments.length-1]; Promise.resolve(${expr}).then(done, err => done({error: String(err)}))`);
        if (result?.error) throw new Error(result.error);
        return result;
      },
      click,
      async enter(selector, p, text) {
        const id = await click(selector);
        await client.send("WebDriver:ElementSendKeys", { id, text });
      }
    }, proxy);
  } finally {
    await client.send("WebDriver:DeleteSession", {}, 4000).catch(() => {});
    client.close();
    await killFirefoxAndCleanup(child, profile);
  }
}

const proxy = await startMockBilibiliProxy();
try {
  const run = target === "firefox" ? firefox : chromium;
  if (mode === "cold" || mode === "reader") {
    const { runReader } = await import("./reader-performance.mjs");
    await runReader(mode, Number(count), target, run, proxy, point, seed);
  } else {
    await run(proxy, measure);
  }
} finally {
  await proxy.close();
}
