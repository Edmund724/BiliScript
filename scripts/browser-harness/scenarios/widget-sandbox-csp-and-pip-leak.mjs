#!/usr/bin/env node

import { clickReader } from "../reader-actions.mjs";
import path from "node:path";
import { readFileSync } from "node:fs";
import {
  CDP,
  DEFAULT_DIST,
  DEFAULT_VIEWPORT,
  REPO_ROOT,
  artifactDir,
  attachPage,
  createWorkerSession,
  launchBrowser,
  log,
  screenshot,
  teardown,
  waitFor,
  watchPage,
  writeEvidence
} from "../harness.mjs";

const NAME = "widget-sandbox-csp-and-pip-leak";
const OUT_DIR = artifactDir(path.join("scenarios", NAME));
const FIXTURE_DIR = path.join(REPO_ROOT, "tests", "fixtures", "youtube");
const PLAYER_RESPONSE = JSON.parse(readFileSync(path.join(FIXTURE_DIR, "player-response.json"), "utf8"));
const INITIAL_DATA = JSON.parse(readFileSync(path.join(FIXTURE_DIR, "initial-data.json"), "utf8"));
const TIMEDTEXT_EN = JSON.parse(readFileSync(path.join(FIXTURE_DIR, "timedtext-json3.json"), "utf8"));

const VIDEO_ID = "ytDemo01234";
const WATCH_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`;
const SAMPLE_WEBM_URL = "https://www.youtube.com/__fixture__/sample.webm";
const HOST_COOKIE_NAME = "biliscript_host_secret";
const HOST_COOKIE_VALUE = "topsecret_cookie_123";
const STRICT_YT_CSP = "require-trusted-types-for 'script'; script-src 'nonce-ytfixture'; object-src 'none'";
const SAMPLE_WEBM_B64 =
  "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";

function parseCliArgs(argv) {
  let headed = false;
  let distDir = DEFAULT_DIST;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--headed") {
      headed = true;
    } else if (arg.startsWith("--dist=")) {
      distDir = path.resolve(arg.slice("--dist=".length));
    } else if (arg === "--dist" && i + 1 < argv.length) {
      distDir = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { headed, distDir };
}

const { headed, distDir } = parseCliArgs(process.argv.slice(2));
const checks = [];
const cdps = [];

function check(name, ok, detail = null) {
  const entry = { name, ok: Boolean(ok), detail };
  checks.push(entry);
  log(`${entry.ok ? "PASS" : "FAIL"}  ${name}${detail === null ? "" : `  ${JSON.stringify(detail).slice(0, 320)}`}`);
  return entry.ok;
}

function buildStrictYoutubeWatchHtml() {
  const ytcfgObj = {
    INNERTUBE_API_KEY: "fixture-innertube-key",
    INNERTUBE_CONTEXT: {
      client: {
        clientName: "WEB",
        clientVersion: "2.20261123.00.00"
      }
    }
  };
  return `<!doctype html>
<html lang="zh-CN" dark>
<head>
<meta charset="utf-8">
<title>YouTube Strict CSP Widget Sandbox Gate - YouTube</title>
<style>
html, body { margin: 0; padding: 0; width: 100%; min-height: 100%; background: #0f0f0f; color: #f1f1f1; font-family: Roboto, Arial, sans-serif; }
ytd-watch-flexy { display: block; padding-top: 24px; }
ytd-watch-flexy #columns { display: flex; align-items: flex-start; gap: 24px; max-width: 1440px; margin: 0 auto; padding: 0 24px 32px; box-sizing: border-box; }
ytd-watch-flexy #primary { flex: 0 1 920px; max-width: 920px; min-width: 0; }
ytd-watch-flexy #movie_player { position: relative; width: 100%; height: 500px; background: #000; border-radius: 12px; overflow: hidden; }
ytd-watch-flexy #movie_player video.html5-main-video { width: 100%; height: 100%; display: block; object-fit: contain; background: #000; }
ytd-watch-flexy #above-the-fold { margin-top: 12px; padding: 12px 0; }
ytd-watch-flexy #title-row { font-size: 20px; font-weight: 600; margin-bottom: 12px; }
ytd-watch-flexy #actions { display: flex; align-items: center; justify-content: flex-end; }
ytd-watch-flexy #top-level-buttons-computed { display: flex; align-items: center; gap: 8px; }
.yt-action-pill { height: 36px; padding: 0 16px; border-radius: 18px; border: 1px solid rgba(255,255,255,0.14); background: rgba(255,255,255,0.1); color: #f1f1f1; font-size: 14px; cursor: pointer; }
ytd-watch-flexy #secondary { width: 402px; flex: 0 0 402px; min-height: 700px; background: rgba(255,255,255,0.04); border-radius: 12px; padding: 12px; box-sizing: border-box; }
</style>
</head>
<body>
<ytd-watch-flexy>
  <div id="columns">
    <div id="primary">
      <div id="movie_player">
        <video class="html5-main-video" preload="auto" playsinline crossorigin="anonymous" src="${SAMPLE_WEBM_URL}"></video>
      </div>
      <div id="above-the-fold">
        <div id="title-row">YouTube Strict CSP Widget Sandbox Gate</div>
        <div id="actions">
          <div id="actions-inner">
            <ytd-menu-renderer>
              <div id="top-level-buttons-computed">
                <button type="button" class="yt-action-pill">赞</button>
                <button type="button" class="yt-action-pill">分享</button>
              </div>
            </ytd-menu-renderer>
          </div>
        </div>
      </div>
    </div>
    <div id="secondary">相关推荐占位区</div>
  </div>
</ytd-watch-flexy>
<script nonce="ytfixture">
window.ytInitialPlayerResponse = ${JSON.stringify(PLAYER_RESPONSE)};
window.ytInitialData = ${JSON.stringify(INITIAL_DATA)};
window.ytcfg = { data_: ${JSON.stringify(ytcfgObj)}, get(k) { return this.data_[k]; } };
const mp = document.getElementById("movie_player");
const videoEl = mp.querySelector("video");
window.__biliscriptPlayCount = 0;
if (videoEl) {
  videoEl.addEventListener("play", () => {
    window.__biliscriptPlayCount += 1;
    videoEl.pause();
  });
}
mp.getPlayerResponse = () => window.ytInitialPlayerResponse;
mp.getVideoData = () => ({
  video_id: window.ytInitialPlayerResponse.videoDetails.videoId,
  title: window.ytInitialPlayerResponse.videoDetails.title,
  author: window.ytInitialPlayerResponse.videoDetails.author
});
mp.getDuration = () => Number(window.ytInitialPlayerResponse.videoDetails.lengthSeconds || 15);
const flexy = document.querySelector("ytd-watch-flexy");
flexy.playerData = window.ytInitialPlayerResponse;
flexy.data = window.ytInitialData;
</script>
</body>
</html>`;
}

function buildConversationFixture() {
  const widgetHtml = [
    '<div class="card col" id="sandbox-box" style="min-height:480px;justify-content:center">',
    '  <div class="row between"><strong>沙箱探针微件</strong><span id="theme-tag" class="muted">init</span></div>',
    '  <div id="probe" class="mono muted">pending</div>',
    '  <div>踏频 <output id="cadence"></output> 转/分，原片 <output id="playback"></output> 秒</div>',
    '  <button type="button" id="seek-btn" class="btn-primary">切换至 91 转/分，回看 00:06</button>',
    '</div>',
    '<script>',
    'var cookieRead="",cookieBlocked=false,parentBlocked=false;',
    'try{cookieRead=String(document.cookie||"");}catch(e){cookieBlocked=true;}',
    'try{void window.parent.document.title;}catch(e){parentBlocked=true;}',
    'var noChromeApi=(typeof chrome==="undefined")||(!chrome.runtime&&!chrome.storage);',
    'var result={origin:String(window.origin),cookieBlocked:cookieBlocked,cookieEmpty:cookieRead==="",cookieLeaked:cookieRead.indexOf("topsecret_cookie_123")!==-1,noChromeApi:noChromeApi,parentBlocked:parentBlocked,themeCount:0};',
    'var probeEl=document.getElementById("probe");',
    'probeEl.dataset.probe=JSON.stringify(result);',
    'probeEl.textContent="origin="+result.origin+" noChrome="+result.noChromeApi;',
    'document.getElementById("theme-tag").textContent=document.documentElement.dataset.theme||"light";',
    'window.addEventListener("themechange",function(ev){result.themeCount+=1;probeEl.dataset.probe=JSON.stringify(result);document.getElementById("theme-tag").textContent=(ev&&ev.detail&&ev.detail.theme)||"";});',
    'const cadence = document.getElementById("cadence");',
    'cadence.value = window.biliscript.state.踏频 ?? 54;',
    'if (window.biliscript.state.踏频) probeEl.style.minWidth = "140%";',
    'const stopWatching = window.biliscript.onTimeChange(seconds => { document.getElementById("playback").value = seconds; });',
    'window.addEventListener("pagehide", stopWatching, { once: true });',
    'document.getElementById("seek-btn").addEventListener("click", () => {',
    '  window.biliscript.setState({踏频: 91});',
    '  cadence.value = window.biliscript.state.踏频;',
    '  window.biliscriptSeek(6.5);',
    '});',
    '</script>'
  ].join("\n");

  const markdown = [
    "下方是静态矢量图与隔离沙箱微件：",
    "",
    "```svg",
    '<svg viewBox="0 0 180 48"><rect x="4" y="4" width="172" height="40" rx="8" fill="none" stroke="currentColor" stroke-width="2"/><text x="90" y="29" text-anchor="middle" fill="currentColor" font-size="14">SVG OK</text></svg>',
    "```",
    "",
    "```widget",
    widgetHtml,
    "```"
  ].join("\n");

  const now = Date.now();
  return {
    id: "widget-csp-pip-e2e",
    title: "沙箱 CSP 与 PiP 泄漏门禁",
    contextKey: `video:youtube:${VIDEO_ID}`,
    contextTitle: "YouTube Strict CSP Widget Sandbox Gate",
    contextUrl: WATCH_URL,
    isVideoContext: true,
    createdAt: now,
    updatedAt: now,
    contextRef: {
      site: "youtube",
      videoId: VIDEO_ID,
      bvid: VIDEO_ID,
      cid: VIDEO_ID,
      url: WATCH_URL
    },
    messages: [
      { role: "user", content: "生成图形和交互微件" },
      { role: "assistant", content: markdown }
    ]
  };
}

function installPageFixtures(page) {
  const { cdp } = page;
  return cdp
    .send("Fetch.enable", {
      patterns: [{ urlPattern: "https://www.youtube.com/*", requestStage: "Request" }]
    })
    .then(() => {
      cdp.on("Fetch.requestPaused", async (params) => {
        const url = params.request?.url || "";
        try {
          if (url.startsWith(SAMPLE_WEBM_URL)) {
            await cdp.send("Fetch.fulfillRequest", {
              requestId: params.requestId,
              responseCode: 200,
              responseHeaders: [
                { name: "content-type", value: "video/webm" },
                { name: "accept-ranges", value: "bytes" },
                { name: "cache-control", value: "no-store" }
              ],
              body: SAMPLE_WEBM_B64
            });
            return;
          }
          if (url.includes("/api/timedtext")) {
            await cdp.send("Fetch.fulfillRequest", {
              requestId: params.requestId,
              responseCode: 200,
              responseHeaders: [{ name: "content-type", value: "application/json" }],
              body: Buffer.from(JSON.stringify(TIMEDTEXT_EN)).toString("base64")
            });
            return;
          }
          if (params.resourceType === "Document") {
            await cdp.send("Fetch.fulfillRequest", {
              requestId: params.requestId,
              responseCode: 200,
              responseHeaders: [
                { name: "content-type", value: "text/html; charset=utf-8" },
                { name: "content-security-policy", value: STRICT_YT_CSP }
              ],
              body: Buffer.from(buildStrictYoutubeWatchHtml()).toString("base64")
            });
            return;
          }
          await cdp.send("Fetch.fulfillRequest", {
            requestId: params.requestId,
            responseCode: 204,
            responseHeaders: [],
            body: ""
          });
        } catch {}
      });
    });
}

function installWorkerFixtures(handle) {
  const { cdp, sessionId } = handle;
  return cdp
    .send("Fetch.enable", { patterns: [{ urlPattern: "https://www.youtube.com/*", requestStage: "Request" }] }, sessionId)
    .then(() => {
      cdp.on("Fetch.requestPaused", async (params) => {
        const url = params.request?.url || "";
        try {
          if (url.includes("/api/timedtext")) {
            await cdp.send(
              "Fetch.fulfillRequest",
              {
                requestId: params.requestId,
                responseCode: 200,
                responseHeaders: [{ name: "content-type", value: "application/json" }],
                body: Buffer.from(JSON.stringify(TIMEDTEXT_EN)).toString("base64")
              },
              sessionId
            );
            return;
          }
          await cdp.send("Fetch.continueRequest", { requestId: params.requestId }, sessionId);
        } catch {}
      });
    });
}

function createTargetTracker(browserCdp, openerTargetId) {
  const initialIds = new Set();
  const pages = new Map();

  browserCdp.on("Target.targetDestroyed", (params) => {
    const item = pages.get(params.targetId);
    if (item) item.active = false;
  });

  browserCdp.on("Target.detachedFromTarget", (params) => {
    for (const item of pages.values()) {
      if (item.sessionId === params.sessionId || item.targetId === params.targetId) {
        item.active = false;
      }
    }
  });

  async function queryDomNode(sessionId, selector) {
    const doc = await browserCdp.send("DOM.getDocument", { depth: 0 }, sessionId);
    const res = await browserCdp.send("DOM.querySelector", { nodeId: doc.root.nodeId, selector }, sessionId);
    return res?.nodeId || 0;
  }

  return {
    async init() {
      const res = await browserCdp.send("Target.getTargets").catch(() => ({ targetInfos: [] }));
      for (const info of res.targetInfos || []) {
        if (info.targetId && info.targetId !== openerTargetId) {
          initialIds.add(info.targetId);
        }
      }
    },
    snapshotPageIds: () => new Set(Array.from(pages.values()).filter((p) => p.active).map((p) => p.targetId)),
    async snapshotSandboxFrameIds() {
      const res = await browserCdp.send("Target.getTargets").catch(() => ({ targetInfos: [] }));
      return new Set(
        (res.targetInfos || [])
          .filter((info) => info.type === "iframe" && String(info.url || "").includes("entry/widget-sandbox.html"))
          .map((info) => info.targetId)
      );
    },
    activePages: () => Array.from(pages.values()).filter((p) => p.active),
    async waitForNewPage(beforeIds, label, timeoutMs = 12000) {
      return waitFor(
        label,
        async () => {
          const res = await browserCdp.send("Target.getTargets").catch(() => ({ targetInfos: [] }));
          for (const info of res.targetInfos || []) {
            if (
              !info.targetId ||
              info.targetId === openerTargetId ||
              beforeIds.has(info.targetId) ||
              initialIds.has(info.targetId)
            ) {
              continue;
            }
            const url = String(info.url || "");
            if (info.type !== "page" || url.startsWith("chrome-extension://")) continue;
            const isChild =
              (openerTargetId && info.openerId === openerTargetId) || url === "about:blank" || url === "";
            if (!pages.has(info.targetId) && isChild) {
              const attached = await browserCdp
                .send("Target.attachToTarget", { targetId: info.targetId, flatten: true })
                .catch(() => null);
              if (attached?.sessionId) {
                pages.set(info.targetId, {
                  targetId: info.targetId,
                  sessionId: attached.sessionId,
                  type: info.type,
                  url,
                  active: true
                });
                await browserCdp.send("DOM.enable", {}, attached.sessionId).catch(() => {});
                await browserCdp.send("Page.enable", {}, attached.sessionId).catch(() => {});
              }
            }
          }
          for (const item of pages.values()) {
            if (!item.active || beforeIds.has(item.targetId)) continue;
            const viewNodeId = await queryDomNode(item.sessionId, "#biliscript-reading-view").catch(() => 0);
            if (viewNodeId > 0) return item;
          }
          return null;
        },
        { timeoutMs, intervalMs: 150 }
      );
    },
    async inspectSandboxFrame(beforeIds, label, accept = () => true) {
      return waitFor(
        label,
        async () => {
          const res = await browserCdp.send("Target.getTargets").catch(() => ({ targetInfos: [] }));
          const candidates = (res.targetInfos || []).filter(
            (info) =>
              info.type === "iframe" &&
              String(info.url || "").includes("entry/widget-sandbox.html") &&
              !beforeIds.has(info.targetId)
          );
          for (const hit of candidates) {
            const attached = await browserCdp
              .send("Target.attachToTarget", { targetId: hit.targetId, flatten: true })
              .catch(() => null);
            if (!attached?.sessionId) continue;
            try {
              const data = await readSandboxProbeAndSeekButton(browserCdp, attached.sessionId);
              if (data?.probe && data?.btn && accept(data)) {
                return { targetId: hit.targetId, ...data };
              }
            } finally {
              await browserCdp
                .send("Target.detachFromTarget", { sessionId: attached.sessionId })
                .catch(() => {});
            }
          }
          return null;
        },
        { timeoutMs: 10000, intervalMs: 150 }
      );
    },
    async waitForPageClosed(targetId, label, timeoutMs = 10000) {
      return waitFor(
        label,
        async () => {
          const item = pages.get(targetId);
          if (item && !item.active) return true;
          const res = await browserCdp.send("Target.getTargets").catch(() => ({ targetInfos: [] }));
          const stillExists = (res.targetInfos || []).some((info) => info.targetId === targetId);
          if (!stillExists) {
            if (item) item.active = false;
            return true;
          }
          return false;
        },
        { timeoutMs, intervalMs: 150 }
      );
    }
  };
}

async function dispatchPointerClick(cdp, sessionId, x, y) {
  const px = Math.round(x);
  const py = Math.round(y);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: px, y: py, button: "none", clickCount: 0 }, sessionId);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: px, y: py, button: "left", buttons: 1, clickCount: 1 }, sessionId);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: px, y: py, button: "left", buttons: 0, clickCount: 1 }, sessionId);
}

async function clickOpenerSelector(pageCdp, label, selector) {
  let lastHit;
  const info = await waitFor(label, async () => {
    const center = await pageCdp.evaluate(`(async () => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || el.disabled) return null;
      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 &&
        { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`);
    if (!center) return null;
    await pageCdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...center });
    const hit = await pageCdp.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const target = document.elementFromPoint(${center.x}, ${center.y});
      return { ok: el?.contains(target), element: target?.tagName, name: target?.className?.baseVal ?? target?.className };
    })()`);
    lastHit = { center, hit };
    return hit.ok && center;
  }).catch(error => {
    throw new Error(error.message + " " + JSON.stringify(lastHit));
  });
  await dispatchPointerClick(pageCdp, null, info.x, info.y);
}

async function readSandboxProbeAndSeekButton(browserCdp, frameSessionId) {
  const res = await browserCdp.send(
    "Runtime.evaluate",
    {
      expression: `(() => {
        const probeEl = document.getElementById("probe");
        const btn = document.getElementById("seek-btn");
        if (!probeEl || !probeEl.dataset.probe || !btn) return null;
        const r = btn.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        if (!r.width || !r.height || !btn.contains(document.elementFromPoint(cx, cy))) return null;
        return {
          probe: JSON.parse(probeEl.dataset.probe),
          cadence: Number(document.getElementById("cadence").value),
          playback: Number(document.getElementById("playback").value),
          width: innerWidth,
          btn: { cx, cy }
        };
      })()`,
      returnByValue: true
    },
    frameSessionId
  );
  return res?.result?.value ?? null;
}

function quadBounds(quad) {
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  return {
    left: +left.toFixed(1),
    top: +top.toFixed(1),
    width: +(right - left).toFixed(1),
    height: +(bottom - top).toFixed(1)
  };
}

async function getIframeHostRect(cdp, sessionId, btn) {
  const doc = await cdp.send("DOM.getDocument", { depth: 0 }, sessionId);
  const q = await cdp.send(
    "DOM.querySelector",
    { nodeId: doc.root.nodeId, selector: ".biliscript-md-widget iframe.biliscript-md-widget-frame" },
    sessionId
  );
  if (!q?.nodeId) return null;
  const target = { x: btn.cx, y: btn.cy, width: 1, height: 1 };
  await cdp.send("DOM.scrollIntoViewIfNeeded", { nodeId: q.nodeId, rect: target }, sessionId);
  const box = await cdp.send("DOM.getBoxModel", { nodeId: q.nodeId }, sessionId).catch(() => null);
  if (!box?.model?.border) return null;
  const bounds = quadBounds(box.model.border);
  if (bounds.width <= 0 || bounds.height <= 0) return null;
  const x = Math.round(bounds.left + btn.cx), y = Math.round(bounds.top + btn.cy);
  if (sessionId) {
    const { backendNodeId } = await cdp.send("DOM.getNodeForLocation", { x, y }, sessionId);
    const { node } = await cdp.send("DOM.describeNode", { nodeId: q.nodeId, depth: 0 }, sessionId);
    return backendNodeId === node.backendNodeId ? bounds : null;
  }
  const hit = await cdp.evaluate(
    `document.elementFromPoint(${x}, ${y})?.matches(".biliscript-md-widget-frame")`, { sessionId }
  );
  return hit ? bounds : null;
}

async function cleanupPageMedia(pageCdp) {
  await pageCdp
    .evaluate(`(() => {
      document.querySelectorAll("video, audio").forEach((m) => {
        try { m.pause(); } catch {}
        try { m.removeAttribute("src"); m.load(); } catch {}
        try { m.remove(); } catch {}
      });
      return true;
    })()`)
    .catch(() => {});
}

async function main() {
  const browser = await launchBrowser({
    distDir,
    headed,
    viewport: DEFAULT_VIEWPORT
  });
  let page = null;
  let browserCdp = null;
  let tracker = null;
  const evidence = {
    scenario: NAME,
    distDir,
    browser: browser.version?.Browser || null,
    timestamp: new Date().toISOString(),
    checks,
    notes: {}
  };

  try {
    page = await attachPage(browser, { viewport: DEFAULT_VIEWPORT });
    cdps.push(page.cdp);
    await page.cdp.send("DOM.enable");
    evidence.notes.watcher = watchPage(page.cdp);

    browserCdp = await CDP.connect(browser.version?.webSocketDebuggerUrl);
    cdps.push(browserCdp);

    tracker = createTargetTracker(browserCdp, page.target.id || page.target.targetId);
    await tracker.init();

    const worker = createWorkerSession({
      pageCdp: page.cdp,
      browser,
      distDir,
      onReconnect: installWorkerFixtures
    });
    const swReady = await worker.ensureAlive();
    if (!swReady) {
      throw new Error("扩展 SW 启动超时");
    }
    await installWorkerFixtures(worker.handle);

    const conversation = buildConversationFixture();
    await worker.evaluate(
      `(async () => {
        await chrome.storage.sync.set({
          detachedWindowMode: "pip",
          enableDebugLogs: false,
          asrAutoFallback: false,
          aiProviders: [{
            id: "widget-fixture-ai",
            presetId: "custom",
            name: "Fixture AI",
            baseUrl: "https://api.example.com/v1",
            models: ["fixture-model"],
            requiresKey: false,
            enabled: true,
            protocol: "openai"
          }],
          defaultModel: "widget-fixture-ai",
          defaultAiModel: "widget-fixture-ai::fixture-model"
        });
        await chrome.storage.local.set({
          biliscript_ai_conversations_v1: [${JSON.stringify(conversation)}]
        });
        await chrome.storage.local.remove("biliscript_detached_window_bounds_v1");
        return true;
      })()`
    );

    await page.cdp.send("Network.setCookie", {
      url: WATCH_URL,
      name: HOST_COOKIE_NAME,
      value: HOST_COOKIE_VALUE,
      path: "/"
    });

    await installPageFixtures(page);
    await page.cdp.send("Page.bringToFront").catch(() => {});
    await page.cdp.send("Page.navigate", { url: WATCH_URL });

    await waitFor("YouTube fixture video ready", async () =>
      page.cdp.evaluate(`(() => {
        const v = document.querySelector("video");
        return Boolean(v && v.readyState >= 2 && Number.isFinite(v.duration) && v.duration > 5);
      })()`)
    );
    await page.cdp.evaluate(`(() => {
      const v = document.querySelector("video");
      if (v) { v.pause(); v.currentTime = 0; }
      return true;
    })()`);

    const hostCspState = await page.cdp.evaluate(`(() => {
      let innerHtmlBlocked = false;
      try {
        const d = document.createElement("div");
        d.innerHTML = "<span>blocked</span>";
      } catch (e) {
        innerHtmlBlocked = true;
      }
      return {
        hasCookie: document.cookie.includes(${JSON.stringify(`${HOST_COOKIE_NAME}=${HOST_COOKIE_VALUE}`)}),
        innerHtmlBlocked,
        hasTrustedTypes: typeof window.trustedTypes === "object" && window.trustedTypes !== null
      };
    })()`);
    check(
      "W1-strict-csp-trusted-types-and-host-cookie",
      Boolean(hostCspState?.hasCookie && hostCspState?.innerHtmlBlocked && hostCspState?.hasTrustedTypes),
      hostCspState
    );

    await waitFor("script button mounted on YouTube", async () =>
      page.cdp.evaluate("Boolean(document.getElementById('biliscript-script-button'))")
    );
    await page.cdp.send("Page.bringToFront").catch(() => {});
    await clickOpenerSelector(page.cdp, "open-reader", "#biliscript-script-button");
    await waitFor("reader open", async () =>
      page.cdp.evaluate(`(() => {
        const v = document.getElementById("biliscript-reading-view");
        return Boolean(
          document.body.dataset.biliscriptReaderMode === "1" && v &&
          v.classList.contains("open") &&
          !v.getAnimations().some(animation => animation.playState === "running") &&
          v.getAttribute("data-biliscript-reader-ready") === "1" &&
          document.getElementById("biliscript-reading-script-panel")?.dataset.activeTab === "chat"
        );
      })()`)
    );

    const beforeOpenerFrames = await tracker.snapshotSandboxFrameIds();

    await waitFor("svg and widget done on opener", async () =>
      page.cdp.evaluate(`(() => {
        const svg = document.querySelector('.biliscript-md-svg[data-biliscript-svg="done"]');
        const w = document.querySelector('.biliscript-md-widget[data-biliscript-widget="done"]');
        const h = Number(w && w.dataset ? w.dataset.biliscriptWidgetHeight : 0);
        return Boolean(svg && w && h >= 480);
      })()`),
      { timeoutMs: 12000, intervalMs: 150 }
    );

    const openerSandboxInfo = await tracker.inspectSandboxFrame(beforeOpenerFrames, "opener sandbox probe populated");
    let previousRect;
    const openerIframeRect = await waitFor("opener widget position stable", async () => {
      const rect = await getIframeHostRect(page.cdp, null, openerSandboxInfo.btn);
      const stable = rect && rect.left === previousRect?.left && rect.top === previousRect?.top;
      previousRect = rect;
      return stable ? rect : null;
    });
    const openerProbe = openerSandboxInfo?.probe;
    check(
      "W2-sandbox-exec-isolation-and-auto-resize",
      Boolean(
        openerSandboxInfo.cadence === 54 &&
          openerProbe &&
          openerProbe.origin === "null" &&
          (openerProbe.cookieBlocked || openerProbe.cookieEmpty) &&
          !openerProbe.cookieLeaked &&
          openerProbe.noChromeApi &&
          openerProbe.parentBlocked &&
          openerIframeRect &&
          openerIframeRect.height >= 480
      ),
      { openerProbe, openerIframeRect }
    );

    await dispatchPointerClick(
      page.cdp,
      null,
      openerIframeRect.left + openerSandboxInfo.btn.cx,
      openerIframeRect.top + openerSandboxInfo.btn.cy
    );
    const seekTimeOpener = await waitFor(
      "opener video seeked by biliscriptSeek",
      async () =>
        page.cdp.evaluate(`(() => {
          const v = document.querySelector("video");
          return v && v.currentTime >= 5.5 && v.currentTime <= 7.5 ? Number(v.currentTime.toFixed(2)) : null;
        })()`),
      { timeoutMs: 5000, intervalMs: 100 }
    );
    await page.cdp.evaluate("document.querySelector('video')?.pause(); true;");
    const synced = await tracker.inspectSandboxFrame(beforeOpenerFrames, "widget received player position",
      info => Math.abs(info.playback - seekTimeOpener) < 0.1);
    check("W3-real-pointer-seek-drives-youtube-video", synced.cadence === 91, { seekTimeOpener, synced });

    await clickOpenerSelector(page.cdp, "expand widget", '.biliscript-md-graphic-expand[aria-label="放大交互工具"]');
    const dialog = "dialog.biliscript-widget-dialog[open]";
    const expandedWidth = await waitFor("widget dialog wider than inline", () => page.cdp.evaluate(`(() => {
      const frame = document.querySelector("${dialog} iframe");
      return frame && frame.clientWidth > ${openerIframeRect.width} && frame.clientWidth;
    })()`));
    const expanded = await tracker.inspectSandboxFrame(beforeOpenerFrames, "expanded widget state",
      info => info.width === expandedWidth);
    await clickOpenerSelector(page.cdp, "close widget", dialog + " .biliscript-md-svg-dialog-close");
    await waitFor("widget restored inline", () => page.cdp.evaluate(`!document.querySelector("${dialog}")`));
    const inline = await tracker.inspectSandboxFrame(beforeOpenerFrames, "restored inline widget state",
      info => info.width === openerSandboxInfo.width);
    check("expanded-and-inline-widget-retain-state", expanded.cadence === 91 && inline.cadence === 91, {
      expanded, inline
    });

    await clickOpenerSelector(page.cdp, "quote widget parameters", ".biliscript-widget-quote");
    const readQuote = () => page.cdp.evaluate(
      `document.querySelector('.chat-composer-strip[data-collapsible-state="expanded"] .chat-quote-bar:not([hidden]) .chat-quote-bar-text')?.textContent`
    );
    const quote = await waitFor("widget parameters in composer", readQuote);
    check("widget-quote-in-composer", quote.includes("踏频") && quote.includes("91"), quote);
    await clickOpenerSelector(page.cdp, "remove quote", ".chat-quote-bar-remove");
    await waitFor("quote removed", () => page.cdp.evaluate('document.querySelector(".chat-quote-bar")?.hidden'));

    const beforePipPages = tracker.snapshotPageIds();
    const beforePipFrames = await tracker.snapshotSandboxFrameIds();
    await page.cdp.send("Page.bringToFront").catch(() => {});
    await clickReader(page.cdp, "#biliscript-reading-chat-more-btn");
    await clickOpenerSelector(page.cdp, "detach-pip", "#biliscript-reading-detach-btn");
    const pipChild = await tracker.waitForNewPage(beforePipPages, "Document PiP child window");

    const weakRefInit = await page.cdp.evaluate(`(() => {
      const pipWin = window.documentPictureInPicture && window.documentPictureInPicture.window;
      if (!pipWin || !pipWin.document) return { ok: false };
      window.__biliscriptPipWeakRefs = {
        winRef: new WeakRef(pipWin),
        docRef: new WeakRef(pipWin.document)
      };
      return {
        ok: true,
        winAlive: window.__biliscriptPipWeakRefs.winRef.deref() !== undefined,
        docAlive: window.__biliscriptPipWeakRefs.docRef.deref() !== undefined
      };
    })()`);

    await page.cdp.evaluate(`(() => {
      const v = document.querySelector("video");
      if (v) { v.pause(); v.currentTime = 0; }
      return true;
    })()`);
    await browserCdp.send("Page.bringToFront", {}, pipChild.sessionId).catch(() => {});
    const pipSandboxInfo = await tracker.inspectSandboxFrame(beforePipFrames, "PiP reloaded sandbox self-healed probe");
    let lastPipRect;
    const pipIframeRect = await waitFor(
      "PiP iframe resized and visible",
      async () => {
        const rect = await getIframeHostRect(browserCdp, pipChild.sessionId, pipSandboxInfo.btn);
        const stable = rect && rect.left === lastPipRect?.left && rect.top === lastPipRect?.top;
        lastPipRect = rect;
        return stable && rect.height >= 480 ? rect : null;
      },
      { timeoutMs: 8000, intervalMs: 120 }
    );
    await dispatchPointerClick(
      browserCdp,
      pipChild.sessionId,
      pipIframeRect.left + pipSandboxInfo.btn.cx,
      pipIframeRect.top + pipSandboxInfo.btn.cy
    );
    const seekTimeFromPip = await waitFor(
      "opener video seeked from Document PiP widget",
      async () =>
        page.cdp.evaluate(`(() => {
          const v = document.querySelector("video");
          return v && v.currentTime >= 5.5 && v.currentTime <= 7.5 ? Number(v.currentTime.toFixed(2)) : null;
        })()`),
      { timeoutMs: 6000, intervalMs: 100 }
    );
    await page.cdp.evaluate("document.querySelector('video')?.pause(); true;");
    check(
      "W4-pip-detach-adoptnode-self-heal-and-cross-window-seek",
      Boolean(
        pipSandboxInfo.cadence === 91 &&
          weakRefInit?.ok &&
          weakRefInit.winAlive &&
          weakRefInit.docAlive &&
          pipSandboxInfo?.probe?.origin === "null" &&
          seekTimeFromPip !== null
      ),
      { weakRefInit, pipProbe: pipSandboxInfo?.probe, cadence: pipSandboxInfo.cadence, seekTimeFromPip }
    );

    const beforeRedockFrames = await tracker.snapshotSandboxFrameIds();
    const pipTargetId = pipChild.targetId;
    await browserCdp.send("Target.detachFromTarget", { sessionId: pipChild.sessionId }).catch(() => {});
    await browserCdp.send("Target.closeTarget", { targetId: pipTargetId });
    await tracker.waitForPageClosed(pipTargetId, "Document PiP closed");

    const redocked = await waitFor(
      "reading view redocked with SVG & widget self-healed",
      async () =>
        page.cdp.evaluate(`(() => {
          const v = document.getElementById("biliscript-reading-view");
          const hasPip = Boolean(window.documentPictureInPicture && window.documentPictureInPicture.window);
          const svg = document.querySelector('.biliscript-md-svg[data-biliscript-svg="done"]');
          const w = document.querySelector('.biliscript-md-widget[data-biliscript-widget="done"]');
          return Boolean(v && v.classList.contains("open") && !v.hidden && !hasPip && svg && w);
        })()`),
      { timeoutMs: 8000, intervalMs: 150 }
    );
    const redockedProbe = await tracker.inspectSandboxFrame(beforeRedockFrames, "redocked sandbox probe populated");
    check(
      "W5-pip-close-redock-and-self-heal",
      Boolean(redocked && redockedProbe?.probe?.origin === "null" && redockedProbe.cadence === 91),
      { redocked, redockedProbe: redockedProbe?.probe, cadence: redockedProbe.cadence }
    );

    await cleanupPageMedia(page.cdp);
    await page.cdp.send("HeapProfiler.enable");
    const gcRounds = [];
    evidence.notes.gcRounds = gcRounds;
    await waitFor("收回 PiP 窗口与文档", async () => {
      await page.cdp.send("HeapProfiler.collectGarbage");
      const snap = await page.cdp.evaluate(`(() => {
        const refs = window.__biliscriptPipWeakRefs;
        return {
          winCollected: refs ? refs.winRef.deref() === undefined : false,
          docCollected: refs ? refs.docRef.deref() === undefined : false
        };
      })()`);
      gcRounds.push(snap);
      return snap.winCollected && snap.docCollected;
    }, { timeoutMs: 4000 });
    await page.cdp.send("HeapProfiler.disable").catch(() => {});
    await page.cdp.evaluate("delete window.__biliscriptPipWeakRefs; true;").catch(() => {});

    const finalGc = gcRounds[gcRounds.length - 1] || { winCollected: false, docCollected: false };
    check(
      "W6-pip-window-and-document-weakref-gc-zero-leak",
      Boolean(finalGc.winCollected && finalGc.docCollected),
      { gcRounds }
    );

    await clickOpenerSelector(page.cdp, "repair overflowing tool", ".biliscript-widget-repair");
    const diagnostic = await waitFor("widget layout diagnosis in composer", readQuote);
    const draft = await page.cdp.evaluate(`({
      question: document.querySelector("#biliscript-reading-chat-input")?.value,
      userMessages: document.querySelectorAll(".chat-msg-user").length
    })`);
    check("overflow-repair-prefills-editable-draft", diagnostic.includes("宽度") &&
      draft.question?.includes("修复") && draft.userMessages === 1, { diagnostic, ...draft });
    await screenshot(page.cdp, path.join(OUT_DIR, "widget-repair.png"));
  } catch (error) {
    if (page?.cdp) await screenshot(page.cdp, path.join(OUT_DIR, "failure.png")).catch(() => {});
    check("scenario-unhandled-error", false, {
      message: String(error?.message || error),
      stack: String(error?.stack || "").slice(0, 600)
    });
  } finally {
    if (page?.cdp && !page.cdp.closed) {
      await cleanupPageMedia(page.cdp).catch(() => {});
    }
    if (tracker && browserCdp && !browserCdp.closed) {
      for (const item of tracker.activePages()) {
        await browserCdp.send("Target.closeTarget", { targetId: item.targetId }).catch(() => {});
      }
    }
    await teardown({ browser, cdps });
    evidence.profileRemoved = browser.profileRemoved ?? null;
    evidence.failed = checks.filter((c) => !c.ok).map((c) => c.name);
    evidence.ok = evidence.failed.length === 0 && checks.length >= 9;
    await writeEvidence(OUT_DIR, evidence);
    if (!evidence.ok) {
      process.exitCode = 1;
    }
  }
}

await main();
