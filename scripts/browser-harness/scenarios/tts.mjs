import path from "node:path";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import {
  artifactDir, attachPage, createWorkerSession, screenshot, waitFor, withBrowser, writeEvidence
} from "../harness.mjs";

const out = artifactDir(path.join("scenarios", "tts", new Date().toISOString().replaceAll(":", "-")));
const video = "https://www.bilibili.com/video/BV1mAam6tEL8/?biliscript_reader=1";
const evidence = { checks: [] };
const marker = randomUUID();
const requests = [];
const note = "[data-speech-action=note]";

function check(name, ok) {
  evidence.checks.push({ name, ok });
  if (!ok) throw Error(name);
  console.log("PASS", name);
}

function wav() {
  const header = Buffer.from("524946460000000057415645666d74201000000001000100803e0000007d0000020010006461746100000000", "hex");
  const pcm = Buffer.alloc(64000);
  header.writeUInt32LE(pcm.length + 36, 4);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]).toString("base64");
}

async function offline({ cdp, sessionId }) {
  cdp.on("Fetch.requestPaused", ({ request, requestId }, id) => {
    if ((id ?? null) !== (sessionId ?? null)) return;
    const respond = (type, body) => cdp.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: type }],
      body: Buffer.from(body).toString("base64")
    }, sessionId);
    if (request.url === video) {
      return respond("text/html; charset=utf-8", '<!doctype html><title>朗读验收</title><div class="bpx-player-container"></div>');
    }
    if (request.url === "https://api.xiaomimimo.com/v1/chat/completions") {
      const body = JSON.parse(request.postData);
      requests.push({
        authenticated: Object.entries(request.headers).some(([k, v]) => k.toLowerCase() === "authorization" && v === "Bearer " + marker),
        voice: body.audio?.voice, text: body.messages.at(-1).content, model: body.model
      });
      return respond("application/json", JSON.stringify({ choices: [{ message: { audio: { data: wav() } } }] }));
    }
    return cdp.send("Fetch.failRequest", { requestId, errorReason: "InternetDisconnected" }, sessionId);
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "http://*" }, { urlPattern: "https://*" }] }, sessionId);
}

async function click(cdp, selector) {
  const point = await waitFor(selector, () => cdp.evaluate(`(async () => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node || node.disabled || !node.getClientRects().length) return null;
    node.scrollIntoView({block:"nearest",behavior:"instant"});
    await new Promise(resolve => requestAnimationFrame(resolve));
    const r = node.getBoundingClientRect(), x = r.left + r.width/2, y = r.top + r.height/2;
    return r.width && r.height && node.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
  })()`));
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseMoved" });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 });
}

async function select(cdp, name, value) {
  await click(cdp, "#" + name + " + .custom-select-trigger");
  await click(cdp, '.custom-select-option[data-value="' + value + '"]');
}

await mkdir(out, { recursive: true });
try {
  await withBrowser({}, async ctx => {
    const { cdp } = await attachPage(ctx.browser);
    const worker = createWorkerSession({ pageCdp: cdp, browser: ctx.browser, onReconnect: offline });
    const handle = await worker.connect();
    ctx.cdps = [cdp, handle.cdp];
    await offline({ cdp });
    await offline(handle);
    await worker.evaluate('chrome.storage.sync.set({autoGenerateOverview:false,asrAutoFallback:"manual"})');
    await cdp.send("Page.navigate", { url: video });
    const enter = async () => {
      await click(cdp, "#biliscript-reading-settings-btn");
      await click(cdp, "#openVoiceSearchLiveBtn");
      await click(cdp, "#voiceSearchLiveTabTts");
      await waitFor("朗读平台", () => cdp.evaluate('document.querySelector("#ttsPlatform")?.options.length > 1'));
    };
    try {
      await enter();
      await select(cdp, "ttsPlatform", "new");
      await select(cdp, "ttsVoice", "Chloe");
      await select(cdp, "ttsRate", "1.2");
      await screenshot(cdp, path.join(out, "platform.png"));
      await click(cdp, "#ttsApiKey");
      await cdp.send("Input.insertText", { text: marker });
      await click(cdp, "#ttsPreview");
      await waitFor("试听结束", async () => requests.length === 1 && cdp.evaluate('document.querySelector("#ttsPreview").textContent === "试听"'));
      check("试听使用指定的 MiMo 音色", requests[0].voice === "Chloe" && requests[0].authenticated &&
        requests[0].model === "mimo-v2.5-tts" && await cdp.evaluate('!document.querySelector("#ttsStatus").textContent'));
      await click(cdp, "#ttsSave");
      await waitFor("保存语音平台", () => worker.evaluate('chrome.storage.local.get("ttsActiveProvider").then(x=>!!x.ttsActiveProvider)'));
      check("密钥仅写入本机", await worker.evaluate(`(async()=>JSON.stringify(await chrome.storage.local.get("ttsProviderKeys")).includes("${marker}") &&
        !JSON.stringify(await chrome.storage.sync.get(null)).includes("${marker}"))()`));
      await cdp.send("Page.reload");
      await click(cdp, "#biliscript-reading-tab-chat");
      await click(cdp, "#biliscript-reading-chat-more-btn");
      await click(cdp, "#biliscript-reading-chat-more-note-draft-btn");
      await click(cdp, ".chat-note-draft-mode-btn:last-child");
      await click(cdp, "#biliscript-reading-chat-note-draft-editor");
      const sentence = "这是需要朗读的笔记。";
      await cdp.send("Input.insertText", { text: sentence.repeat(60) });
      await click(cdp, note);
      await waitFor("首段朗读", async () => requests.length === 2 && cdp.evaluate('!!document.querySelector("[data-speech-action=note].is-speaking")'));
      check("长笔记按段请求", requests[1].text.startsWith(sentence) && requests[1].text.length <= 400);
      await click(cdp, note);
      await waitFor("停止朗读", () => cdp.evaluate('document.querySelector("[data-speech-action=note]").getAttribute("aria-pressed") === "false"'));
      await cdp.send("Page.reload");
      await enter();
      check("停止后未继续请求后续段落", requests.length === 2);
      check("重载保留语速、音色且不回填明文密钥", await cdp.evaluate('document.querySelector("#ttsRate").value === "1.2" && document.querySelector("#ttsVoice").value === "Chloe" && !document.querySelector("#ttsApiKey").value'));
      await click(cdp, "#ttsDelete");
      await click(cdp, ".confirm-dialog-confirm");
      await waitFor("删除平台", () => cdp.evaluate('document.querySelector("#ttsStatus").textContent.includes("已删除")'));
      check("删除恢复系统语音且清理密钥", await worker.evaluate(`(async()=>!JSON.stringify(await chrome.storage.local.get("ttsProviderKeys")).includes("${marker}") &&
        !(await chrome.storage.local.get("ttsActiveProvider")).ttsActiveProvider)()`));
    } catch (error) {
      evidence.status = await cdp.evaluate('document.querySelector("#ttsStatus")?.textContent ?? ""');
      await screenshot(cdp, path.join(out, "failure.png"));
      throw error;
    }
  });
} finally {
  await writeEvidence(out, evidence);
}
