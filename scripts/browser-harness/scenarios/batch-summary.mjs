import { showReaderTab } from "../reader-actions.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CDP, REPO_ROOT, artifactDir, attachPage, createWorkerSession, log, screenshot, waitFor, withBrowser, writeEvidence
} from "../harness.mjs";

const out = artifactDir("scenarios/batch-summary");
const fixture = path.join(REPO_ROOT, "tests/fixtures/bilibili/bilingual-walkthrough/bundles.json");
const bundle = JSON.parse(readFileSync(fixture, "utf8")).BV1mAam6tEL8;
const { aid, bvid, cid } = bundle.data;
const url = `https://www.bilibili.com/video/${bvid}/?biliscript_reader=1`;
const pages = ["当前视频", "第二讲", "第三讲"].map((part, i) => ({ cid: cid + i, page: i + 1, part, duration: 45 }));
const view = { code: 0, data: { aid, bvid, cid, title: "批量总结播放测试", owner: { mid: 1024, name: "课程" },
  duration: 135, videos: 3, pages,
  ugc_season: { id: 800, ep_count: 1, sections: [{ episodes: [
    { aid, bvid, title: "合集中课程", arc: { duration: 135, videos: 3 }, pages }
  ] }] } } };
const html = `<!doctype html><meta charset="utf-8"><title>批量总结播放测试</title>
  <div class="bpx-player-container"><video width="640" height="360" muted></video></div>
  <script>
    const frame = document.createElement("canvas");
    const stream = frame.captureStream(0);
    const video = document.querySelector("video");
    let pauses = 0;
    async function playVideo() {
      video.muted = true;
      video.srcObject = stream;
      frame.getContext("2d").fillRect(0, 0, 30, 30);
      stream.getVideoTracks()[0].requestFrame();
      await video.play();
      video.addEventListener("pause", () => { pauses++; });
    }
    function disposeVideo() {
      video.pause();
      stream.getTracks().forEach(track => track.stop());
      video.srcObject = null;
    }
  </script>`;

async function click(cdp, selector) {
  let previous;
  const point = await waitFor(selector, async () => {
    const next = await cdp.evaluate(`(() => {
      if (document.body?.dataset.biliscriptReaderMode !== "1") return null;
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || el.disabled) return null;
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      const rect = el.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      return rect.width && rect.height && el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    })()`);
    const stable = next && next.x === previous?.x && next.y === previous?.y;
    previous = next;
    return stable && next;
  });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseMoved" });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", buttons: 1, clickCount: 1 });
}

async function fixtures(browser) {
  const requests = [];
  const second = Promise.withResolvers();
  const third = Promise.withResolvers();
  let unavailable = true;
  async function attach({ cdp: browser, sessionId }) {
    await browser.send("Fetch.enable", { patterns: [{ urlPattern: "https://*/*" }] }, sessionId);
    browser.on("Fetch.requestPaused", async ({ requestId, request }, sid) => {
      if ((sid ?? null) !== (sessionId ?? null)) return;
      const respond = (type, data) => browser.send("Fetch.fulfillRequest", {
        requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: type },
          { name: "Access-Control-Allow-Origin", value: request.headers.Origin || "https://www.bilibili.com" },
          { name: "Access-Control-Allow-Credentials", value: "true" }],
        body: Buffer.from(data).toString("base64")
      }, sessionId).catch(() => {});
      const json = data => respond("application/json", JSON.stringify(data));
      const { hostname, pathname, searchParams } = new URL(request.url);
      if (hostname === "www.bilibili.com" && pathname.startsWith("/video/")) return respond("text/html; charset=utf-8", html);
      if (hostname === "www.bilibili.com" && pathname === "/cheese/play/ep852") return respond("text/html; charset=utf-8", html);
      if (pathname === "/pugv/view/web/season") return json({ code: 0, data: {
        title: "后台课程", season_id: 85, user_status: { payed: 1 },
        episodes: pages.map(p => ({
          id: 850 + p.page, aid: aid + p.page, cid: p.cid, title: p.part, duration: p.duration, is_preview: p.page === 3
        }))
      } });
      if (pathname === "/x/web-interface/view") return json(view);
      if (pathname === "/x/series/archives" && searchParams.get("mid") === "1024" && searchParams.get("series_id") === "456") {
        return json({ code: 0, data: { page: { num: 1, total: 1 },
          archives: [{ aid, bvid, title: "系列中课程", duration: 135 }] } });
      }
      if (/^\/x\/player\/(?:wbi\/)?v2$/.test(pathname)) {
        const target = Number(searchParams.get("cid"));
        if (target === pages[2].cid && unavailable) return json({ code: -404, message: "第三讲字幕暂不可用" });
        const trackUrl = "https://aisubtitle.hdslb.com/bfs/ai_subtitle/batch-" + target + ".json";
        const track = { ...bundle.data.subtitle.subtitles[0], subtitle_url: trackUrl, subtitle_url_v2: trackUrl };
        return json({ ...bundle, data: { ...bundle.data, cid: target, login_mid: 1234,
          subtitle: { ...bundle.data.subtitle, subtitles: [track] } } });
      }
      if (hostname === "aisubtitle.hdslb.com") {
        const page = pages.find(p => pathname.endsWith("batch-" + p.cid + ".json"));
        return json({ body: [{ from: 0, to: 45, content: "本讲专属字幕来自" + page?.part }] });
      }
      if (pathname.endsWith("/chat/completions")) {
        const payload = JSON.parse(request.postData);
        const text = JSON.stringify(payload.messages);
        const sources = pages.filter(p => text.includes("本讲专属字幕来自" + p.part)).map(p => p.page);
        const front = text.includes("前台问题");
        requests.push({ sources, front });
        const part = sources[0];
        if (part === 2 && !front) await second.promise;
        if (part === 3 && !front) await third.promise;
        const content = front ? "前台回答" : "后台结果P" + part;
        const data = { choices: [{ index: 0, delta: { content }, finish_reason: "stop" }] };
        return respond("text/event-stream", "data: " + JSON.stringify(data) + "\n\ndata: [DONE]\n\n");
      }
      return json({ code: 0, data: {} });
    });
  }
  await attach({ cdp: browser });
  return { attach, requests, second, third, restoreSubtitles() { unavailable = false; } };
}

const hasState = (cdp, state) =>
  cdp.evaluate(`document.querySelector(".chat-batch-bar")?.dataset.state === "${state}"`);

async function verifyPlayback(cdp) {
  const playback = await cdp.evaluate(`({
    path: location.pathname, part: new URL(location.href).searchParams.get("p") || "1",
    playing: !video.paused && video === document.querySelector("video"), pauses
  })`);
  assert.deepEqual(playback, { path: "/video/" + bvid + "/", part: "1", playing: true, pauses: 0 });
}

async function seedInterruptedAsr(worker) {
  const source = { site: "bilibili", bvid, cid: String(cid), title: "当前视频", pageIndex: 1, durationSec: 45, audioTrackId: "" };
  const count = await worker.evaluate(`(async () => {
    const [tab] = await chrome.tabs.query({ url: "https://www.bilibili.com/video/*" });
    const [response] = await chrome.scripting.executeScript({
      target: { tabId: tab.id }, args: [${JSON.stringify(source)}],
      func: async source => {
        const send = async request => {
          const reply = await chrome.runtime.sendMessage({ type: "subtitle-cache", op: "asr-recovery", request });
          if (!reply.ok) throw new Error(reply.error);
          return reply.recovery;
        };
        const { id } = await send({ action: "begin", source, retry: false });
        const chunk = { id, configHash: "a".repeat(64), index: 0, chunkHash: "b".repeat(64) };
        await send({ action: "lookup", ...chunk });
        await send({ action: "save", ...chunk, result: { text: "第一片" } });
        await send({ action: "finish", id, completed: false });
        return (await send({ action: "list" })).tasks[0].completedChunks;
      }
    });
    return response.result;
  })()`);
  assert.equal(count, 1);
}

async function verifyHistory(worker) {
  const rows = await worker.evaluate(`(async () => {
    const [tab] = await chrome.tabs.query({ url: "https://www.bilibili.com/video/*" });
    const [response] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async () => {
        const { conversations } = await chrome.runtime.sendMessage({type:"subtitle-cache", op:"list-conversations"});
        return conversations.map(row => [row.contextKey, row.messages.at(-1)?.content]);
      }
    });
    return response.result;
  })()`);
  assert.equal(rows.length, 3);
  assert.deepEqual(Object.fromEntries(rows), {
    [`video:${bvid}|${cid}`]: "前台回答",
    [`video:${bvid}|${cid + 1}`]: "后台结果P2",
    [`video:${bvid}|${cid + 2}`]: "后台结果P3"
  });
  return rows;
}

const evidence = await withBrowser({ muted: true }, async ctx => {
  const { cdp, target } = await attachPage(ctx.browser);
  const browser = await CDP.connect(ctx.browser.version.webSocketDebuggerUrl);
  ctx.cdps = [cdp, browser];
  const worker = createWorkerSession({
    browser: ctx.browser, pageCdp: cdp, onReconnect: async handle => { ctx.cdps.push(handle.cdp); await api.attach(handle); }
  });
  const api = await fixtures(browser);
  assert.ok(await worker.ensureAlive());
  let visible = cdp;
  try {
    await worker.evaluate(`chrome.storage.sync.set({
      autoGenerateOverview: false, autoGenerateQuestions: false, asrAutoFallback: "manual", webSearchEnabled: false,
      aiProviders: [{id: "batch", presetId: "custom", name: "本地验收", baseUrl: "https://api.openai.com/v1",
        enabled: true, requiresKey: false, protocol: "openai", models: ["batch-test"]}],
      defaultAiModel: "batch::batch-test"
    })`);
    await cdp.send("Page.navigate", { url });
    await showReaderTab(cdp, "chat");
    await click(cdp, "#biliscript-reading-chat-more-btn");
    await click(cdp, "#biliscript-reading-chat-batch-btn");
    await waitFor("当前分 P 默认选中", () => cdp.evaluate('document.querySelector("[data-batch-part]")?.checked'));
    await click(cdp, '[data-batch-source="season"]');
    await waitFor("合集中展开三个分 P", () => cdp.evaluate('document.querySelectorAll("[data-batch-part]").length === 3 && document.querySelector(".chat-batch-parts").innerText.includes("合集中课程")'));
    await click(cdp, '[data-batch-source="series"]');
    await click(cdp, "[data-batch-series]");
    await cdp.send("Input.insertText", { text: "https://space.bilibili.com/1024/lists/456?type=series" });
    await click(cdp, "[data-batch-read]");
    await waitFor("按空间链接读取系列并展开三个分 P", () => cdp.evaluate('document.querySelectorAll("[data-batch-part]").length === 3 && document.querySelector(".chat-batch-parts").innerText.includes("系列中课程")'));
    await click(cdp, '[data-batch-source="video"]');
    await waitFor("切回分 P 后勾选当前项", () => cdp.evaluate('document.querySelector("[data-batch-part]")?.checked'));
    await click(cdp, '[data-batch-part="1"]');
    await click(cdp, '[data-batch-part="2"]');
    await click(cdp, '[data-batch-part="0"]');
    assert.ok(await cdp.evaluate(`document.querySelector(".biliscript-reading-chat-batch-popover").getBoundingClientRect().bottom
      <= document.querySelector("#biliscript-reading-view").getBoundingClientRect().bottom`));
    await screenshot(cdp, path.join(out, "selected.png"));
    await cdp.evaluate("playVideo()");
    await click(cdp, '[data-batch-form-action="start"]');
    await waitFor("第二讲独立请求模型", async () => api.requests.length === 1 && await hasState(cdp, "running"));
    await verifyPlayback(cdp);
    await waitFor("前台视频已加载", () => cdp.evaluate('document.body.innerText.includes("P1：当前视频")'));
    await click(cdp, "#biliscript-reading-chat-input");
    await cdp.send("Input.insertText", { text: "前台问题" });
    await click(cdp, "#biliscript-reading-chat-send-btn");
    await waitFor("批量请求未结束时前台收到回答", () =>
      cdp.evaluate('document.querySelector(".chat-msg-assistant")?.innerText.includes("前台回答")'));
    await click(cdp, "#biliscript-reading-chat-input");
    await cdp.send("Input.insertText", { text: "未发送的草稿" });
    await screenshot(cdp, path.join(out, "parallel.png"));
    api.second.resolve();
    await waitFor("第二讲已完成，第三讲字幕读取失败", () => hasState(cdp, "completed"));
    await verifyPlayback(cdp);
    assert.equal(await cdp.evaluate('document.querySelector("#biliscript-reading-chat-input").value'), "未发送的草稿");
    assert.deepEqual(await cdp.evaluate('[...document.querySelectorAll(".chat-msg-assistant")].map(el => el.innerText.includes("前台回答"))'), [true]);
    api.restoreSubtitles();
    await click(cdp, '[data-batch-bar-action="details"]');
    await click(cdp, '[data-batch-retry="1"]');
    await click(cdp, '[data-batch-bar-action="confirm-cancel"]');
    await click(cdp, '[data-batch-retry="1"]');
    await click(cdp, '[data-batch-bar-action="confirm-ok"]');
    await waitFor("仅重试第三讲", async () => api.requests.length === 3 && await hasState(cdp, "running"));
    await seedInterruptedAsr(worker);
    await verifyPlayback(cdp);
    await cdp.evaluate("disposeVideo()");
    await browser.send("Target.createTarget", { url: "about:blank" });
    await browser.send("Target.closeTarget", { targetId: target.id });
    await waitFor("原视频页已关闭", () => worker.evaluate('chrome.tabs.query({url:"https://www.bilibili.com/video/*"}).then(t => !t.length)'));
    api.third.resolve();
    const reopened = await attachPage(ctx.browser);
    visible = reopened.cdp;
    ctx.cdps.push(visible);
    await visible.send("Page.navigate", { url });
    await showReaderTab(visible, "subtitle");
    const resumeRow = "#biliscript-reading-asr-recovery [data-current=true]";
    await waitFor("重开后提示未完成的转写", () =>
      visible.evaluate(`document.querySelector("${resumeRow}")?.innerText.includes("已保存 1 片")`));
    await screenshot(visible, path.join(out, "resume.png"));
    await click(visible, resumeRow + " button.is-primary");
    await click(visible, ".confirm-dialog-cancel");
    await click(visible, resumeRow + " button:not(.is-primary)");
    await click(visible, ".confirm-dialog-confirm");
    await waitFor("删除后转写入口消失", () => visible.evaluate('document.querySelector("#biliscript-reading-asr-recovery").hidden'));
    await showReaderTab(visible, "chat");
    await waitFor("重新打开视频页后可见已完成批次", () => hasState(visible, "completed"));
    assert.deepEqual(api.requests, [
      { sources: [2], front: false }, { sources: [1], front: true }, { sources: [3], front: false }
    ]);
    const history = await verifyHistory(worker);
    await click(visible, '[data-batch-bar-action="details"]');
    await screenshot(visible, path.join(out, "completed.png"));
    await visible.evaluate("playVideo()");
    await click(visible, '[data-batch-item-index="0"]');
    await waitFor("在当前页打开第二讲的历史对话", () =>
      visible.evaluate('document.querySelector(".chat-msg-assistant")?.innerText.includes("后台结果P2")'));
    await verifyPlayback(visible);
    await click(visible, '[data-batch-bar-action="dismiss"]');
    await waitFor("收起已完成批次", () => visible.evaluate('document.querySelector(".chat-batch-bar").hidden'));
    await click(visible, "#biliscript-reading-chat-more-btn");
    await click(visible, "#biliscript-reading-chat-batch-btn");
    await waitFor("目录仅标记两条已完成总结，普通问答不计入", () =>
      visible.evaluate('document.querySelector(".chat-batch-parts")?.innerText.match(/已总结/g)?.length === 2'));
    await click(visible, "[data-batch-all]");
    assert.equal(await visible.evaluate(`document.querySelector('[data-batch-form-action="start"]').innerText`), "后台总结 1 集");
    await verifyPlayback(visible);
    await visible.evaluate("disposeVideo()");
    await visible.send("Page.navigate", { url: "https://www.bilibili.com/cheese/play/ep852?biliscript_reader=1" });
    await showReaderTab(visible, "chat");
    await click(visible, "#biliscript-reading-chat-more-btn");
    await click(visible, "#biliscript-reading-chat-batch-btn");
    await waitFor("课程默认选中第二课，第三课试看不可选", () => visible.evaluate(`
      document.querySelector('[data-batch-part="1"]')?.checked &&
      document.querySelector('[data-batch-part="2"]')?.disabled
    `));
    await click(visible, "[data-batch-all]");
    await screenshot(visible, path.join(out, "course.png"));
    await click(visible, '[data-batch-form-action="start"]');
    await waitFor("课程两课已完成", () => hasState(visible, "completed"));
    assert.deepEqual(api.requests.slice(3), [{ sources: [1], front: false }, { sources: [2], front: false }]);
    assert.equal(await visible.evaluate("location.pathname"), "/cheese/play/ep852");
    await click(visible, "#biliscript-reading-chat-more-btn");
    await click(visible, "#biliscript-reading-chat-batch-btn");
    await waitFor("重新读取课时目录，两个课时均已总结", () =>
      visible.evaluate('document.querySelector(".chat-batch-parts")?.innerText.match(/已总结/g)?.length === 2'));
    return { requests: api.requests, history, playbackUnaffected: true, restoredAfterClose: true, courseSummaries: 2,
      existingSummaries: 2, asrRestoredAndDiscarded: true };
  } catch (error) {
    await screenshot(visible, path.join(out, "failure.png")).catch(() => {});
    const state = await visible.evaluate(`({
      status: document.querySelector(".chat-batch-bar")?.dataset.state,
      progress: document.querySelector(".chat-batch-bar")?.innerText,
      directory: document.querySelector(".chat-batch-directory")?.textContent,
      title: document.title,
      form: document.querySelector(".chat-batch-error")?.innerText
    })`).catch(() => null);
    log(JSON.stringify({ requests: api.requests, state }));
    throw error;
  } finally {
    api.second.resolve();
    api.third.resolve();
    await visible.evaluate("disposeVideo()").catch(() => {});
  }
});
await writeEvidence(out, evidence);
