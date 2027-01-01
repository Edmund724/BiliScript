#!/usr/bin/env node

import { openReaderSettings } from "../reader-actions.mjs";
import { createHash, pbkdf2Sync, randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import {
  CDP, artifactDir, attachPage, createWorkerSession, launchBrowser, log,
  screenshot, teardown, waitFor, writeEvidence
} from "../harness.mjs";

const out = artifactDir(path.join("scenarios", "credential-transfer"));
const video = "https://www.bilibili.com/video/BV1mAam6tEL8/?biliscript_reader=1";
const marker = randomUUID();
const checks = [];
const cdps = [];
let browser;
let externalRequests = 0;
let transferring = false;
let leaked = false;

function check(name, ok) {
  checks.push({ name, ok: Boolean(ok) });
  if (!ok) throw new Error(name);
  log("PASS  " + name);
}

function receiver() {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const code = Array.from(randomBytes(12), byte => alphabet[byte & 31]).join("");
  const key = pbkdf2Sync(code, "BiliScript:credentials:v2:kdf", 600_000, 16, "sha256");
  const hash = createHash("sha256").update("BiliScript:credentials:v2:fingerprint").update(key).digest("hex");
  return {
    text: code,
    fingerprint: hash.slice(0, 12).toUpperCase().match(/.{4}/g).join("-")
  };
}

function inspectLogs(cdp) {
  for (const event of ["Runtime.consoleAPICalled", "Runtime.exceptionThrown", "Log.entryAdded"]) {
    cdp.on(event, params => { leaked ||= JSON.stringify(params).includes(marker); });
  }
}

async function offline({ cdp, sessionId }) {
  inspectLogs(cdp);
  cdp.on("Fetch.requestPaused", ({ request, requestId }, id) => {
    if ((id ?? null) !== (sessionId ?? null)) return;
    if (transferring) {
      externalRequests++;
      log("拦截外部请求 " + (cdp === cdps[0] ? "宿主页" : "后台") +
        (new URL(request.url).hostname.endsWith(".bilibili.com") ? " B 站" : " 其他"));
    }
    if (request.url === video) {
      const html = '<!doctype html><meta charset="utf-8"><title>离线测试</title><div class="bpx-player-container"></div>';
      return cdp.send("Fetch.fulfillRequest", {
        requestId, responseCode: 200, body: Buffer.from(html).toString("base64"),
        responseHeaders: [{ name: "content-type", value: "text/html; charset=utf-8" }]
      }, sessionId);
    }
    return cdp.send("Fetch.failRequest", { requestId, errorReason: "InternetDisconnected" }, sessionId);
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "http://*" }, { urlPattern: "https://*" }] }, sessionId);
  await cdp.send("Log.enable", {}, sessionId);
}

async function click(cdp, selector) {
  const point = await waitFor(`点击 ${selector}`, () => cdp.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el || el.disabled) return null;
    el.scrollIntoView({ block: "center", behavior: "instant" });
    const rect = el.getBoundingClientRect();
    const x = Math.round(rect.left + rect.width / 2);
    const y = Math.round(rect.top + rect.height / 2);
    if (!rect.width || !rect.height || !el.contains(document.elementFromPoint(x, y))) return null;
    return { x, y };
  })()`));
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseMoved" });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 });
}

async function openTransfer() {
  const { cdp } = await attachPage(browser);
  cdps.push(cdp);
  await offline({ cdp });
  const worker = createWorkerSession({ browser, pageCdp: cdp, onReconnect: offline });
  const handle = await worker.connect();
  cdps.push(handle.cdp);
  await offline(handle);
  const url = await worker.evaluate(`(async () => {
    await chrome.storage.sync.set({ autoGenerateOverview: false, asrAutoFallback: "manual" });
    return chrome.runtime.getURL("entry/credential-transfer.html");
  })()`);
  await cdp.send("Page.navigate", { url: video });
  await openReaderSettings(cdp);
  await waitFor("设置总览", () => cdp.evaluate('!!document.querySelector("#openCredentialTransferBtn")'));
  await worker.evaluate(`(async () => {
    await chrome.storage.sync.set({
      aiProviders: [{ id: "shared", name: "测试 AI", baseUrl: "https://ai.example/v1", protocol: "openai" }],
      asrProviders: [{ id: "shared", name: "测试转写", baseUrl: "https://asr.example/v1", type: "openai-transcriptions", model: "whisper" }],
      searchProviders: [{ id: "other", name: "测试搜索", type: "exa", baseUrl: "https://search.example" }],
      liveProviders: [{ id: "live", name: "测试伴看" }]
    });
    await chrome.storage.local.set({
      aiProviderKeys: { shared: "${marker}-ai" }, asrProviderKeys: { shared: "${marker}-asr" },
      searchProviderKeys: { other: "${marker}-search" }, subtitleTranslateSiliconFlowKey: "${marker}".repeat(48)
    });
  })()`);
  const root = await CDP.connect(browser.version.webSocketDebuggerUrl);
  cdps.push(root);
  inspectLogs(root);
  root.on("Network.requestWillBeSent", ({ request }) => {
    if (/^(https?|wss?):/.test(request.url)) externalRequests++;
  });
  root.on("Network.webSocketCreated", () => { externalRequests++; });
  root.on("Target.attachedToTarget", async ({ waitingForDebugger, sessionId }) => {
    if (!waitingForDebugger) return;
    await root.send("Network.enable", {}, sessionId);
    await root.send("Network.emulateNetworkConditions", {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0
    }, sessionId);
    await root.send("Runtime.enable", {}, sessionId);
    await root.send("Log.enable", {}, sessionId);
    await root.send("Runtime.runIfWaitingForDebugger", {}, sessionId);
  });
  await root.send("Target.setAutoAttach", {
    autoAttach: true, flatten: true, waitForDebuggerOnStart: true,
    filter: [{ type: "page" }, { exclude: true }]
  });
  transferring = true;
  await click(cdp, "#openCredentialTransferBtn");
  await waitFor("独立迁移页", async () =>
    (await root.send("Target.getTargets")).targetInfos.some(t => t.type === "page" && t.url === url));
  const page = await attachPage(browser);
  cdps.push(page.cdp);
  check("设置点击只打开固定的独立扩展页", page.target.url === url);
  return page.cdp;
}

async function exercise(page) {
  const evaluate = expression => page.evaluate(`(() => {
    const get = selector => document.querySelector(selector);
    const checked = [...document.querySelectorAll("#groups input:checked")];
    const selected = checked.map(box => box.closest("section").querySelector("h2").textContent).join(",");
    const empty = get("#result").hidden && get("canvas").width === 0;
    return (${expression});
  })()`);
  const safeDom = async () => !await page.evaluate(`document.documentElement.outerHTML.includes("${marker}") ||
    [...document.querySelectorAll("input,textarea")].some(el => el.value.includes("${marker}"))`);
  const select = selector => click(page, selector);
  const generate = async () => {
    await select("#generate");
    await waitFor("完成生成", () => evaluate('get("#generate").getAttribute("aria-busy") === "false"'));
  };
  await waitFor("读取条目", () => evaluate('!get("#all").disabled'));
  check("默认不勾选且禁止生成", await evaluate(`!checked.length && empty &&
    !get("#count").textContent && get("#hint").hidden && get("#confirmed").disabled && get("#generate").disabled`));
  await select("#all");
  check("全选跨四组，跳过登录凭据和伴看并注明原因", await evaluate(`
    selected === "AI 模型,语音转写,联网搜索,字幕翻译" && get("#count").textContent === "已选 4 项" &&
    get("#all").textContent === "取消全选" && [...document.querySelectorAll("#groups input:disabled")]
      .map(box => box.parentNode.querySelector("small").textContent).join(",") === "不迁移 B 站登录凭据,Android 不支持实时伴看"`));
  check("先选平台时提示输入接收码", await evaluate('get("#hint").innerText.trim() === "请输入 Android 接收码"'));
  await select("#all");
  check("取消全选清空所有分组", await evaluate('!checked.length && !get("#count").textContent && get("#hint").hidden'));
  const { text, fingerprint } = receiver();
  await select("#code");
  await page.send("Input.insertText", { text: text.toLowerCase() });
  await waitFor("接收码指纹", () => evaluate('!get("#confirmed").disabled'));
  check("指纹与独立计算结果一致，确认前禁止生成", await evaluate(`
    get("#fingerprint").value === "接收码指纹 ${fingerprint}" && get("#generate").disabled &&
    get("#hint").innerText.trim() === "请核对并确认两端指纹一致"`));
  await select("#confirmed");
  check("先确认指纹时提示选择平台，仍禁止生成", await evaluate(`
    !checked.length && get("#generate").disabled && get("#choose").getBoundingClientRect().width > 0 &&
    get("#hint").innerText.includes("请至少选择一个迁移平台")`));
  await screenshot(page, path.join(out, "choose-platform.png"));
  await page.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 480, deviceScaleFactor: 1, mobile: false });
  await select("#choose");
  await screenshot(page, path.join(out, "focus-narrow.png"));
  check("窄屏去选择聚焦首个可用平台，不代替用户勾选", await evaluate(`
    document.activeElement === get("#groups input:enabled") && !checked.length &&
    document.activeElement.closest("label").getBoundingClientRect().top >= 0 &&
    document.activeElement.closest("label").getBoundingClientRect().bottom <= innerHeight &&
    document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
  await page.send("Emulation.clearDeviceMetricsOverride");
  await select("#groups input:enabled");
  check("补选后保留指纹确认，提示消失并可直接生成", await evaluate(`
    get("#confirmed").checked && !get("#generate").disabled && get("#hint").hidden &&
    get("#generate").textContent === "生成加密二维码（1 项）"`));
  await select("#all");
  await generate();
  check("单码超限明确提示减少选择，保留全部勾选", await evaluate(`
    empty && checked.length === 4 && get("#status").textContent.includes("请减少选择")`));
  check("迁移页没有明文凭据", await safeDom());
  await screenshot(page, path.join(out, "capacity.png"));
  await select("#groups section:nth-child(4) input:enabled");
  await select("#groups section:nth-child(3) input:enabled");
  await generate();
  check("同标识 AI 和转写混选生成一张可见二维码", await evaluate(`
    selected === "AI 模型,语音转写" && get("#count").textContent === "已选 2 项" &&
    document.querySelectorAll("canvas").length === 1 && !get("#result").hidden &&
    get("canvas").getBoundingClientRect().width > 0 && get("canvas").width === get("canvas").height`));
  check("二维码每个模块显示为整数像素", await page.evaluate(`(() => {
    const canvas = document.querySelector("canvas");
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const firstBlack = pixels.data.findIndex((v, i) => i % 4 === 0 && v === 0) / 4;
    const quietZoneModules = 4;
    const moduleCount = canvas.width * quietZoneModules / (firstBlack % canvas.width);
    const width = canvas.getBoundingClientRect().width;
    return moduleCount > 0 && Number.isInteger(width / moduleCount);
  })()`));
  check("混选生成后页面没有明文凭据", await safeDom());
  await screenshot(page, path.join(out, "mixed.png"));
  await select("#groups section:nth-child(2) input:enabled");
  check("取消转写立即销毁旧码", await evaluate(`selected === "AI 模型" && empty`));
  await generate();
  check("单选可重新生成", await evaluate('!get("#result").hidden && get("canvas").width > 0'));
  await select("#code");
  await page.send("Input.insertText", { text: "A" });
  check("更改接收码销毁旧码并取消确认", await evaluate(`
    empty && !get("#confirmed").checked && get("#generate").disabled && !get("#fingerprint").value`));
  check("控件及浏览器日志没有明文凭据", await safeDom() && !leaked);
  check("从点击入口到清除旧码没有对外请求", externalRequests === 0);
}

try {
  browser = await launchBrowser();
  await exercise(await openTransfer());
} catch (error) {
  log("FAIL  " + error.message.replaceAll(marker, "[redacted]"));
  process.exitCode = 1;
} finally {
  await teardown({ browser, cdps });
  await writeEvidence(out, {
    passed: !process.exitCode, checks, externalRequests, leaked, profileRemoved: browser?.profileRemoved
  });
}
