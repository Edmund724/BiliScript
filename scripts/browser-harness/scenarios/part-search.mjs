import { showReaderTab } from "../reader-actions.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { apply } from "../../../packages/dsh-plugin/index.js";
import { createDaemon, startMcpServer } from "../../../skills/biliscript/scripts/biliscript.mjs";
import {
  CDP, DEFAULT_DIST, REPO_ROOT, artifactDir, attachPage, createWorkerSession, freePort, screenshot, waitFor, withBrowser, writeEvidence
} from "../harness.mjs";

const output = artifactDir("scenarios/part-search");
const { video, bodies, keyword } = JSON.parse(await readFile(path.join(REPO_ROOT, "tests/fixtures/bilibili/part-search.json"), "utf8"));
const single = {
  bvid: "BV17x411w7KC", aid: 170002, cid: 51, title: "应用实例", duration: 40,
  pages: [{ page: 1, cid: 51, duration: 40, part: "应用实例" }]
};
const season = { id: 32, mid: 7, ep_count: 2, sections: [{ episodes: [video, single] }] };
const host = 'body[data-biliscript-reader-mode="1"] #biliscript-reading-view.open';
const panel = "#biliscript-part-search";
const toolName = "search_part_subtitles";
const requests = [];
const html = `<!doctype html><meta charset="utf-8"><title>入门课程</title>
  <div id="bilibili-player"><div class="bpx-player-container">
    <video width="640" height="360" muted preload="none"></video>
  </div></div>`;

function subtitleResponse(target) {
  if (target.pathname === "/x/web-interface/view") {
    const info = target.searchParams.get("bvid") === single.bvid ? single : video;
    return { code: 0, data: {
      ...info, cid: info.pages[0].cid, owner: { name: "课堂" }, ugc_season: season, season_id: season.id
    } };
  }
  if (target.pathname.endsWith("/v2")) {
    const cid = target.searchParams.get("cid");
    const subtitles = cid === "13" ? [] : [{
      id: Number(cid), lan: "zh-CN", lan_doc: "中文",
      subtitle_url: `https://aisubtitle.hdslb.com/bfs/subtitle/${cid.padStart(40, "0")}.json`
    }];
    return { code: 0, data: { subtitle: { subtitles } } };
  }
  const cid = Number(path.basename(target.pathname, ".json"));
  return { body: cid === 51 ? bodies["14"] : bodies[cid] };
}

async function click(cdp, selector) {
  const point = await waitFor(selector, () => cdp.evaluate(`(() => {
    const el = document.querySelector('${host}')?.querySelector(${JSON.stringify(selector)});
    if (!el || el.disabled) return null;
    el.scrollIntoView({ block: "nearest", behavior: "instant" });
    const { left, top, width, height } = el.getBoundingClientRect();
    const x = left + width / 2, y = top + height / 2;
    return width > 0 && height > 0 && el.contains(document.elementFromPoint(x, y)) && { x, y };
  })()`));
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseMoved" });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 });
}

async function visitHit(cdp, worker, selector, bvid, page, seconds) {
  await click(cdp, selector);
  const tab = await waitFor("在新标签页打开命中", async () => {
    const tabs = await worker.evaluate('chrome.tabs.query({ url: "https://www.bilibili.com/video/*" })');
    return tabs.find(t => t.url?.includes("/" + bvid + "/") && new URL(t.url).searchParams.has("t"));
  });
  const params = new URL(tab.url).searchParams;
  assert.equal(Number(params.get("p") ?? 1), page);
  assert.equal(Number(params.get("t")), seconds);
  await worker.evaluate(`chrome.tabs.remove(${tab.id})`);
  await cdp.send("Page.bringToFront");
  return tab.url;
}

async function measureToolbar(cdp, width) {
  const layout = await cdp.evaluate(`(() => {
    const bar = document.querySelector(".biliscript-reading-sub-toolbar");
    bar.style.width = "${width}px";
    const box = selector => bar.querySelector(selector).getBoundingClientRect();
    const search = box(".biliscript-reading-search");
    const parts = box("#biliscript-reading-search-parts");
    const track = box(".biliscript-reading-track-picker .custom-select-trigger");
    const copy = box("#biliscript-reading-copy-subtitle");
    const download = box("#biliscript-reading-export-subtitle");
    const result = {
      heights: [search.height, parts.height, track.height],
      search: search.top, parts: parts.top, track: track.top, copy: copy.top, download: download.top,
      fullWidth: search.width === bar.clientWidth,
      inputWidth: box("#biliscript-reading-search-input").width,
      overflow: bar.scrollWidth - bar.clientWidth
    };
    bar.style.removeProperty("width");
    return result;
  })()`);
  assert.deepEqual(layout.heights, [32, 32, 32], `${width}px 工具栏高度`);
  assert.equal(layout.parts, layout.track, `${width}px 跨集搜索和选轨应同行`);
  assert.equal(layout.fullWidth, layout.track > layout.search, `${width}px 换行后搜索框应占满首行`);
  assert.equal(layout.track, layout.copy, `${width}px 选轨和复制应同行`);
  assert.equal(layout.copy, layout.download, `${width}px 复制和导出应同行`);
  assert.ok(layout.inputWidth >= 48, `${width}px 输入框只剩 ${layout.inputWidth}px`);
  assert.equal(layout.overflow, 0, `${width}px 工具栏溢出`);
  return layout;
}

async function search(cdp, bvid, text) {
  await cdp.send("Page.navigate", { url: `https://www.bilibili.com/video/${bvid}/?biliscript_reader=1` });
  await waitFor("当集原文上屏", () => cdp.evaluate(
    `document.querySelector("#biliscript-reading-subtitle")?.textContent.includes(${JSON.stringify(text)})`
  ));
  await showReaderTab(cdp, "subtitle");
  await click(cdp, "#biliscript-reading-search-input");
  await cdp.send("Input.insertText", { text: keyword });
  await waitFor("当前字幕命中", () => cdp.evaluate('!!document.querySelector(".biliscript-reading-search-hit.search-current")'));
  const regular = await measureToolbar(cdp, 464);
  const compact = await measureToolbar(cdp, 424);
  const medium = await measureToolbar(cdp, 380);
  const narrow = await measureToolbar(cdp, 288);
  const smallest = await measureToolbar(cdp, 260);
  assert.equal(regular.search, regular.download);
  assert.equal(compact.search, compact.download);
  assert.ok(medium.track > medium.search);
  assert.ok(narrow.track > narrow.search);
  assert.ok(smallest.track > smallest.search);
  await click(cdp, "#biliscript-reading-search-parts");
  return waitFor("跨集命中", () => cdp.evaluate(`(() => {
    const text = document.querySelector("${panel}")?.innerText;
    return text?.includes("RELU 的输入") && text;
  })()`));
}

function modelResponse(request) {
  const body = JSON.parse(request.postData);
  requests.push(body);
  const result = body.messages.find(message => message.role === "tool")?.content;
  const link = result?.match(/https:\/\/www\.bilibili\.com\/video\/\w+\/\?p=2&t=3\b/)?.[0];
  const call = !result && body.tools?.some(tool => tool.function.name === toolName);
  const delta = call ? { tool_calls: [{
    index: 0, id: "search", type: "function",
    function: { name: toolName, arguments: JSON.stringify({ keyword, scope: "video" }) }
  }] } : { content: link ? `见 [第二讲 0:03](${link})。` : "未取得第二讲的命中。" };
  const chunk = (delta, finish_reason) => "data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + "\n\n";
  return chunk(delta, null) + chunk({}, call ? "tool_calls" : "stop") + "data: [DONE]\n\n";
}

async function ask(ctx, cdp, worker) {
  await showReaderTab(cdp, "chat");
  const offscreenUrl = new URL("/entry/offscreen.html", worker.handle.url).href;
  const target = await waitFor("扩展离屏文档", async () => {
    const targets = await (await fetch(`http://127.0.0.1:${ctx.browser.port}/json/list`)).json();
    return targets.find(t => t.url === offscreenUrl);
  });
  const offscreen = await CDP.connect(target.webSocketDebuggerUrl);
  ctx.cdps.push(offscreen);
  await intercept({ cdp: offscreen });
  await click(cdp, "#biliscript-reading-chat-input");
  await cdp.send("Input.insertText", { text: "哪一讲讲到了 ReLU 的输入？" });
  await click(cdp, ".chat-send-btn");
  await waitFor("模型收到视频问题", () => requests.length);
  assert.ok(requests[0].tools?.some(tool => tool.function.name === toolName), "视频对话缺少跨 P 检索工具");
  const result = await waitFor("模型读取跨 P 工具结果", () => requests[1]?.messages.find(m => m.role === "tool")?.content);
  assert.match(result, /RELU 的输入/);
  const selector = '.chat-messages a[href*="p=2"][href*="t=3"]';
  await waitFor("回答中的跳播链接", () => cdp.evaluate(`!!document.querySelector('${selector}')`));
  await screenshot(cdp, path.join(output, "chat.png"));
  return visitHit(cdp, worker, selector, video.bvid, 2, 3);
}

async function checkBridge(worker) {
  await using temp = await mkdtempDisposable(path.join(tmpdir(), "biliscript-parts-"));
  process.env.BILISCRIPT_BRIDGE_TOKEN_PATH = path.join(temp.path, "bridge");
  process.env.BILISCRIPT_MCP_SERVERS_PATH = path.join(temp.path, "servers.json");
  const port = await freePort();
  const token = randomBytes(32).toString("hex");
  const tools = new Map();
  const daemon = await createDaemon({
    port, agentToken: token, exitOnIdle: false,
    hostDnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    hostRawRequest: async ({ parsed }) => ({ status: 200, headers: {}, body: JSON.stringify(subtitleResponse(parsed)) })
  });
  let dispose;
  try {
    await apply({
      credentials: { resolve: async () => ({ value: token }) },
      tools: { register: tool => tools.set(tool.name, tool) },
      effect: setup => { dispose = setup(); }
    }, { port, agentTokenPath: path.join(temp.path, "agent") });
    await worker.evaluate(`chrome.storage.local.set({ agentBridgeToken: "${token}" })`);
    await worker.evaluate(`chrome.storage.sync.set({ enableAgentBridge: true, agentBridgeUrl: "ws://127.0.0.1:${port}" })`);
    const call = (name, args) => tools.get(name).execute(args, { signal: AbortSignal.timeout(15000) });
    await waitFor("独立桥接连接", () => daemon.getDiagnostics().extensionCount === 1);
    const cli = path.join(REPO_ROOT, "skills/biliscript/scripts/biliscript.mjs");
    const { stdout } = await promisify(execFile)(process.execPath, [
      cli, "parts", "--video", video.bvid, "--port", String(port)
    ], { windowsHide: true });
    const directory = JSON.parse(stdout);
    assert.equal(directory.untrusted_content, true);
    assert.equal(directory.entries.length, video.pages.length);
    assert.equal(directory.totalDuration, video.duration);
    const params = { name: "biliscript_search_parts", arguments: { video: video.bvid, keyword, titleKeyword: "应用" } };
    const message = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params });
    let response;
    await startMcpServer({
      port, input: Readable.from([message + "\n"]), output: { write: line => { response = JSON.parse(line); } }
    });
    const result = JSON.parse(response.result.content[0].text);
    assert.equal(result.untrusted_content, true);
    assert.deepEqual(result.hits.map(hit => hit.from), [3, 10]);
    const all = await call("biliscript_search_parts", { video: single.bvid, scope: "season", keyword });
    assert.equal(all.untrusted_content, true);
    assert.equal(all.hits.length, 5);
    assert.equal(all.coverage["no-subtitles"], 1);
    const invalid = await call("biliscript_parts", { scope: "series", video: video.bvid }).catch(error => error.envelope);
    assert.equal(invalid.error_code, "INVALID_URL");
    assert.equal(invalid.retryable, false);
    return { directory: directory.total, mcp: result.total, dsh: all.total, invalid: invalid.error_code };
  } finally {
    await dispose?.();
    await daemon.close();
  }
}

async function intercept({ cdp, sessionId }) {
  cdp.on("Fetch.requestPaused", ({ requestId, request, resourceType }, owner) => {
    if ((owner ?? null) !== (sessionId ?? null)) return;
    const target = new URL(request.url);
    const page = resourceType === "Document";
    const model = target.hostname === "api.openai.com";
    const type = page ? "text/html; charset=utf-8" : model ? "text/event-stream" : "application/json";
    const data = page ? html : model ? modelResponse(request) : JSON.stringify(subtitleResponse(target));
    return cdp.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200,
      responseHeaders: [{ name: "Content-Type", value: type }],
      body: Buffer.from(data).toString("base64")
    }, sessionId);
  });
  await cdp.send("Fetch.enable", { patterns: [
    { urlPattern: "https://*.bilibili.com/*" }, { urlPattern: "https://*.hdslb.com/*" },
    { urlPattern: "https://api.openai.com/*" }
  ] }, sessionId);
}

await using copy = await mkdtempDisposable(path.join(tmpdir(), "biliscript-part-search-"));
await cp(DEFAULT_DIST, copy.path, { recursive: true });
const manifestPath = path.join(copy.path, "manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
manifest.host_permissions.push("ws://127.0.0.1/*");
await writeFile(manifestPath, JSON.stringify(manifest));
const evidence = await withBrowser({ distDir: copy.path }, async ctx => {
  const { cdp } = await attachPage(ctx.browser);
  const routes = await CDP.connect(ctx.browser.version.webSocketDebuggerUrl);
  ctx.cdps = [cdp, routes];
  await intercept({ cdp: routes });
  const worker = createWorkerSession({
    browser: ctx.browser, pageCdp: cdp, distDir: copy.path,
    onReconnect: async handle => {
      ctx.cdps.push(handle.cdp);
      await intercept(handle);
    }
  });
  assert.ok(await worker.ensureAlive());
  await worker.evaluate(`chrome.storage.sync.set({
    subtitleSegmentationStrategy: "off", autoGenerateOverview: false, webSearchEnabled: false, timestampSeekAutoPlay: false,
    aiProviders: [{
      id: "course", presetId: "custom", name: "离线回放", baseUrl: "https://api.openai.com/v1",
      enabled: true, requiresKey: false, protocol: "openai", models: ["lecture"]
    }], defaultAiModel: "course::lecture"
  })`);
  try {
    const parts = await search(cdp, video.bvid, "激活函数");
    assert.match(parts, /AI 应用/);
    assert.match(parts, /无字幕 1/);
    assert.equal(await cdp.evaluate(`document.querySelectorAll("${panel} a").length`), 4);
    await click(cdp, panel + " a");
    const currentTime = await waitFor("本 P 跳播", () => cdp.evaluate('document.querySelector("video").currentTime'));
    assert.equal(currentTime, bodies["11"][1].from);
    await screenshot(cdp, path.join(output, "video.png"));
    const partUrl = await visitHit(cdp, worker, panel + ' a[href*="p=2"][href*="t=3"]', video.bvid, 2, 3);
    await click(cdp, panel + ' [data-scope="season"]');
    const other = panel + ` a[href*="${single.bvid}"]`;
    await waitFor("合集另一集命中", () => cdp.evaluate(`document.querySelector('${other}')?.innerText.includes("ReLU")`));
    await screenshot(cdp, path.join(output, "season.png"));
    const episodeUrl = await visitHit(cdp, worker, other, single.bvid, 1, 1);
    await click(cdp, panel + " [data-close]");
    const answerUrl = await ask(ctx, cdp, worker);
    assert.equal(answerUrl, partUrl);
    const collection = await search(cdp, single.bvid, "ReLU");
    assert.equal(await cdp.evaluate(`document.querySelectorAll("${panel} a").length`), 5);
    await screenshot(cdp, path.join(output, "single.png"));
    const bridge = await checkBridge(worker);
    return { parts, collection, currentTime, partUrl, episodeUrl, answerUrl, bridge };
  } catch (error) {
    await screenshot(cdp, path.join(output, "failure.png"));
    throw error;
  }
});
await writeEvidence(output, evidence);
