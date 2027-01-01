import { readFileSync } from "node:fs";
import { artifactDir, waitFor, writeEvidence } from "./harness.mjs";
import { TEST_VIDEO_URL } from "../firefox-smoke/detached-reader-smoke.mjs";

const media = readFileSync(new URL("../../tests/fixtures/bilibili/reader.webm", import.meta.url), "base64");
const button = "#biliscript-script-button";
const settings = "#biliscript-reading-settings-btn";
const chat = "#biliscript-reading-tab-chat";
const subtitle = "#biliscript-reading-tab-subtitle";
const input = "#biliscript-reading-chat-input";
const secondVideo = TEST_VIDEO_URL.replace("000000/", "000001/");

function watchOpen(hit, history) {
  const get = selector => document.querySelector(selector);
  get("#biliscript-script-button").addEventListener("click", () => {
    const start = performance.now();
    const row = {};
    const elapsed = () => performance.now() - start;
    function observe() {
      const root = get("#biliscript-reading-view");
      if (!root) return;
      row.dom ??= elapsed();
      if (document.body.hasAttribute("data-biliscript-reader-mode")) row.styles ??= elapsed();
      if (root.classList.contains("open")) row.open ??= elapsed();
    }
    const observer = new MutationObserver(observe);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "data-biliscript-reader-mode"] });
    function frame() {
      observe();
      if (elapsed() > 12000) {
        observer.disconnect();
        return;
      }
      const root = get('#biliscript-reading-view.open[data-biliscript-reader-ready="1"]');
      if (root) {
        const rect = root.getBoundingClientRect();
        const css = getComputedStyle(get("#biliscript-reading-script-panel"));
        if (rect.width && rect.height && rect.left < innerWidth && rect.right > 0 && rect.top < innerHeight &&
          rect.bottom > 0 && css.visibility === "visible" && Number(css.opacity) > 0) row.visible ??= elapsed();
        if (hit("#biliscript-reading-settings-btn")) row.interactive ??= elapsed();
        const active = get("#biliscript-reading-script-panel")?.dataset.activeTab;
        const body = get(history ? "#biliscript-reading-chat-messages" : "#biliscript-reading-subtitle");
        if (row.visible != null && active === (history ? "chat" : "subtitle") && body?.offsetHeight &&
          body.textContent.includes(history || "Firefox独立窗口冒烟字幕第一句") &&
          (!history || hit("#biliscript-reading-chat-input"))) row.content ??= elapsed();
        if (row.content != null && row.visible != null && row.interactive != null) {
          observer.disconnect();
          performance.mark("open-result", { detail: row });
          return;
        }
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }, { once: true, capture: true });
}

function watchSwitch(hit) {
  const panel = document.querySelector("#biliscript-reading-script-panel");
  const input = document.querySelector("#biliscript-reading-chat-input");
  const trigger = document.querySelector("#biliscript-reading-tab-chat");
  performance.clearMarks("switch-result");
  trigger.addEventListener("click", () => {
    const start = performance.now();
    const elapsed = () => performance.now() - start;
    const row = {
      settingsMotion: panel.dataset.biliscriptSettingsMotion || null,
      reversing: Boolean(input.closest("[data-biliscript-closing]"))
    };
    const geometry = () => {
      const settings = panel.querySelector("#biliscript-reading-settings-panel");
      const rect = input.getBoundingClientRect();
      return {
        viewport: [innerWidth, innerHeight], input: [rect.x, rect.y, rect.width, rect.height],
        rows: getComputedStyle(panel).gridTemplateRows, settings: getComputedStyle(settings).gridRow,
        leaving: settings.hasAttribute("data-biliscript-settings-leaving"), inert: settings.inert
      };
    };
    const observer = new MutationObserver(() => {
      if (panel.dataset.activeTab !== "chat") return;
      row.selected = elapsed();
      observer.disconnect();
    });
    observer.observe(panel, { attributes: true, attributeFilter: ["data-active-tab"] });
    input.addEventListener("focus", () => performance.mark("switch-focus", { detail: elapsed() }), { once: true });
    input.addEventListener("input", () => performance.mark("switch-input", { detail: elapsed() }), { once: true });
    function frame() {
      row.frame ??= elapsed();
      if (elapsed() > 9000) {
        observer.disconnect();
        return;
      }
      if (panel.dataset.activeTab === "chat") {
        if (input.offsetWidth && input.offsetHeight) row.layout ??= elapsed();
        if (hit("#biliscript-reading-chat-input")) {
          row.hit = elapsed();
          row.final = geometry();
          performance.mark("switch-result", { detail: row });
          return;
        }
        const r = input.getBoundingClientRect();
        const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        row.blocked ??= geometry();
        row.blockedBy ??= input.disabled ? "disabled" : el?.id || el?.className || el?.tagName || "outside";
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }, { once: true, capture: true });
  performance.clearMarks("switch-focus");
  performance.clearMarks("switch-input");
}

async function setHistory(url, size) {
  const api = globalThis.browser ?? chrome;
  await api.storage.local.set({ readerActiveScriptTab: size ? "chat" : "subtitle" });
  if (!size) return true;
  const bvid = "BV1test000000";
  const title = "Firefox 独立窗口冒烟测试";
  const messages = Array.from({ length: size }, (_, i) => ({
    role: i % 2 ? "assistant" : "user", content: "历史消息 " + i + " / " + size
  }));
  const conversation = {
    id: "reader-performance", kind: "chat", site: "bilibili", bvid, isVideoContext: true,
    contextKey: "video:" + bvid + "|2000000", contextUrl: url, contextTitle: title,
    contextRef: { url, bvid, cid: "2000000", aid: "1000000", site: "bilibili", title, isVideoContext: true, pageIndex: 1, pageCount: 1 },
    title, createdAt: 1000, updatedAt: 2000, messageCount: size, messages
  };
  const saved = await api.runtime.sendMessage({ type: "subtitle-cache", op: "put-conversation", conversation });
  return saved?.ok;
}

async function measureReader(driver, mode, count, point, record, seed) {
  const { evaluate, navigate, click, base } = driver;
  const ready = (name, expr) => waitFor(name, () => evaluate(expr), { intervalMs: 15, timeoutMs: 9500 });
  const hit = selector => ready(selector, `(${point})(${JSON.stringify(selector)})`);
  const press = async selector => click(selector, await hit(selector));
  async function open(name, history = "") {
    const position = await hit(button);
    await evaluate(`(performance.clearMarks("open-result"), (${watchOpen})(${point}, ${JSON.stringify(history)}))`);
    await click(button, position);
    try {
      const data = await ready(name, 'performance.getEntriesByName("open-result").at(-1)?.detail');
      await record(name, data);
      await ready("进场结束", '!document.querySelector("#biliscript-reading-view").getAnimations().some(a => a.playState === "running")');
    } catch (error) {
      console.error(await evaluate(`[document.querySelector('#biliscript-reading-script-panel')?.dataset.activeTab,
        document.querySelector('#biliscript-reading-subtitle')?.innerText?.slice(0,80),
        document.querySelector('#biliscript-reading-chat-messages')?.innerText?.slice(-80)]`));
      throw error;
    }
  }
  async function video(url) {
    await navigate(url);
    await evaluate(`(() => {
      const el = document.querySelector("video");
      el.muted = true;
      el.preload = "metadata";
      el.src = "data:video/webm;base64,${media}";
    })()`);
    await ready("媒体元数据", 'document.querySelector("video").duration > 0');
  }
  await prepare(0);
  await video(TEST_VIDEO_URL);
  await open("cold");
  if (mode === "cold") return;
  async function close() {
    await press("#biliscript-reading-close-btn");
    await ready("阅读器关闭", 'document.querySelector("#biliscript-reading-view")?.hidden');
  }
  async function switchBack(name) {
    await press(subtitle);
    await ready("字幕标签选中", 'document.querySelector("#biliscript-reading-tab-subtitle").ariaSelected === "true"');
    const position = await hit(chat);
    await evaluate(`(${watchSwitch})(${point})`);
    await click(chat, position);
    const row = await ready(name, 'performance.getEntriesByName("switch-result").at(-1)?.detail');
    await driver.enter(input, await hit(input), "x");
    const timings = await ready("对话输入", `(() => {
      const el = document.querySelector("${input}");
      const focus = performance.getEntriesByName("switch-focus").at(-1)?.detail;
      const typed = performance.getEntriesByName("switch-input").at(-1)?.detail;
      return focus != null && typed != null && document.activeElement === el && el.value.endsWith("x") && { focus, typed };
    })()`);
    await record(name, { ...row, ...timings });
  }
  async function prepare(size) {
    await navigate(base + "onboarding.html");
    if (!await evaluate(`(${setHistory})("${TEST_VIDEO_URL}", ${size})`)) throw new Error("历史写入失败");
  }
  await close();
  for (let i = 0; i < count; i++) {
    await prepare(0);
    if (i === 0 && !await evaluate(`(${seed})()`)) throw new Error("无法写入隔离配置");
    await video(secondVideo);
    await open("newVideo");
    await close();
    await open("reopen");
    await close();
    await prepare(2);
    await video(TEST_VIDEO_URL);
    await open("history", "历史消息 1 / 2");
    await press(settings);
    await hit("#openAiProvidersBtn");
    await press(settings);
    await switchBack("settingsChat");
    await switchBack("repeatChat");
    await close();
    await prepare(200);
    await video(TEST_VIDEO_URL);
    await open("longHistory", "历史消息 199 / 200");
    await switchBack("longChat");
    await close();
  }
}


function summarize(rows) {
  const groups = Object.groupBy(rows, row => row.scenario);
  return Object.fromEntries(Object.entries(groups).map(([name, samples]) => {
    const fields = Object.keys(samples[0]).filter(k => typeof samples[0][k] === "number");
    const stats = Object.fromEntries(fields.map(key => {
      const data = samples.map(row => row[key]).sort((a, b) => a - b);
      const n = data.length;
      const median = (data[Math.floor((n - 1) / 2)] + data[Math.floor(n / 2)]) / 2;
      return [key, { median, p95: data[Math.ceil(0.95 * n) - 1], max: data.at(-1) }];
    }));
    return [name, { count: samples.length, ...stats }];
  }));
}

export async function runReader(mode, count, target, run, proxy, point, seed) {
  const rows = [];
  let version;
  const record = async (scenario, sample) => {
    rows.push({ scenario, ...sample });
    console.log(target, scenario, JSON.stringify(sample));
    await writeEvidence(artifactDir("performance/" + target + "/" + mode), { version, rows, summary: summarize(rows) });
  };
  const measure = async driver => {
    version = driver.version;
    await measureReader(driver, mode, count, point, record, seed);
  };
  for (let i = 0; i < (mode === "cold" ? count : 1); i++) await run(proxy, measure);
}
