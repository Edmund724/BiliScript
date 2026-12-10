#!/usr/bin/env node

import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import {
  REPO_ROOT,
  attachPage,
  launchBrowser,
  log,
  sleep,
  teardown
} from "./browser-harness/harness.mjs";

const argv = process.argv.slice(2);
const headed = argv.includes("--headed");
const dumpHtmlOnly = argv.includes("--dump-html-only");
const dumpHtml = dumpHtmlOnly || argv.includes("--dump-html");
const positionalOut = argv.find((arg) => !arg.startsWith("--"));
const OUT_DIR = path.resolve(REPO_ROOT, positionalOut || path.join("assets", "store"));
const HTML_PREVIEW_DIR = path.join(REPO_ROOT, ".scratch", "promo-preview");

function resolveBrowserPath() {
  if (process.env.BILISCRIPT_EDGE) return process.env.BILISCRIPT_EDGE;
  if (process.platform === "win32") return undefined;
  const unixCandidates = [
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/microsoft-edge",
    "/usr/bin/microsoft-edge-stable",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ];
  return unixCandidates.find((candidate) => existsSync(candidate));
}

function readDataUri(relPath, mime) {
  const abs = path.join(REPO_ROOT, relPath);
  if (!existsSync(abs)) return "";
  const b64 = readFileSync(abs).toString("base64");
  return `data:${mime};base64,${b64}`;
}

const tokensCss = readFileSync(
  path.join(REPO_ROOT, "extension", "entry", "styles", "tokens-primitive.css"),
  "utf8"
);
const logoSvgUri = readDataUri("assets/biliscript-logo.svg", "image/svg+xml");
const overviewShotUri = readDataUri("assets/demo-overview.png", "image/png");
const chatShotUri = readDataUri("assets/demo-ai-chat.png", "image/png");
const subtitleShotUri = readDataUri("assets/demo-subtitle.png", "image/png");

function buildSmallPromoHtml() {
  const shotHtml = overviewShotUri
    ? `<img class="panel-shot" src="${overviewShotUri}" alt="" />`
    : `<div class="panel-fallback">
        <div class="pf-tabs"><span class="pf-tab">字幕</span><span class="pf-tab active">概览</span><span class="pf-tab">AI 对话</span></div>
        <div class="pf-card"><span class="pf-time">0:00</span><div><div class="pf-h">长上下文与推理结构</div><div class="pf-p">区分窗口容量与跨段有效注意力</div></div></div>
        <div class="pf-card"><span class="pf-time">2:00</span><div><div class="pf-h">信息压缩率与关键取舍</div><div class="pf-p">沿着时间戳一键跳回原片语境</div></div></div>
      </div>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
${tokensCss}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
  width: 440px;
  height: 280px;
  overflow: hidden;
  font-family: var(--biliscript-primitive-font-sans);
  background: rgb(243, 245, 247);
  color: rgb(20, 23, 28);
  -webkit-font-smoothing: antialiased;
}
.canvas {
  position: relative;
  width: 440px;
  height: 280px;
  padding: 26px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background:
    radial-gradient(240px 180px at 88% 16%, rgba(140, 200, 255, 0.34), rgba(140, 200, 255, 0) 72%),
    radial-gradient(220px 160px at 12% 92%, rgba(224, 74, 117, 0.10), rgba(224, 74, 117, 0) 70%),
    linear-gradient(160deg, rgb(246, 250, 255) 0%, rgb(236, 239, 243) 100%);
}
.copy-col {
  position: relative;
  z-index: 2;
  width: 232px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.brand-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.brand-logo {
  width: 38px;
  height: 38px;
  border-radius: 10px;
  box-shadow: 0 6px 16px rgba(224, 74, 117, 0.22);
}
.brand-name {
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: rgb(20, 23, 28);
}
.headline {
  font-size: 16px;
  font-weight: 700;
  line-height: 1.38;
  letter-spacing: -0.01em;
  color: rgb(20, 23, 28);
}
.headline-accent {
  color: rgb(0, 108, 216);
}
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}
.tag {
  padding: 4px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: rgba(255, 255, 255, 0.86);
  color: rgb(78, 83, 89);
  border: 1px solid rgba(20, 23, 28, 0.08);
}
.tag-primary {
  background: rgba(0, 108, 216, 0.11);
  color: rgb(0, 108, 216);
  border-color: rgba(0, 108, 216, 0.16);
}
.preview-wrap {
  position: absolute;
  right: -24px;
  top: 20px;
  width: 206px;
  height: 296px;
  border-radius: 20px;
  background: rgb(255, 255, 255);
  border: 1px solid rgba(20, 23, 28, 0.10);
  box-shadow: -12px 18px 38px rgba(15, 23, 42, 0.13), 0 2px 8px rgba(15, 23, 42, 0.06);
  overflow: hidden;
  transform: rotate(-2.2deg);
}
.panel-shot {
  width: 100%;
  height: auto;
  display: block;
}
.panel-fallback {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pf-tabs {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  background: rgb(235, 237, 240);
  padding: 3px;
  border-radius: 10px;
  font-size: 10px;
  text-align: center;
  color: rgb(96, 100, 106);
}
.pf-tab { padding: 4px 0; border-radius: 7px; }
.pf-tab.active { background: #fff; color: rgb(0, 108, 216); font-weight: 600; }
.pf-card {
  padding: 9px;
  border-radius: 10px;
  background: rgb(246, 250, 255);
  display: flex;
  gap: 7px;
  align-items: flex-start;
}
.pf-time {
  font-size: 10px;
  font-weight: 600;
  color: rgb(0, 108, 216);
  background: rgba(0, 108, 216, 0.10);
  padding: 2px 6px;
  border-radius: 999px;
}
.pf-h { font-size: 11px; font-weight: 600; margin-bottom: 2px; }
.pf-p { font-size: 10px; color: rgb(96, 100, 106); line-height: 1.35; }
</style>
</head>
<body>
  <div class="canvas">
    <div class="copy-col">
      <div class="brand-row">
        <img class="brand-logo" src="${logoSvgUri}" alt="" />
        <span class="brand-name">BiliScript</span>
      </div>
      <div class="headline">
        在 B 站与 YouTube 视频页<br />
        <span class="headline-accent">直接精读字幕与 AI 文摘</span>
      </div>
      <div class="tags">
        <span class="tag tag-primary">免 Key 双语字幕</span>
        <span class="tag">章节与金句</span>
        <span class="tag">多模态对话</span>
        <span class="tag">时间戳笔记</span>
      </div>
    </div>
    <div class="preview-wrap">
      ${shotHtml}
    </div>
  </div>
</body>
</html>`;
}

function buildMarqueePromoHtml() {
  const primaryUri = overviewShotUri || subtitleShotUri;
  const secondaryUri = chatShotUri || subtitleShotUri || overviewShotUri;
  const thirdUri = subtitleShotUri || overviewShotUri;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
${tokensCss}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
  width: 1400px;
  height: 560px;
  overflow: hidden;
  font-family: var(--biliscript-primitive-font-sans);
  background: rgb(243, 245, 247);
  color: rgb(20, 23, 28);
  -webkit-font-smoothing: antialiased;
}
.canvas {
  position: relative;
  width: 1400px;
  height: 560px;
  padding: 64px 76px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background:
    radial-gradient(540px 380px at 84% 18%, rgba(140, 200, 255, 0.36), rgba(140, 200, 255, 0) 72%),
    radial-gradient(460px 320px at 66% 90%, rgba(165, 205, 255, 0.28), rgba(165, 205, 255, 0) 72%),
    radial-gradient(420px 300px at 8% 92%, rgba(224, 74, 117, 0.09), rgba(224, 74, 117, 0) 70%),
    linear-gradient(155deg, rgb(248, 251, 255) 0%, rgb(236, 240, 245) 100%);
}
.left-col {
  position: relative;
  z-index: 3;
  width: 560px;
  display: flex;
  flex-direction: column;
  gap: 22px;
}
.brand-head {
  display: flex;
  align-items: center;
  gap: 16px;
}
.brand-icon {
  width: 60px;
  height: 60px;
  border-radius: 16px;
  box-shadow: 0 10px 26px rgba(224, 74, 117, 0.24);
}
.brand-meta {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.brand-title {
  font-size: 34px;
  font-weight: 800;
  letter-spacing: -0.025em;
  color: rgb(20, 23, 28);
}
.brand-sub {
  font-size: 14px;
  font-weight: 600;
  color: rgb(96, 100, 106);
}
.hero-copy {
  font-size: 38px;
  font-weight: 800;
  line-height: 1.28;
  letter-spacing: -0.02em;
  color: rgb(20, 23, 28);
}
.hero-accent {
  color: rgb(0, 108, 216);
}
.desc-copy {
  font-size: 17px;
  line-height: 1.62;
  color: rgb(78, 83, 89);
  max-width: 520px;
}
.pill-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 4px;
}
.pill {
  padding: 8px 15px;
  border-radius: 999px;
  font-size: 14px;
  font-weight: 600;
  background: rgba(255, 255, 255, 0.88);
  color: rgb(20, 23, 28);
  border: 1px solid rgba(20, 23, 28, 0.09);
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.04);
}
.pill-blue {
  background: rgba(0, 108, 216, 0.11);
  color: rgb(0, 108, 216);
  border-color: rgba(0, 108, 216, 0.18);
}
.stage-right {
  position: relative;
  width: 660px;
  height: 560px;
}
.card-frame {
  position: absolute;
  border-radius: 26px;
  background: rgb(255, 255, 255);
  border: 1px solid rgba(20, 23, 28, 0.10);
  overflow: hidden;
}
.card-frame img {
  width: 100%;
  height: auto;
  display: block;
}
.card-back-left {
  width: 260px;
  height: 490px;
  left: 10px;
  top: 76px;
  transform: rotate(-4deg);
  box-shadow: 0 18px 42px rgba(15, 23, 42, 0.11);
  opacity: 0.94;
}
.card-back-right {
  width: 268px;
  height: 490px;
  right: -12px;
  top: 66px;
  transform: rotate(3.5deg);
  box-shadow: 0 18px 42px rgba(15, 23, 42, 0.12);
  opacity: 0.96;
}
.card-center {
  width: 304px;
  height: 520px;
  left: 182px;
  top: 34px;
  z-index: 2;
  box-shadow: 0 28px 68px rgba(15, 23, 42, 0.18), 0 4px 14px rgba(15, 23, 42, 0.07);
}
</style>
</head>
<body>
  <div class="canvas">
    <div class="left-col">
      <div class="brand-head">
        <img class="brand-icon" src="${logoSvgUri}" alt="" />
        <div class="brand-meta">
          <div class="brand-title">BiliScript</div>
          <div class="brand-sub">开源视频伴读扩展 · Bilibili &amp; YouTube</div>
        </div>
      </div>
      <div class="hero-copy">
        先读结构，再看细节<br />
        <span class="hero-accent">不必离开当前视频页</span>
      </div>
      <div class="desc-copy">
        内置免 Key 双语字幕翻译与联网搜索，集齐 AI 章节概览、金句分享卡、多模态时间戳追问与本地笔记沉淀。
      </div>
      <div class="pill-row">
        <span class="pill pill-blue">免 Key 双语字幕</span>
        <span class="pill">AI 章节与金句</span>
        <span class="pill">多模态对话与图解</span>
        <span class="pill">侧边分栏 &amp; 独立窗口</span>
      </div>
    </div>
    <div class="stage-right">
      ${thirdUri ? `<div class="card-frame card-back-left"><img src="${thirdUri}" alt="" /></div>` : ""}
      ${primaryUri ? `<div class="card-frame card-center"><img src="${primaryUri}" alt="" /></div>` : ""}
      ${secondaryUri ? `<div class="card-frame card-back-right"><img src="${secondaryUri}" alt="" /></div>` : ""}
    </div>
  </div>
</body>
</html>`;
}

const SPECS = [
  {
    name: "promo-440x280.png",
    htmlName: "promo-440x280.html",
    width: 440,
    height: 280,
    buildHtml: buildSmallPromoHtml
  },
  {
    name: "marquee-1400x560.png",
    htmlName: "marquee-1400x560.html",
    width: 1400,
    height: 560,
    buildHtml: buildMarqueePromoHtml
  }
];

await mkdir(OUT_DIR, { recursive: true });

if (dumpHtml) {
  await mkdir(HTML_PREVIEW_DIR, { recursive: true });
  for (const spec of SPECS) {
    const htmlFile = path.join(HTML_PREVIEW_DIR, spec.htmlName);
    await writeFile(htmlFile, spec.buildHtml(), "utf8");
    log(`已导出宣传贴片预览 HTML：${path.relative(REPO_ROOT, htmlFile)}`);
  }
}

if (dumpHtmlOnly) {
  process.exit(0);
}

let browser;
let pageCdp;

try {
  browser = await launchBrowser({
    headless: !headed,
    edgePath: resolveBrowserPath(),
    viewport: { width: 1400, height: 560, deviceScaleFactor: 2, mobile: false }
  });
  const page = await attachPage(browser, {
    viewport: { width: 1400, height: 560, deviceScaleFactor: 2, mobile: false }
  });
  pageCdp = page.cdp;

  for (const spec of SPECS) {
    await pageCdp.send("Emulation.setDeviceMetricsOverride", {
      width: spec.width,
      height: spec.height,
      deviceScaleFactor: 2,
      mobile: false
    });
    const html = spec.buildHtml();
    const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
    await pageCdp.send("Page.navigate", { url: dataUrl });
    await pageCdp.evaluate(`(async () => {
      if (document.fonts?.ready) await document.fonts.ready;
      const imgs = [...document.querySelectorAll('img')];
      await Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : img.decode().catch(() => {}))));
      return true;
    })()`);
    await sleep(200);

    const raw = await pageCdp.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false,
      clip: { x: 0, y: 0, width: spec.width, height: spec.height, scale: 1 }
    });

    const outDataUrl = await pageCdp.evaluate(`(async () => {
      const img = new Image();
      img.decoding = 'sync';
      img.src = ${JSON.stringify(`data:image/png;base64,${raw.data}`)};
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = ${spec.width};
      canvas.height = ${spec.height};
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#f3f5f7';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png');
    })()`);

    const buf = Buffer.from(String(outDataUrl).slice(String(outDataUrl).indexOf(",") + 1), "base64");
    const pngW = buf.readUInt32BE(16);
    const pngH = buf.readUInt32BE(20);
    if (pngW !== spec.width || pngH !== spec.height) {
      throw new Error(`贴片尺寸校验失败 ${spec.name}: ${pngW}x${pngH}`);
    }
    const outFile = path.join(OUT_DIR, spec.name);
    await writeFile(outFile, buf);
    log(`已输出宣传贴片 ${path.relative(REPO_ROOT, outFile)} (${pngW}x${pngH}, ${(buf.length / 1024).toFixed(1)} KB)`);
  }
} finally {
  await teardown({ browser, cdps: [pageCdp].filter(Boolean) });
}
