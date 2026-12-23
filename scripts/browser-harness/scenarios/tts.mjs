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
      await waitFor("朗读平台", () => cdp.evaluate(`(() => {
        const add = document.querySelector("#ttsAddProviderBtn");
        const platform = document.querySelector("#ttsPlatform");
        return Boolean(add && platform && platform.options.length >= 1 && !add.disabled && !add.hasAttribute("aria-busy"));
      })()`));
    };
    try {
      await enter();
      await click(cdp, "#ttsAddProviderBtn");
      await waitFor("添加朗读平台", () => cdp.evaluate(
        'document.querySelector(".provider-editor-dialog")?.getAttribute("aria-label") === "添加朗读平台" && document.querySelector("#ttsEditorVoice")?.options.length > 1'
      ));
      await select(cdp, "ttsEditorVoice", "Chloe");
      await click(cdp, "#ttsEditorKey");
      await cdp.send("Input.insertText", { text: marker });
      await screenshot(cdp, path.join(out, "editor.png"));
      await click(cdp, ".provider-editor-dialog .provider-editor-test");
      await waitFor("试听结束", async () => requests.length === 1 && cdp.evaluate(
        'document.querySelector(".provider-editor-dialog .provider-editor-test")?.textContent === "试听"'
      ));
      check("试听使用指定的 MiMo 音色", requests[0].voice === "Chloe" && requests[0].authenticated &&
        requests[0].model === "mimo-v2.5-tts" && await cdp.evaluate(
          '!document.querySelector(".provider-editor-dialog .provider-editor-status").textContent'
        ));
      await click(cdp, ".provider-editor-dialog .provider-editor-save");
      await waitFor("保存语音平台", () => cdp.evaluate(
        '!document.querySelector(".provider-editor-dialog") && document.querySelectorAll("#ttsProvidersList .tts-provider-row").length === 1'
      ));
      check("密钥仅写入本机", await worker.evaluate(`(async()=>JSON.stringify(await chrome.storage.local.get("ttsProviderKeys")).includes("${marker}") &&
        !JSON.stringify(await chrome.storage.sync.get(null)).includes("${marker}"))()`));
      const providerId = await cdp.evaluate('document.querySelector("#ttsPlatform").options[1]?.value ?? ""');
      const providerIdJson = JSON.stringify(providerId);
      check("保存平台后不自动切换默认平台", providerId !== "" &&
        await cdp.evaluate('document.querySelector("#ttsPlatform").value === ""'));
      await select(cdp, "ttsPlatform", providerId);
      await waitFor("选用朗读平台", () => cdp.evaluate(
        `document.querySelector("#ttsPlatform").value === ${providerIdJson} && !document.querySelector("#ttsPlatform + .custom-select-trigger").disabled`
      ));
      await select(cdp, "ttsRate", "1.2");
      await waitFor("保存语速", () => cdp.evaluate(
        'document.querySelector("#ttsRate").value === "1.2" && !document.querySelector("#ttsRate + .custom-select-trigger").disabled'
      ));
      await waitFor("云端平台启用", () => worker.evaluate(
        'chrome.storage.local.get("ttsActiveProvider").then(x=>!!x.ttsActiveProvider)'
      ));
      await screenshot(cdp, path.join(out, "panel.png"));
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
      check("重载保留平台与语速且不回填明文密钥", await cdp.evaluate(
        `document.querySelector("#ttsPlatform").value === ${providerIdJson} &&
        document.querySelector("#ttsRate").value === "1.2" &&
        document.querySelectorAll("#ttsProvidersList .tts-provider-row").length === 1 &&
        document.querySelector("#ttsVoice").closest(".biliscript-set-row").hidden &&
        !document.querySelector("#voiceSearchLivePanelTts").innerHTML.includes(${JSON.stringify(marker)})`
      ));
      await click(cdp, ".tts-provider-row .provider-row-edit");
      await waitFor("编辑朗读平台", () => cdp.evaluate(
        'document.querySelector(".provider-editor-dialog")?.getAttribute("aria-label") === "编辑朗读平台"'
      ));
      check("编辑弹层回填配置且不回填密钥", await cdp.evaluate(
        'document.querySelector("#ttsEditorVoice")?.value === "Chloe" && !document.querySelector("#ttsEditorKey")?.value && document.querySelector("#ttsEditorKey")?.placeholder === "已保存，留空保留" && document.querySelector("#ttsEditorPreset")?.closest(".provider-editor-field")?.hidden === true'
      ));
      await click(cdp, ".provider-editor-dialog .provider-editor-cancel");
      await waitFor("关闭编辑弹层", () => cdp.evaluate('!document.querySelector(".provider-editor-dialog")'));
      await click(cdp, ".tts-provider-row .provider-row-remove");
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
