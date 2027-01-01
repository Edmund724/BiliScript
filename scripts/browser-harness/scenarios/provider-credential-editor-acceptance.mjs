#!/usr/bin/env node

import path from "node:path";
import os from "node:os";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import {
  CDP,
  DEFAULT_DIST,
  REPO_ROOT,
  artifactDir,
  attachPage,
  createWorkerSession,
  getLog,
  launchBrowser,
  log,
  screenshot,
  sleep,
  teardown,
  waitFor,
  watchPage,
  writeEvidence
} from "../harness.mjs";

const sourcesOnly = process.argv.includes("--sources");
const keylessOnline = process.argv.includes("--keyless-search");
const fallbackOnly = process.argv.includes("--fallback");
const NAME = keylessOnline ? "keyless-search" : fallbackOnly ? "provider-fallback" : sourcesOnly ? "chat-sources" : "provider-credential-editor-acceptance";
const OUT_DIR = artifactDir(path.join("scenarios", NAME));
const BVID = "BV1mAam6tEL8";
const AID = 117370433574328;
const CID = 42393338874;
const VIDEO_URL = `https://www.bilibili.com/video/${BVID}/?p=1`;
const LIVE_URL = "https://live.bilibili.com/21452505";

const AI_FIXTURE_BASE = "https://api.fixture-ai.test/v1";
const AI_FIXTURE_ORIGIN = "https://api.fixture-ai.test/*";
const LIVE_FIXTURE_BASE = "https://api.fixture-live.test";
const LIVE_FIXTURE_ORIGINS = ["https://api.fixture-live.test/*", "wss://api.fixture-live.test/*"];
const LIVE_HOST_PERMANENT = [
  "https://api.moss.cn/*",
  "wss://api.moss.cn/*",
  "https://generativelanguage.googleapis.com/*",
  "wss://generativelanguage.googleapis.com/*"
];
const GEMINI_RELAY_BASE = "https://gemini-relay-fixture.test";

const CASE_PATH = path.join(REPO_ROOT, "tests/fixtures/provider-acceptance/case.json");
const CASE = JSON.parse(readFileSync(CASE_PATH, "utf8"));
if (!Array.isArray(CASE.aiModels) || CASE.aiModels.length < 3) throw new Error("case.json: aiModels 形状不符");
if (!CASE.fakeKeys?.chat || !CASE.fakeKeys?.searchRoundTrip || !CASE.fakeKeys?.liveRoundTrip) {
  throw new Error("case.json: fakeKeys 形状不符");
}
const FAKE_KEYS = CASE.fakeKeys;

const fixtureRoot = path.join(REPO_ROOT, "tests/fixtures/bilibili/bilingual-walkthrough");
const bundles = JSON.parse(readFileSync(path.join(fixtureRoot, "bundles.json"), "utf8"));
const bodies = JSON.parse(readFileSync(path.join(fixtureRoot, "bodies.json"), "utf8"));
const subtitleBody = bodies[`${BVID}-zh`];

const checks = [];
const results = {};
const requestLog = [];
const externalRequests = [];
const focusTrace = [];
const screenshots = [];
const handledInterceptions = new Set();
const pageWatchers = [];
const cdps = [];

let distDir = null;
let browser = null;
let page = null;
let worker = null;
let offscreen = null;
let browserCdp = null;
let activePage = null;

function check(name, ok, detail = null) {
  const entry = { name, ok: Boolean(ok), detail };
  checks.push(entry);
  log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === null ? "" : `  ${JSON.stringify(detail).slice(0, 700)}`}`);
  return entry.ok;
}

const EXTERNAL_ALLOWLIST = [
  "https://www.bilibili.com",
  "https://live.bilibili.com",
  "https://api.bilibili.com",
  "https://api.tavily.com",
  "https://api.anysearch.com",
  "https://api.deepseek.com",
  "https://api.moss.cn",
  "https://generativelanguage.googleapis.com",
  "https://api.fixture-ai.test",
  "https://api.fixture-live.test",
  "https://api.relay-fixture.test",
  "https://gemini-relay-fixture.test"
];
function noteExternal(url, where) {
  if (String(url).startsWith("chrome-extension:") || String(url).startsWith("data:") || String(url).startsWith("blob:")) return;
  let host = "";
  try {
    host = new URL(url).origin;
  } catch {
    return;
  }
  if (EXTERNAL_ALLOWLIST.includes(host)) return;
  externalRequests.push({ where, url, host, at: Date.now() });
}

function videoHtml() {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>凭据与授权真机验收</title>
<style>
html,body{margin:0;width:100%;height:100%;background:#111;color:#eee;font-family:Arial,sans-serif;overflow:hidden}
#bilibili-player{position:relative;width:960px;height:540px;margin:24px;background:#050505;border:1px solid #333}
video{width:100%;height:100%;background:#050505}
.controls{position:absolute;right:12px;bottom:12px;display:flex;gap:8px;z-index:2}
</style></head><body>
<div class="bpx-player-container player"><div class="bpx-player-video-wrap"><video preload="none"></video></div>
<div class="bpx-player-control-bottom-right controls"><button class="bpx-player-ctrl-quality" aria-label="清晰度 1080P">1080P</button></div></div>
</body></html>`;
}

function liveDocHtml() {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>直播页 fixture</title></head>
<body><div id="live-player"></div></body></html>`;
}

function viewResponse() {
  return {
    code: 0,
    message: "0",
    data: {
      aid: AID,
      bvid: BVID,
      cid: CID,
      title: "凭据与授权真机验收视频",
      desc: "离线 fixture 视频",
      duration: 461,
      pubdate: 1767225600,
      owner: { name: "fixture" },
      pages: [{ cid: CID, page: 1, part: "第一分 P", duration: 461 }]
    }
  };
}

function playerResponse() {
  const source = bundles[BVID];
  return {
    ...source,
    data: {
      ...source.data,
      aid: AID,
      bvid: BVID,
      cid: CID,
      subtitle: {
        ...source.data.subtitle,
        subtitles: [source.data.subtitle.subtitles[0]]
      }
    }
  };
}

function playurlResponse() {
  return { code: 0, message: "0", data: { dash: { audio: [] } } };
}

function jsonHeaders() {
  return [{ name: "content-type", value: "application/json" }];
}

function sseHeaders() {
  return [{ name: "content-type", value: "text/event-stream" }];
}

function fulfilled(payload, headers = jsonHeaders(), status = 200) {
  return {
    responseCode: status,
    responseHeaders: headers,
    body: Buffer.from(JSON.stringify(payload)).toString("base64")
  };
}

let searchRunId = 0;
let searchRound = 0;
let toolCallBudget = 0;
const completionFailures = [];

function openAiSse(content) {
  return [
    `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
    "data: [DONE]\n\n"
  ].join("");
}

function openAiToolCallSse(query) {
  return [
    `data: ${JSON.stringify({
      choices: [{
        delta: {
          role: "assistant",
          tool_calls: [{
            index: 0,
            id: "fixture-search-call",
            type: "function",
            function: { name: "web_search", arguments: JSON.stringify({ query }) }
          }]
        },
        finish_reason: null
      }]
    })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`,
    "data: [DONE]\n\n"
  ].join("");
}

function toolCallJson(query) {
  return {
    choices: [{
      message: {
        role: "assistant",
        content: "",
        tool_calls: [{
          id: "fixture-search-call",
          type: "function",
          function: { name: "web_search", arguments: JSON.stringify({ query }) }
        }]
      },
      finish_reason: "tool_calls"
    }]
  };
}

function classifyCompletion(body) {
  const prompt = JSON.stringify(body?.messages || []);
  if (prompt.includes("被观众选中的内容")) return "explain";
  return "chat";
}

function completionFixture(body) {
  const kind = classifyCompletion(body);
  const toolNames = (Array.isArray(body?.tools) ? body.tools : []).map((tool) => String(tool?.function?.name || tool?.name || ""));
  const hasSearchTool = toolNames.includes("web_search");
  const wantsSearch = hasSearchTool && toolCallBudget > 0;
  if (wantsSearch) {
    toolCallBudget -= 1;
    const query = `票13验收搜索词-${searchRunId}-${(searchRound += 1)}`;
    if (body?.stream === false) {
      return { headers: jsonHeaders(), body: JSON.stringify(toolCallJson(query)), kind };
    }
    return { headers: sseHeaders(), body: openAiToolCallSse(query), kind };
  }
  const content = kind === "explain" ? "受控解释回答。" : "受控对话回答。";
  if (body?.stream === false) {
    return {
      headers: jsonHeaders(),
      body: JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }),
      kind
    };
  }
  return { headers: sseHeaders(), body: openAiSse(content), kind };
}

const sourceResults = [
  { title: "Markdown 语法入门", url: "https://docs.github.com/markdown", content: "如何编写和格式化文本。" },
  { title: "Web 开发者指南", url: "https://developer.mozilla.org/zh-CN/", content: "开放网络技术文档。" },
  { title: "视频中的延伸阅读", url: "https://example.com/article", content: "补充资料。" }
];

function searchResponseFor(url) {
  if (!url.startsWith("https://api.tavily.com/")) return null;
  if (url.startsWith("https://api.tavily.com/fail/")) {
    return fulfilled(CASE.searchTavilyFailure, jsonHeaders(), 500);
  }
  return fulfilled({ results: sourceResults });
}

async function createHarnessDist({ grantedFixtureHosts }) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "biliscript-credential-dist-"));
  await cp(DEFAULT_DIST, dir, { recursive: true });
  const manifestPath = path.join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const extra = [...LIVE_HOST_PERMANENT];
  if (grantedFixtureHosts) {
    extra.push(AI_FIXTURE_ORIGIN, ...LIVE_FIXTURE_ORIGINS);
  }
  manifest.host_permissions = [...new Set([...(manifest.host_permissions || []), ...extra])];
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  return { dir, manifest };
}

function installDocumentFixture(pageCdp) {
  return pageCdp.send("Fetch.enable", {
    patterns: [
      { urlPattern: "https://www.bilibili.com/video/*", requestStage: "Request" },
      { urlPattern: "https://live.bilibili.com/*", requestStage: "Request" }
    ]
  }).then(() => {
    pageCdp.on("Fetch.requestPaused", async (params) => {
      try {
        if (params.resourceType === "Document") {
          const url = params.request?.url || "";
          const html = url.startsWith("https://live.bilibili.com") ? liveDocHtml() : videoHtml();
          await pageCdp.send("Fetch.fulfillRequest", {
            requestId: params.requestId,
            responseCode: 200,
            responseHeaders: [{ name: "content-type", value: "text/html; charset=utf-8" }],
            body: Buffer.from(html).toString("base64")
          });
        } else {
          noteExternal(params.request?.url || "", "page");
          await pageCdp.send("Fetch.continueRequest", { requestId: params.requestId });
        }
      } catch {}
    });
  });
}

function installWorkerFixtures(handle) {
  const { cdp, sessionId } = handle;
  return cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] }, sessionId).then(() => {
    cdp.on("Fetch.requestPaused", async (params) => {
      const url = params.request?.url || "";
      const requestId = params.requestId;
      if (handledInterceptions.has(requestId)) return;
      handledInterceptions.add(requestId);
      try {
        if (/x\/web-interface\/view/.test(url)) {
          await cdp.send("Fetch.fulfillRequest", { requestId, ...fulfilled(viewResponse()) }, sessionId);
          return;
        }
        if (/x\/player\/(?:wbi\/)?v2/.test(url)) {
          await cdp.send("Fetch.fulfillRequest", { requestId, ...fulfilled(playerResponse()) }, sessionId);
          return;
        }
        if (/x\/player\/playurl/.test(url)) {
          await cdp.send("Fetch.fulfillRequest", { requestId, ...fulfilled(playurlResponse()) }, sessionId);
          return;
        }
        if (url.includes(`walkthrough-fixture/${BVID}-zh.json`)) {
          await cdp.send("Fetch.fulfillRequest", { requestId, ...fulfilled(subtitleBody) }, sessionId);
          return;
        }
        if (/\/models(?:\?|$)/.test(url)) {
          requestLog.push({ kind: "models", url, at: Date.now() });
          await cdp.send("Fetch.fulfillRequest", {
            requestId,
            ...fulfilled({ object: "list", data: CASE.aiModels.map((id) => ({ id, object: "model" })) })
          }, sessionId);
          return;
        }
        if (url.includes("/chat/completions")) {
          let body = {};
          try { body = JSON.parse(params.request.postData || "{}"); } catch {}
          const fixture = completionFixture(body);
          requestLog.push({ kind: "completion", url, model: body?.model || "", promptKind: fixture.kind, stream: body?.stream !== false, hasTools: Array.isArray(body?.tools) && body.tools.length > 0, at: Date.now() });
          await cdp.send("Fetch.fulfillRequest", {
            requestId,
            responseCode: 200,
            responseHeaders: fixture.headers,
            body: Buffer.from(fixture.body).toString("base64")
          }, sessionId);
          return;
        }
        const search = searchResponseFor(url);
        if (search) {
          requestLog.push({ kind: "search", url, at: Date.now() });
          await cdp.send("Fetch.fulfillRequest", { requestId, ...search }, sessionId);
          return;
        }
        noteExternal(url, "sw");
        await cdp.send("Fetch.continueRequest", { requestId }, sessionId);
      } catch {}
    });
  });
}

function installOffscreenFixtures(cdp) {
  return cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] }).then(() => {
    cdp.on("Fetch.requestPaused", async (params) => {
      const url = params.request?.url || "";
      const requestId = params.requestId;
      if (handledInterceptions.has(requestId)) return;
      handledInterceptions.add(requestId);
      try {
        if (url.includes("/chat/completions")) {
          let body = {};
          try { body = JSON.parse(params.request.postData || "{}"); } catch {}
          const fixture = completionFixture(body);
          requestLog.push({ kind: "completion", url, model: body?.model || "", promptKind: fixture.kind, stream: body?.stream !== false, hasTools: Array.isArray(body?.tools) && body.tools.length > 0, at: Date.now() });
          const failure = completionFailures.shift();
          if (failure === "silent") return;
          if (failure) {
            if (failure === "disconnect") await cdp.send("Fetch.failRequest", { requestId, errorReason: "ConnectionReset" });
            else await cdp.send("Fetch.fulfillRequest", { requestId, responseCode: failure, body: "" });
            return;
          }
          await cdp.send("Fetch.fulfillRequest", {
            requestId,
            responseCode: 200,
            responseHeaders: fixture.headers,
            body: Buffer.from(fixture.body).toString("base64")
          });
          return;
        }
        noteExternal(url, "offscreen");
        await cdp.send("Fetch.continueRequest", { requestId });
      } catch {}
    });
  });
}

async function attachOffscreen(browserInstance) {
  const target = await waitFor("offscreen target", async () => {
    const response = await fetch(`http://127.0.0.1:${browserInstance.port}/json/list`);
    const targets = await response.json();
    return targets.find((item) => item.type !== "page" && String(item.url).endsWith("/entry/offscreen.html"));
  }, { timeoutMs: 30000 });
  const cdp = await CDP.connect(target.webSocketDebuggerUrl);
  cdps.push(cdp);
  await cdp.send("Runtime.enable");
  return cdp;
}

async function boot({ grantedFixtureHosts }) {
  const made = await createHarnessDist({ grantedFixtureHosts });
  distDir = made.dir;
  browser = await launchBrowser({
    distDir,
    autoplay: true,
    muted: true,
    extraArgs: ["--use-fake-device-for-media-stream"]
  });
  page = await attachPage(browser);
  activePage = page;
  cdps.push(page.cdp);
  pageWatchers.push(watchPage(page.cdp));
  await installDocumentFixture(page.cdp);

  worker = createWorkerSession({ pageCdp: page.cdp, browser, distDir, onReconnect: installWorkerFixtures });
  if (!(await worker.ensureAlive())) throw new Error("扩展 SW 不可用");
  await installWorkerFixtures(worker.handle);
  await worker.evaluate(`(async () => {
    await chrome.storage.sync.clear();
    await chrome.storage.local.clear();
    await chrome.storage.sync.set({
      enablePlayerAiQuickAction: true,
      autoOpenReader: false,
      asrAutoFallback: false,
      webSearchEnabled: false,
      aiProviders: [],
      liveProviders: [],
      asrProviders: [],
      searchProviders: [],
      defaultModel: ""
    });
    await chrome.offscreen.createDocument({
      url: chrome.runtime.getURL("entry/offscreen.html"),
      reasons: ["BLOBS"],
      justification: "Offline credential and permission acceptance fixture"
    });
    return true;
  })()`);
  offscreen = await attachOffscreen(browser);
  await installOffscreenFixtures(offscreen);

  const version = await (await fetch(`http://127.0.0.1:${browser.port}/json/version`)).json();
  browserCdp = await CDP.connect(version.webSocketDebuggerUrl);
  cdps.push(browserCdp);
  results[`browser-${grantedFixtureHosts ? "granted" : "base"}`] = { engine: browser.version?.Browser || "", dist: distDir };
}

async function shutdown() {
  if (page) {
    await page.cdp.evaluate(`(() => {
      for (const media of document.querySelectorAll("video,audio")) {
        try { media.pause(); media.removeAttribute("src"); media.load(); media.remove(); } catch {}
      }
    })()`).catch(() => {});
  }
  if (browser) {
    try { await teardown({ browser, cdps }); } catch (error) { log(`收摊异常：${error.message}`); }
  }
  if (distDir) await rm(distDir, { recursive: true, force: true }).catch(() => {});
  page = null; worker = null; offscreen = null; browser = null; distDir = null; browserCdp = null; activePage = null;
  cdps.length = 0; pageWatchers.length = 0;
}

async function installPermissionProbe(permanentOrigins) {
  await worker.evaluate(`(async () => {
    if (globalThis.__permProbeInstalled) return true;
    const permanent = ${JSON.stringify(permanentOrigins)};
    globalThis.__permProbeInstalled = true;
    globalThis.__permCalls = [];
    globalThis.__permDenied = [];
    const original = chrome.permissions.request.bind(chrome.permissions);
    chrome.permissions.request = async (perms) => {
      const origins = Array.isArray(perms?.origins) ? perms.origins.map(String) : [];
      globalThis.__permCalls.push({ origins, at: Date.now() });
      const uncovered = origins.filter((origin) => !permanent.includes(origin));
      if (uncovered.length > 0) {
        globalThis.__permDenied.push(...uncovered);
        return false;
      }
      return original(perms);
    };
    return true;
  })()`);
}

async function permissionCalls() {
  return worker.evaluate(`globalThis.__permCalls || []`).catch(() => []);
}

async function permissionDenied() {
  return worker.evaluate(`globalThis.__permDenied || []`).catch(() => []);
}

async function permissionContains(origins) {
  return worker.evaluate(`chrome.permissions.contains(${JSON.stringify({ origins })})`).catch(() => null);
}

async function clickCenter(pageCdp, selector) {
  const point = await waitFor(`真实点击目标 ${selector}`, async () => {
    const value = await pageCdp.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) return { blocked: "missing" };
      let node = element;
      while (node) {
        if (typeof node.getAnimations === "function" && node.getAnimations().some((animation) => animation.playState === "running")) {
          return { blocked: "animating" };
        }
        node = node.parentElement;
      }
      const initialRect = element.getBoundingClientRect();
      if (!(initialRect.width > 0 && initialRect.height > 0)) return { blocked: "zero-size", rect: [initialRect.width, initialRect.height] };
      if (initialRect.bottom <= 0 || initialRect.top >= innerHeight || initialRect.right <= 0 || initialRect.left >= innerWidth) {
        element.scrollIntoView({ block: "center", inline: "nearest" });
        return { blocked: "scrolled" };
      }
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      if (!(hit === element || element.contains(hit))) {
        element.scrollIntoView({ block: "center", inline: "nearest" });
        return { blocked: "covered", rect: [rect.left, rect.top, rect.width, rect.height], hit: hit?.className || hit?.tagName || null };
      }
      return { x, y, width: rect.width, height: rect.height };
    })()`);
    if (value && value.blocked) throw new Error(`不可点击：${JSON.stringify(value)}`);
    return value;
  }, { timeoutMs: 12000, intervalMs: 100 });
  const x = Math.round(point.x);
  const y = Math.round(point.y);
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", clickCount: 0 });
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
  await sleep(150);
}

async function fillField(pageCdp, selector, text) {
  await pageCdp.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    if (field) field.scrollIntoView({ block: "center" });
    return true;
  })()`).catch(() => {});
  await sleep(120);
  await clickCenter(pageCdp, selector);
  await pageCdp.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    field.value = "";
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await pageCdp.send("Input.insertText", { text });
  await sleep(60);
}

async function pressKey(pageCdp, key, code, vk, modifiers = 0) {
  await pageCdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
  await pageCdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
  await sleep(120);
}

const pressTab = (pageCdp, shift = false) => pressKey(pageCdp, "Tab", "Tab", 9, shift ? 8 : 0);
const pressEscape = (pageCdp) => pressKey(pageCdp, "Escape", "Escape", 27, 0);

async function focusInfo(pageCdp) {
  return pageCdp.evaluate(`(() => {
    const active = document.activeElement;
    if (!active) return null;
    return {
      id: active.id || "",
      tag: active.tagName,
      className: typeof active.className === "string" ? active.className : "",
      insideDialog: Boolean(active.closest(".provider-editor-dialog")),
      insideConfirm: Boolean(active.closest(".confirm-dialog"))
    };
  })()`);
}

async function waitEditor(pageCdp, { title = null, submit = null, timeoutMs = 20000 } = {}) {
  return waitFor("平台编辑器打开", () => pageCdp.evaluate(`(() => {
    const dialog = document.querySelector(".provider-editor-dialog");
    if (!dialog) return null;
    const value = {
      title: dialog.querySelector(".provider-editor-title")?.textContent?.trim() || "",
      submit: dialog.querySelector(".provider-editor-save")?.textContent?.trim() || "",
      cancel: dialog.querySelector(".provider-editor-cancel")?.textContent?.trim() || ""
    };
    return value;
  })()`).then((value) => {
    if (!value) return null;
    if (title !== null && value.title !== title) return null;
    if (submit !== null && value.submit !== submit) return null;
    return value;
  }), { timeoutMs });
}

async function readEditor(pageCdp) {
  return pageCdp.evaluate(`(() => {
    const dialog = document.querySelector(".provider-editor-dialog");
    if (!dialog) return null;
    const linked = dialog.querySelector(".provider-editor-linked-credential");
    const keyField = dialog.querySelector(".provider-editor-apikey")?.closest(".provider-editor-field");
    const keyInput = dialog.querySelector(".provider-editor-apikey");
    const status = dialog.querySelector(".provider-editor-status");
    return {
      title: dialog.querySelector(".provider-editor-title")?.textContent?.trim() || "",
      submit: dialog.querySelector(".provider-editor-save")?.textContent?.trim() || "",
      cancel: dialog.querySelector(".provider-editor-cancel")?.textContent?.trim() || "",
      name: dialog.querySelector(".provider-editor-name")?.value ?? "",
      baseUrl: dialog.querySelector(".provider-editor-baseurl")?.value ?? "",
      preset: dialog.querySelector(".provider-editor-preset")?.value ?? "",
      linked: linked && !linked.hasAttribute("hidden")
        ? {
            text: linked.querySelector(".provider-editor-linked-credential-text")?.textContent?.trim() || "",
            action: linked.querySelector(".provider-editor-linked-credential-btn")?.textContent?.trim() || ""
          }
        : null,
      linkedHidden: linked ? linked.hasAttribute("hidden") : null,
      keyHidden: keyField ? keyField.hasAttribute("hidden") : null,
      keyPlaceholder: keyInput?.placeholder ?? "",
      keyRequired: typeof keyInput?.required === "boolean" ? keyInput.required : null,
      status: status ? status.innerText.trim() : "",
      statusError: status?.dataset.error === "true",
      fieldErrors: Array.from(dialog.querySelectorAll(".provider-editor-field-error")).filter((node) => !node.hasAttribute("hidden")).map((node) => node.textContent.trim())
    };
  })()`);
}

async function waitEditorClosed(pageCdp, timeoutMs = 20000) {
  await waitFor("平台编辑器关闭", () => pageCdp.evaluate(`!document.querySelector(".provider-editor-dialog")`), { timeoutMs });
}

async function closeEditorIfOpen(pageCdp) {
  const open = await pageCdp.evaluate(`Boolean(document.querySelector(".provider-editor-dialog"))`);
  if (!open) return;
  await clickCenter(pageCdp, ".provider-editor-cancel");
  const confirm = await waitFor("放弃更改确认", () => pageCdp.evaluate(`Boolean(document.querySelector(".confirm-dialog"))`), { timeoutMs: 2500 }).catch(() => null);
  if (confirm) {
    await clickCenter(pageCdp, ".confirm-dialog-confirm");
  }
  await waitEditorClosed(pageCdp).catch(() => {});
}

async function hoverPlayer(pageCdp) {
  const point = await pageCdp.evaluate(`(() => {
    const host = document.querySelector(".bpx-player-container");
    const rect = host.getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  })()`);
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none", clickCount: 0 });
  await waitFor("AI 快捷动作显形", () => pageCdp.evaluate(`document.getElementById("biliscript-player-ai-quick-action")?.closest(".biliscript-player-ai-wrap")?.classList.contains("is-active") === true`), { timeoutMs: 8000 });
}

async function openReader(pageCdp) {
  await hoverPlayer(pageCdp);
  await clickCenter(pageCdp, "#biliscript-player-ai-quick-action");
  let previous = null;
  await waitFor("阅读视图布局稳定", async () => {
    const point = await pageCdp.evaluate(`(() => {
      const view = document.getElementById("biliscript-reading-view");
      if (!view?.classList.contains("open") || !document.getElementById("biliscript-reading-chat-input")) return null;
      if (view.getAnimations().some((animation) => animation.playState === "running")) return null;
      const button = document.getElementById("biliscript-reading-settings-btn");
      const rect = button?.getBoundingClientRect();
      if (!rect || !(rect.width > 0 && rect.height > 0)) return null;
      return [Math.round(rect.left + rect.width / 2), Math.round(rect.top + rect.height / 2)];
    })()`);
    if (!point) {
      previous = null;
      return false;
    }
    if (previous && previous[0] === point[0] && previous[1] === point[1]) return true;
    previous = point;
    return false;
  }, { timeoutMs: 45000, intervalMs: 120 });
}

async function activateTab(pageCdp, tabId) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await clickCenter(pageCdp, `#${tabId}`);
    const active = await waitFor(
      `激活标签 ${tabId}`,
      () => pageCdp.evaluate(`document.getElementById(${JSON.stringify(tabId)})?.classList.contains("is-active") === true`),
      { timeoutMs: 6000 }
    ).catch(() => false);
    if (active) return;
  }
  throw new Error(`标签激活失败：${tabId}`);
}

const SECTION_ENTRY_MAP = {
  llm: [{ entry: "#openAiProvidersBtn", subpage: "#biliscriptSettingsSubpageAiProviders" }],
  live: [{ entry: "#openLiveSettingsBtn", subpage: "#biliscriptSettingsSubpageLive" }],
  asr: [{ entry: "#openSubtitleRecognitionBtn", subpage: "#biliscriptSettingsSubpageSubtitleRecognition" }],
  search: [{ entry: "#openAiPromptBtn", subpage: "#biliscriptSettingsSubpageAiPrompt" }],
  subtitle: [{ entry: "#openSubtitleSettingsBtn", subpage: "#biliscriptSettingsSubpageSubtitle" }],
  appearance: [{ entry: "#openAppearanceBtn", subpage: "#biliscriptSettingsSubpageAppearance" }],
  agent: [
    { entry: "#openSystemHubBtn", subpage: "#biliscriptSettingsSubpageSystemHub" },
    { entry: "#openAgentSettingsBtn", subpage: "#biliscriptSettingsSubpageAgent" }
  ]
};

async function openSettingsSection(pageCdp, section) {
  const pathSteps = SECTION_ENTRY_MAP[section];
  if (!pathSteps) throw new Error(`未知设置子页：${section}`);
  if (await pageCdp.evaluate(`document.getElementById("biliscript-reading-script-panel")?.hasAttribute("data-biliscript-settings-open") === true`)) {
    await closeSettings(pageCdp);
  }
  await clickCenter(pageCdp, "#biliscript-reading-settings-btn");
  await waitFor("设置抽屉打开", () => pageCdp.evaluate(`document.getElementById("biliscript-reading-script-panel")?.hasAttribute("data-biliscript-settings-open") === true && Boolean(document.getElementById("biliscriptSettingsRootView"))`), { timeoutMs: 15000 });
  await waitFor("平台列表刷新", () => pageCdp.evaluate(`Boolean(document.querySelector('#aiProvidersList [data-provider-id="ai-alpha"]'))`), { timeoutMs: 10000 });
  for (let step = 0; step < 3; step += 1) {
    const atRoot = await pageCdp.evaluate(`document.getElementById("biliscriptSettingsRootView")?.hidden === false`);
    if (atRoot) break;
    await clickCenter(pageCdp, "#biliscript-reading-settings-back-btn");
    await sleep(150);
  }
  await waitFor("回到设置总览", () => pageCdp.evaluate(`document.getElementById("biliscriptSettingsRootView")?.hidden === false`), { timeoutMs: 8000 });
  for (const { entry, subpage } of pathSteps) {
    await clickCenter(pageCdp, entry);
    await waitFor(`打开子页 ${section}`, () => pageCdp.evaluate(`document.querySelector(${JSON.stringify(subpage)})?.hidden === false`), { timeoutMs: 8000 });
    await sleep(250);
  }
}

async function openSearchSection() {
  await openSettingsSection(page.cdp, "search");
  await sleep(200);
}

async function closeSettings(pageCdp) {
  if (await pageCdp.evaluate(`document.getElementById("biliscript-reading-script-panel")?.hasAttribute("data-biliscript-settings-open") === true`)) {
    await clickCenter(pageCdp, "#biliscript-reading-settings-btn");
  }
  await waitFor("设置抽屉关闭", () => pageCdp.evaluate(`document.getElementById("biliscript-reading-script-panel")?.hasAttribute("data-biliscript-settings-open") !== true`), { timeoutMs: 10000 });
}

async function selectExplainText(pageCdp) {
  const selection = await pageCdp.evaluate(`(() => {
    const item = document.querySelector('#biliscript-reading-subtitle .biliscript-reading-item[data-index="0"]');
    const textNode = item && Array.from(item.querySelectorAll(".biliscript-reading-text")[0]?.childNodes || []).find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim().length >= 4);
    if (!textNode) return null;
    const raw = textNode.textContent;
    const trimmed = raw.trim().slice(0, 4);
    const start = raw.indexOf(trimmed);
    const range = document.createRange();
    range.setStart(textNode, start);
    range.setEnd(textNode, start + trimmed.length);
    const current = window.getSelection();
    current.removeAllRanges();
    current.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    return { text: trimmed };
  })()`);
  if (!selection) throw new Error("字幕条目里找不到可选中文本");
  await waitFor("解释浮层显形", () => pageCdp.evaluate(`document.getElementById("biliscript-reading-explain-pop")?.hidden === false`), { timeoutMs: 8000 });
  return selection;
}

async function failShot(pageCdp, name) {
  try {
    const file = path.join(OUT_DIR, `failure-${name}.png`);
    await screenshot(pageCdp, file);
    screenshots.push(file);
  } catch (error) {
    log(`失败截图未生成：${error.message}`);
  }
}

async function shot(pageCdp, name) {
  const file = path.join(OUT_DIR, name);
  await screenshot(pageCdp, file);
  screenshots.push(file);
}

async function readStorage(area, keys) {
  return worker.evaluate(`chrome.storage.${area}.get(${JSON.stringify(keys)})`);
}

async function seedSync(patch) {
  await worker.evaluate(`chrome.storage.sync.set(${JSON.stringify(patch)})`);
}

async function seedLocal(patch) {
  await worker.evaluate(`chrome.storage.local.set(${JSON.stringify(patch)})`);
}

const AI_BASE = "https://api.bilibili.com/ai-fixture/v1";
const AI_ALPHA = { id: "ai-alpha", presetId: "custom", name: "AI Alpha", baseUrl: AI_BASE, models: ["fixture-model-existing"], requiresKey: true, enabled: true, protocol: "openai" };
const AI_DEEPSEEK = { id: "ai-deepseek-official", presetId: "deepseek", name: "DeepSeek 官方", baseUrl: "https://api.deepseek.com/v1", models: ["deepseek-chat"], requiresKey: true, enabled: true, protocol: "openai" };
const AI_GEMINI = { id: "ai-gemini-official", presetId: "gemini", name: "Gemini 官方", baseUrl: "https://generativelanguage.googleapis.com", models: ["gemini-3-flash"], requiresKey: true, enabled: true, protocol: "gemini" };
const SEARCH_TAVILY = { id: "search_tavily", presetId: "tavily", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com", enabled: true };
const SEARCH_EXA = { id: "search_exa", presetId: "exa", name: "Exa", type: "exa", baseUrl: "https://api.exa.ai", enabled: true };
const LIVE_GEMINI = { id: "live_gemini", presetId: "gemini-live", type: "gemini-live", name: "Gemini Live", baseUrl: "https://generativelanguage.googleapis.com", model: "gemini-3-flash-live", enabled: true };

async function seedBaseline() {
  await seedSync({
    aiProviders: [AI_ALPHA],
    liveProviders: [LIVE_GEMINI],
    searchProviders: [SEARCH_TAVILY],
    defaultModel: "ai-alpha"
  });
  await seedLocal({ aiProviderKeys: { "ai-alpha": FAKE_KEYS.chat } });
}

async function openRowEditor(listId, providerId, expectSubmit = "保存") {
  await clickCenter(page.cdp, `#${listId} [data-provider-id="${providerId}"] .provider-row-edit`);
  return waitEditor(page.cdp, { submit: expectSubmit });
}

async function rowState(listId, providerId) {
  return page.cdp.evaluate(`(() => {
    const row = document.querySelector('#${listId} [data-provider-id="${providerId}"]');
    if (!row) return null;
    return {
      name: row.querySelector(".provider-row-name")?.textContent?.trim() || "",
      dot: row.querySelector(".provider-row-dot")?.dataset.state || "",
      dotTitle: row.querySelector(".provider-row-dot")?.title || "",
      note: row.querySelector(".provider-row-model")?.textContent?.trim() || "",
      badge: row.querySelector(".provider-row-badge")?.textContent?.trim() || ""
    };
  })()`);
}

async function phaseA() {
  await boot({ grantedFixtureHosts: false });
  results.permissions = {};
  results.focusTrace = focusTrace;
  const permanent = JSON.parse(readFileSync(path.join(distDir, "manifest.json"), "utf8")).host_permissions;

  await seedBaseline();
  await page.cdp.send("Page.navigate", { url: VIDEO_URL });
  await waitFor("视频页扩展按钮", () => page.cdp.evaluate(`Boolean(document.getElementById("biliscript-player-ai-quick-action"))`), { timeoutMs: 45000 });
  await page.cdp.evaluate("document.querySelector('video')?.pause()");
  await openReader(page.cdp);
  await shot(page.cdp, "01-reader-open.png");

  results.credentialStates = {};

  {
    await seedSync({ searchProviders: [SEARCH_TAVILY, SEARCH_EXA] });
    await seedLocal({ searchProviderKeys: {} });
    await openSettingsSection(page.cdp, "search");
    let editor = await openRowEditor("searchProvidersList", SEARCH_TAVILY.id);
    const keyless = await readEditor(page.cdp);
    await closeEditorIfOpen(page.cdp);

    await openSettingsSection(page.cdp, "search");
    editor = await openRowEditor("searchProvidersList", SEARCH_EXA.id);
    const required = await readEditor(page.cdp);
    await closeEditorIfOpen(page.cdp);

    await seedLocal({ searchProviderKeys: { [SEARCH_EXA.id]: FAKE_KEYS.searchRoundTrip } });
    await openSettingsSection(page.cdp, "search");
    editor = await openRowEditor("searchProvidersList", SEARCH_EXA.id);
    const saved = await readEditor(page.cdp);
    await closeEditorIfOpen(page.cdp);

    results.credentialStates.search = { keyless, required, saved };
    check(
      "C1.1-搜索平台编辑器 Key 三态（免 Key / 必填 / 已保存）",
      keyless?.title === "编辑搜索平台" &&
        keyless?.preset === "tavily" &&
        keyless?.keyPlaceholder === "API Key（可选）" &&
        keyless?.keyRequired === false &&
        keyless?.linkedHidden === true &&
        required?.title === "编辑搜索平台" &&
        required?.preset === "exa" &&
        required?.keyPlaceholder === "API Key" &&
        required?.keyRequired === true &&
        required?.linkedHidden === true &&
        saved?.preset === "exa" &&
        saved?.keyPlaceholder === "已保存" &&
        saved?.keyRequired === false &&
        saved?.keyHidden === false,
      {
        keyless: keyless && { placeholder: keyless.keyPlaceholder, required: keyless.keyRequired, linkedHidden: keyless.linkedHidden },
        required: required && { placeholder: required.keyPlaceholder, required: required.keyRequired, linkedHidden: required.linkedHidden },
        saved: saved && { placeholder: saved.keyPlaceholder, required: saved.keyRequired, keyHidden: saved.keyHidden }
      }
    );
  }

  {
    await seedSync({ aiProviders: [AI_ALPHA] });
    await openSettingsSection(page.cdp, "live");
    await openRowEditor("liveProvidersList", LIVE_GEMINI.id);
    const noRecord = await readEditor(page.cdp);
    await closeEditorIfOpen(page.cdp);

    await seedSync({ aiProviders: [AI_ALPHA, AI_GEMINI] });
    await seedLocal({ aiProviderKeys: { "ai-alpha": FAKE_KEYS.chat } });
    await openSettingsSection(page.cdp, "llm");
    await openSettingsSection(page.cdp, "live");
    await openRowEditor("liveProvidersList", LIVE_GEMINI.id);
    const noKey = await readEditor(page.cdp);
    await closeEditorIfOpen(page.cdp);

    await seedSync({ aiProviders: [AI_ALPHA, { ...AI_GEMINI, baseUrl: GEMINI_RELAY_BASE }] });
    await openSettingsSection(page.cdp, "llm");
    await openSettingsSection(page.cdp, "live");
    await openRowEditor("liveProvidersList", LIVE_GEMINI.id);
    const unofficial = await readEditor(page.cdp);
    await closeEditorIfOpen(page.cdp);

    await seedSync({ aiProviders: [AI_ALPHA, AI_GEMINI] });
    await seedLocal({ aiProviderKeys: { "ai-alpha": FAKE_KEYS.chat, "ai-gemini-official": FAKE_KEYS.liveRoundTrip } });
    await openSettingsSection(page.cdp, "llm");
    await openSettingsSection(page.cdp, "live");
    await openRowEditor("liveProvidersList", LIVE_GEMINI.id);
    const ok = await readEditor(page.cdp);
    await closeEditorIfOpen(page.cdp);

    results.credentialStates.live = { noRecord, noKey, unofficial, ok };
    check(
      "C1.2-伴看 Gemini Live 编辑器四态文案与动作",
      noRecord?.linked?.text === "尚未配置官方 Gemini AI Key" &&
        noRecord?.linked?.action === "配置官方 Gemini Key" &&
        noKey?.linked?.text === "官方 Gemini AI Key 缺失或引用已失效" &&
        noKey?.linked?.action === "填写 AI Key" &&
        unofficial?.linked?.text === "AI 平台配置的并非 Gemini 官方接口地址" &&
        unofficial?.linked?.action === "新建独立官方记录" &&
        ok?.linked?.text === "已复用 AI 平台 Key" &&
        ok?.linked?.action === "" &&
        ok?.keyHidden === true,
      { noRecord: noRecord?.linked, noKey: noKey?.linked, unofficial: unofficial?.linked, ok: ok?.linked }
    );
  }

  {
    await seedSync({ aiProviders: [AI_ALPHA], searchProviders: [SEARCH_TAVILY, SEARCH_EXA] });
    await seedLocal({ aiProviderKeys: { "ai-alpha": FAKE_KEYS.chat }, searchProviderKeys: {} });
    await openSettingsSection(page.cdp, "search");
    await openRowEditor("searchProvidersList", SEARCH_EXA.id);
    const before = await readEditor(page.cdp);
    await fillField(page.cdp, ".provider-editor-name", "搜索草稿-往返");
    await fillField(page.cdp, ".provider-editor-apikey", FAKE_KEYS.searchRoundTrip);
    const draft = await readEditor(page.cdp);
    await clickCenter(page.cdp, ".provider-editor-save");
    await waitEditorClosed(page.cdp);
    const keys = await readStorage("local", ["searchProviderKeys"]);
    const providers = await readStorage("sync", ["searchProviders"]);
    const record = providers.searchProviders?.find((item) => item.id === SEARCH_EXA.id) || {};
    await openSettingsSection(page.cdp, "search");
    await openRowEditor("searchProvidersList", SEARCH_EXA.id);
    const after = await readEditor(page.cdp);
    await closeEditorIfOpen(page.cdp);
    const keyIds = Object.keys(keys.searchProviderKeys || {});
    const savedSearchKey = keys.searchProviderKeys?.[SEARCH_EXA.id] === FAKE_KEYS.searchRoundTrip;
    results.searchRoundTrip = { before, draft, after, keyIds, savedSearchKey, record };
    check(
      "C1.3-搜索平台独立 Key 落 searchProviderKeys 且平台记录不含 Key、重开显示已保存",
      before?.title === "编辑搜索平台" &&
        before?.keyPlaceholder === "API Key" &&
        draft?.name === "搜索草稿-往返" &&
        record.name === "搜索草稿-往返" &&
        !Object.keys(record).some((field) => /apikey|api_key/i.test(field)) &&
        keyIds.includes(SEARCH_EXA.id) &&
        savedSearchKey &&
        after?.title === "编辑搜索平台" &&
        after?.name === "搜索草稿-往返" &&
        after?.keyPlaceholder === "已保存" &&
        after?.keyRequired === false,
      { before: { title: before?.title, placeholder: before?.keyPlaceholder }, draft: draft?.name, record, keyIds, savedSearchKey, after: { name: after?.name, placeholder: after?.keyPlaceholder, required: after?.keyRequired } }
    );
  }

  {
    await seedSync({ aiProviders: [AI_ALPHA, AI_DEEPSEEK, AI_GEMINI] });
    await seedLocal({ aiProviderKeys: { "ai-alpha": FAKE_KEYS.chat, "ai-deepseek-official": FAKE_KEYS.searchRoundTrip } });
    await openSettingsSection(page.cdp, "llm");
    await openSettingsSection(page.cdp, "live");
    await openRowEditor("liveProvidersList", LIVE_GEMINI.id);
    await fillField(page.cdp, ".provider-editor-name", "伴看草稿-往返");
    await clickCenter(page.cdp, ".provider-editor-linked-credential-btn");
    const aiEditor = await waitEditor(page.cdp, { title: "编辑AI 平台", submit: "保存并返回伴看平台" });
    await fillField(page.cdp, ".provider-editor-apikey", FAKE_KEYS.liveRoundTrip);
    await clickCenter(page.cdp, ".provider-editor-save");
    const restored = await waitEditor(page.cdp, { title: "编辑实时伴看平台", submit: "保存" });
    const after = await readEditor(page.cdp);
    const hint = await page.cdp.evaluate(`document.getElementById("biliscriptSettingsStatus")?.textContent?.trim() || ""`);
    await clickCenter(page.cdp, ".provider-editor-cancel");
    const discard = await waitFor("放弃更改确认框", () => page.cdp.evaluate(`(() => {
      const dialog = document.querySelector(".confirm-dialog");
      return dialog ? { title: dialog.querySelector(".confirm-dialog-title")?.textContent?.trim() || "", confirm: dialog.querySelector(".confirm-dialog-confirm")?.textContent?.trim() || "" } : null;
    })()`), { timeoutMs: 8000 });
    await clickCenter(page.cdp, ".confirm-dialog-confirm");
    await waitEditorClosed(page.cdp);
    results.liveRoundTrip = { aiEditor, restored, after, hint, discard };
    check(
      "C1.4-伴看编辑器同层往返且草稿恢复、返回路径保留 dirty 语义",
      aiEditor?.submit === "保存并返回伴看平台" &&
        restored?.title === "编辑实时伴看平台" &&
        after?.name === "伴看草稿-往返" &&
        after?.linked?.text === "已复用 AI 平台 Key" &&
        String(after?.status || "").includes("AI Key 已保存，请继续保存伴看平台记录") &&
        discard?.title === "放弃更改" &&
        discard?.confirm === "放弃更改",
      { aiEditor, restored, name: after?.name, linked: after?.linked, status: after?.status, hint, discard }
    );
  }

  {
    const keys = await readStorage("local", ["aiProviderKeys", "searchProviderKeys"]);
    const live = await readStorage("sync", ["liveProviders"]);
    const search = await readStorage("sync", ["searchProviders"]);
    const liveRecord = live.liveProviders?.find((item) => item.id === LIVE_GEMINI.id) || {};
    const searchRecord = search.searchProviders?.find((item) => item.id === SEARCH_EXA.id) || {};
    const consumerHasOwnKey = ["liveProviders", "searchProviders"].some((area) =>
      Object.keys(area === "liveProviders" ? liveRecord : searchRecord).some((field) => /apikey|api_key/i.test(field))
    );
    results.keyLocation = {
      aiKeyIds: Object.keys(keys.aiProviderKeys || {}),
      searchKeyIds: Object.keys(keys.searchProviderKeys || {}),
      liveRecord,
      searchRecord
    };
    check(
      "C2.1-Key 分族落盘：AI 与搜索 Key 分存 local，平台记录不含 Key 字段",
      keys.aiProviderKeys?.["ai-deepseek-official"] === FAKE_KEYS.searchRoundTrip &&
        keys.aiProviderKeys?.["ai-gemini-official"] === FAKE_KEYS.liveRoundTrip &&
        keys.searchProviderKeys?.[SEARCH_EXA.id] === FAKE_KEYS.searchRoundTrip &&
        !consumerHasOwnKey,
      { ...results.keyLocation, consumerHasOwnKey }
    );

    await openSettingsSection(page.cdp, "llm");
    await openSearchSection();
    const searchRow = await rowState("searchProvidersList", SEARCH_EXA.id);
    await openSettingsSection(page.cdp, "live");
    const liveRow = await rowState("liveProvidersList", LIVE_GEMINI.id);
    results.syncedRows = { searchRow, liveRow };
    check(
      "C2.2-搜索独立 Key 与伴看复用 Key 均同步显示可用状态",
      searchRow?.dot === "saved" &&
        searchRow?.dotTitle === "已保存 API Key" &&
        searchRow?.badge === "免费额度" &&
        searchRow?.note.includes("每月 $10 赠送额度") &&
        liveRow?.dot === "saved" &&
        liveRow?.note.includes("已复用 AI 平台 Key"),
      results.syncedRows
    );
    await shot(page.cdp, "02-credential-rows-synced.png");

    await openSettingsSection(page.cdp, "llm");
    for (const providerId of ["ai-deepseek-official", "ai-gemini-official"]) {
      await clickCenter(page.cdp, `#aiProvidersList [data-provider-id="${providerId}"] .provider-row-remove`);
      const dialog = await waitFor("删除确认框", () => page.cdp.evaluate(`(() => {
        const box = document.querySelector(".confirm-dialog");
        return box ? { title: box.querySelector(".confirm-dialog-title")?.textContent?.trim() || "", confirm: box.querySelector(".confirm-dialog-confirm")?.textContent?.trim() || "" } : null;
      })()`), { timeoutMs: 8000 });
      if (providerId === "ai-deepseek-official") results.deleteDialog = dialog;
      await clickCenter(page.cdp, ".confirm-dialog-confirm");
      await waitFor(`删除后列表移除 ${providerId}`, () => page.cdp.evaluate(`!document.querySelector('#aiProvidersList [data-provider-id="${providerId}"]')`), { timeoutMs: 15000 });
    }
    const keysAfterDelete = await readStorage("local", ["aiProviderKeys", "searchProviderKeys"]);
    await openSearchSection();
    const searchRowAfter = await rowState("searchProvidersList", SEARCH_EXA.id);
    await openSettingsSection(page.cdp, "live");
    const liveRowAfter = await rowState("liveProvidersList", LIVE_GEMINI.id);
    await openRowEditor("liveProvidersList", LIVE_GEMINI.id);
    const liveEditorAfter = await readEditor(page.cdp);
    await closeEditorIfOpen(page.cdp);
    await openSearchSection();
    await openRowEditor("searchProvidersList", SEARCH_EXA.id);
    const searchEditorAfter = await readEditor(page.cdp);
    await closeEditorIfOpen(page.cdp);
    results.afterAiDelete = {
      aiKeyIdsAfterDelete: Object.keys(keysAfterDelete.aiProviderKeys || {}),
      searchKeyIdsAfterDelete: Object.keys(keysAfterDelete.searchProviderKeys || {}),
      searchRowAfter,
      liveRowAfter,
      liveEditorAfter: liveEditorAfter?.linked,
      searchEditorAfter: { placeholder: searchEditorAfter?.keyPlaceholder, linkedHidden: searchEditorAfter?.linkedHidden },
      deleteDialog: results.deleteDialog
    };
    check(
      "C2.3-删除 AI 平台后伴看回落缺失，搜索独立 Key 与行状态保持不变",
      results.deleteDialog?.title === "删除平台" &&
        results.deleteDialog?.confirm === "删除" &&
        !keysAfterDelete.aiProviderKeys?.["ai-deepseek-official"] &&
        !keysAfterDelete.aiProviderKeys?.["ai-gemini-official"] &&
        keysAfterDelete.searchProviderKeys?.[SEARCH_EXA.id] === FAKE_KEYS.searchRoundTrip &&
        searchRowAfter?.dot === "saved" &&
        searchRowAfter?.dotTitle === "已保存 API Key" &&
        liveRowAfter?.dot === "missing" &&
        liveEditorAfter?.linked?.text === "尚未配置官方 Gemini AI Key" &&
        searchEditorAfter?.keyPlaceholder === "已保存" &&
        searchEditorAfter?.linkedHidden === true,
      results.afterAiDelete
    );
  }

  {
    await seedSync({ aiProviders: [AI_ALPHA], liveProviders: [LIVE_GEMINI], searchProviders: [SEARCH_TAVILY] });
    await seedLocal({ aiProviderKeys: { "ai-alpha": FAKE_KEYS.chat } });
    await openSettingsSection(page.cdp, "llm");
    await openRowEditor("aiProvidersList", AI_ALPHA.id);
    await clickCenter(page.cdp, ".provider-editor-fetch");
    const subview = await waitFor("模型子视图打开", () => page.cdp.evaluate(`(() => {
      const dialog = document.querySelector(".provider-editor-fetch-dialog");
      if (!dialog) return null;
      return {
        items: Array.from(dialog.querySelectorAll(".provider-editor-fetch-item")).map((item) => item.dataset.modelId),
        focus: document.activeElement?.className || "",
        title: dialog.querySelector(".provider-editor-fetch-title")?.textContent?.trim() || ""
      };
    })()`), { timeoutMs: 20000 });
    const subviewLog = [];
    results.models = subviewLog;
    check(
      "C3.1-模型子视图拉取 fixture 模型且焦点进入返回键",
      subviewLog.length === 0 && subview.items.length === 3 && subview.items.includes("fixture-model-beta") && subview.focus.includes("provider-editor-fetch-back"),
      subview
    );

    await clickCenter(page.cdp, '.provider-editor-fetch-item[data-model-id="fixture-model-alpha"] .provider-editor-fetch-name');
    let selection = await page.cdp.evaluate(`(() => {
      const dialog = document.querySelector(".provider-editor-fetch-dialog");
      return { confirm: dialog?.querySelector(".provider-editor-fetch-confirm")?.textContent?.trim() || "", disabled: dialog?.querySelector(".provider-editor-fetch-confirm")?.disabled };
    })()`);
    subviewLog.push({ step: "select-alpha", ...selection });
    await fillField(page.cdp, ".provider-editor-fetch-search", "beta");
    await sleep(300);
    const filtered = await page.cdp.evaluate(`(() => {
      const dialog = document.querySelector(".provider-editor-fetch-dialog");
      return {
        items: Array.from(dialog.querySelectorAll(".provider-editor-fetch-item")).map((item) => item.dataset.modelId),
        note: dialog.querySelector(".provider-editor-fetch-note")?.textContent?.trim() || "",
        noteHidden: dialog.querySelector(".provider-editor-fetch-note")?.hidden === true,
        confirm: dialog.querySelector(".provider-editor-fetch-confirm")?.textContent?.trim() || ""
      };
    })()`);
    subviewLog.push({ step: "filter-beta", ...filtered });
    await clickCenter(page.cdp, '.provider-editor-fetch-item[data-model-id="fixture-model-beta"] .provider-editor-fetch-name');
    const afterSecond = await page.cdp.evaluate(`document.querySelector(".provider-editor-fetch-confirm")?.textContent?.trim() || ""`);
    subviewLog.push({ step: "select-beta", confirm: afterSecond });
    await clickCenter(page.cdp, ".provider-editor-fetch-confirm");
    await waitFor("子视图关闭", () => page.cdp.evaluate(`!document.querySelector(".provider-editor-fetch-dialog")`), { timeoutMs: 8000 });
    const appended = await page.cdp.evaluate(`Array.from(document.querySelectorAll(".provider-editor-model-id")).map((input) => input.value)`);
    subviewLog.push({ step: "confirm", appended });
    check(
      "C3.2-跨过滤选择保留并只追加目录外模型",
      selection.confirm === "添加所选 (1)" &&
        selection.disabled === false &&
        filtered.items.length === 1 &&
        filtered.items[0] === "fixture-model-beta" &&
        filtered.note.includes("另有 1 项已选不在当前筛选结果中") &&
        filtered.noteHidden === false &&
        afterSecond === "添加所选 (2)" &&
        appended.includes("fixture-model-alpha") &&
        appended.includes("fixture-model-beta"),
      subviewLog
    );

    await clickCenter(page.cdp, ".provider-editor-fetch");
    await waitFor("模型子视图重开", () => page.cdp.evaluate(`Boolean(document.querySelector(".provider-editor-fetch-dialog"))`), { timeoutMs: 20000 });
    const focusBeforeEsc = await focusInfo(page.cdp);
    await pressEscape(page.cdp);
    await waitFor("Esc 只关子视图", () => page.cdp.evaluate(`!document.querySelector(".provider-editor-fetch-dialog") && Boolean(document.querySelector(".provider-editor-dialog"))`), { timeoutMs: 8000 });
    const focusAfterEsc = await focusInfo(page.cdp);
    focusTrace.push({ step: "C3.3-subview-esc", focus: focusAfterEsc });
    check(
      "C3.3-子视图 Esc 只退一层并把焦点还给获取可用模型",
      Boolean(focusAfterEsc) && String(focusAfterEsc.className).includes("provider-editor-fetch") && focusAfterEsc.insideDialog === true,
      { focusBeforeEsc, focusAfterEsc }
    );

    const tabTrace = [];
    await page.cdp.evaluate(`(() => {
      const dialog = document.querySelector(".provider-editor-dialog");
      const items = Array.from(dialog.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'));
      items[items.length - 1].focus({ preventScroll: true });
      return items.length;
    })()`);
    const focusableCount = await page.cdp.evaluate(`document.querySelectorAll('.provider-editor-dialog a[href],.provider-editor-dialog button:not([disabled]),.provider-editor-dialog input:not([disabled]),.provider-editor-dialog select:not([disabled]),.provider-editor-dialog textarea:not([disabled])').length`);
    await pressTab(page.cdp);
    tabTrace.push(await focusInfo(page.cdp));
    await page.cdp.evaluate(`(() => {
      const dialog = document.querySelector(".provider-editor-dialog");
      const items = Array.from(dialog.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'));
      items[0].focus({ preventScroll: true });
      return true;
    })()`);
    await pressTab(page.cdp, true);
    tabTrace.push(await focusInfo(page.cdp));
    for (let index = 0; index < 8; index += 1) {
      await pressTab(page.cdp);
      tabTrace.push(await focusInfo(page.cdp));
    }
    focusTrace.push({ step: "C3.4-tab-cycle", trace: tabTrace, focusableCount });
    const allInside = tabTrace.every((item) => item && item.insideDialog === true);
    check(
      "C3.4-编辑器 Tab 焦点约束在层内环绕且不外泄",
      allInside && focusableCount > 5 && tabTrace[0]?.insideDialog === true && tabTrace[1]?.insideDialog === true,
      { focusableCount, trace: tabTrace.map((item) => item?.className || item?.id) }
    );

    await fillField(page.cdp, ".provider-editor-name", "dirty-焦点归还");
    await pressEscape(page.cdp);
    const discard = await waitFor("放弃更改确认框", () => page.cdp.evaluate(`(() => {
      const box = document.querySelector(".confirm-dialog");
      if (!box) return null;
      return {
        title: box.querySelector(".confirm-dialog-title")?.textContent?.trim() || "",
        message: box.querySelector(".confirm-dialog-message")?.textContent?.trim() || "",
        confirm: box.querySelector(".confirm-dialog-confirm")?.textContent?.trim() || "",
        cancel: box.querySelector(".confirm-dialog-cancel")?.textContent?.trim() || ""
      };
    })()`), { timeoutMs: 8000 });
    const focusOnCancel = await focusInfo(page.cdp);
    await clickCenter(page.cdp, ".confirm-dialog-cancel");
    const editorStillOpen = await page.cdp.evaluate(`Boolean(document.querySelector(".provider-editor-dialog"))`);
    const focusBack = await focusInfo(page.cdp);
    await pressEscape(page.cdp);
    await waitFor("放弃更改确认框（第二次）", () => page.cdp.evaluate(`Boolean(document.querySelector(".confirm-dialog"))`), { timeoutMs: 8000 });
    await clickCenter(page.cdp, ".confirm-dialog-confirm");
    await waitEditorClosed(page.cdp);
    await waitFor("焦点归还行内编辑键", () => page.cdp.evaluate(`document.activeElement?.classList?.contains("provider-row-edit") === true`), { timeoutMs: 8000 }).catch(() => null);
    const focusReturned = await focusInfo(page.cdp);
    results.focusReturn = { discard, focusOnCancel, editorStillOpen, focusBack, focusReturned };
    check(
      "C3.5-dirty 确认安全默认焦点、取消回编辑器、确认关闭并归还焦点",
      discard?.title === "放弃更改" &&
        discard?.message.includes("未保存的更改将丢失") &&
        discard?.confirm === "放弃更改" &&
        focusOnCancel?.insideConfirm === true &&
        String(focusOnCancel?.className).includes("confirm-dialog-cancel") &&
        editorStillOpen === true &&
        focusBack?.insideDialog === true &&
        focusReturned?.insideDialog === false &&
        String(focusReturned?.className).includes("provider-row-edit"),
      results.focusReturn
    );
  }

  {
    await page.cdp.send("Emulation.setDeviceMetricsOverride", { width: 400, height: 360, deviceScaleFactor: 1, mobile: false });
    await sleep(500);
    await openSettingsSection(page.cdp, "llm");
    await page.cdp.evaluate(`document.getElementById("addAiProviderBtn")?.scrollIntoView({ block: "center" })`);
    await sleep(200);
    await clickCenter(page.cdp, "#addAiProviderBtn");
    await waitEditor(page.cdp, { submit: "保存" });
    await clickCenter(page.cdp, ".provider-editor-save");
    await waitFor("字段错误出现", () => page.cdp.evaluate(`Array.from(document.querySelectorAll(".provider-editor-field-error")).some((node) => !node.hasAttribute("hidden"))`), { timeoutMs: 8000 });
    const narrow = await page.cdp.evaluate(`(() => {
      const rect = (node) => { if (!node) return null; const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
      const dialog = document.querySelector(".provider-editor-dialog");
      const active = document.activeElement;
      return {
        viewport: { w: innerWidth, h: innerHeight },
        docScrollWidth: document.documentElement.scrollWidth,
        reading: rect(document.getElementById("biliscript-reading-view")),
        dialog: rect(dialog),
        dialogScroll: dialog ? { scrollWidth: dialog.scrollWidth, clientWidth: dialog.clientWidth, scrollHeight: dialog.scrollHeight, clientHeight: dialog.clientHeight } : null,
        save: rect(document.querySelector(".provider-editor-save")),
        cancel: rect(document.querySelector(".provider-editor-cancel")),
        errors: Array.from(document.querySelectorAll(".provider-editor-field-error")).filter((node) => !node.hasAttribute("hidden")).map((node) => ({ text: node.textContent.trim(), rect: rect(node) })),
        active: active ? { id: active.id, cls: typeof active.className === "string" ? active.className : "", invalid: active.getAttribute("aria-invalid") } : null
      };
    })()`);
    await shot(page.cdp, "03-narrow-form-errors.png");
    await pressEscape(page.cdp);
    await waitEditorClosed(page.cdp).catch(() => {});
    await closeEditorIfOpen(page.cdp);
    results.narrowForm = narrow;
    check(
      "C6.1-400px 矮视口表单错误可见、聚焦首个无效字段且不横向溢出",
      narrow.dialog !== null &&
        narrow.dialog.x >= -1 &&
        narrow.dialog.right <= narrow.viewport.w + 1 &&
        narrow.dialogScroll.scrollWidth <= narrow.dialogScroll.clientWidth + 1 &&
        narrow.docScrollWidth <= narrow.viewport.w + 1 &&
        narrow.reading.right <= narrow.viewport.w + 1 &&
        narrow.errors.length >= 1 &&
        narrow.errors.every((entry) => entry.rect && entry.rect.w > 0 && entry.rect.h > 0) &&
        narrow.active?.invalid === "true" &&
        narrow.save.bottom <= narrow.viewport.h + 1 &&
        narrow.cancel.bottom <= narrow.viewport.h + 1,
      narrow
    );

    await page.cdp.evaluate(`document.getElementById("addAiProviderBtn")?.scrollIntoView({ block: "center" })`);
    await clickCenter(page.cdp, "#addAiProviderBtn");
    await waitEditor(page.cdp, { submit: "保存" });
    await fillField(page.cdp, ".provider-editor-name", "窄面板放弃更改");
    await pressEscape(page.cdp);
    await waitFor("窄面板放弃更改确认框", () => page.cdp.evaluate(`Boolean(document.querySelector(".confirm-dialog"))`), { timeoutMs: 8000 });
    const narrowConfirm = await page.cdp.evaluate(`(() => {
      const rect = (node) => { if (!node) return null; const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
      const box = document.querySelector(".confirm-dialog");
      const style = box ? getComputedStyle(box) : null;
      return {
        viewport: { w: innerWidth, h: innerHeight },
        confirm: rect(box),
        foot: rect(document.querySelector(".confirm-dialog-foot")),
        cancel: rect(document.querySelector(".confirm-dialog-cancel")),
        confirmBtn: rect(document.querySelector(".confirm-dialog-confirm")),
        scroll: box ? { overflowY: style.overflowY, scrollHeight: box.scrollHeight, clientHeight: box.clientHeight } : null
      };
    })()`);
    await shot(page.cdp, "04-narrow-confirm.png");
    await clickCenter(page.cdp, ".confirm-dialog-cancel");
    await closeEditorIfOpen(page.cdp);
    await page.cdp.send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    results.narrowConfirm = narrowConfirm;
    check(
      "C6.2-400px 矮视口确认框内部滚动且动作可达",
      narrowConfirm.confirm !== null &&
        narrowConfirm.confirm.y >= -1 &&
        narrowConfirm.confirm.bottom <= narrowConfirm.viewport.h + 1 &&
        narrowConfirm.foot.bottom <= narrowConfirm.viewport.h + 1 &&
        narrowConfirm.cancel.bottom <= narrowConfirm.viewport.h + 1 &&
        narrowConfirm.confirmBtn.bottom <= narrowConfirm.viewport.h + 1 &&
        (narrowConfirm.scroll.scrollHeight <= narrowConfirm.scroll.clientHeight + 1 || ["auto", "scroll"].includes(narrowConfirm.scroll.overflowY)),
      narrowConfirm
    );
  }

  {
    await installPermissionProbe(permanent);
    await openSettingsSection(page.cdp, "live");
    await clickCenter(page.cdp, "#addLiveProviderBtn");
    await waitEditor(page.cdp, { submit: "保存" });
    await fillField(page.cdp, ".provider-editor-baseurl", LIVE_FIXTURE_BASE);
    await fillField(page.cdp, ".provider-editor-apikey", FAKE_KEYS.liveFixtureHost);
    const baselineContains = await permissionContains(LIVE_FIXTURE_ORIGINS);
    await clickCenter(page.cdp, ".provider-editor-save");
    const denied = await waitFor("未授权保存中止", () => page.cdp.evaluate(`(() => {
      const status = document.querySelector(".provider-editor-dialog .provider-editor-status");
      if (!status || status.hidden || status.dataset.error !== "true") return null;
      return { text: status.innerText.trim(), editorOpen: Boolean(document.querySelector(".provider-editor-dialog")), baseUrl: document.querySelector(".provider-editor-baseurl")?.value || "" };
    })()`), { timeoutMs: 20000 });
    const calls = await permissionCalls();
    const deniedOrigins = await permissionDenied();
    results.liveDenied = { baselineContains, denied, calls, deniedOrigins };
    check(
      "C4.5-Live 保存申请 http(s)+ws(s) 多 origin，拒绝时中止且草稿保留",
      baselineContains === false &&
        denied.text.includes("未保存") &&
        denied.text.includes("请重新授权后重试") &&
        denied.editorOpen === true &&
        denied.baseUrl === LIVE_FIXTURE_BASE &&
        JSON.stringify(calls.at(-1)?.origins || []) === JSON.stringify(LIVE_FIXTURE_ORIGINS) &&
        LIVE_FIXTURE_ORIGINS.every((origin) => deniedOrigins.includes(origin)),
      { calls, deniedOrigins, status: denied.text }
    );
    await clickCenter(page.cdp, ".provider-editor-cancel");
    await waitFor("放弃更改确认框（Live 拒绝后）", () => page.cdp.evaluate(`Boolean(document.querySelector(".confirm-dialog"))`), { timeoutMs: 8000 });
    await clickCenter(page.cdp, ".confirm-dialog-confirm");
    await waitEditorClosed(page.cdp);
  }

  {
    await seedSync({
      aiProviders: [AI_ALPHA],
      defaultModel: "ai-alpha",
      webSearchEnabled: true,
      searchProviders: [SEARCH_TAVILY],
      activeSearchProviderId: "",
      allowPaidSearchProviders: false
    });
    await seedLocal({ aiProviderKeys: { "ai-alpha": FAKE_KEYS.chat } });
    if (await page.cdp.evaluate(`document.getElementById("biliscript-reading-script-panel")?.hasAttribute("data-biliscript-settings-open") === true`)) {
      await closeSettings(page.cdp);
    }
    await activateTab(page.cdp, "biliscript-reading-tab-chat");
    await waitFor("对话输入就绪", () => page.cdp.evaluate(`Boolean(document.getElementById("biliscript-reading-chat-input"))`), { timeoutMs: 20000 });
    await page.cdp.evaluate(`(() => {
      window.__sawSearchConfirm = false;
      new MutationObserver(() => {
        if (document.querySelector(".confirm-dialog")) window.__sawSearchConfirm = true;
      }).observe(document.body, { childList: true, subtree: true });
    })()`);

    const chatAssistantCount = () => page.cdp.evaluate(`document.querySelectorAll("#biliscript-reading-chat-messages .chat-msg-assistant").length`);
    const sendChatAndWait = async (text) => {
      const beforeCount = await chatAssistantCount();
      await fillField(page.cdp, "#biliscript-reading-chat-input", text);
      await waitFor("发送键可用", () => page.cdp.evaluate(`document.getElementById("biliscript-reading-chat-send-btn")?.disabled === false`), { timeoutMs: 15000 });
      await clickCenter(page.cdp, "#biliscript-reading-chat-send-btn");
      await waitFor("对话回答完成", () => page.cdp.evaluate(`(() => {
        const list = Array.from(document.querySelectorAll("#biliscript-reading-chat-messages .chat-msg-assistant"));
        if (list.length <= ${beforeCount}) return null;
        const last = list[list.length - 1];
        return Boolean(last?.querySelector(".chat-msg-actions")) ? list.length : null;
      })()`), { timeoutMs: 60000 });
      await sleep(300);
    };
    const resetConfirmWatch = () => page.cdp.evaluate(`(() => { window.__sawSearchConfirm = false; return true; })()`);

    const completionsBase = requestLog.filter((entry) => entry.kind === "completion").length;
    const searchesBase = requestLog.filter((entry) => entry.kind === "search").length;
    toolCallBudget = 1;
    await resetConfirmWatch();
    await sendChatAndWait("票13联网搜索-第一次");
    const completionsAfterFirst = requestLog.filter((entry) => entry.kind === "completion").length;
    const searchesAfterFirst = requestLog.filter((entry) => entry.kind === "search").length;
    const firstSearch = requestLog.filter((entry) => entry.kind === "search").at(-1)?.url || "";
    const dialogAfterFirst = await page.cdp.evaluate(`Boolean(window.__sawSearchConfirm)`);
    const pillAfterFirst = await page.cdp.evaluate(`document.getElementById("biliscript-reading-chat-web-search-pill")?.classList.contains("is-active") === true`);
    results.searchEnabled = {
      completionDelta: completionsAfterFirst - completionsBase,
      searchDelta: searchesAfterFirst - searchesBase,
      searchUrl: firstSearch,
      dialog: dialogAfterFirst,
      pillActive: pillAfterFirst
    };
    check(
      "C5.1-联网搜索开启时直接调用当前搜索平台且无二次确认弹层",
      completionsAfterFirst - completionsBase >= 2 &&
        searchesAfterFirst - searchesBase >= 1 &&
        firstSearch.startsWith("https://api.tavily.com/search") &&
        dialogAfterFirst === false &&
        pillAfterFirst === true,
      results.searchEnabled
    );

    const toggleSearchPill = async (expectedEnabled) => {
      const toolsMenuSelector = "#biliscript-reading-chat-tools-menu";
      if (await page.cdp.evaluate(`document.querySelector(${JSON.stringify(toolsMenuSelector)})?.hidden !== false`)) {
        await clickCenter(page.cdp, "#biliscript-reading-chat-tools-btn");
        await waitFor("工具菜单展开", () => page.cdp.evaluate(`document.querySelector(${JSON.stringify(toolsMenuSelector)})?.hidden === false`), { timeoutMs: 5000 });
      }
      await clickCenter(page.cdp, "#biliscript-reading-chat-web-search-pill");
      await waitFor("搜索开关持久化", async () => (await readStorage("sync", ["webSearchEnabled"])).webSearchEnabled === expectedEnabled, { timeoutMs: 10000 });
      if (await page.cdp.evaluate(`document.querySelector(${JSON.stringify(toolsMenuSelector)})?.hidden === false`)) {
        await pressEscape(page.cdp);
        await waitFor("工具菜单关闭", () => page.cdp.evaluate(`document.querySelector(${JSON.stringify(toolsMenuSelector)})?.hidden !== false`), { timeoutMs: 5000 });
      }
    };
    await toggleSearchPill(false);
    const pillOff = await page.cdp.evaluate(`document.getElementById("biliscript-reading-chat-web-search-pill")?.classList.contains("is-active") === true`);
    const completionsBeforeOff = requestLog.filter((entry) => entry.kind === "completion").length;
    const searchesBeforeOff = requestLog.filter((entry) => entry.kind === "search").length;
    toolCallBudget = 1;
    await resetConfirmWatch();
    await sendChatAndWait("票13联网搜索-关闭");
    const completionsAfterOff = requestLog.filter((entry) => entry.kind === "completion").length;
    const searchesAfterOff = requestLog.filter((entry) => entry.kind === "search").length;
    const dialogAfterOff = await page.cdp.evaluate(`Boolean(window.__sawSearchConfirm)`);
    results.searchDisabled = {
      pillActive: pillOff,
      completionDelta: completionsAfterOff - completionsBeforeOff,
      searchDelta: searchesAfterOff - searchesBeforeOff,
      dialog: dialogAfterOff
    };
    check(
      "C5.2-关闭搜索开关后对话不发起搜索请求",
      pillOff === false &&
        completionsAfterOff - completionsBeforeOff === 1 &&
        searchesAfterOff - searchesBeforeOff === 0 &&
        dialogAfterOff === false &&
        (await readStorage("sync", ["webSearchEnabled"])).webSearchEnabled === false,
      results.searchDisabled
    );

    await toggleSearchPill(true);
    const pillOn = await page.cdp.evaluate(`document.getElementById("biliscript-reading-chat-web-search-pill")?.classList.contains("is-active") === true`);
    const completionsBeforeOn = requestLog.filter((entry) => entry.kind === "completion").length;
    const searchesBeforeOn = requestLog.filter((entry) => entry.kind === "search").length;
    toolCallBudget = 1;
    await resetConfirmWatch();
    await sendChatAndWait("票13联网搜索-重新开启");
    const completionsAfterOn = requestLog.filter((entry) => entry.kind === "completion").length;
    const searchesAfterOn = requestLog.filter((entry) => entry.kind === "search").length;
    const dialogAfterOn = await page.cdp.evaluate(`Boolean(window.__sawSearchConfirm)`);
    results.searchReenabled = {
      pillActive: pillOn,
      completionDelta: completionsAfterOn - completionsBeforeOn,
      searchDelta: searchesAfterOn - searchesBeforeOn,
      dialog: dialogAfterOn
    };
    check(
      "C5.3-重新开启搜索后恢复工具搜索且无需重复确认",
      pillOn === true &&
        completionsAfterOn - completionsBeforeOn >= 2 &&
        searchesAfterOn - searchesBeforeOn >= 1 &&
        dialogAfterOn === false,
      results.searchReenabled
    );

    await seedSync({
      searchProviders: [{ ...SEARCH_TAVILY, baseUrl: "https://api.tavily.com/fail" }],
      activeSearchProviderId: ""
    });
    const completionsBeforeFail = requestLog.filter((entry) => entry.kind === "completion").length;
    const searchesBeforeFail = requestLog.filter((entry) => entry.kind === "search").length;
    toolCallBudget = 1;
    await resetConfirmWatch();
    await sendChatAndWait("票13联网搜索-平台失败");
    const completionsAfterFail = requestLog.filter((entry) => entry.kind === "completion").length;
    const searchesAfterFail = requestLog.filter((entry) => entry.kind === "search").length;
    const failSearch = requestLog.filter((entry) => entry.kind === "search").at(-1)?.url || "";
    const dialogAfterFail = await page.cdp.evaluate(`Boolean(window.__sawSearchConfirm)`);
    results.searchFailure = {
      completionDelta: completionsAfterFail - completionsBeforeFail,
      searchDelta: searchesAfterFail - searchesBeforeFail,
      searchUrl: failSearch,
      dialog: dialogAfterFail
    };
    check(
      "C5.4-搜索平台失败时对话仍完成并回传失败",
      completionsAfterFail - completionsBeforeFail >= 2 &&
        searchesAfterFail - searchesBeforeFail >= 1 &&
        failSearch.startsWith("https://api.tavily.com/fail/search") &&
        dialogAfterFail === false,
      results.searchFailure
    );
    await seedSync({ searchProviders: [SEARCH_TAVILY], activeSearchProviderId: "" });
  }

  {
    await seedSync({
      webSearchEnabled: true,
      searchProviders: [SEARCH_TAVILY],
      activeSearchProviderId: "",
      allowPaidSearchProviders: false
    });
    await activateTab(page.cdp, "biliscript-reading-tab-subtitle");
    await waitFor("字幕列表就绪", () => page.cdp.evaluate(`document.querySelectorAll('#biliscript-reading-subtitle .biliscript-reading-item').length > 0`), { timeoutMs: 45000 });
    const completionsBase = requestLog.filter((entry) => entry.kind === "completion").length;
    const searchesBase = requestLog.filter((entry) => entry.kind === "search").length;
    const selection = await selectExplainText(page.cdp);
    toolCallBudget = 1;
    await page.cdp.evaluate(`(() => { window.__sawSearchConfirm = false; return true; })()`);
    await clickCenter(page.cdp, ".biliscript-reading-explain-btn");
    const explainAnswer = await waitFor("解释回答完成", () => page.cdp.evaluate(`(() => {
      const text = document.querySelector("#biliscript-reading-explain-card .biliscript-reading-explain-card-answer")?.innerText?.trim() || "";
      return text.includes("受控解释回答") ? text : null;
    })()`), { timeoutMs: 45000 });
    await sleep(400);
    const explainCompletions = requestLog.filter((entry) => entry.kind === "completion").length;
    const explainSearches = requestLog.filter((entry) => entry.kind === "search").length;
    const explainDialog = await page.cdp.evaluate(`Boolean(window.__sawSearchConfirm)`);
    toolCallBudget = 0;
    await clickCenter(page.cdp, '#biliscript-reading-explain-card [data-explain-card-action="close"]');
    results.explainSearch = {
      selection,
      answered: Boolean(explainAnswer),
      completionDelta: explainCompletions - completionsBase,
      searchDelta: explainSearches - searchesBase,
      dialog: explainDialog
    };
    check(
      "C5.5-划词解释链复用搜索配置且无二次确认",
      Boolean(explainAnswer) &&
        explainCompletions - completionsBase >= 2 &&
        explainSearches - searchesBase >= 1 &&
        explainDialog === false,
      results.explainSearch
    );
  }

  {
    const queryMic = async () => page.cdp.evaluate(`(async () => {
      try {
        const status = await navigator.permissions.query({ name: "microphone" });
        return status.state;
      } catch (error) {
        return "query-error:" + error.message;
      }
    })()`);
    const requestMic = async () => page.cdp.evaluate(`(async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
        return { ok: true };
      } catch (error) {
        return { ok: false, name: error.name, message: String(error.message || "").slice(0, 200) };
      }
    })()`);

    await browserCdp.send("Browser.resetPermissions", {});
    await sleep(300);
    const deniedState = await queryMic();
    const deniedMedia = await requestMic();

    await browserCdp.send("Browser.grantPermissions", { permissions: ["audioCapture"], origin: "https://www.bilibili.com" });
    await sleep(300);
    const grantedState = await queryMic();
    const grantedMedia = await requestMic();

    await browserCdp.send("Browser.resetPermissions", {});
    await sleep(200);
    const revokedState = await queryMic();
    await browserCdp.send("Browser.grantPermissions", { permissions: ["audioCapture"], origin: "https://www.bilibili.com" });
    await sleep(300);
    const regrantedState = await queryMic();
    const regrantedMedia = await requestMic();

    await browserCdp.send("Browser.grantPermissions", { permissions: ["audioCapture"], origin: "https://live.bilibili.com" });
    await sleep(200);
    await page.cdp.send("Page.navigate", { url: LIVE_URL });
    await waitFor("直播页 fixture", () => page.cdp.evaluate(`Boolean(document.getElementById("live-player"))`), { timeoutMs: 20000 });
    const liveState = await queryMic();
    const liveMedia = await requestMic();
    await page.cdp.send("Page.navigate", { url: VIDEO_URL });
    try {
      await waitFor("回到视频页", () => page.cdp.evaluate(`Boolean(document.querySelector(".bpx-player-container"))`), { timeoutMs: 20000 });
    } catch (error) {
      results.returnToVideo = await page.cdp.evaluate(`(() => ({ href: location.href, title: document.title, body: document.body.innerText.slice(0, 300), root: document.body.innerHTML.slice(0, 500) }))()`).catch(() => null);
      throw error;
    }

    results.mic = { deniedState, deniedMedia, grantedState, grantedMedia, revokedState, regrantedState, regrantedMedia, liveState, liveMedia };
    check(
      "C4.1-浏览器权限 API：首次拒绝、授权、重新授权与多 origin 均按真实权限库结算",
      ["denied", "prompt"].includes(deniedState) &&
        deniedMedia?.ok === false &&
        deniedMedia?.name === "NotAllowedError" &&
        grantedState === "granted" &&
        grantedMedia?.ok === true &&
        ["denied", "prompt"].includes(revokedState) &&
        regrantedState === "granted" &&
        regrantedMedia?.ok === true &&
        liveState === "granted" &&
        liveMedia?.ok === true,
      results.mic
    );
  }

  check("C7.1-全程可控 fixture，无白名单外的真实出网请求", externalRequests.length === 0, { externalRequests: externalRequests.slice(0, 10) });
}

async function phaseB() {
  await boot({ grantedFixtureHosts: true });
  results.permissions = results.permissions || {};
  const permanent = JSON.parse(readFileSync(path.join(distDir, "manifest.json"), "utf8")).host_permissions;
  const aiGranted = await permissionContains([AI_FIXTURE_ORIGIN]);
  const liveGranted = [
    await permissionContains([LIVE_FIXTURE_ORIGINS[0]]),
    await permissionContains([LIVE_FIXTURE_ORIGINS[1]])
  ];
  results.permissions.grantedState = { aiGranted, liveGranted };

  await seedBaseline();
  await installPermissionProbe(permanent);
  await page.cdp.send("Page.navigate", { url: VIDEO_URL });
  await waitFor("视频页扩展按钮", () => page.cdp.evaluate(`Boolean(document.getElementById("biliscript-player-ai-quick-action"))`), { timeoutMs: 45000 });
  await page.cdp.evaluate("document.querySelector('video')?.pause()");
  await openReader(page.cdp);
  await openSettingsSection(page.cdp, "live");

  const callsBefore = (await permissionCalls()).length;
  await clickCenter(page.cdp, "#addLiveProviderBtn");
  await waitEditor(page.cdp, { submit: "保存" });
  await fillField(page.cdp, ".provider-editor-baseurl", LIVE_FIXTURE_BASE);
  await fillField(page.cdp, ".provider-editor-apikey", FAKE_KEYS.liveFixtureHost);
  await clickCenter(page.cdp, ".provider-editor-save");
  await waitEditorClosed(page.cdp);
  const liveProviders = await readStorage("sync", ["liveProviders"]);
  const liveSaved = liveProviders.liveProviders?.find((item) => String(item.baseUrl || "").startsWith(LIVE_FIXTURE_BASE));
  const calls = (await permissionCalls()).slice(callsBefore);
  results.permissions.liveSave = { calls, liveSaved: liveSaved ? { id: liveSaved.id, baseUrl: liveSaved.baseUrl } : null };
  const liveOriginsRequested = calls.at(-1)?.origins || [];
  check(
    "C4.7-重新授权后 Live 保存经真实权限 API 放行并落盘 http(s)+ws(s) 双 origin",
    liveGranted?.length === 2 &&
      liveGranted.every((value) => value === true) &&
      Boolean(liveSaved) &&
      JSON.stringify(liveOriginsRequested) === JSON.stringify(LIVE_FIXTURE_ORIGINS),
    { liveGranted, liveSaved: results.permissions.liveSave.liveSaved, calls }
  );

  await openSettingsSection(page.cdp, "llm");
  const aiCallsBefore = (await permissionCalls()).length;
  await clickCenter(page.cdp, "#addAiProviderBtn");
  await waitEditor(page.cdp, { submit: "保存" });
  await fillField(page.cdp, ".provider-editor-baseurl", AI_FIXTURE_BASE);
  await fillField(page.cdp, ".provider-editor-apikey", FAKE_KEYS.aiFixtureHost);
  await clickCenter(page.cdp, ".provider-editor-model-add");
  await waitFor("模型行出现", () => page.cdp.evaluate(`Boolean(document.querySelector(".provider-editor-model-id"))`), { timeoutMs: 8000 });
  await fillField(page.cdp, ".provider-editor-model-id", "fixture-model-alpha");
  await clickCenter(page.cdp, ".provider-editor-save");
  await waitEditorClosed(page.cdp);
  const aiProviders = await readStorage("sync", ["aiProviders"]);
  const aiSaved = aiProviders.aiProviders?.find((item) => String(item.baseUrl || "").startsWith("https://api.fixture-ai.test"));
  const aiCalls = (await permissionCalls()).slice(aiCallsBefore);
  results.permissions.aiSave = { calls: aiCalls, aiSaved: aiSaved ? { id: aiSaved.id, baseUrl: aiSaved.baseUrl } : null };
  check(
    "C4.8-已授权 fixture 宿主的 AI 保存走真实权限 API 且编辑器成功关闭",
    aiGranted === true && liveGranted.length === 2 && liveGranted.every((value) => value === true) && Boolean(liveSaved) && Boolean(aiSaved),
    { aiGranted, liveGranted, liveCalls: calls, aiCalls, liveSaved: results.permissions.liveSave.liveSaved, aiSaved: results.permissions.aiSave.aiSaved }
  );
  await shot(page.cdp, "06-granted-saves.png");
}

async function probePublicSearch(cdp, preset, { optionalKey = false } = {}) {
  await clickCenter(cdp, ".provider-editor-preset-wrapper .custom-select-trigger");
  await clickCenter(cdp, `.custom-select-option[data-value="${preset}"]`);
  const editor = await readEditor(cdp);
  await clickCenter(cdp, ".provider-editor-dialog .provider-editor-testrow .provider-editor-test");
  const status = await waitFor(`${preset} 返回搜索结果`, async () => {
    const state = await readEditor(cdp);
    return state?.status && !state.status.includes("正在测试") ? state.status : null;
  }, { timeoutMs: 35000 });
  const keyState = optionalKey
    ? editor.keyHidden === false && editor.keyRequired === false
    : editor.keyHidden;
  check(`${editor.name} 免 Key 联网测试`, keyState && /^连接成功 · [1-5] 条结果/.test(status), status);
  await shot(cdp, `${preset}.png`);
}

async function verifyProviderFallback() {
  try {
    await boot({ grantedFixtureHosts: false });
    await seedBaseline();
    const second = { ...AI_ALPHA, id: "ai-backup", name: "Magpie", models: ["group/backup"] };
    await seedSync({ aiProviders: [AI_ALPHA, second] });
    await seedLocal({ aiProviderKeys: { [AI_ALPHA.id]: FAKE_KEYS.chat, [second.id]: FAKE_KEYS.chat } });
    const { cdp } = page;
    await cdp.send("Page.navigate", { url: VIDEO_URL });
    await waitFor("视频页扩展按钮", () => cdp.evaluate('Boolean(document.getElementById("biliscript-player-ai-quick-action"))'));
    await cdp.evaluate("document.querySelector('video')?.pause()");
    await openReader(cdp);
    await activateTab(cdp, "biliscript-reading-tab-chat");
    await waitFor("初始回答完成", () => cdp.evaluate('Boolean(document.querySelector(".chat-msg-assistant .chat-msg-actions"))'));
    await openSettingsSection(cdp, "llm");
    check("备用模型默认关闭", await cdp.evaluate('document.getElementById("aiRateLimitFallback").checked === false'));
    await clickCenter(cdp, "#aiRateLimitFallback + .biliscript-toggle-track");
    await clickCenter(cdp, ".biliscript-fallback-available > div:nth-child(2) label");
    const selection = await waitFor("保存备用模型", async () => {
      const { aiRateLimitFallback: saved } = await readStorage("local", ["aiRateLimitFallback"]);
      return saved?.enabled && saved.expanded && saved.targets.length === 1 ? saved.targets[0] : null;
    });
    check("只勾选备用平台", selection.providerId === second.id && selection.model === second.models[0]);
    await shot(cdp, "fallback-settings.png");
    await clickCenter(cdp, "#addAiProviderBtn");
    await waitEditor(cdp);
    await clickCenter(cdp, ".provider-editor-preset-wrapper .custom-select-trigger");
    await clickCenter(cdp, '.custom-select-option[data-value="magpie"]');
    const editor = await readEditor(cdp);
    check("Magpie 预填本机地址，密钥可选", editor.baseUrl === "http://127.0.0.1:3425/v1" && !editor.keyRequired);
    await shot(cdp, "magpie-preset.png");
    await closeEditorIfOpen(cdp);
    await openSearchSection();
    const keylessHosts = ["https://api.you.com/*", "https://api.context.dev/*", "https://api.keenable.ai/*"];
    check("免 Key 搜索默认域名已授权", await permissionContains(keylessHosts));
    check("豆包搜索按需授权", (await permissionContains(["https://open.feedcoopapi.com/*"])) === false);
    await clickCenter(cdp, "#addSearchProviderBtn");
    await waitEditor(cdp);
    if (keylessOnline) {
      await probePublicSearch(cdp, "contextdev");
      await probePublicSearch(cdp, "keenable", { optionalKey: true });
      await probePublicSearch(cdp, "you");
    }
    await clickCenter(cdp, ".provider-editor-preset-wrapper .custom-select-trigger");
    await shot(cdp, "search-presets.png");
    await clickCenter(cdp, '.custom-select-option[data-value="you"]');
    const you = await readEditor(cdp);
    check("You.com 无需输入 Key", you.keyHidden && you.baseUrl === "https://api.you.com");
    await clickCenter(cdp, ".provider-editor-save");
    await waitFor("免 Key 平台保存成功", async () => {
      const { searchProviders } = await readStorage("sync", ["searchProviders"]);
      return searchProviders.some(item => item.type === "you" && item.enabled);
    });
    await clickCenter(cdp, "#addSearchProviderBtn");
    await waitEditor(cdp);
    await clickCenter(cdp, ".provider-editor-preset-wrapper .custom-select-trigger");
    await clickCenter(cdp, '.custom-select-option[data-value="searxng"]');
    const instance = await readEditor(cdp);
    check("SearXNG 等待填写实例地址", instance.keyHidden && !instance.baseUrl);
    await clickCenter(cdp, ".provider-editor-preset-wrapper .custom-select-trigger");
    await clickCenter(cdp, '.custom-select-option[data-value="volcengine"]');
    const doubao = await readEditor(cdp);
    const billing = await cdp.evaluate('document.querySelector(".provider-editor-dialog .provider-editor-preset-note:not([hidden])")?.innerText');
    check("豆包搜索要求 Key 并提示费用", doubao.keyRequired && !doubao.keyHidden && billing?.includes("计费"));
    await shot(cdp, "doubao-search.png");
    await closeEditorIfOpen(cdp);
    await clickCenter(cdp, "#addSearchProviderBtn");
    await waitEditor(cdp);
    await clickCenter(cdp, ".provider-editor-preset-wrapper .custom-select-trigger");
    await clickCenter(cdp, '.custom-select-option[data-value="mcp"]');
    const hint = await waitFor("未连接 Bridge 时提示配置", () => cdp.evaluate('document.querySelector(".provider-editor-status")?.innerText.includes("Bridge")'));
    check("MCP 独立工具选择", hint && (await readEditor(cdp)).keyHidden);
    await shot(cdp, "mcp-search.png");
    await closeEditorIfOpen(cdp);
    await closeSettings(cdp);
    const before = requestLog.length;
    completionFailures.push(429);
    await fillField(cdp, "#biliscript-reading-chat-input", "请简短回答");
    await clickCenter(cdp, "#biliscript-reading-chat-send-btn");
    await waitFor("备用模型完成本轮回答", () => cdp.evaluate('document.querySelectorAll(".chat-msg-assistant .chat-msg-actions").length >= 2'));
    const models = requestLog.slice(before).filter(r => r.kind === "completion").map(r => r.model);
    check("HTTP 429 后首次请求切换且不重放", models.join(",") === [AI_ALPHA.models[0], second.models[0]].join(","), models);
    await shot(cdp, "fallback-answer.png");
    const followup = requestLog.length;
    await fillField(cdp, "#biliscript-reading-chat-input", "请继续");
    await clickCenter(cdp, "#biliscript-reading-chat-send-btn");
    await waitFor("冷却期间直接使用备用模型", () => cdp.evaluate('document.querySelectorAll(".chat-msg-assistant .chat-msg-actions").length >= 3'));
    const skipped = requestLog.slice(followup).filter(r => r.kind === "completion").map(r => r.model);
    check("首选模型冷却期间不重复请求", skipped.join(",") === second.models[0], skipped);
    await seedLocal({ aiModelCooldowns: {} });
    const recovery = requestLog.length;
    completionFailures.push(504, "disconnect", "disconnect");
    await fillField(cdp, "#biliscript-reading-chat-input", "请用一句话总结");
    await clickCenter(cdp, "#biliscript-reading-chat-send-btn");
    await waitFor("超时和断连后切换完成", () => cdp.evaluate('document.querySelectorAll(".chat-msg-assistant .chat-msg-actions").length >= 4'));
    const retried = requestLog.slice(recovery).filter(r => r.kind === "completion");
    const expectedRetries = [AI_ALPHA.models[0], AI_ALPHA.models[0], AI_ALPHA.models[0], second.models[0]].join(",");
    const gaps = retried.slice(1).map((r, index) => r.at - retried[index].at);
    check("先等 1 秒，再等 3 秒，第三次断连立即切换", retried.map(r => r.model).join(",") === expectedRetries &&
      gaps[0] >= 950 && gaps[0] < 2000 && gaps[1] >= 2950 && gaps[1] < 4000 && gaps[2] < 1000, { gaps });
    await seedLocal({ aiModelCooldowns: {} });
    const askAgain = async (prompt, count) => {
      const start = requestLog.length;
      await fillField(cdp, "#biliscript-reading-chat-input", prompt);
      await clickCenter(cdp, "#biliscript-reading-chat-send-btn");
      await waitFor(prompt, () => cdp.evaluate(`document.querySelectorAll(".chat-msg-assistant .chat-msg-actions").length >= ${count}`));
      return requestLog.slice(start).filter(r => r.kind === "completion");
    };
    completionFailures.push("disconnect", "disconnect", "silent");
    const slow = await askAgain("请再举一个例子", 5);
    const latencyMs = slow.at(-1).at - slow[0].at;
    const expected = [AI_ALPHA.models[0], second.models[0]].join(",");
    check("两次退避和重试共用 15 秒首响预算", slow.map(r => r.model).join(",") === expectedRetries && latencyMs >= 14_500 && latencyMs < 17_000, { latencyMs });
    completionFailures.push("silent");
    const repeated = await askAgain("请解释这个例子", 6);
    check("第一次首响超时后仍先请求首选模型", repeated.map(r => r.model).join(",") === expected);
    const cooled = await askAgain("请概括重点", 7);
    check("连续两次首响超时后跳过首选模型", cooled.length === 1 && cooled[0].model === second.models[0]);
  } catch (error) {
    await failShot(page?.cdp, "fallback");
    throw error;
  } finally {
    await shutdown();
    await writeEvidence(OUT_DIR, { scenario: NAME, checks, screenshots });
  }
  if (checks.some(entry => !entry.ok)) process.exitCode = 1;
}

async function verifyChatSources() {
  try {
    await boot({ grantedFixtureHosts: false });
    await seedBaseline();
    await seedSync({ webSearchEnabled: true, searchProviders: [SEARCH_TAVILY] });
    await page.cdp.send("Page.navigate", { url: VIDEO_URL });
    await waitFor("视频页扩展按钮", () => page.cdp.evaluate('Boolean(document.getElementById("biliscript-player-ai-quick-action"))'), { timeoutMs: 45000 });
    await page.cdp.evaluate("document.querySelector('video')?.pause()");
    await openReader(page.cdp);
    await activateTab(page.cdp, "biliscript-reading-tab-chat");
    await waitFor("自动总结完成", () => page.cdp.evaluate('Boolean(document.querySelector(".chat-msg-assistant .chat-msg-actions"))'));
    toolCallBudget = 1;
    await fillField(page.cdp, "#biliscript-reading-chat-input", "请联网核对视频中的信息");
    await waitFor("对话可以发送", () => page.cdp.evaluate('document.querySelector("#biliscript-reading-chat-send-btn")?.disabled === false'));
    await clickCenter(page.cdp, "#biliscript-reading-chat-send-btn");
    const sourceSelector = ".chat-msg-assistant .chat-msg-actions .chat-sources-button";
    await waitFor("正文下方的来源入口", () => page.cdp.evaluate(`Boolean(document.querySelector("${sourceSelector}"))`));
    await shot(page.cdp, "chat-sources-button.png");
    await clickCenter(page.cdp, sourceSelector);
    const sourceLayout = await waitFor("来源面板贴合对话区底边", () => page.cdp.evaluate(`(() => {
      const button = document.querySelector("${sourceSelector}");
      const chat = button.closest(".biliscript-reading-chat").getBoundingClientRect();
      const body = button.closest(".chat-msg-assistant").querySelector(".chat-msg-assistant-body").getBoundingClientRect();
      const sheet = document.querySelector(".chat-sources-sheet");
      const row = sheet?.querySelector(".chat-search-source-row");
      if (!row || sheet.getAnimations().length) return null;
      const rect = sheet.getBoundingClientRect();
      const center = row.getBoundingClientRect();
      return {
        below: button.getBoundingClientRect().top >= body.bottom - 1,
        half: Math.abs(rect.height - chat.height / 2) <= 1,
        bottom: Math.abs(rect.bottom - chat.bottom) <= 1,
        clickable: row.contains(document.elementFromPoint(center.x + center.width / 2, center.y + center.height / 2)),
        title: row.querySelector(".chat-search-source-title")?.textContent
      };
    })()`));
    check("对话来源入口与底部半屏面板", sourceLayout.below && sourceLayout.half && sourceLayout.bottom &&
      sourceLayout.clickable && sourceLayout.title === sourceResults[0].title, sourceLayout);
    await shot(page.cdp, "chat-sources-sheet.png");
    await clickCenter(page.cdp, '.chat-sources-sheet [aria-label="关闭来源"]');
    await waitFor("来源面板关闭", () => page.cdp.evaluate('!document.querySelector(".chat-sources-sheet")'));
  } catch (error) {
    if (page) await failShot(page.cdp, "chat-sources");
    throw error;
  } finally {
    await shutdown();
    await writeEvidence(OUT_DIR, { scenario: NAME, checks, screenshots, requests: requestLog.map(({ kind, hasTools }) => ({ kind, hasTools })) });
  }
  if (checks.some((entry) => !entry.ok)) process.exitCode = 1;
}

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true }).catch(() => {});
  try {
    await phaseA();
  } catch (error) {
    if (activePage) {
      results.failureDiagnostics = await activePage.cdp.evaluate(`(() => ({
        href: location.href,
        bodyText: document.body.innerText.slice(-3000),
        settings: document.getElementById("biliscript-reading-settings-host")?.innerText?.slice(0, 1500) || null,
        editor: document.querySelector(".provider-editor-dialog")?.innerText?.slice(0, 1500) || null,
        confirm: document.querySelector(".confirm-dialog")?.innerText?.slice(0, 800) || null,
        chat: document.getElementById("biliscript-reading-chat-messages")?.innerText?.slice(-1200) || null
      }))()`).catch((diagnosticError) => ({ error: diagnosticError.message }));
      await failShot(activePage.cdp, "phase-a");
    }
    check("scenario-infrastructure-a", false, { error: error.message, stack: String(error.stack || "").slice(0, 3000) });
    log(`阶段 A 异常：${error.stack || error.message}`);
  } finally {
    await shutdown();
  }

  try {
    await phaseB();
  } catch (error) {
    if (activePage) {
      results.failureDiagnosticsB = await activePage.cdp.evaluate(`(() => ({
        href: location.href,
        bodyText: document.body.innerText.slice(-3000),
        settings: document.getElementById("biliscript-reading-settings-host")?.innerText?.slice(0, 1500) || null,
        editor: document.querySelector(".provider-editor-dialog")?.innerText?.slice(0, 1500) || null
      }))()`).catch((diagnosticError) => ({ error: diagnosticError.message }));
      await failShot(activePage.cdp, "phase-b");
    }
    check("scenario-infrastructure-b", false, { error: error.message, stack: String(error.stack || "").slice(0, 3000) });
    log(`阶段 B 异常：${error.stack || error.message}`);
  } finally {
    await shutdown();
  }
}

if (fallbackOnly || keylessOnline) {
  await verifyProviderFallback();
} else if (sourcesOnly) {
  await verifyChatSources();
} else {
  await verifyCredentials();
}

async function verifyCredentials() {
  try {
    await main();
  } finally {
    await saveEvidence();
  }
}

async function saveEvidence() {
  const sections = ["C1", "C2", "C3", "C4", "C5", "C6", "C7"];
  const covered = sections.filter((prefix) => checks.some((entry) => String(entry.name).startsWith(prefix)));
  const evidencePayload = {
    scenario: NAME,
    generatedAt: new Date().toISOString(),
    engine: browser?.version?.Browser || "",
    failed: checks.filter((entry) => !entry.ok).map((entry) => entry.name),
    checks,
    results,
    permissions: results.permissions || {},
    focusTrace,
    requests: requestLog,
    externalRequests,
    logs: getLog(),
    pages: pageWatchers,
    screenshots,
    boundary: [
      "离线 fixture：B 站文档/接口、AI SSE、模型列表、搜索平台应答全部由本场景回放；不使用真实账号、真实 Key 或外部付费服务。",
      "headless 无浏览器 UI：交互式 chrome.permissions.request 的原生弹窗无法结算（实测 pending 不 resolve），未常驻 manifest 的 origin 由 SW 单点替身按拒绝结算；已常驻 origin 仍走真实 chrome.permissions.request。「重新授权」用第二次装机（fixture 域名写入 host_permissions）建立真实授权态再复核 contains()。",
      "浏览器权限库的首次拒绝/授权/重新授权/多 origin 走 CDP Browser.resetPermissions / grantPermissions（真实权限 API）。"
    ]
  };
  const evidenceText = JSON.stringify(evidencePayload);
  const leakedKeyNames = Object.entries(FAKE_KEYS).filter(([, value]) => evidenceText.includes(value)).map(([name]) => name);
  const leakedKeys = leakedKeyNames;
  check(
    "C8.1-证据工件完整且不含 Key 明文",
    covered.length === sections.length &&
      checks.length >= 20 &&
      leakedKeys.length === 0 &&
      Object.keys(evidencePayload.permissions).length > 0 &&
      focusTrace.length > 0 &&
      screenshots.length > 0,
    { covered, checks: checks.length, leakedKeys: leakedKeyNames, focusEntries: focusTrace.length, screenshots: screenshots.length }
  );
  check("C2.4-证据文本不含任何假 Key 明文", leakedKeys.length === 0, { leaked: leakedKeyNames });

  await writeEvidence(OUT_DIR, evidencePayload);
  log(`证据目录：${OUT_DIR}`);
  if (checks.some((entry) => !entry.ok) || checks.length === 0) process.exitCode = 1;
}
