import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  CDP, REPO_ROOT, artifactDir, attachPage, createWorkerSession, log, screenshot, waitFor, withBrowser, writeEvidence
} from "../harness.mjs";

const out = artifactDir("scenarios/collection-actions");
const foldersUrl = "https://space.bilibili.com/1024/favlist?fid=55&ftype=create";
const fixture = path.join(REPO_ROOT, "tests/fixtures/bilibili/bilingual-walkthrough/bundles.json");
const bundle = JSON.parse(await readFile(fixture, "utf8")).BV1mAam6tEL8;
const owner = { mid: 1024, name: "课程作者" };
const makeVideo = (bvid, aid, title, cid, videos = 1) => ({
  bvid, aid, title, cid, owner, videos, duration: 45 * videos,
  pages: Array.from({ length: videos }, (_, i) => ({ cid: cid + i, page: i + 1, duration: 45, part: title + "第" + (i + 1) + "讲" }))
});
const course = makeVideo("BV1xx411c7mD", 170001, "课程", 11, 2);
const example = makeVideo("BV17x411w7KC", 170002, "实例", 51);
const other = makeVideo("BV1FyHn6JE86", 170003, "未选择的课程", 61);
const current = makeVideo(bundle.data.bvid, bundle.data.aid, "正在播放", bundle.data.cid);
const videoUrl = "https://www.bilibili.com/video/" + current.bvid + "/?biliscript_reader=1";
const part2 = course.bvid + ":12";
const single = example.bvid + ":51";
const review = "dialog.biliscript-collection-review[open]";
const submit = review + " button[data-collection-submit]";
const picker = "dialog.biliscript-collection-picker[open]";

function renderFolder(pages) {
  const toolbar = document.querySelector(".fav-list-header-filter");
  toolbar.remove();
  document.querySelector(".favlist-info-batch").onclick = () => document.querySelector(".fav-list-header").append(toolbar);
  const list = document.querySelector(".items");
  const count = toolbar.querySelector(".selected");
  const all = toolbar.querySelector("#all");
  const selected = new Set();
  let visible = pages[0];
  const paint = () => {
    count.textContent = "已选择" + selected.size + "个视频";
    for (const node of list.children) {
      node.querySelector(".bili-card-checkbox").classList.toggle("bili-card-checkbox--checked", selected.has(node.dataset.id));
    }
  };
  function show(entries) {
    visible = entries;
    list.replaceChildren(...entries.map(id => {
      const item = document.createElement("div");
      item.className = "items__item";
      item.dataset.id = id;
      const box = document.createElement("button");
      box.className = "bili-card-checkbox bili-card-checkbox--visible";
      box.textContent = "勾选";
      box.onclick = () => {
        if (selected.has(id)) selected.delete(id);
        else selected.add(id);
        all.checked = selected.size === visible.length;
        paint();
      };
      const video = document.createElement("a");
      video.href = "https://www.bilibili.com/video/" + id;
      video.textContent = id;
      item.append(box, video);
      return item;
    }));
    paint();
  }
  all.onchange = () => {
    selected.clear();
    if (all.checked) visible.forEach(id => selected.add(id));
    paint();
  };
  for (const button of document.querySelectorAll("[data-page]")) {
    button.onclick = () => {
      document.querySelector("[aria-current]").removeAttribute("aria-current");
      button.setAttribute("aria-current", "page");
      const next = Number(button.dataset.page);
      requestAnimationFrame(() => requestAnimationFrame(() => show(next === 1 ? pages[0].toReversed() : pages[1])));
    };
  }
  show(visible);
}

const space = `<!doctype html><meta charset="utf-8"><title>个人收藏夹</title>
<style>body{margin:80px}.fav-list-header-filter,.fav-list-header-filter__right{display:flex;gap:16px;align-items:center}
button,.items__item{padding:10px}.bili-card-checkbox--checked{background:#00aeec}</style>
<div id="app"><main class="fav-list-main"><button class="favlist-info-batch">批量操作</button>
<div class="fav-list-header"><div class="fav-list-header-filter">
<div class="fav-list-header-filter__left"><label><input id="all" type="checkbox">全选</label><span class="selected"></span></div>
<div class="fav-list-header-filter__right"><button>复制至</button><button>移动至</button></div></div></div>
<div class="items"></div><div class="card-pagenation">
<button data-page="1" aria-current="page">1</button><button data-page="2">2</button></div></main></div>
<script>(${renderFolder})(${JSON.stringify([[course.bvid,current.bvid],[other.bvid,example.bvid]])})</script>`;

const playback = '<!doctype html><meta charset="utf-8"><title>正在播放</title><div class="bpx-player-container"><video muted></video></div>';
const allVideos = [course, other, current, example];
const folderItems = [course, ...Array.from({ length: 19 }, (_, i) =>
  makeVideo("BV1x" + String(10000000 + i), 200010 + i, "练习" + i, 100 + i)), example];
const folder = { id: 55, title: "课程资料", media_count: folderItems.length };
const marker = cid => "课程字幕标识" + cid;
const models = [];
const writes = [];

function response(url) {
  const { pathname, searchParams } = url;
  const byCid = Number(searchParams.get("cid"));
  if (pathname === "/x/web-interface/nav") return { isLogin: true, mid: 1024, uname: "学习者" };
  if (pathname === "/x/v3/fav/folder/created/list-all") return { list: [folder] };
  if (pathname === "/x/v3/fav/folder/collected/list") return { list: [], count: 0, has_more: false };
  if (pathname === "/x/v3/fav/resource/list") {
    const pn = Number(searchParams.get("pn"));
    const ps = Number(searchParams.get("ps"));
    const medias = folderItems.slice((pn - 1) * ps, pn * ps).map(v =>
      ({ ...v, id: v.aid, page: v.videos, upper: owner, attr: 0 }));
    return { info: folder, medias, has_more: pn * ps < folderItems.length };
  }
  if (pathname === "/x/v2/history/toview/web") return { list: [course, example] };
  if (pathname === "/x/web-interface/view") {
    return allVideos.find(v => v.bvid === searchParams.get("bvid") || v.aid === Number(searchParams.get("aid")));
  }
  if (pathname.endsWith("/v2")) {
    const v = allVideos.find(v => v.pages.some(p => p.cid === byCid));
    const trackUrl = "https://aisubtitle.hdslb.com/bfs/ai_subtitle/" + byCid + ".json";
    const track = { ...bundle.data.subtitle.subtitles[0], subtitle_url: trackUrl, subtitle_url_v2: trackUrl };
    return { ...bundle.data, cid: byCid, aid: v?.aid, bvid: v?.bvid, login_mid: 1024,
      subtitle: { ...bundle.data.subtitle, subtitles: [track] } };
  }
  return {};
}

async function intercept({ cdp, sessionId }) {
  cdp.on("Fetch.requestPaused", ({ requestId, request }, sid) => {
    if ((sid ?? null) !== (sessionId ?? null)) return;
    const send = (value, type = "application/json") => cdp.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200, responseHeaders: [
        { name: "Content-Type", value: type + "; charset=utf-8" },
        { name: "Access-Control-Allow-Origin", value: request.headers.Origin || "https://www.bilibili.com" },
        { name: "Access-Control-Allow-Credentials", value: "true" }
      ], body: Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64")
    }, sessionId).catch(() => {});
    const u = new URL(request.url);
    if (u.hostname === "space.bilibili.com") return send(space, "text/html");
    if (u.hostname === "www.bilibili.com" && u.pathname.startsWith("/video/")) return send(playback, "text/html");
    if (u.hostname === "aisubtitle.hdslb.com") {
      return send({ body: [{ from: 0, to: 45, content: marker(path.basename(u.pathname, ".json")) }] });
    }
    if (u.pathname.endsWith("/chat/completions")) {
      const ids = [11, 12, 51, 61].filter(cid => request.postData?.includes(marker(cid)));
      models.push(ids);
      const data = { choices: [{ index: 0, delta: { content: "已总结课程" + ids.join(",") }, finish_reason: "stop" }] };
      return send("data: " + JSON.stringify(data) + "\n\ndata: [DONE]\n\n", "text/event-stream");
    }
    if (request.method !== "GET" && request.method !== "OPTIONS") writes.push(u.pathname);
    return send({ code: 0, data: response(u) });
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "https://*/*" }] }, sessionId);
}

function surface(cdp, mode) {
  const read = expression => cdp.evaluate(`(() => {
    const frame = ${mode === "popup" ? "document.querySelector('iframe.general-chat-frame')" : "null"};
    const d = ${mode === "popup" ? "frame?.contentDocument" : "document"};
    if (!d || (${mode !== "space"} && d.body?.dataset.biliscriptReaderMode !== "1")) return null;
    return (${expression});
  })()`);
  const click = async selector => {
    let last;
    const point = await waitFor("命中 " + selector, async () => {
      const next = await read(`(() => {
        const el = d.querySelector(${JSON.stringify(selector)});
        if (!el || el.disabled) return null;
        el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
        const r = el.getBoundingClientRect(), f = frame?.getBoundingClientRect();
        const x = r.x + r.width / 2, y = r.y + r.height / 2;
        const target = { x: x + (f?.x || 0), y: y + (f?.y || 0) };
        if (!r.width || !r.height || !el.contains(d.elementFromPoint(x, y))) return null;
        return !frame || document.elementFromPoint(target.x, target.y) === frame ? target : null;
      })()`);
      const stable = next && next.x === last?.x && next.y === last?.y;
      last = next;
      return stable && next;
    });
    await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseMoved" });
    await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", buttons: 1, clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 });
  };
  return { click, read, screenshot: name => screenshot(cdp, path.join(out, name + ".png")) };
}

async function popupTarget(ctx, extensionId) {
  const target = await waitFor("打开一次性收藏夹操作窗口", async () => {
    const targets = await (await fetch(`http://127.0.0.1:${ctx.browser.port}/json/list`)).json();
    return targets.find(t => t.type === "page" && t.url.startsWith(`chrome-extension://${extensionId}/side-panel.html?general=1&collection=`));
  });
  const panel = await CDP.connect(target.webSocketDebuggerUrl);
  ctx.cdps.push(panel);
  await panel.send("Page.bringToFront");
  return { panel, target };
}

async function sharedParts(ui) {
  const rows = await waitFor("多 P 和单集已展开", () => ui.read(`(() => {
    const rows = [...d.querySelectorAll("${review} input[data-collection-part]")];
    return rows.length >= 3 && rows.map(el => [el.dataset.collectionPart, el.checked]).sort();
  })()`));
  assert.deepEqual(rows, [[course.bvid + ":11", false], [part2, false], [single, true]].sort());
  await ui.click(`${review} input[data-collection-part="${part2}"]`);
  return rows;
}

async function nativeSelection(ui) {
  async function select(selector, count) {
    await ui.click(selector);
    await waitFor("原生已选 " + count, () => ui.read(`
      d.querySelector(".selected")?.textContent === "已选择${count}个视频" &&
      !d.querySelector("#biliscript-fav-status")?.textContent &&
      d.querySelector("#biliscript-fav-toggle")?.disabled === ${count === 0}`));
  }
  const card = video => `[data-id="${video.bvid}"] .bili-card-checkbox`;
  await ui.click(".favlist-info-batch");
  await waitFor("收藏夹注入入口", () => ui.read('!!d.querySelector("#biliscript-fav-toggle")'));
  await select(card(course), 1);
  await ui.click('[data-page="2"]');
  await select(card(other), 2);
  await ui.click('[data-page="1"]');
  await select(card(course), 1);
  await select("#all", 2);
  await ui.click('[data-page="2"]');
  await waitFor("全选后第二页出现，原选中项已清空", () => ui.read(`!!d.querySelector('${card(other)}:not(.bili-card-checkbox--checked)')`));
  await select("#all", 0);
  await select(card(other), 1);
  await ui.click('[data-page="1"]');
  await waitFor("新一页卡片准备就绪", () => ui.read(`!!d.querySelector('${card(course)}')`));
  await select("#all", 2);
  await select(card(current), 1);
  await ui.click('[data-page="2"]');
  await select(card(example), 2);
  await ui.click("#biliscript-fav-toggle");
  await ui.screenshot("native");
  await ui.click('#biliscript-fav-menu [data-fav-action="ask"]');
}

async function chooseFolder(ui) {
  await ui.click("#biliscript-reading-chat-more-btn");
  await ui.click("#biliscript-reading-chat-batch-btn");
  await ui.click('[data-batch-source="folders"]');
  await waitFor("按来源分组展示收藏夹", () => ui.read(
    `d.querySelector('${picker} .custom-select-group-label')?.textContent === "我创建的收藏夹"`));
  await ui.click(picker + " .collection-order .custom-select-trigger");
  await ui.click(picker + ' .collection-order [data-value="pubtime"]');
  assert.equal(await ui.read(`d.querySelector('${picker} [data-collection-order]').value`), "pubtime");
  await ui.click(`${picker} input[data-collection-video="${course.bvid}"]`);
  await ui.click(picker + " [data-collection-next]");
  await ui.click(`${picker} input[data-collection-video="${example.bvid}"]`);
  await ui.screenshot("picker");
  await ui.click(picker + " [data-collection-continue]");
  const rows = await sharedParts(ui);
  await ui.click(`${review} input[data-collection-part="${single}"]`);
  return rows;
}

async function verifyExport(ui, action, downloads) {
  await ui.click(`${review} [data-collection-action="${action}"]`);
  const offset = downloads.length;
  await ui.click(submit);
  await waitFor(action + " 导出完成", () => ui.read(
    `d.querySelector("${review} [data-collection-result]")?.textContent.includes("已导出")`));
  const guid = await waitFor(action + " 下载完成", () => downloads[offset]);
  const file = await readFile(path.join(out, "downloads", guid), "utf8");
  assert.doesNotMatch(file, /课程字幕标识11|课程字幕标识51|已总结课程11|已总结课程51/);
  return file;
}

async function verifyArchive(ui, downloads) {
  await ui.click(`${review} input[data-collection-part="${single}"]`);
  await ui.click(review + ' [data-collection-action="subtitles"]');
  await ui.click(review + " [data-subtitles] .custom-select-trigger");
  await ui.click(review + ' [data-subtitles] [data-value="srt"]');
  await ui.click(submit);
  const guid = await waitFor("多份字幕下载完成", () => downloads[2]);
  const zip = await readFile(path.join(out, "downloads", guid));
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  assert.equal(zip.readUInt16LE(zip.length - 12), 2);
  assert.equal(zip.readUInt32LE(zip.readUInt32LE(zip.length - 6)), 0x02014b50);
  assert.match(zip.toString(), /课程字幕标识12/);
  assert.match(zip.toString(), /课程字幕标识51/);
  assert.match(zip.toString(), /\.srt/);
  assert.doesNotMatch(zip.toString(), /课程字幕标识11/);
}

async function askWatchLater(ui, cdp) {
  await ui.click(review + " [data-close]");
  await ui.click("#biliscript-reading-chat-input");
  await cdp.send("Input.insertText", { text: "比较课程 @" });
  await ui.click('[data-mention-id="watchlater"]');
  await ui.click(`${picker} input[data-collection-video="${example.bvid}"]`);
  await ui.click(picker + " [data-collection-continue]");
  await ui.click(submit);
  await waitFor("引用稍后再看选中的视频", () => ui.read(
    `!!d.querySelector('.chat-mention-pill[data-mention-id="collection:${example.bvid}?p=1"]')`));
  assert.equal(await ui.read('d.querySelector("#biliscript-reading-chat-input").value.trim()'), "比较课程");
  assert.deepEqual(models, [[12]]);
  await ui.screenshot("mention");
  await ui.click("#biliscript-reading-chat-send-btn");
  await waitFor("发送后读取所选引用的字幕", () => models[1]?.includes(51));
  assert.equal(models[1].includes(11), false);
}

const evidence = await withBrowser({ muted: true }, async ctx => {
  const { cdp } = await attachPage(ctx.browser);
  const browser = await CDP.connect(ctx.browser.version.webSocketDebuggerUrl);
  ctx.cdps = [cdp, browser];
  const worker = createWorkerSession({
    browser: ctx.browser, pageCdp: cdp, onReconnect: async handle => {
      ctx.cdps.push(handle.cdp);
      await intercept(handle);
    }
  });
  await intercept({ cdp: browser });
  assert.ok(await worker.ensureAlive());
  const extensionId = await worker.evaluate("chrome.runtime.id");
  const downloads = [];
  browser.on("Browser.downloadProgress", event => {
    if (event.state === "completed") downloads.push(event.guid);
  });
  const downloadPath = path.join(out, "downloads");
  await mkdir(downloadPath, { recursive: true });
  await browser.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath, eventsEnabled: true });
  await worker.evaluate(`chrome.storage.sync.set({
    autoGenerateOverview: false, autoGenerateQuestions: false, asrAutoFallback: "manual", webSearchEnabled: false,
    aiProviders: [{id: "batch", presetId: "custom", name: "本地验收", baseUrl: "https://api.openai.com/v1",
      enabled: true, requiresKey: false, protocol: "openai", models: ["batch-test"]}],
    defaultAiModel: "batch::batch-test"
  })`);
  let ui = surface(cdp, "space");
  try {
    await cdp.send("Page.navigate", { url: foldersUrl });
    await nativeSelection(ui);
    const { panel, target } = await popupTarget(ctx, extensionId);
    ui = surface(panel, "popup");
    const selected = await sharedParts(ui);
    await ui.screenshot("popup");
    await ui.click(submit);
    const draft = await waitFor("通用对话以可移除引用预填多 P 草稿", () => ui.read(`(() => {
      const refs = [...d.querySelectorAll(".chat-mention-pill")];
      return refs.length === 2 && refs.map(el => el.dataset.mentionId).sort();
    })()`));
    assert.deepEqual(draft, ["collection:" + course.bvid + "?p=2", "collection:" + example.bvid + "?p=1"].sort());
    assert.equal(await ui.read('d.querySelector("#biliscript-reading-chat-input").value'), "");
    await ui.click(`[data-mention-id="collection:${course.bvid}?p=2"] .chat-mention-pill-remove`);
    await waitFor("移除一项后保留另一项", () => ui.read(`
      d.querySelectorAll(".chat-mention-pill").length === 1 &&
      d.querySelector(".chat-mention-pill")?.dataset.mentionId === "collection:${example.bvid}?p=1"`));
    assert.deepEqual(models, []);
    await browser.send("Target.closeTarget", { targetId: target.id });
    await cdp.send("Page.bringToFront");
    await cdp.send("Page.navigate", { url: videoUrl });
    ui = surface(cdp, "reader");
    await waitFor("视频页默认打开对话", () => ui.read('d.querySelector("#biliscript-reading-script-panel")?.dataset.activeTab === "chat"'));
    assert.deepEqual(await chooseFolder(ui), selected);
    await ui.click(review + ' [data-collection-action="summary"]');
    assert.equal(await ui.read(`d.querySelector('${review} [data-subtitles]').getClientRects().length`), 0);
    await ui.screenshot("summary");
    await ui.click(submit);
    await waitFor("只总结勾选的第二讲", () => ui.read('d.querySelector(".chat-batch-bar")?.dataset.state === "completed"'));
    assert.deepEqual(models, [[12]]);
    await ui.click('[data-batch-bar-action="dismiss"]');
    await chooseFolder(ui);
    assert.match(await verifyExport(ui, "subtitles", downloads), /课程字幕标识12/);
    assert.match(await verifyExport(ui, "notes", downloads), /已总结课程12/);
    await ui.screenshot("exports");
    await verifyArchive(ui, downloads);
    assert.deepEqual(models, [[12]]);
    await askWatchLater(ui, cdp);
    assert.deepEqual(writes, []);
    assert.equal(downloads.length, 3);
    return { selected, draft, models, downloads: downloads.length, writes };
  } catch (error) {
    await ui.screenshot("failure").catch(() => {});
    log(JSON.stringify({ models, writes, state: await ui.read(
      'd.querySelector("dialog[open], #biliscript-fav-status, .chat-batch-bar")?.innerText.slice(0,400)'
    ).catch(() => null) }));
    throw error;
  }
});
await writeEvidence(out, evidence);
