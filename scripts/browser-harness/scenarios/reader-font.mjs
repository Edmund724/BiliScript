import { clickReaderAction, closeReaderSettings, openReaderSettings, showReaderTab } from "../reader-actions.mjs";
import assert from "node:assert/strict";
import { cp, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_DIST, REPO_ROOT, artifactDir, attachPage, createWorkerSession, screenshot, waitFor, withBrowser, writeEvidence
} from "../harness.mjs";

const output = artifactDir("scenarios/reader-font");
const { url: fontUrl } = JSON.parse(await readFile(path.join(REPO_ROOT, "packages/core/src/shared/reading-font.json"), "utf8"));
const origin = new URL(fontUrl).origin;
const permission = origin + "/*";
const host = 'body[data-biliscript-reader-mode="1"] #biliscript-reading-view.open';
const system = '#readerFontFamily [data-value="system"]';
const misans = '#readerFontFamily [data-value="misans"]';
const active = host + '[data-biliscript-reading-font="misans"]';
const subtitle = "#biliscript-reading-subtitle";
const han = subtitle + ' [data-index="0"] .biliscript-reading-text';
const latin = subtitle + ' [data-index="1"] .biliscript-reading-text';
const fixture = path.join(REPO_ROOT, "tests/fixtures/bilibili/bilingual-walkthrough");
const readFixture = async name => JSON.parse(await readFile(path.join(fixture, name + ".json"), "utf8"));
const { sampleAid: aid, sampleBvid: bvid, sampleCid: cid, sampleDuration: duration } = await readFixture("meta");
const bundle = (await readFixture("bundles"))[bvid];
const bodies = await readFixture("bodies");
bodies[bvid + "-zh"].body[0].content = "回到正文继续阅读";
bodies[bvid + "-zh"].body[1].content = "BiliScript AI 2026";
const url = `https://www.bilibili.com/video/${bvid}/?biliscript_reader=1`;
const title = "阅读字体与混合排版";
const view = { code: 0, data: {
  aid, bvid, cid, duration, title, owner: { name: "示例" }, pages: [{ page: 1, part: title, cid, duration }]
} };
const html = `<!doctype html><meta charset="utf-8"><title>${title}</title>
  <div id="bilibili-player"><div class="bpx-player-container">
    <video width="640" height="360" muted preload="none"></video>
  </div></div>`;

async function route({ cdp, sessionId }, traffic, source) {
  cdp.on("Fetch.requestPaused", ({ requestId, request, resourceType }, owner) => {
    if ((owner ?? null) !== (sessionId ?? null)) return;
    const target = new URL(request.url);
    if (target.origin === origin) {
      const range = Object.entries(request.headers).find(([name]) => name.toLowerCase() === "range")?.[1];
      traffic.requests.push({ source, path: target.pathname, range });
      if (traffic.live && source === "worker" && request.url === fontUrl && /^bytes=\d+-\d+$/.test(range)) {
        return cdp.send("Fetch.continueRequest", { requestId }, sessionId);
      }
      return cdp.send("Fetch.fulfillRequest", { requestId, responseCode: 200, body: "" }, sessionId);
    }
    const page = resourceType === "Document";
    const data = target.pathname.startsWith("/x/web-interface/view") ? view
      : target.pathname.endsWith("/v2") ? bundle
      : bodies[path.basename(target.pathname, ".json")] ?? { code: 0, data: {} };
    return cdp.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200,
      responseHeaders: [{ name: "Content-Type", value: page ? "text/html; charset=utf-8" : "application/json" }],
      body: Buffer.from(page ? html : JSON.stringify(data)).toString("base64")
    }, sessionId);
  });
  cdp.on("Network.responseReceived", ({ response }, owner) => {
    if ((owner ?? null) === (sessionId ?? null) && response.url === fontUrl) traffic.responses.push(response.status);
  });
  await cdp.send("Network.enable", {}, sessionId);
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "https://*" }] }, sessionId);
}

async function click(cdp, selector) {
  const point = await waitFor("可点击 " + selector, () => cdp.evaluate(`(async () => {
    const el = document.querySelector(${JSON.stringify(host)})?.querySelector(${JSON.stringify(selector)});
    if (!el || el.disabled || !el.getClientRects().length) return null;
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    await new Promise(requestAnimationFrame);
    const { left, top, width, height } = el.getBoundingClientRect();
    const x = left + width / 2, y = top + height / 2;
    await new Promise(requestAnimationFrame);
    const next = el.getBoundingClientRect();
    if (next.top !== top || next.left !== left || next.width !== width || next.height !== height) return null;
    return width > 0 && height > 0 && el.contains(document.elementFromPoint(x, y)) && { x, y };
  })()`)).catch(async error => {
    await screenshot(cdp, path.join(output, "click-failed.png"));
    throw error;
  });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseMoved" });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 });
}

async function appearance(cdp) {
  await openReaderSettings(cdp);
  await click(cdp, "#openAppearanceBtn");
}

async function reader(ctx, distDir, deny) {
  const page = await attachPage(ctx.browser);
  const { cdp } = page;
  ctx.cdps = [cdp];
  const traffic = { requests: [], responses: [], live: false };
  const worker = createWorkerSession({
    pageCdp: cdp, browser: ctx.browser, distDir,
    onReconnect: async handle => {
      ctx.cdps.push(handle.cdp);
      await route(handle, traffic, "worker");
      if (!deny) return;
      await handle.cdp.evaluate(`(() => {
        globalThis.deniedOrigins = [];
        const request = chrome.permissions.request.bind(chrome.permissions);
        chrome.permissions.request = async query => {
          if (!query.origins?.includes(${JSON.stringify(permission)})) return request(query);
          globalThis.deniedOrigins.push(...query.origins);
          return false;
        };
      })()`, { sessionId: handle.sessionId });
    }
  });
  assert.ok(await worker.ensureAlive());
  await worker.evaluate('chrome.storage.sync.set({ subtitleSegmentationStrategy: "off", autoGenerateOverview: false, timestampSeekAutoPlay: false })');
  assert.equal(await worker.evaluate(`chrome.permissions.contains({ origins: [${JSON.stringify(permission)}] })`), !deny);
  await route(page, traffic, "host");
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await openSubtitles(cdp);
  return { cdp, worker, traffic };
}

async function openSubtitles(cdp) {
  await cdp.send("Page.navigate", { url });
  await waitFor("原始断句字幕上屏", () => cdp.evaluate(`document.querySelector('${latin}')?.textContent === "BiliScript AI 2026"`), { timeoutMs: 45000 }).catch(async error => {
    await screenshot(cdp, path.join(output, "host-failed.png"));
    console.log(await cdp.evaluate('document.body.innerText.slice(0, 450)'));
    throw error;
  });
  await cdp.evaluate(`(() => {
    const video = document.querySelector("video");
    video.pause();
    video.removeAttribute("src");
    video.load();
  })()`);
  await showReaderTab(cdp, "subtitle");
}

async function renderedFonts(cdp) {
  await cdp.evaluate("document.fonts.ready.then(() => true)");
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  return async selector => {
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
    const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
    assert.ok(fonts.some(font => font.glyphCount > 0), "缺少字形 " + selector);
    return fonts;
  };
}

async function settingsFonts(cdp) {
  const rendered = await renderedFonts(cdp);
  return {
    label: await rendered('[data-setting-key="appearance.readingFont"] .biliscript-set-label'),
    button: await rendered(system),
    latin: await rendered(misans)
  };
}

function assertMiSans(fonts) {
  assert.ok(fonts.every(font => font.isCustomFont && /MiSans/i.test(font.familyName + font.postScriptName)),
    "中文未使用 MiSans，实际字体为 " + fonts.map(font => font.familyName).join(", "));
}

async function fonts(cdp) {
  await waitFor("字幕可见", () => cdp.evaluate(`document.querySelector('${han}')?.offsetWidth > 0`));
  const rendered = await renderedFonts(cdp);
  return {
    chinese: await rendered(han),
    latin: await rendered(latin),
    timestamp: await rendered(subtitle + " .biliscript-reading-time"),
    control: await rendered("#biliscript-reading-tab-subtitle")
  };
}

async function assertSelectedFont(cdp, value) {
  const selected = await cdp.evaluate(`Array.from(document.querySelectorAll('#readerFontFamily [aria-selected="true"]'), el => el.dataset.value)`);
  assert.deepEqual(selected, [value], "阅读字体的选中项应与实际使用的字体一致");
}

async function sample(cdp, size) {
  const mask = await waitFor(size + " px 样张", () => cdp.evaluate(`(async () => {
    const sample = document.querySelector("#readerFontDetails .biliscript-reading-font-sample");
    const active = document.querySelector('#readerFontDetails button[data-size="${size}"]');
    if (!sample?.offsetWidth || !sample.offsetHeight || !active?.offsetWidth || active.getAttribute("aria-pressed") !== "true") return null;
    const mask = getComputedStyle(sample).maskImage;
    if (!mask.startsWith('url("data:image/webp;base64,')) return null;
    const image = new Image();
    image.src = mask.slice(5, -2);
    await image.decode();
    return image.src;
  })()`));
  await screenshot(cdp, path.join(output, `sample-${size}.png`));
  await assertSelectedFont(cdp, "system");
  return mask;
}

async function failedDownload(cdp) {
  await click(cdp, "#readerFontDownload");
  const status = await waitFor("下载失败，可重试", () => cdp.evaluate(`(() => {
    const button = document.querySelector("#readerFontDownload");
    const status = document.querySelector("#readerFontStatus");
    return !button.disabled && button.textContent.includes("重试") && status.offsetWidth && status.textContent.trim();
  })()`));
  assert.equal(await cdp.evaluate(`!!document.querySelector('${active}')`), false);
  await assertSelectedFont(cdp, "system");
  return status;
}

async function state({ worker, cdp }, expected) {
  await waitFor("阅读字体 " + expected, async () =>
    (await worker.evaluate("chrome.storage.local.get('readingFontState').then(v => v.readingFontState ?? 'system')")) === expected &&
    await cdp.evaluate(`!!document.querySelector('${active}') === ${expected === "misans"}`),
    { timeoutMs: 90000 });
}

const rejected = await withBrowser({}, async ctx => {
  const { cdp, worker, traffic } = await reader(ctx, DEFAULT_DIST, true);
  await appearance(cdp);
  await click(cdp, misans);
  const small = await sample(cdp, 15);
  await click(cdp, '#readerFontDetails button[data-size="20"]');
  assert.ok(await sample(cdp, 20) !== small, "20 px 与 15 px 样张相同");
  await click(cdp, system);
  await waitFor("收起试读", () => cdp.evaluate('document.querySelector("#readerFontDetails").hidden'));
  await assertSelectedFont(cdp, "system");
  await click(cdp, misans);
  assert.deepEqual(await worker.evaluate("globalThis.deniedOrigins"), []);
  const message = await failedDownload(cdp);
  assert.deepEqual(await worker.evaluate("globalThis.deniedOrigins"), [permission]);
  assert.deepEqual(traffic.requests, []);
  await screenshot(cdp, path.join(output, "denied.png"));
  return { message, traffic };
});

await using copy = await mkdtempDisposable(path.join(os.tmpdir(), "biliscript-font-dist-"));
await cp(DEFAULT_DIST, copy.path, { recursive: true });
const manifestPath = path.join(copy.path, "manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
manifest.host_permissions.push(permission);
await writeFile(manifestPath, JSON.stringify(manifest));
const granted = await withBrowser({ distDir: copy.path }, async ctx => {
  const session = await reader(ctx, copy.path, false);
  const { cdp, traffic } = session;
  const baseline = await fonts(cdp);
  await appearance(cdp);
  const settingsBaseline = await settingsFonts(cdp);
  await click(cdp, misans);
  assert.deepEqual(traffic.requests, []);
  const message = await failedDownload(cdp);
  await state(session, "system");
  assert.equal(traffic.requests.length, 1);
  assert.match(traffic.requests[0].range, /^bytes=\d+-\d+$/);
  await screenshot(cdp, path.join(output, "range-rejected.png"));
  traffic.live = true;
  await cdp.evaluate(`(() => {
    const button = document.querySelector("#readerFontDownload");
    const labels = globalThis.fontDownloadLabels = [];
    const observer = new MutationObserver(() => {
      if (!button.disabled || button.getAttribute("aria-busy") !== "true") return observer.disconnect();
      labels.push(button.textContent);
    });
    observer.observe(button, { childList: true });
  })()`);
  await click(cdp, "#readerFontDownload");
  await state(session, "misans");
  const progress = await cdp.evaluate("globalThis.fontDownloadLabels");
  assert.ok(progress.includes("下载中 0%"));
  assert.ok(progress.some(label => /^下载中 [1-9]\d?%$/.test(label)), "未显示实际下载百分比");
  assert.equal(progress.at(-1), "校验中");
  await assertSelectedFont(cdp, "misans");
  const settingsEnabled = await settingsFonts(cdp);
  assertMiSans(settingsEnabled.label);
  assertMiSans(settingsEnabled.button);
  assert.deepEqual(settingsEnabled.latin, settingsBaseline.latin);
  traffic.live = false;
  assert.ok(traffic.responses.includes(206));
  await closeReaderSettings(cdp);
  const enabled = await fonts(cdp);
  assertMiSans(enabled.chinese);
  assert.deepEqual(enabled.latin, baseline.latin);
  assert.deepEqual(enabled.timestamp, baseline.timestamp);
  assert.deepEqual(enabled.control, baseline.control);
  await screenshot(cdp, path.join(output, "reading.png"));
  await cdp.send("Page.navigate", { url: "about:blank" });
  await waitFor("离开阅读页", () => cdp.evaluate('location.href === "about:blank"'));
  await openSubtitles(cdp);
  await state(session, "misans");
  const restored = await fonts(cdp);
  assert.deepEqual(restored, enabled);
  assert.equal(traffic.requests.length, 2);
  const theme = await cdp.evaluate(`document.querySelector('${host}').dataset.theme`);
  await clickReaderAction(cdp, "#biliscript-reading-theme-select");
  await waitFor("切换明暗", () => cdp.evaluate(`document.querySelector('${active}').dataset.theme !== '${theme}'`));
  await appearance(cdp);
  await click(cdp, '#readerPalette [data-value="editorial"]');
  await waitFor("数字刊物保留 MiSans", () => cdp.evaluate(`document.querySelector('${active}')?.dataset.palette === "editorial"`));
  await click(cdp, system);
  await state(session, "disabled");
  await assertSelectedFont(cdp, "system");
  assert.deepEqual(await settingsFonts(cdp), settingsBaseline);
  await screenshot(cdp, path.join(output, "settings-system.png"));
  await closeReaderSettings(cdp);
  assert.deepEqual(await fonts(cdp), baseline);
  await appearance(cdp);
  await click(cdp, misans);
  await state(session, "misans");
  assert.deepEqual(await settingsFonts(cdp), settingsEnabled);
  await screenshot(cdp, path.join(output, "settings-misans.png"));
  await closeReaderSettings(cdp);
  assert.deepEqual(await fonts(cdp), enabled);
  await screenshot(cdp, path.join(output, "editorial.png"));
  await appearance(cdp);
  await click(cdp, "#readerFontDelete");
  await state(session, "system");
  await assertSelectedFont(cdp, "system");
  assert.deepEqual(await settingsFonts(cdp), settingsBaseline);
  await click(cdp, misans);
  await waitFor("移除后重新显示下载", () => cdp.evaluate(`document.querySelector('#readerFontDownload')?.offsetWidth > 0`));
  await closeReaderSettings(cdp);
  assert.deepEqual(await fonts(cdp), baseline);
  assert.equal(traffic.requests.length, 2);
  assert.deepEqual(traffic.requests[0], traffic.requests[1]);
  return { message, traffic, progress, baseline, enabled, restored, settingsBaseline, settingsEnabled };
});

await writeEvidence(output, { rejected, granted });
