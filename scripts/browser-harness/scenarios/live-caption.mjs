#!/usr/bin/env node

import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_DIST, artifactDir, attachPage, createWorkerSession, screenshot, waitFor, withBrowser, writeEvidence
} from "../harness.mjs";

const origin = "https://live.bilibili.com/*";
const url = "https://live.bilibili.com/1001";
const output = artifactDir(path.join("scenarios", "live-caption", String(Date.now())));
const evidence = { url, grantedByFixture: origin, passed: false };
const fixture = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<style>
body { background: #151820; color: white; }
#live-player { position: relative; width: 960px; height: 540px; background: #08090a; }
video { width: 100%; height: 100%; }
.right-area { position: absolute; right: 16px; bottom: 8px; }
.ext-nodes { display: flex; }
</style>
<div id="live-player"><video muted playsinline></video>
<div class="live-web-player-controller"><div class="right-area"><div class="ext-nodes"></div></div></div>
</div></html>`;

async function click(cdp, selector) {
  const point = await waitFor(selector, () => cdp.evaluate(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node) return null;
    const { left, top, width, height } = node.getBoundingClientRect();
    const x = left + width / 2;
    const y = top + height / 2;
    if (width <= 0 || height <= 0 || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return null;
    return node.contains(document.elementFromPoint(x, y)) ? {x, y} : null;
  })()`));
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
}

async function pressKey(cdp, key, windowsVirtualKeyCode) {
  const event = { key, code: key, windowsVirtualKeyCode };
  await cdp.send("Input.dispatchKeyEvent", { ...event, type: "keyDown" });
  await cdp.send("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
}

async function verify(ctx, distDir) {
  const { cdp } = await attachPage(ctx.browser);
  ctx.cdps = [cdp];
  const failOffscreen = `(() => {
    chrome.offscreen.createDocument = async () => { throw new Error("Offscreen document unavailable"); };
  })()`;
  let simulateFailure = false;
  const worker = createWorkerSession({
    pageCdp: cdp,
    browser: ctx.browser,
    distDir,
    onReconnect: handle => simulateFailure && handle.cdp.evaluate(failOffscreen, { sessionId: handle.sessionId })
  });
  assert(await worker.ensureAlive());
  ctx.cdps.push(worker.handle.cdp);
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: origin }] });
  cdp.on("Fetch.requestPaused", ({ requestId, request }) => {
    void cdp.send("Fetch.fulfillRequest", {
      requestId,
      responseCode: request.url === url ? 200 : 404,
      responseHeaders: [{ name: "content-type", value: "text/html; charset=utf-8" }],
      body: request.url === url ? Buffer.from(fixture).toString("base64") : ""
    }).catch(() => {});
  });
  await cdp.send("Page.navigate", { url });
  try {
    await waitFor("直播字幕按钮", () => cdp.evaluate(`
      document.querySelector(".ext-nodes .biliscript-live-caption-toggle")?.getAttribute("aria-pressed") === "false"
    `));
    assert.equal(await cdp.evaluate('document.querySelectorAll(".biliscript-live-caption-toggle").length'), 1);
    assert.equal(await cdp.evaluate('document.querySelector(".biliscript-live-room-toggle") === null'), true);
    await cdp.send("Page.bringToFront");
    const triggerFocused = 'document.activeElement.matches(".biliscript-live-caption-toggle")';
    const sizeFocused = 'document.activeElement === document.querySelector(".biliscript-live-caption-size")';
    const optionsVisible = 'document.querySelector(".biliscript-live-caption-options").getClientRects().length > 0';
    await pressKey(cdp, "Tab", 9);
    assert.equal(await cdp.evaluate(triggerFocused), true);
    await pressKey(cdp, "Tab", 9);
    assert.equal(await cdp.evaluate(sizeFocused), true);
    await pressKey(cdp, "Escape", 27);
    assert.equal(await cdp.evaluate(triggerFocused), true);
    assert.equal(await cdp.evaluate(optionsVisible), false);
    await pressKey(cdp, "ArrowDown", 40);
    assert.equal(await cdp.evaluate(sizeFocused), true);
    assert.equal(await cdp.evaluate(optionsVisible), true);
    evidence.keyboardReopen = true;
    await cdp.evaluate('document.activeElement.blur()');
    assert.equal(await cdp.evaluate(optionsVisible), false);
    await cdp.evaluate(`(async () => {
      const video = document.querySelector("video");
      const canvas = document.createElement("canvas");
      video.srcObject = canvas.captureStream();
      canvas.getContext("2d").fillRect(0, 0, 1, 1);
      await video.play();
    })()`);
    await click(cdp, ".biliscript-live-caption-toggle");
    evidence.message = await waitFor("未安装模型时显示下载入口", () => cdp.evaluate(`(() => {
      const download = document.querySelector(".biliscript-live-caption-download");
      if (!download?.getClientRects().length) return null;
      return document.querySelector(".biliscript-live-caption-notice [role=status]")?.innerText;
    })()`));
    assert.match(evidence.message, /模型/);
    await screenshot(cdp, path.join(output, "missing.png"));
    await click(cdp, ".biliscript-live-caption-dismiss");
    await waitFor("关闭提示后保持静音播放", () => cdp.evaluate(`(() => {
      const video = document.querySelector("video");
      return !video.paused && video.muted &&
        document.querySelector(".biliscript-live-caption-overlay")?.hidden &&
        document.querySelector(".biliscript-live-caption-toggle")?.getAttribute("aria-pressed") === "false";
    })()`));
    await worker.evaluate("chrome.offscreen.closeDocument()");
    simulateFailure = true;
    await worker.evaluate(failOffscreen);
    await click(cdp, ".biliscript-live-caption-toggle");
    await click(cdp, ".biliscript-live-caption-switch");
    evidence.settings = await waitFor("切换平台后打开字幕识别设置", () => cdp.evaluate(`(() => {
      const view = document.getElementById("biliscriptSettingsSubpageSubtitleRecognition");
      if (!view?.getClientRects().length || !view.contains(document.activeElement)) return null;
      if (view.closest("#biliscript-reading-view").getAnimations({ subtree: true }).some(
        animation => animation.playState === "running" && Number.isFinite(animation.effect?.getComputedTiming().endTime)
      )) return null;
      return {
        title: document.getElementById("biliscriptSettingsTitle").textContent,
        section: document.activeElement.closest("[data-settings-section]")?.dataset.settingsSection
      };
    })()`));
    assert.deepEqual(evidence.settings, { title: "字幕识别", section: "asr" });
    await screenshot(cdp, path.join(output, "settings.png"));
    evidence.passed = true;
  } catch (error) {
    await screenshot(cdp, path.join(output, "failure.png"));
    throw error;
  } finally {
    await cdp.evaluate(`(() => {
      const video = document.querySelector("video");
      if (!video) return;
      video.pause();
      video.srcObject?.getTracks().forEach(track => track.stop());
      video.srcObject = null;
    })()`);
  }
}

const source = process.argv.find(arg => arg.startsWith("--dist="))?.slice(7) || DEFAULT_DIST;
const distDir = await mkdtemp(path.join(os.tmpdir(), "biliscript-caption-dist-"));
try {
  await cp(path.resolve(source), distDir, { recursive: true });
  const file = path.join(distDir, "manifest.json");
  const manifest = JSON.parse(await readFile(file, "utf8"));
  manifest.host_permissions = [...new Set([...manifest.host_permissions, origin])];
  await writeFile(file, JSON.stringify(manifest));
  await withBrowser({ distDir }, ctx => verify(ctx, distDir));
} finally {
  await rm(distDir, { recursive: true, force: true, maxRetries: 3 });
  await writeEvidence(output, evidence);
}
