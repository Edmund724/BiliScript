import path from "node:path";
import { readFileSync } from "node:fs";
import {
  CDP, REPO_ROOT, artifactDir, attachPage, createWorkerSession, log, screenshot, waitFor, withBrowser, writeEvidence
} from "../harness.mjs";

const out = artifactDir(path.join("scenarios", "browser-video"));
const checks = [];
const root = path.join(REPO_ROOT, "tests/fixtures/bilibili/bilingual-walkthrough");
const read = file => JSON.parse(readFileSync(path.join(root, file), "utf8"));
const bundle = read("bundles.json").BV1mAam6tEL8;
const { aid, bvid, cid, subtitle } = bundle.data;
const url = "https://www.bilibili.com/video/" + bvid + "/?p=1";
const text = read("bodies.json")[bvid + "-zh"];
const view = { code: 0, data: { aid, bvid, cid, title: "浏览器操作验收", owner: { name: "fixture" },
  duration: 461, pages: [{ cid, page: 1, part: "视频", duration: 461 }] } };
const html = `<!doctype html><meta charset="utf-8"><title>测试视频</title>
  <style>.player{position:relative;width:900px;height:480px;margin:24px}video{width:100%;height:100%}
  .controls{position:absolute;right:12px;bottom:12px;display:flex;gap:8px;z-index:2}</style>
  <p>VIDEO_PAGE_BODY</p><button id="save" onclick="this.dataset.saved='yes'">加入片单</button>
  <div id="playerWrap"><div id="bilibili-player">
  <div class="bpx-player-container player"><div class="bpx-player-video-wrap"><video preload="none"></video></div>
  <div class="bpx-player-control-bottom-right controls"><button class="bpx-player-ctrl-quality">1080P</button></div></div>
  </div></div><div id="arc_toolbar_report"><div class="video-toolbar-right"><span class="video-complaint">稿件举报</span></div></div>`;
const tools = [
  ["snapshot", () => ({})],
  ["interact", text => ({action:"click",ref:/\[(e\d+)\] click 加入片单/.exec(text)?.[1]})],
  ["search", () => ({page:"youtube", query:"VIDEO_SEARCH_WORD"})]
];
const requests = [];
let quickRequest;
function completion(body) {
  const browsing = JSON.stringify(body.messages).includes("查阅本页，在 YouTube");
  if (!browsing) quickRequest = body;
  const action = browsing && tools[requests.length];
  if (browsing) requests.push(body);
  const delta = action ? {tool_calls:[{index:0,id:"browse_" + requests.length,type:"function",
    function:{name:"browser_" + action[0],arguments:JSON.stringify(action[1](body.messages.at(-1).content))}}]} : {content:browsing ? "已在视频旁完成查阅 [1] [2]" : "快捷总结完成"};
  const block = (delta, finish_reason) => "data: " + JSON.stringify({choices:[{index:0, delta, finish_reason}]}) + "\n\n";
  return block(delta, null) + block({}, action ? "tool_calls" : "stop") + "data: [DONE]\n\n";
}

async function fixtures(cdp) {
  const patterns = ["www.bilibili.com/video/*", "api.bilibili.com/*", "aisubtitle.hdslb.com/*", "api.openai.com/*", "www.youtube.com/*"];
  await cdp.send("Fetch.enable", { patterns: patterns.map(s => ({ urlPattern: "https://" + s })) });
  cdp.on("Fetch.requestPaused", ({ request, requestId }) => {
    const reply = (type, data) => cdp.send("Fetch.fulfillRequest", {
      requestId, responseCode:200, responseHeaders:[{name:"Content-Type",value:type}],
      body:Buffer.from(data).toString("base64")
    }).catch(() => {});
    const json = data => reply("application/json", JSON.stringify(data));
    const u = new URL(request.url);
    if (u.hostname === "www.bilibili.com") return reply("text/html; charset=utf-8", html);
    if (u.pathname.includes("/web-interface/view")) return json(view);
    if (/\/player\/(?:wbi\/)?v2/.test(u.pathname)) return json({...bundle, data:{...bundle.data,
      subtitle:{...subtitle, subtitles:subtitle.subtitles.slice(0,1)}}});
    if (u.hostname === "aisubtitle.hdslb.com") return json(text);
    if (u.pathname === "/results" && u.searchParams.get("search_query") === "VIDEO_SEARCH_WORD") {
      return reply("text/html; charset=utf-8", "<title>视频检索</title><main>YOUTUBE_RESULT</main>");
    }
    if (u.pathname.includes("/chat/completions")) return reply("text/event-stream", completion(JSON.parse(request.postData)));
    return json({code:0, data:{}});
  });
}

async function click(cdp, selector) {
  const point = await waitFor("命中 " + selector, () => cdp.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el || el.disabled) return null;
    const r = el.getBoundingClientRect(), x = r.x + r.width/2, y = r.y + r.height/2;
    return r.width && r.height && el.contains(document.elementFromPoint(x,y)) && {x,y};
  })()`), {timeoutMs:8000});
  await cdp.send("Input.dispatchMouseEvent", { type:"mouseMoved", ...point });
  await cdp.send("Input.dispatchMouseEvent", { type:"mousePressed", button:"left", clickCount:1, ...point });
  await cdp.send("Input.dispatchMouseEvent", { type:"mouseReleased", button:"left", clickCount:1, ...point });
}

function check(name, ok) {
  checks.push({name, ok:Boolean(ok)});
  log((ok ? "PASS " : "FAIL ") + name);
  if (!ok) throw new Error(name);
}

await withBrowser({ muted:true }, async ctx => {
  const {cdp} = await attachPage(ctx.browser);
  const worker = createWorkerSession({pageCdp:cdp,browser:ctx.browser});
  await worker.ensureAlive();
  const browser = await CDP.connect(ctx.browser.version.webSocketDebuggerUrl);
  ctx.cdps = [cdp, browser, worker.handle.cdp];
  try {
    await fixtures(browser);
    await worker.evaluate(`chrome.storage.sync.set({enablePlayerAiQuickAction:true,autoOpenReader:false,
      autoGenerateOverview:false,asrAutoFallback:false,webSearchEnabled:false,aiProviders:[{id:"browser-model",
        presetId:"custom",name:"本地验收",baseUrl:"https://api.openai.com/v1",enabled:true,requiresKey:false,
        protocol:"openai",models:["browser-test"]}],defaultAiModel:"browser-model::browser-test"})`);
    await cdp.send("Page.navigate", {url});
    await waitFor("播放器快捷入口", () => cdp.evaluate('!!document.querySelector("#biliscript-player-ai-quick-action")'));
    await cdp.send("Input.dispatchMouseEvent", {type:"mouseMoved", x:360,y:245});
    await click(cdp, "#biliscript-player-ai-quick-action");
    await waitFor("真实文摘宿主", () => cdp.evaluate('document.body.dataset.biliscriptReaderMode === "1"'));
    await waitFor("快捷总结完成", () => cdp.evaluate('document.querySelector(".chat-msg-assistant")?.innerText.includes("快捷总结完成")'));
    check("未给视频快捷总结开放浏览器", !quickRequest.tools?.some(t => t.function.name.startsWith("browser_")));
    await click(cdp, ".chat-tools-btn");
    await click(cdp, "#biliscript-reading-chat-browser-pill");
    await click(cdp, ".chat-tools-btn");
    const initialPage = await cdp.evaluate('window.originalVideo = document.querySelector("video"); location.href');
    const confirmations = [];
    await cdp.send("Page.enable");
    cdp.on("Page.javascriptDialogOpening", ({message}) => {
      confirmations.push(message);
      void cdp.send("Page.handleJavaScriptDialog", {accept:false});
    });
    await click(cdp, "#biliscript-reading-chat-input");
    await cdp.send("Input.insertText", {text:"查阅本页，在 YouTube 搜索相关视频"});
    await click(cdp, "#biliscript-reading-chat-send-btn");
    await waitFor("查阅完成", () => cdp.evaluate('document.querySelector("#biliscript-reading-chat-messages")?.innerText.includes("已在视频旁完成查阅")'));
    check("视频问答同时保留视频专用工具和浏览器操作", ["browser_snapshot","browser_search","open_video"].every(
      name => requests[0]?.tools?.some(t => t.function.name === name)));
    check("模型只读取宿主网页内容", requests[1]?.messages.at(-1).content.includes("VIDEO_PAGE_BODY") &&
      !requests[1].messages.at(-1).content.includes("查阅本页，在 YouTube"));
    check("页内视频问答通过原生对话框确认，拒绝后不执行", confirmations.length === 1 &&
      confirmations[0].includes("加入片单") && confirmations[0].includes("www.bilibili.com") &&
      requests[2]?.messages.at(-1).content.includes("拒绝") && await cdp.evaluate('!document.querySelector("#save").dataset.saved'));
    check("后台检索 YouTube 并读回结果", requests[3]?.messages.at(-1).content.includes("YOUTUBE_RESULT"));
    check("原视频地址与播放器保留", await cdp.evaluate(`location.href === ${JSON.stringify(initialPage)} &&
      !!window.originalVideo && document.querySelector("video") === window.originalVideo`));
    await waitFor("回收检索页", () => worker.evaluate('chrome.tabs.query({url:"https://www.youtube.com/*"}).then(t=>!t.length)'));
    const sourceButton = ".chat-msg-actions .chat-sources-button";
    await waitFor("来源入口", () => cdp.evaluate(`!!document.querySelector("${sourceButton}")`));
    check("来源独占一行，下一行操作按钮靠左排列", await cdp.evaluate(`(() => {
      const source = document.querySelector("${sourceButton}");
      const bar = source.closest(".chat-msg-actions");
      const first = bar.querySelector(".chat-msg-action-btn").getBoundingClientRect();
      return source.getBoundingClientRect().bottom <= first.top && Math.abs(first.left - bar.getBoundingClientRect().left) < 1;
    })()`));
    await screenshot(cdp, path.join(out, "source-actions.png"));
    await click(cdp, sourceButton);
    await waitFor("展开来源", () => cdp.evaluate('!document.querySelector(".chat-sources-sheet").getAnimations().length'));
    const links = await cdp.evaluate(`[...document.querySelectorAll(".chat-sources-sheet a.chat-search-source-row")].map(row =>
      ({href: row.href, index: row.querySelector(".chat-source-indices").textContent}))`);
    check("视频问答按编号展示两站来源，保留分 P 并移除阅读模式参数", links.length === 2 && links[0].href === url && links[0].index === "1" &&
      links[1].href === "https://www.youtube.com/results" && links[1].index === "2");
    await screenshot(cdp,path.join(out,"video.png"));
    await click(cdp, '.chat-sources-sheet a[href="https://www.youtube.com/results"]');
    await waitFor("打开脱敏后的来源链接", () => worker.evaluate('chrome.tabs.query({url:"https://www.youtube.com/results"}).then(t=>t.length===1)'));
    await waitFor("点击来源后收起面板", () => cdp.evaluate('!document.querySelector(".chat-sources-sheet")'));
  } catch(error) {
    await screenshot(cdp,path.join(out,"failure.png")).catch(() => {});
    log(JSON.stringify(requests.map(r=>r.messages.at(-1)?.content?.slice(-180))));
    throw error;
  } finally {
    await writeEvidence(out,{ checks });
  }
});
