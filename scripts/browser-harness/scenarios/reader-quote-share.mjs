#!/usr/bin/env node

import { clickReader, closeReaderSettings, showReaderTab } from "../reader-actions.mjs";
import path from "node:path";
import { readFileSync, readdirSync, statSync } from "node:fs";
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
  sleep,
  teardown,
  waitFor,
  watchPage,
  writeEvidence
} from "../harness.mjs";

const NAME = "reader-quote-share";
const OUT_DIR = artifactDir(path.join("scenarios", NAME));
const FIXTURE_DIR = path.join(REPO_ROOT, "tests", "fixtures", "bilibili", "bilingual-walkthrough");

const SAMPLE = { bvid: "BV1mAam6tEL8", url: "https://www.bilibili.com/video/BV1mAam6tEL8/" };
const VIEWPORT = DEFAULT_VIEWPORT;
const NARROW_VIEWPORT = { width: 420, height: 800, deviceScaleFactor: 1, mobile: false };
const headed = process.argv.includes("--headed");
const fixtureOnly = process.argv.includes("--fixture-only");
const overviewOnly = process.argv.includes("--overview-only");

const SCENARIOS = [
  { id: "Q1", slug: "01-baseline-flyme-light", title: "flyme 浅色基线，校验容器、操作按钮、纹样和相纸的圆角与间距" },
  { id: "Q2", slug: "02-pointer", title: "真指针：close hover=fill-hover 字色不变、active scale(.91)；操作钮 hover/active" },
  { id: "Q3", slug: "03-keyboard", title: "真 Tab 键：focus-visible 底=fill-hover 字=text" },
  { id: "Q4", slug: "04-copy", title: "复制：busy 禁用 .45、is-success 字色=accent 不铺底、剪贴板真回读到 image/png" },
  { id: "Q5", slug: "05-save-png", title: "保存 PNG：真实下载落盘非空 PNG、is-success 主钮字色仍 on-fill" },
  { id: "Q6", slug: "06-close-paths", title: "三条关闭路径（关闭键/遮罩/Escape），每条后可重开" },
  { id: "Q7", slug: "07-theme-dark", title: "flyme 深色档：token 换值后弹窗同契约" },
  { id: "Q8", slug: "08-editorial-light", title: "editorial 浅色档（设置抽屉真实保存链路）：同契约" },
  { id: "Q9", slug: "09-editorial-dark", title: "editorial 深色档：同契约" },
  { id: "Q10", slug: "10-narrow-viewport", title: "窄视口：不横向溢出、全部操作可到达，恢复后几何还原" },
  { id: "Q11", slug: "11-reduced-motion", title: "prefers-reduced-motion：host/close transition none、close active transform none" },
  { id: "Q12", slug: "12-overview-playback", title: "概览的章节定位、划词与章内原话" }
];

let BUNDLES;
let BODIES;
let META;
try {
  BUNDLES = JSON.parse(readFileSync(path.join(FIXTURE_DIR, "bundles.json"), "utf8"));
  BODIES = JSON.parse(readFileSync(path.join(FIXTURE_DIR, "bodies.json"), "utf8"));
  META = JSON.parse(readFileSync(path.join(FIXTURE_DIR, "meta.json"), "utf8"));
} catch (error) {
  console.error(`读不到 committed fixture：${FIXTURE_DIR}\n  ${error.message}`);
  process.exit(1);
}

function pickFixtureQuote() {
  const segs = BODIES[`${SAMPLE.bvid}-zh`]?.body ?? [];
  const seg = segs.find((s) => typeof s?.from === "number" && typeof s?.content === "string" && s.content.trim()) || null;
  return seg ? { from: seg.from, content: seg.content } : null;
}
const QUOTE = pickFixtureQuote();

function formatQuoteClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail: detail === undefined ? null : detail });
  log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `  ${JSON.stringify(detail).slice(0, 320)}`}`);
  return Boolean(ok);
}
function checkEquals(name, actual, expected) {
  return check(name, actual === expected, { actual, expected });
}

function selfCheckFixture() {
  const tracks = BUNDLES[SAMPLE.bvid]?.data?.subtitle?.subtitles ?? [];
  checkEquals("fixture.sample-track-count", tracks.length, 8);
  checkEquals("fixture.zh-segments", (BODIES[`${SAMPLE.bvid}-zh`]?.body ?? []).length, 197);
  const loadable = tracks.filter((t) => t.subtitle_url).length;
  checkEquals("fixture.loadable-track-count", loadable, 8);
  const bodyKeyMissing = tracks
    .map((t) => String(t.subtitle_url).split("/").pop().replace(/\.json$/, ""))
    .filter((key) => !BODIES[key]);
  checkEquals("fixture.track-bodies-present", bodyKeyMissing.length, 0);
  checkEquals("fixture.meta-sample-bvid", META.sampleBvid, SAMPLE.bvid);
  check("fixture.quote-pickable", QUOTE !== null && QUOTE.content.length > 0, QUOTE);
  return checks.every((c) => c.ok);
}

const JS = {
  probe: `(() => {
    const host = document.querySelector('.biliscript-quote-share-host');
    if (!host) return { error: 'modal-not-open' };
    const dialog = host.querySelector('.biliscript-quote-share-dialog');
    const mask = host.querySelector('.biliscript-quote-share-mask');
    const close = host.querySelector('.biliscript-quote-share-close');
    const copy = host.querySelector('.biliscript-quote-copy-btn');
    const save = host.querySelector('.biliscript-quote-download-btn');
    const card = host.querySelector('.biliscript-quote-card');
    const cardText = host.querySelector('.biliscript-quote-card-text');
    const cardTextInner = host.querySelector('.biliscript-quote-card-text-inner');
    const sheet = host.querySelector('.biliscript-quote-card-sheet');
    const brand = host.querySelector('.biliscript-quote-card-brand');
    const motifBars = Array.from(host.querySelectorAll('.biliscript-quote-card-motif-bar'));
    const scrim = host.querySelector('.biliscript-quote-card-scrim');
    const source = host.querySelector('.biliscript-quote-card-source');
    if (!dialog || !mask || !close || !copy || !save || !card || !cardText || !sheet || !brand) {
      return { error: 'modal-node-missing' };
    }
    const probe = document.createElement('div');
    probe.style.display = 'none';
    dialog.appendChild(probe);
    const token = (name, prop) => { probe.style[prop] = 'var(' + name + ')'; return getComputedStyle(probe)[prop]; };
    const tokens = {
      surface: token('--biliscript-reader-surface', 'backgroundColor'),
      border: token('--biliscript-reader-border', 'borderTopColor'),
      shadow: token('--biliscript-reader-shadow', 'boxShadow'),
      maskBg: token('--biliscript-reader-mask-bg', 'backgroundColor'),
      text: token('--biliscript-reader-text', 'color'),
      muted: token('--biliscript-reader-muted', 'color'),
      accent: token('--biliscript-reader-accent', 'backgroundColor'),
      accentSoft: token('--biliscript-reader-accent-soft', 'backgroundColor'),
      onFill: token('--biliscript-reader-on-fill', 'color'),
      fillHover: token('--biliscript-reader-fill-hover', 'backgroundColor'),
      surface2: token('--biliscript-reader-surface-2', 'backgroundColor'),
      fineBorder: token('--biliscript-reader-fine-border', 'boxShadow')
    };
    // 淡入过渡期望值：同一探针吃上 duration/ease 两个 token 后的计算值
    probe.style.transition = 'opacity var(--biliscript-reader-duration-base) var(--biliscript-reader-ease-out)';
    tokens.hostTransition = getComputedStyle(probe).transition;
    probe.remove();
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { w: +r.width.toFixed(2), h: +r.height.toFixed(2), left: +r.left.toFixed(2), right: +r.right.toFixed(2), top: +r.top.toFixed(2), bottom: +r.bottom.toFixed(2), cx: +(r.left + r.width / 2).toFixed(1), cy: +(r.top + r.height / 2).toFixed(1) };
    };
    const csDialog = getComputedStyle(dialog);
    const csClose = getComputedStyle(close);
    const csCopy = getComputedStyle(copy);
    const csSave = getComputedStyle(save);
    const csCard = getComputedStyle(card);
    const csCardText = getComputedStyle(cardText);
    const csMask = getComputedStyle(mask);
    const csSheet = getComputedStyle(sheet);
    const csBrand = getComputedStyle(brand);
    const csScrim = scrim ? getComputedStyle(scrim) : null;
    const presetBtn = host.querySelector('.biliscript-quote-preset-btn.is-active');
    const patternBtn = host.querySelector('.biliscript-quote-pattern-btn.is-active');
    const innerRadius = cs => Math.max(0, parseFloat(cs.borderTopLeftRadius) - parseFloat(cs.paddingLeft) - parseFloat(cs.borderLeftWidth));
    const cornerShape = csDialog.cornerShape || csDialog.getPropertyValue('corner-shape') || '';
    return {
      innerRadius: {
        dialog: innerRadius(csDialog),
        sheet: innerRadius(csSheet),
        patterns: patternBtn ? innerRadius(getComputedStyle(patternBtn.parentElement)) : null
      },
      view: (() => { const v = document.getElementById('biliscript-reading-view'); return v ? { theme: v.getAttribute('data-theme'), palette: v.getAttribute('data-palette') } : null; })(),
      rects: { dialog: rect(dialog), close: rect(close), copy: rect(copy), save: rect(save), card: rect(card), text: rect(cardText), textInner: cardTextInner ? rect(cardTextInner) : null, sheet: rect(sheet), brand: rect(brand), preset: presetBtn ? rect(presetBtn) : null, pattern: patternBtn ? rect(patternBtn) : null },
      sheet: { backgroundColor: csSheet.backgroundColor },
      brand: { text: brand.textContent.trim(), color: csBrand.color, fontWeight: csBrand.fontWeight, fontSize: csBrand.fontSize },
      scrim: scrim ? { backgroundColor: csScrim.backgroundColor } : null,
      motif: motifBars.length ? {
        count: motifBars.length,
        bars: motifBars.map((el) => ({
          ...rect(el),
          color: getComputedStyle(el).backgroundColor,
          radius: getComputedStyle(el).borderRadius
        }))
      } : null,
      hasSourceTitle: !!source,
      hasTimestamp: !!host.querySelector('.biliscript-quote-card-timestamp'),
      dialog: {
        backgroundColor: csDialog.backgroundColor,
        borderTopColor: csDialog.borderTopColor,
        borderRadius: csDialog.borderRadius,
        boxShadow: csDialog.boxShadow,
        cornerShape: String(cornerShape).trim(),
        transition: getComputedStyle(host).transition
      },
      mask: { backgroundColor: csMask.backgroundColor },
      close: {
        width: csClose.width, height: csClose.height, borderRadius: csClose.borderRadius,
        backgroundColor: csClose.backgroundColor, color: csClose.color, transform: csClose.transform,
        transition: csClose.transition,
        svgW: close.querySelector('svg') ? getComputedStyle(close.querySelector('svg')).width : null
      },
      copy: { height: csCopy.height, borderRadius: csCopy.borderRadius, backgroundColor: csCopy.backgroundColor, color: csCopy.color, opacity: csCopy.opacity },
      save: { height: csSave.height, borderRadius: csSave.borderRadius, backgroundColor: csSave.backgroundColor, color: csSave.color, filter: csSave.filter, fontWeight: csSave.fontWeight },
      card: {
        borderRadius: csCard.borderRadius,
        fontSize: csCardText.fontSize,
        fitSize: card.style.getPropertyValue('--quote-fit-size').trim(),
        fontFamily: csCardText.fontFamily,
        fontVariantNumeric: csCardText.fontVariantNumeric,
        textAlign: csCardText.textAlign,
        text: cardText.textContent,
        preset: card.dataset.preset,
        pattern: card.dataset.pattern,
        boxShadow: csCard.boxShadow
      },
      preset: presetBtn ? (() => { const cs = getComputedStyle(presetBtn); return { borderRadius: cs.borderRadius, backgroundColor: cs.backgroundColor, color: cs.color, fontWeight: cs.fontWeight, borderTopWidth: cs.borderTopWidth, boxShadow: cs.boxShadow, count: host.querySelectorAll('.biliscript-quote-preset-btn').length }; })() : null,
      pattern: patternBtn ? (() => { const cs = getComputedStyle(patternBtn); return { borderRadius: cs.borderRadius, backgroundColor: cs.backgroundColor, color: cs.color, fontWeight: cs.fontWeight, borderTopWidth: cs.borderTopWidth, boxShadow: cs.boxShadow, count: host.querySelectorAll('.biliscript-quote-pattern-btn').length }; })() : null,
      tokens
    };
  })()`,
  modalOpen: `!!document.querySelector('.biliscript-quote-share-host')`,
  pauseMedia: `(() => {
    const media = [...document.querySelectorAll('video,audio')];
    const wasPlaying = media.filter(m => !m.paused).length;
    media.forEach(m => { try { m.pause(); } catch {} });
    return { wasPlaying };
  })()`,
  isDark: `document.getElementById('biliscript-reading-view').getAttribute('data-theme') === 'dark'`,
  isLight: `document.getElementById('biliscript-reading-view').getAttribute('data-theme') !== 'dark'`,
  isEditorial: `document.getElementById('biliscript-reading-view').getAttribute('data-palette') === 'editorial'`,
  settingsPanelOpen: `(() => { const p = document.getElementById('biliscript-reading-settings-panel'); return !!p && !p.hidden; })()`,
  overviewBodyActive: `(() => { const b = document.getElementById('biliscript-reading-tabbody-overview'); return !!b && b.classList.contains('is-active') && !b.hidden; })()`,
  setEditorialPalette: `(() => {
    const sel = document.getElementById('readerPalette');
    if (!sel) return { ok: false, reason: 'palette-select-missing' };
    sel.value = 'editorial';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: sel.value === 'editorial', value: sel.value };
  })()`
};

const readerModule = 'globalThis.__BILISCRIPT_RESOLVE_CHUNK__("reader/index.ts")';
const contentScriptContexts = new Set();
let readerContextId = null;

async function evaluateInContentScript(expression, contextId = readerContextId) {
  const result = await pageCdp.send("Runtime.evaluate", {
    expression,
    contextId,
    awaitPromise: true,
    returnByValue: true
  });
  if (result?.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  }
  return result?.result?.value;
}

async function findContentScriptContext() {
  for (const contextId of contentScriptContexts) {
    try {
      const available = await evaluateInContentScript(
        `typeof globalThis.__BILISCRIPT_RESOLVE_CHUNK__ === 'function' && typeof ${readerModule}?.renderReadingOverview === 'function'`,
        contextId
      );
      if (available) {
        readerContextId = contextId;
        return contextId;
      }
    } catch {}
  }
  return null;
}

function renderOverviewExpression(quote, completed = null) {
  const quoteSeconds = Math.max(0, Math.floor(Number(quote?.from) || 0));
  const quoteText = String(quote?.content || "").trim();
  const quoteBlock = `> [${formatQuoteClock(quoteSeconds)}] ${quoteText}`;
  const outOfRangeBlock = `> [${formatQuoteClock((Number(META.sampleDuration) || 0) + 60)}] 越界原话应降级为普通引用块。`;
  const firstSummary = `**评分机制**会影响回答策略。\n\n如果猜错和放弃得分相同，猜测就有机会得分。\n\n${quoteBlock}`;
  const secondSummary = `仅靠已有数据无法推演所有事实，回答策略还受产品价值影响。\n\n${outOfRangeBlock}`;
  return `(() => {
    const body = document.getElementById('biliscript-reading-overview-body');
    if (!body) return { ok: false, reason: 'overview-body-missing' };
    const apply = (mod) => {
      const snapshot = {
        phase: 'ready',
        chapterDanmaku: {
          upItems: [], featuredItems: [], sampledSegments: 1, totalSegments: 1, totalRawCount: 128,
          hotspots: [{
            startSec: 30, endSec: 40, count: 32, repetitive: false,
            examples: [{ timeSec: 32, content: '原来猜错和不答得分一样' }, { timeSec: 35, content: '这里的例子讲得很清楚' }]
          }]
        },
        analysis: {
          hasConclusion: true,
          summary: '视频从模型幻觉的成因谈起，说明评分机制、语言本质与数据局限，并给出选择 AI 工具的判断标准。',
          chapters: [
            { from: 0, to: 60, title: '机器幻觉的成因：评分机制与语言本质', summary: ${JSON.stringify(firstSummary)} },
            { from: 60, to: 120, title: '幻觉无法彻底避免：商业价值与数据局限', summary: ${JSON.stringify(secondSummary)} },
            { from: 120, to: 180, title: '如何选择 AI：接得上与对得齐', summary: '能力匹配实际需求，比单纯追求更强模型更重要。' },
            { from: 180, to: 240, title: '总结：理解边界再使用工具', summary: '把模型放在适合的位置，同时保留人的判断。' }
          ]
        },
        aiChapters: true,
        progressText: '',
        errorText: '',
        stripText: '',
        generatedFor: 'overview-fixture'
      };
      const completed = ${JSON.stringify(completed)};
      if (completed !== null) {
        const { analysis } = snapshot;
        snapshot.phase = 'generating';
        snapshot.directory = analysis.chapters.map(item => ({ ...item, summary: '' }));
        snapshot.preview = { ...analysis, chapters: analysis.chapters.slice(0, completed) };
        snapshot.analysis = null;
      }
      mod.renderReadingOverview(snapshot);
      return !!body.querySelector('.biliscript-reading-ov-quote-seek');
    };
    return { ok: apply(${readerModule}) };
  })()`;
}

function openQuoteShareModalExpression(quote) {
  return `(() => {
    const mod = ${readerModule};
    if (!mod || typeof mod.openQuoteShareModal !== 'function') return { ok: false, reason: 'modal-api-missing' };
    mod.openQuoteShareModal({ content: ${JSON.stringify(String(quote?.content || "").trim())} });
    return { ok: true };
  })()`;
}

async function routeOverviewFixture(cdp, sessionId) {
  const { sampleAid: aid, sampleBvid: bvid, sampleCid: cid, sampleDuration: duration } = META;
  const page = `<!doctype html><meta charset="utf-8"><title>模型幻觉与评分机制</title>
    <div id="bilibili-player"><div class="bpx-player-container">
      <video width="640" height="360" muted preload="none"></video>
    </div></div>`;
  const view = { code: 0, data: {
    aid, bvid, cid, duration, title: "模型幻觉与评分机制", owner: { name: "示例" },
    pages: [{ page: 1, part: "模型幻觉与评分机制", cid, duration }]
  } };
  cdp.on("Fetch.requestPaused", ({ requestId, request, resourceType }, owner) => {
    if ((owner ?? null) !== (sessionId ?? null)) return;
    const url = new URL(request.url);
    const isDocument = resourceType === "Document";
    const payload = url.pathname.startsWith("/x/web-interface/view") ? view
      : url.pathname.endsWith("/v2") ? BUNDLES[bvid]
      : BODIES[path.basename(url.pathname, ".json")] ?? { code: 0, data: {} };
    return cdp.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200,
      responseHeaders: [{ name: "Content-Type", value: isDocument ? "text/html; charset=utf-8" : "application/json" }],
      body: Buffer.from(isDocument ? page : JSON.stringify(payload)).toString("base64")
    }, sessionId);
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "https://*" }] }, sessionId);
}

function fixturePatchExpression() {
  return `(() => {
    const FIX = ${JSON.stringify({ bundles: BUNDLES, bodies: BODIES })};
    const g = globalThis;
    if (!g.__quoteShareHarness) {
      g.__quoteShareHarness = { bundles: FIX.bundles, bodies: FIX.bodies, hits: [] };
      const orig = g.fetch.bind(g);
      g.fetch = async (input, init) => {
        const st = g.__quoteShareHarness;
        const url = typeof input === 'string' ? input : ((input && input.url) || String(input));
        if (/x\\/player\\/(?:wbi\\/)?v2/.test(url)) {
          const bvid = (url.match(/bvid=([A-Za-z0-9]+)/) || [])[1] || '';
          st.hits.push({ kind: 'bundle', bvid });
          return new Response(JSON.stringify(st.bundles[bvid] || { code: 0, data: { subtitle: { subtitles: [] } } }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        const m = url.match(/walkthrough-fixture\\/([A-Za-z0-9\\-]+)\\.json/);
        if (m) {
          const payload = st.bodies[m[1]];
          st.hits.push({ kind: 'body', key: m[1] });
          if (payload === undefined) return new Response('{"body":[]}', { status: 404, headers: { 'content-type': 'application/json' } });
          return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return orig(input, init);
      };
    } else {
      g.__quoteShareHarness.bundles = FIX.bundles;
      g.__quoteShareHarness.bodies = FIX.bodies;
    }
    return 'fixture-ready';
  })()`;
}

async function dispatchClick(pageCdp, x, y) {
  const px = Math.round(x);
  const py = Math.round(y);
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: px, y: py, button: "none", clickCount: 0 });
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: px, y: py, button: "left", buttons: 1, clickCount: 1 });
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: px, y: py, button: "left", buttons: 0, clickCount: 1 });
  return { x: px, y: py };
}

async function movePointer(pageCdp, x, y) {
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(x), y: Math.round(y), button: "none", clickCount: 0 });
}

async function hitTestElement(pageCdp, label, locateExpr, viewport) {
  const vw = viewport?.width ?? VIEWPORT.width;
  const vh = viewport?.height ?? VIEWPORT.height;
  return pageCdp.evaluate(`(() => {
    const el = ${locateExpr};
    if (!el) return { ok: false, label: ${JSON.stringify(label)}, reason: 'not-found' };
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    return {
      ok: r.width > 0 && r.height > 0 && cx >= 0 && cy >= 0 && cx <= ${vw} && cy <= ${vh} && !!hit && (hit === el || el.contains(hit)),
      label: ${JSON.stringify(label)},
      rect: { w: +r.width.toFixed(2), h: +r.height.toFixed(2) },
      center: { x: +cx.toFixed(1), y: +cy.toFixed(1) },
      hitTag: hit ? hit.tagName + '.' + String(hit.className || '').slice(0, 40) : null
    };
  })()`);
}

async function clickElement(pageCdp, label, locateExpr, viewport) {
  const info = await hitTestElement(pageCdp, label, locateExpr, viewport);
  if (!info?.ok) return { ok: false, label, ...info };
  await dispatchClick(pageCdp, info.center.x, info.center.y);
  return { ok: true, label, rect: info.rect };
}

async function mustClick(pageCdp, checkName, label, locateExpr, viewport) {
  const result = await clickElement(pageCdp, label, locateExpr, viewport);
  check(checkName, result.ok === true, result.ok ? { label } : result);
  return result;
}

async function dragSelectText(locateExpr) {
  const { left, right, y } = await waitFor("正文可划词", () => pageCdp.evaluate(`(() => {
    const el = ${locateExpr};
    const rect = el.getBoundingClientRect();
    const left = rect.left + 2, right = rect.right - 2, y = rect.top + rect.height / 2;
    const hits = x => el.contains(document.elementFromPoint(x, y));
    return rect.height > 0 && left < right && hits(left) && hits(right) && { left, right, y };
  })()`));
  await movePointer(pageCdp, left, y);
  const mouse = (type, x, buttons) => pageCdp.send("Input.dispatchMouseEvent", {
    type, x, y, buttons, button: "left", clickCount: 1
  });
  await mouse("mousePressed", left, 1);
  await mouse("mouseMoved", right, 1);
  await mouse("mouseReleased", right, 0);
  return waitFor("概览划词工具栏", () => pageCdp.evaluate(`
    !!document.querySelector('#biliscript-reading-explain-pop[data-source="overview"]:not([hidden])') &&
    getSelection().toString().trim()
  `));
}

async function sampleWhilePressed(pageCdp, x, y, sampleExpr, durationMs = 200) {
  await movePointer(pageCdp, x, y);
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: Math.round(x), y: Math.round(y), button: "left", buttons: 1, clickCount: 1 });
  const samples = await pageCdp.evaluate(`(() => new Promise((resolve) => {
    const sample = () => ${sampleExpr};
    const samples = [];
    const started = Date.now();
    const timer = setInterval(() => {
      samples.push(sample());
      if (Date.now() - started >= ${durationMs}) {
        clearInterval(timer);
        resolve(samples);
      }
    }, 16);
  }))()`);
  await movePointer(pageCdp, 8, 8);
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 8, y: 8, button: "left", buttons: 0, clickCount: 1 });
  return samples;
}

async function pressKey(pageCdp, key, code, vk, modifiers = 0) {
  await pageCdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, code, key, modifiers });
  await pageCdp.send("Input.dispatchKeyEvent", { type: "keyUp", windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, code, key, modifiers });
}

async function closeModalIfOpen(label) {
  if (!(await pageCdp.evaluate(JS.modalOpen))) return;
  await pressKey(pageCdp, "Escape", "Escape", 27);
  await expectModalClosed(label);
}

async function pausePageMedia() {
  try {
    return await pageCdp.evaluate(JS.pauseMedia);
  } catch (error) {
    return { error: error.message };
  }
}

const evidence = {
  meta: {
    startedAt: new Date().toISOString(),
    scenario: NAME,
    overviewOnly,
    dist: DEFAULT_DIST,
    viewport: VIEWPORT,
    narrowViewport: NARROW_VIEWPORT,
    sampleUrl: SAMPLE.url,
    quote: QUOTE,
    headed,
    fixtureDir: path.relative(REPO_ROOT, FIXTURE_DIR),
    node: process.version
  },
  fixture: {},
  scenarios: {},
  timeline: [],
  screenshots: []
};

let browser = null;
let browserCdp = null;
let pageCdp = null;
let worker = null;
let patchKeepAlive = null;
let fixturePatchEnabled = false;

function record(id, payload) {
  evidence.scenarios[id] = { ...(evidence.scenarios[id] || {}), ...payload };
  evidence.timeline.push({ at: new Date().toISOString(), scenario: id, note: payload.note || "" });
}

async function shot(base, note) {
  try {
    const file = await screenshot(pageCdp, path.join(OUT_DIR, `${base}.png`));
    evidence.screenshots.push({ file: path.basename(file), note });
    return file;
  } catch (error) {
    log(`截图失败 ${base}：${error.message}`);
    return null;
  }
}

async function installFixturePatch() {
  if (!worker?.handle) throw new Error("SW 未连接，装不了 fixture 补丁");
  return worker.handle.cdp.evaluate(fixturePatchExpression(), { sessionId: worker.handle.sessionId, timeoutMs: 30000 });
}

function startFixtureKeepAlive() {
  if (patchKeepAlive) clearInterval(patchKeepAlive);
  patchKeepAlive = setInterval(() => {
    void (async () => {
      try {
        const alive = await worker.evaluate(`(globalThis.__quoteShareHarness ? 'alive' : 'gone')`, 8000);
        if (alive !== "alive") {
          await installFixturePatch();
          log("fixture 补丁已随 SW 重启重打");
        }
      } catch {}
    })();
  }, 1500);
  patchKeepAlive.unref?.();
}

async function openModalViaQuote(label) {
  const attempts = [];
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const opened = await evaluateInContentScript(openQuoteShareModalExpression(QUOTE));
    attempts.push({ attempt, opened });
    if (!opened?.ok) {
      await sleep(400);
      continue;
    }
    try {
      await waitFor(`${label}：弹窗布局稳定`, () => pageCdp.evaluate(`(() => {
        const dialog = document.querySelector('.biliscript-quote-share-dialog');
        return !!dialog && dialog.getAnimations().every(animation => animation.playState === 'finished');
      })()`), { timeoutMs: 3000, intervalMs: 120 });
      return { ok: true, attempts };
    } catch {
    }
  }
  return { ok: false, attempts };
}

async function expectModalOpen(label) {
  const opened = await openModalViaQuote(label);
  check(`${label}.modal-opened`, opened.ok === true, opened.ok ? { attempts: opened.attempts.length } : opened);
  return opened.ok;
}

async function expectModalClosed(label) {
  let closed = false;
  try {
    await waitFor(`${label}：弹窗关闭`, async () => !(await pageCdp.evaluate(JS.modalOpen)), { timeoutMs: 4000, intervalMs: 120 });
    closed = true;
  } catch {}
  check(`${label}.modal-closed`, closed, null);
  return closed;
}

async function switchTheme(label, target ) {
  const probe = target === "dark" ? JS.isDark : JS.isLight;
  await clickReader(pageCdp, "#biliscript-reading-chat-more-btn");
  await mustClick(pageCdp, `${label}.theme-toggle-hittable`, "主题切换", `document.getElementById('biliscript-reading-theme-select')`);
  try {
    await waitFor(`${label}：主题切到 ${target}`, () => pageCdp.evaluate(probe), { timeoutMs: 15000, intervalMs: 200 });
    return true;
  } catch (error) {
    check(`${label}.theme-${target}-applied`, false, { error: error.message });
    return false;
  }
}

async function switchPaletteEditorial(label) {
  await clickReader(pageCdp, "#biliscript-reading-chat-history-btn");
  await mustClick(pageCdp, `${label}.settings-open-hittable`, "设置", `document.getElementById('biliscript-reading-settings-btn')`);
  try {
    await waitFor(`${label}：设置抽屉展开`, () => pageCdp.evaluate(JS.settingsPanelOpen), { timeoutMs: 8000, intervalMs: 150 });
  } catch (error) {
    check(`${label}.settings-open`, false, { error: error.message });
    return false;
  }
  try {
    await waitFor(`${label}：色板下拉挂载`, () => pageCdp.evaluate(`!!document.getElementById('readerPalette')`), { timeoutMs: 10000, intervalMs: 200 });
  } catch (error) {
    check(`${label}.palette-select-mounted`, false, { error: error.message });
    return false;
  }
  const set = await pageCdp.evaluate(JS.setEditorialPalette);
  check(`${label}.palette-select-set`, set?.ok === true, set);
  try {
    await waitFor(`${label}：视图切到 editorial`, () => pageCdp.evaluate(JS.isEditorial), { timeoutMs: 15000, intervalMs: 200 });
  } catch (error) {
    check(`${label}.editorial-applied`, false, { error: error.message });
    return false;
  }
  await closeReaderSettings(pageCdp);
  return true;
}

function checkQuoteRadii(label, probe) {
  const verify = (name, expected) => {
    const actual = parseFloat(probe?.[name]?.borderRadius);
    check(`${label}.${name}-radius`, Number.isFinite(expected) && Math.abs(actual - expected) < 0.1, { actual, expected });
  };
  verify("card", probe?.innerRadius?.sheet);
  verify("pattern", probe?.innerRadius?.patterns);
  verify("copy", probe?.innerRadius?.dialog);
  verify("save", probe?.innerRadius?.dialog);
}

async function probeThemedModal(label) {
  const p = await pageCdp.evaluate(JS.probe);
  const s = p?.dialog || {};
  const t = p?.tokens || {};
  const borderless = p?.view?.palette !== "editorial";
  check(`${label}.dialog-radius-28`, s.borderRadius === "28px", { borderRadius: s.borderRadius });
  check(`${label}.dialog-bg-is-surface-token`, p && s.backgroundColor === t.surface, { bg: s.backgroundColor, token: t.surface });
  check(
    `${label}.dialog-border-${borderless ? "transparent" : "is-token"}`,
    p && s.borderTopColor === (borderless ? "rgba(0, 0, 0, 0)" : t.border),
    { border: s.borderTopColor, token: borderless ? null : t.border }
  );
  check(`${label}.dialog-shadow-is-token`, p && s.boxShadow === t.shadow, { shadow: s.boxShadow, token: t.shadow });
  check(`${label}.mask-is-token`, p && p.mask?.backgroundColor === t.maskBg, { mask: p?.mask?.backgroundColor, token: t.maskBg });
  check(`${label}.close-color-is-text-token`, p && p.close?.color === t.text, { color: p?.close?.color, token: t.text });
  check(`${label}.save-bg-is-accent`, p && p.save?.backgroundColor === t.accent, { bg: p?.save?.backgroundColor, token: t.accent });
  check(`${label}.save-color-is-on-fill`, p && p.save?.color === t.onFill, { color: p?.save?.color, token: t.onFill });
  checkQuoteRadii(label, p);
  return p;
}

async function main() {
  evidence.meta.dist = DEFAULT_DIST;
  const fixtureOk = selfCheckFixture();
  evidence.fixture.selfCheck = { ok: fixtureOk, checks: checks.length };
  if (!fixtureOk) log("fixture 自检未全过，继续跑但读数不可当验收证据");

  browser = await launchBrowser({ headless: !headed, viewport: VIEWPORT });
  evidence.meta.browser = browser.version?.Browser;
  evidence.meta.port = browser.port;
  evidence.meta.browserPid = browser.pid;
  evidence.meta.muted = browser.muted;
  evidence.meta.sync = browser.sync;

  try {
    const version = await (await fetch(`http://127.0.0.1:${browser.port}/json/version`)).json();
    browserCdp = await CDP.connect(version.webSocketDebuggerUrl);
    evidence.meta.browserWs = true;
  } catch (error) {
    evidence.meta.browserWs = false;
    evidence.meta.browserWsError = error.message;
    log(`浏览器级 CDP 连不上：${error.message}（剪贴板/下载授权将不可用）`);
  }

  const page = await attachPage(browser, { viewport: VIEWPORT });
  pageCdp = page.cdp;
  pageCdp.on("Runtime.executionContextCreated", ({ context }) => {
    if (context.auxData?.isDefault === false) contentScriptContexts.add(context.id);
  });
  pageCdp.on("Runtime.executionContextDestroyed", ({ executionContextId }) => {
    contentScriptContexts.delete(executionContextId);
    if (readerContextId === executionContextId) readerContextId = null;
  });
  pageCdp.on("Runtime.executionContextsCleared", () => {
    contentScriptContexts.clear();
    readerContextId = null;
  });
  await pageCdp.send("Page.bringToFront").catch(() => {});
  const watched = watchPage(pageCdp);
  evidence.meta.consoleLog = watched.consoleLog;

  worker = createWorkerSession({
    pageCdp,
    browser,
    onReconnect: async (handle) => {
      if (overviewOnly) return routeOverviewFixture(handle.cdp, handle.sessionId);
      if (!fixturePatchEnabled) return;
      try {
        await handle.cdp.evaluate(fixturePatchExpression(), { sessionId: handle.sessionId, timeoutMs: 30000 });
        log("SW 重连：fixture 补丁已重打");
      } catch (error) {
        log(`SW 重连后 fixture 补丁重打失败：${error.message}`);
      }
    }
  });
  const workerUp = await worker.ensureAlive();
  check("sw-attach", workerUp, { url: worker.handle?.url });

  const swUrl = worker.handle?.url || "";
  const idMatch = swUrl.match(/chrome-extension:\/\/([a-z]+)\//);
  const extensionId = idMatch ? idMatch[1] : null;
  check("extension-id-derived", extensionId !== null, { swUrl });

  await worker.evaluate("chrome.storage.sync.set({ timestampSeekAutoPlay: false, autoGenerateOverview: false })");
  if (overviewOnly) {
    await routeOverviewFixture(pageCdp);
    await pageCdp.send("Page.navigate", { url: SAMPLE.url + "?biliscript_reader=1" });
  } else {
    await pageCdp.send("Page.navigate", { url: SAMPLE.url });
    const readerButton = `document.getElementById('biliscript-script-button')`;
    await waitFor("阅读按钮可点击", async () => (await hitTestElement(pageCdp, "进入阅读模式", readerButton)).ok, { timeoutMs: 30000, intervalMs: 300 });
    fixturePatchEnabled = true;
    evidence.meta.patchResult = await installFixturePatch();
    startFixtureKeepAlive();
    const scriptBtn = await clickElement(pageCdp, "进入阅读模式", readerButton);
    check("enter-reading-mode", scriptBtn.ok === true, scriptBtn);
  }
  await waitFor("阅读视图打开", async () =>
    pageCdp.evaluate(`(() => { const v = document.getElementById('biliscript-reading-view'); return !!v && v.classList.contains('open') && v.getAttribute('data-biliscript-reader-ready') !== '0'; })()`), { timeoutMs: 30000, intervalMs: 250 });
  await showReaderTab(pageCdp, "subtitle");
  await waitFor("fixture 字幕上屏", async () =>
    pageCdp.evaluate(`document.querySelectorAll('#biliscript-reading-subtitle .biliscript-reading-item').length`), { timeoutMs: 45000, intervalMs: 400 });
  await pausePageMedia();

  await mustClick(pageCdp, "overview-tab-hittable", "概览 tab", `document.getElementById('biliscript-reading-tab-overview')`);
  try {
    await waitFor("概览 tab 激活", () => pageCdp.evaluate(JS.overviewBodyActive), { timeoutMs: 8000, intervalMs: 150 });
  } catch (error) {
    check("overview-tab-active", false, { error: error.message });
  }
  await pausePageMedia();

  await waitFor("扩展内容脚本执行上下文", findContentScriptContext, { timeoutMs: 15000, intervalMs: 200 });
  evidence.meta.readerContextId = readerContextId;
  const readerReady = await evaluateInContentScript(`typeof ${readerModule}?.renderReadingOverview === 'function'`);
  check("reader-module-ready", readerReady);

  try {
    {
      const keyword = `document.querySelector('.biliscript-reading-ov-emphasis')`;
      const scroll = "document.getElementById('biliscript-reading-overview-body').scrollTop";
      await evaluateInContentScript(renderOverviewExpression(QUOTE, 1));
      checkEquals("Q12.pending-bodies", await pageCdp.evaluate(`
        document.querySelectorAll('.biliscript-reading-ov-chapter .biliscript-reading-ov-lines').length
      `), 3);
      await pageCdp.evaluate(`Promise.allSettled(document.getElementById("biliscript-reading-view")
        .getAnimations({ subtree: true }).filter(a => a.effect.getComputedTiming().endTime !== Infinity)
        .map(a => a.finished)).then(() => true)`);
      check("Q12.loading-screenshot", await shot("12-overview-loading", "第一章已生成，后续章节等待填充"));
      await pageCdp.evaluate(`${keyword}.scrollIntoView({ block: "center", behavior: "instant" })`);
      checkEquals("Q12.preview-selection", await dragSelectText(keyword), "评分机制");
      const readingPosition = await pageCdp.evaluate(scroll);
      await evaluateInContentScript(renderOverviewExpression(QUOTE, 2));
      checkEquals("Q12.stream-position", await pageCdp.evaluate(scroll), readingPosition);
      checkEquals("Q12.stream-selection", await pageCdp.evaluate("getSelection().toString().trim()"), "评分机制");
      const rendered = await evaluateInContentScript(renderOverviewExpression(QUOTE));
      check("Q12.overview-rendered", rendered?.ok === true, rendered);
      checkEquals("Q12.ready-selection", await pageCdp.evaluate("getSelection().toString().trim()"), "评分机制");
      await pressKey(pageCdp, "Escape", "Escape", 27);
      await pageCdp.evaluate(`${keyword}.scrollIntoView({ block: "center", behavior: "instant" })`);
      await mustClick(pageCdp, "Q12.clear-selection", "点击正文收起选区", keyword);
      checkEquals("Q12.selection-cleared", await pageCdp.evaluate("getSelection().toString()"), "");
      const chapter = '.biliscript-reading-ov-chapter[data-seconds="120"]';
      const seek = `document.querySelector('${chapter} .biliscript-reading-ov-chapter-seek')`;
      await pageCdp.evaluate(`${seek}.scrollIntoView({ block: "center", behavior: "instant" })`);
      const before = await pageCdp.evaluate(scroll);
      await mustClick(pageCdp, "Q12.chapter-seek", "章节标题", seek);
      await movePointer(pageCdp, 2, 2);
      await waitFor("章节跳转及播放高亮", () => pageCdp.evaluate(`
        document.querySelector('${chapter}.is-active[aria-current="true"]') !== null &&
        Math.abs(document.querySelector("video").currentTime - 120) < 0.1
      `));
      const probe = await pageCdp.evaluate(`(async () => {
        const body = document.getElementById('biliscript-reading-overview-body');
        const first = body.querySelector('.biliscript-reading-ov-chapter');
        const active = body.querySelector('.biliscript-reading-ov-chapter.is-active');
        const summary = body.querySelector('.biliscript-reading-ov-conclusion');
        const header = node => node.querySelector('.biliscript-reading-ov-chapter-seek');
        const quote = first.querySelector('.biliscript-reading-ov-quote');
        await Promise.allSettled(header(active).getAnimations().map(animation => animation.finished));
        return {
          ordered: Boolean(summary.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING) &&
            Boolean(first.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING),
          summary: summary.textContent,
          firstTitle: first.querySelector('.biliscript-reading-ov-chapter-title').textContent,
          inline: quote?.querySelector('.biliscript-reading-ov-quote-text')?.textContent ?? null,
          inlineSeconds: quote ? Number(quote.dataset.seconds) : null,
          degradedCount: body.querySelectorAll('blockquote.biliscript-reading-ov-blockquote').length,
          shareCount: body.querySelectorAll('.biliscript-reading-ov-quote-share').length,
          copyCount: body.querySelectorAll('.biliscript-reading-ov-quote-copy').length,
          activeCount: body.querySelectorAll('.biliscript-reading-ov-chapter.is-active').length,
          activeHeader: getComputedStyle(header(active)).backgroundColor,
          inactiveHeader: getComputedStyle(header(first)).backgroundColor,
          scrollAfter: body.scrollTop
        };
      })()`);
      const quoteSeconds = Math.max(0, Math.floor(Number(QUOTE?.from) || 0));
      check("Q12.section-order", probe.ordered, probe);
      check("Q12.summary-present", probe.summary.includes("模型幻觉"), { summary: probe.summary });
      checkEquals("Q12.full-chapter-title", probe.firstTitle, "机器幻觉的成因：评分机制与语言本质");
      checkEquals("Q12.inline-quote-text", probe.inline, String(QUOTE?.content || "").trim());
      checkEquals("Q12.inline-quote-seconds", probe.inlineSeconds, quoteSeconds);
      checkEquals("Q12.out-of-range-quote-degraded", probe.degradedCount, 1);
      checkEquals("Q12.no-quote-share-buttons", probe.shareCount, 0);
      checkEquals("Q12.no-quote-copy-buttons", probe.copyCount, 0);
      checkEquals("Q12.single-active-chapter", probe.activeCount, 1);
      check("Q12.active-heading-distinct", probe.activeHeader !== probe.inactiveHeader, probe);
      checkEquals("Q12.no-auto-scroll", probe.scrollAfter, before);
      await pageCdp.evaluate(`${scroll} = 0`);
      check("Q12.playback-screenshot", await shot("12-overview-playback", "核心结论、章内原话和播放高亮"));

      await mustClick(pageCdp, "Q12.body-click", "正文重点", keyword);
      const selection = await dragSelectText(keyword);
      checkEquals("Q12.selected-keyword", selection, "评分机制");
      check("Q12.selection-screenshot", await shot("12-overview-selection", "章节正文划词工具栏"));
      await pressKey(pageCdp, "Escape", "Escape", 27);
      await mustClick(pageCdp, "Q12.clear-selection-for-quote", "点击正文收起选区", keyword);
      checkEquals("Q12.selection-cleared-for-quote", await pageCdp.evaluate("getSelection().toString()"), "");
      const quoteSeek = `document.querySelector('.biliscript-reading-ov-chapter .biliscript-reading-ov-quote .biliscript-reading-ov-quote-seek')`;
      await pageCdp.evaluate(`${quoteSeek}.scrollIntoView({ block: "center", behavior: "instant" })`);
      await movePointer(pageCdp, 2, 2);
      await mustClick(pageCdp, "Q12.quote-seek", "章内原话时间戳", quoteSeek);
      await waitFor("章内原话时间戳跳转", () => pageCdp.evaluate(`Math.abs(document.querySelector("video").currentTime - ${quoteSeconds}) < 0.1`));
      const after = await pageCdp.evaluate('document.querySelector("video").currentTime');
      check("Q12.quote-seek-without-share", Math.abs(after - quoteSeconds) < 0.1, { after, expected: quoteSeconds });
      const peak = "document.querySelector('.biliscript-reading-ov-hotspot')";
      const preview = "document.querySelector('.biliscript-reading-ov-hotspot-preview')";
      await movePointer(pageCdp, 2, 2);
      await pageCdp.evaluate(`${peak}.scrollIntoView({ block: "center", behavior: "instant" })`);
      checkEquals("Q12.preview-hidden", await pageCdp.evaluate(`${preview}.getClientRects().length`), 0);
      const point = await hitTestElement(pageCdp, "章节弹幕热点", peak);
      if (!point.ok) throw new Error(`弹幕热点不可点击：${JSON.stringify(point)}`);
      await movePointer(pageCdp, point.center.x, point.center.y);
      await waitFor("悬停显示章内弹幕", () => pageCdp.evaluate(`${preview}.offsetHeight > 0`));
      const visible = await pageCdp.evaluate(`(() => {
        const el = ${preview};
        return el.innerText.includes("这里的例子讲得很清楚") && el.scrollWidth <= el.clientWidth;
      })()`);
      check("Q12.hotspot-preview", visible);
      check("Q12.hotspot-screenshot", await shot("12-chapter-hotspot", "悬停显示章节弹幕摘句"));
      await mustClick(pageCdp, "Q12.hotspot-click", "弹幕热点", peak);
      await waitFor("跳到热点起点", () => pageCdp.evaluate('Math.abs(document.querySelector("video").currentTime - 30) < 0.1'));
      record("Q12", { title: SCENARIOS[11].title, rendered, probe, selection });
    }
    if (overviewOnly) return;

    {
      const q1 = {};
      await expectModalOpen("Q1");
      await movePointer(pageCdp, 2, 2);
      await sleep(120);
      q1.probe = await pageCdp.evaluate(JS.probe);
      const s = q1.probe?.dialog || {};
      const t = q1.probe?.tokens || {};
      checkEquals("Q1.view-theme-light", q1.probe?.view?.theme, "light");
      checkEquals("Q1.view-palette-flyme", q1.probe?.view?.palette ?? "flyme", "flyme");
      checkEquals("Q1.dialog-radius-28", s.borderRadius, "28px");
      if (s.cornerShape) {
        check("Q1.dialog-corner-shape-continuous", s.cornerShape === "superellipse(1.25)", { actual: s.cornerShape, expected: "superellipse(1.25)" });
      } else {
        q1.cornerShape = "unsupported（引擎不返回 corner-shape 计算值，按需求不硬断言）";
        log("corner-shape 计算值探不到，Q1.corner-shape 记为边界不判");
      }
      check("Q1.dialog-bg-is-surface-token", s.backgroundColor === t.surface, { bg: s.backgroundColor, token: t.surface });
      check("Q1.dialog-border-transparent", s.borderTopColor === "rgba(0, 0, 0, 0)", { border: s.borderTopColor });
      check("Q1.dialog-shadow-is-token", s.boxShadow === t.shadow, { shadow: s.boxShadow, token: t.shadow });
      check("Q1.mask-is-token", q1.probe?.mask?.backgroundColor === t.maskBg, { mask: q1.probe?.mask?.backgroundColor, token: t.maskBg });
      check("Q1.host-transition-uses-panel-tokens", s.transition === t.hostTransition, { transition: s.transition, token: t.hostTransition });
      check("Q1.close-size-34x34", q1.probe?.close?.width === "34px" && q1.probe?.close?.height === "34px", { w: q1.probe?.close?.width, h: q1.probe?.close?.height });
      checkEquals("Q1.close-svg-18", q1.probe?.close?.svgW, "18px");
      checkEquals("Q1.close-radius-28", q1.probe?.close?.borderRadius, "28px");
      checkEquals("Q1.close-color-is-text-token", q1.probe?.close?.color, t.text);
      check("Q1.close-bg-transparent", q1.probe?.close?.backgroundColor === "rgba(0, 0, 0, 0)", { bg: q1.probe?.close?.backgroundColor });
      checkEquals("Q1.copy-height-32", q1.probe?.copy?.height, "32px");
      check("Q1.copy-transparent-secondary", q1.probe?.copy?.backgroundColor === "rgba(0, 0, 0, 0)" && q1.probe?.copy?.color === t.muted, { bg: q1.probe?.copy?.backgroundColor, color: q1.probe?.copy?.color, token: t.muted });
      checkEquals("Q1.save-height-32", q1.probe?.save?.height, "32px");
      check("Q1.save-accent-primary", q1.probe?.save?.backgroundColor === t.accent && q1.probe?.save?.color === t.onFill, { bg: q1.probe?.save?.backgroundColor, color: q1.probe?.save?.color, accent: t.accent, onFill: t.onFill });
      checkEquals("Q1.save-font-weight-600", q1.probe?.save?.fontWeight, "600");
      checkEquals("Q1.preset-radius-12", q1.probe?.preset?.borderRadius, "12px");
      checkEquals("Q1.preset-count-6", q1.probe?.preset?.count, 6);
      check("Q1.pattern-count-positive", (q1.probe?.pattern?.count ?? 0) > 0, { count: q1.probe?.pattern?.count });
      for (const kind of ["preset", "pattern"]) {
        const pill = q1.probe?.[kind];
        check(`Q1.${kind}-active-colors-use-tokens`, pill?.backgroundColor === t.accentSoft && pill?.color === t.accent, { bg: pill?.backgroundColor, color: pill?.color, accentSoft: t.accentSoft, accent: t.accent });
        checkEquals(`Q1.${kind}-active-font-weight-600`, pill?.fontWeight, "600");
        check(`Q1.${kind}-active-has-no-border-or-shadow`, pill?.borderTopWidth === "0px" && pill?.boxShadow === "none", { borderTopWidth: pill?.borderTopWidth, boxShadow: pill?.boxShadow });
      }
      checkQuoteRadii("Q1", q1.probe);
      const cardRect = q1.probe?.rects?.card;
      const sheetRect = q1.probe?.rects?.sheet;
      const textRect = q1.probe?.rects?.text;
      const brandRect = q1.probe?.rects?.brand;
      check("Q1.card-ratio-16x9", !!cardRect && Math.abs(cardRect.h / cardRect.w - 9 / 16) < 0.01, { cardRect });
      checkEquals("Q1.sheet-white", q1.probe?.sheet?.backgroundColor, "rgb(255, 255, 255)");
      check("Q1.sheet-ratio", !!sheetRect && Math.abs(sheetRect.h / sheetRect.w - 0.6395) < 0.01, { sheetRect });
      check("Q1.sheet-wraps-card", !!sheetRect && !!cardRect && sheetRect.left <= cardRect.left + 0.5 && sheetRect.top <= cardRect.top + 0.5 && sheetRect.bottom >= cardRect.bottom - 0.5, { sheetRect, cardRect });
      const fitSize = parseFloat(q1.probe?.card?.fitSize || "0");
      const fontSize = parseFloat(q1.probe?.card?.fontSize || "0");
      check("Q1.card-font-fitted", fitSize > 0 && Math.abs(fitSize - fontSize) < 0.06 && fontSize <= 21.1, { fontSize, fitSize });
      check("Q1.card-system-serif-lining-nums", q1.probe?.card?.fontFamily?.startsWith("Georgia") && q1.probe?.card?.fontVariantNumeric === "lining-nums", { family: q1.probe?.card?.fontFamily, numeric: q1.probe?.card?.fontVariantNumeric });
      checkEquals("Q1.card-text-left", q1.probe?.card?.textAlign, "left");
      check("Q1.card-text-inside-card", !!textRect && !!cardRect && textRect.top >= cardRect.top && textRect.bottom <= cardRect.bottom, { textRect, cardRect });
      const textInnerRect = q1.probe?.rects?.textInner;
      check("Q1.card-text-block-centered", !!textInnerRect && !!cardRect &&
        Math.abs((textInnerRect.top + textInnerRect.bottom) / 2 - (cardRect.top + cardRect.bottom) / 2) <= 1,
        { textInner: textInnerRect, card: cardRect });
      check("Q1.card-text-block-centered-h", !!textInnerRect && !!cardRect &&
        Math.abs((textInnerRect.left - cardRect.left) - (cardRect.right - textInnerRect.right)) <= 1,
        { textInner: textInnerRect, card: cardRect });
      check("Q1.card-text-matches-fixture-quote", q1.probe?.card?.text === QUOTE?.content, { cardText: q1.probe?.card?.text, fixture: QUOTE?.content });
      check("Q1.card-has-no-video-title", q1.probe?.hasSourceTitle === false, { hasSourceTitle: q1.probe?.hasSourceTitle });
      check("Q1.card-has-no-timestamp", q1.probe?.hasTimestamp === false, { hasTimestamp: q1.probe?.hasTimestamp });
      checkEquals("Q1.brand-wordmark", q1.probe?.brand?.text, "BiliScript");
      check("Q1.brand-ink-and-weight", q1.probe?.brand?.color === "rgb(23, 24, 26)" && q1.probe?.brand?.fontWeight === "600", { color: q1.probe?.brand?.color, weight: q1.probe?.brand?.fontWeight });
      check("Q1.brand-in-bottom-band", !!brandRect && !!cardRect && !!sheetRect && brandRect.top >= cardRect.bottom - 0.5 && brandRect.bottom <= sheetRect.bottom + 0.5, { brandRect, cardRect, sheetRect });
      const bars = q1.probe?.motif?.bars ?? [];
      const [lead, track] = bars;
      checkEquals("Q1.motif-two-bars", q1.probe?.motif?.count, 2);
      checkEquals("Q1.motif-lead-rose", lead?.color, "rgb(224, 74, 117)");
      checkEquals("Q1.motif-track-gray", track?.color, "rgb(233, 235, 239)");
      check("Q1.motif-pill-radius", !!lead && !!track && lead.radius === track.radius && parseFloat(lead.radius) >= lead.h / 2 - 0.01, { lead: lead?.radius, track: track?.radius });
      check("Q1.motif-aligns-card-left", !!lead && !!cardRect && Math.abs(lead.left - cardRect.left) <= 1, { leadLeft: lead?.left, cardLeft: cardRect?.left });
      check("Q1.motif-bar-proportions", !!lead && !!track && !!cardRect &&
        Math.abs(lead.h / cardRect.w - 5 / 408) < 0.002 &&
        Math.abs(lead.w / cardRect.w - 16 / 408) < 0.003 &&
        Math.abs(track.w / cardRect.w - 36 / 408) < 0.003, { lead, track, cardW: cardRect?.w });
      check("Q1.motif-on-band-centerline", !!lead && !!track && !!cardRect && !!sheetRect &&
        Math.abs((lead.top + lead.h / 2) - (cardRect.bottom + (sheetRect.bottom - cardRect.bottom) / 2)) <= 1 &&
        Math.abs(track.top - lead.top) <= 0.5, { lead, track, cardRect, sheetRect });
      checkEquals("Q1.scrim-16", q1.probe?.scrim?.backgroundColor, "rgba(0, 0, 0, 0.16)");
      await shot("01-baseline-flyme-light", "flyme 浅色基线：弹窗与面板同 token（28px/superellipse(1.25)/面板阴影/mask）");
      record("Q1", { title: SCENARIOS[0].title, ...q1, note: "基线全契约；原话文本与 fixture 独立比对一致" });
    }

    {
      const q2 = {};
      const close = await pageCdp.evaluate(`(() => { const el = document.querySelector('.biliscript-quote-share-close'); const r = el.getBoundingClientRect(); return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; })()`);
      await movePointer(pageCdp, close.cx, close.cy);
      await sleep(150);
      q2.closeHover = await pageCdp.evaluate(`(() => { const b = document.querySelector('.biliscript-quote-share-close'); const cs = getComputedStyle(b); return { bg: cs.backgroundColor, color: cs.color }; })()`);
      const tHover = (await pageCdp.evaluate(JS.probe))?.tokens || {};
      check("Q2.close-hover-bg-fill-hover", q2.closeHover?.bg === tHover.fillHover, { bg: q2.closeHover?.bg, token: tHover.fillHover });
      check("Q2.close-hover-color-unchanged", q2.closeHover?.color === tHover.text, { color: q2.closeHover?.color, token: tHover.text });
      q2.closeActive = await sampleWhilePressed(pageCdp, close.cx, close.cy, `getComputedStyle(document.querySelector('.biliscript-quote-share-close')).transform`, 200);
      check("Q2.close-active-scale-91", (q2.closeActive || []).some((v) => String(v).startsWith("matrix(0.91")), { samples: q2.closeActive });
      check("Q2.modal-stays-open-after-sampled-press", await pageCdp.evaluate(JS.modalOpen), null);
      const centers = await pageCdp.evaluate(`(() => {
        const r = (sel) => { const el = document.querySelector(sel); const b = el.getBoundingClientRect(); return { cx: b.left + b.width / 2, cy: b.top + b.height / 2 }; };
        return { copy: r('.biliscript-quote-copy-btn'), save: r('.biliscript-quote-download-btn') };
      })()`);
      await movePointer(pageCdp, centers.copy.cx, centers.copy.cy);
      await sleep(150);
      q2.copyHover = await pageCdp.evaluate(`(() => { const cs = getComputedStyle(document.querySelector('.biliscript-quote-copy-btn')); return { bg: cs.backgroundColor, color: cs.color }; })()`);
      const tCopy = (await pageCdp.evaluate(JS.probe))?.tokens || {};
      check("Q2.copy-hover-bg-fill-hover", q2.copyHover?.bg === tCopy.fillHover, { bg: q2.copyHover?.bg, token: tCopy.fillHover });
      check("Q2.copy-hover-color-text", q2.copyHover?.color === tCopy.text, { color: q2.copyHover?.color, token: tCopy.text });
      await movePointer(pageCdp, centers.save.cx, centers.save.cy);
      await sleep(150);
      q2.saveHover = await pageCdp.evaluate(`(() => { const cs = getComputedStyle(document.querySelector('.biliscript-quote-download-btn')); return { filter: cs.filter, color: cs.color }; })()`);
      checkEquals("Q2.save-hover-filter-brightness", q2.saveHover?.filter, "brightness(1.05)");
      checkEquals("Q2.save-hover-color-on-fill", q2.saveHover?.color, tCopy.onFill);
      q2.copyActive = await sampleWhilePressed(pageCdp, centers.copy.cx, centers.copy.cy, `(() => { const cs = getComputedStyle(document.querySelector('.biliscript-quote-copy-btn')); return cs.backgroundColor; })()`, 160);
      const tActive = (await pageCdp.evaluate(JS.probe))?.tokens || {};
      check("Q2.copy-active-bg-surface-2", (q2.copyActive || []).some((v) => v === tActive.surface2), { samples: q2.copyActive, token: tActive.surface2 });
      q2.saveActive = await sampleWhilePressed(pageCdp, centers.save.cx, centers.save.cy, `(() => { const cs = getComputedStyle(document.querySelector('.biliscript-quote-download-btn')); return cs.color; })()`, 160);
      check("Q2.save-active-color-on-fill", (q2.saveActive || []).every((v) => v === tActive.onFill), { samples: q2.saveActive, token: tActive.onFill });
      check("Q2.modal-stays-open-after-action-presses", await pageCdp.evaluate(JS.modalOpen), null);
      await movePointer(pageCdp, 2, 2);
      await shot("02-pointer", "真指针 hover/active 读数");
      record("Q2", { title: SCENARIOS[1].title, ...q2, note: "按下采样、抬在空处，active 读数不触发真实点击" });
    }

    {
      const q3 = {};
      const presetBefore = await pageCdp.evaluate(`(() => { const c = document.querySelector('.biliscript-quote-card'); return c ? c.dataset.preset : null; })()`);
      const presetHit = await clickElement(pageCdp, "preset 按钮", `document.querySelector('.biliscript-quote-preset-btn:not(.is-active)')`);
      check("Q3.preset-clickable", presetHit.ok === true, presetHit);
      const afterPreset = await pageCdp.evaluate(`(() => {
        const card = document.querySelector('.biliscript-quote-card');
        return { active: card ? card.dataset.preset : null, before: ${JSON.stringify(presetBefore)}, focused: document.activeElement ? String(document.activeElement.className) : null };
      })()`);
      q3.afterPreset = afterPreset;
      check("Q3.preset-switches-card", typeof afterPreset?.active === "string" && afterPreset.active.length > 0 && afterPreset.active !== afterPreset.before, afterPreset);
      await pressKey(pageCdp, "Tab", "Tab", 9);
      await sleep(200);
      q3.tabFocus = await pageCdp.evaluate(`(() => {
        const el = document.activeElement;
        if (!el || !el.closest || !el.closest('.biliscript-quote-share-host')) return { inModal: false, cls: el ? String(el.className) : null };
        const cs = getComputedStyle(el);
        return { inModal: true, cls: String(el.className), matchesFocusVisible: el.matches(':focus-visible'), bg: cs.backgroundColor, color: cs.color };
      })()`);
      const tQ3 = (await pageCdp.evaluate(JS.probe))?.tokens || {};
      check("Q3.tab-moves-focus-into-modal", q3.tabFocus?.inModal === true, q3.tabFocus);
      check("Q3.tab-focus-visible-matches", q3.tabFocus?.matchesFocusVisible === true, q3.tabFocus);
      check("Q3.tab-focus-bg-fill-hover", q3.tabFocus?.bg === tQ3.fillHover, { bg: q3.tabFocus?.bg, token: tQ3.fillHover });
      check("Q3.tab-focus-color-text", q3.tabFocus?.color === tQ3.text, { color: q3.tabFocus?.color, token: tQ3.text });
      const closeFocus = await (async () => {
        for (let i = 0; i < 4; i += 1) {
          await pressKey(pageCdp, "Tab", "Tab", 9, 8);
          await sleep(120);
          const cur = await pageCdp.evaluate(`(() => {
            const el = document.activeElement;
            if (!el || !el.classList) return null;
            if (!el.classList.contains('biliscript-quote-share-close')) return { cls: String(el.className).slice(0, 60) };
            const cs = getComputedStyle(el);
            return { isClose: true, matchesFocusVisible: el.matches(':focus-visible'), bg: cs.backgroundColor, color: cs.color };
          })()`);
          if (cur?.isClose) return cur;
        }
        return null;
      })();
      q3.closeFocus = closeFocus;
      check("Q3.close-reachable-by-tab", closeFocus !== null, { scanned: true });
      if (closeFocus) {
        check("Q3.close-focus-visible-matches", closeFocus.matchesFocusVisible === true, closeFocus);
        check("Q3.close-focus-bg-fill-hover", closeFocus.bg === tQ3.fillHover, { bg: closeFocus.bg, token: tQ3.fillHover });
        check("Q3.close-focus-color-text", closeFocus.color === tQ3.text, { color: closeFocus.color, token: tQ3.text });
      }
      await shot("03-keyboard", "真 Tab 键 focus-visible");
      record("Q3", { title: SCENARIOS[2].title, ...q3, note: "真指针点 preset 落焦，真 Tab 键走键盘导航" });
    }

    {
      const q4 = { grant: null };
      if (browserCdp) {
        try {
          await browserCdp.send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"], origin: "https://www.bilibili.com" });
          q4.grant = { ok: true };
        } catch (error) {
          q4.grant = { ok: false, error: error.message };
        }
      } else {
        q4.grant = { ok: false, error: "browser-ws-unavailable" };
      }
      check("Q4.clipboard-granted", q4.grant?.ok === true, q4.grant);

      const hit = await clickElement(pageCdp, "复制图片", `document.querySelector('.biliscript-quote-copy-btn')`);
      check("Q4.copy-click-hittable", hit.ok === true, hit);
      const ticks = [];
      const start = Date.now();
      while (Date.now() - start < 8000) {
        const tick = await pageCdp.evaluate(`(() => {
          const b = document.querySelector('.biliscript-quote-copy-btn');
          if (!b) return null;
          const cs = getComputedStyle(b);
          return {
            disabled: b.disabled,
            opacity: cs.opacity,
            text: b.querySelector('.biliscript-quote-action-text')?.textContent || '',
            success: b.classList.contains('is-success'),
            bg: cs.backgroundColor,
            color: cs.color
          };
        })()`);
        if (!tick) break;
        ticks.push(tick);
        if (tick.success) break;
        await sleep(25);
      }
      q4.ticksTail = ticks.slice(-4);
      const busyTicks = ticks.filter((t) => t.disabled && !t.success);
      q4.busyObserved = busyTicks.length > 0;
      if (busyTicks.length > 0) {
        q4.busySample = busyTicks[0];
        checkEquals("Q4.busy-disabled-opacity-45", busyTicks[0].opacity, "0.45");
      } else {
        const controlled = await pageCdp.evaluate(`(() => {
          const b = document.querySelector('.biliscript-quote-copy-btn');
          if (!b) return null;
          const prev = b.disabled;
          b.disabled = true;
          const opacity = getComputedStyle(b).opacity;
          b.disabled = prev;
          return { opacity, note: 'controlled-dom-state' };
        })()`);
        q4.busySample = { ...controlled, note: "busy 窗口未捕到，受控 disabled 态补验" };
        checkEquals("Q4.busy-disabled-opacity-45", controlled?.opacity, "0.45");
      }
      const successTick = [...ticks].reverse().find((t) => t.success);
      q4.successTick = successTick || null;
      check("Q4.copy-success-reached", !!successTick, { lastText: ticks.length ? ticks[ticks.length - 1].text : null, grant: q4.grant });
      if (successTick) {
        const tQ4 = (await pageCdp.evaluate(JS.probe))?.tokens || {};
        checkEquals("Q4.success-color-is-accent", successTick.color, tQ4.accent);
        check("Q4.success-no-green-fill", successTick.bg === "rgba(0, 0, 0, 0)", { bg: successTick.bg });
        try {
          q4.clipboard = await pageCdp.evaluate(`(async () => {
            const items = await navigator.clipboard.read();
            return items.map((it) => ({ types: [...it.types] }));
          })()`);
          check("Q4.clipboard-has-image-png", Array.isArray(q4.clipboard) && q4.clipboard.some((it) => (it.types || []).includes("image/png")), q4.clipboard);
        } catch (error) {
          q4.clipboard = { error: error.message };
          check("Q4.clipboard-has-image-png", false, q4.clipboard);
        }
      }
      await sleep(2200);
      await shot("04-copy", "复制成功态（accent 字、无铺底）");
      record("Q4", { title: SCENARIOS[3].title, ...q4, note: "CDP 授权 + 真点击；剪贴板 image/png 真回读" });
    }

    {
      const q5 = { download: null };
      if (browserCdp) {
        try {
          await browserCdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: OUT_DIR, eventsEnabled: true });
          q5.download = { ok: true, dir: path.relative(REPO_ROOT, OUT_DIR) };
        } catch (error) {
          q5.download = { ok: false, error: error.message };
        }
      }
      const patternHit = await clickElement(pageCdp, "射线纹样", `document.querySelector("[data-pattern='rays']")`);
      check("Q5.pattern-selected-for-export", patternHit.ok === true, patternHit);
      const patternNow = await pageCdp.evaluate(`document.querySelector('.biliscript-quote-card')?.dataset.pattern || null`);
      checkEquals("Q5.pattern-for-export", patternNow, "rays");
      const hit = await clickElement(pageCdp, "保存 PNG", `document.querySelector('.biliscript-quote-download-btn')`);
      check("Q5.save-click-hittable", hit.ok === true, hit);
      const saveStartedAt = Date.now();
      const deadline = Date.now() + 20000;
      const dirs = [OUT_DIR, path.join(browser.profileDir, "Downloads")];
      let file = null;
      let saveSuccess = null;
      while (Date.now() < deadline && (!file || !saveSuccess)) {
        if (!saveSuccess) {
          saveSuccess = await pageCdp.evaluate(`(() => {
            const b = document.querySelector('.biliscript-quote-download-btn');
            if (!b || !b.classList.contains('is-success')) return null;
            const cs = getComputedStyle(b);
            return { text: b.querySelector('.biliscript-quote-action-text')?.textContent || '', bg: cs.backgroundColor, color: cs.color };
          })()`);
        }
        if (!file) {
          for (const dir of dirs) {
            try {
              const found = readdirSync(dir)
                .filter((f) => /^biliscript-quote-.*\.png$/i.test(f))
                .map((f) => ({ name: f, mtime: statSync(path.join(dir, f)).mtimeMs }))
                .filter((entry) => entry.mtime >= saveStartedAt - 2000)
                .sort((a, b) => a.mtime - b.mtime)
                .at(-1)?.name;
              if (found) { file = path.join(dir, found); break; }
            } catch {}
          }
        }
        if (!file || !saveSuccess) await sleep(100);
      }
      q5.successTick = saveSuccess;
      check("Q5.save-success-reached", saveSuccess !== null, null);
      if (saveSuccess) {
        const tQ5 = (await pageCdp.evaluate(JS.probe))?.tokens || {};
        checkEquals("Q5.success-color-still-on-fill", saveSuccess.color, tQ5.onFill);
        check("Q5.success-bg-still-accent", saveSuccess.bg === tQ5.accent, { bg: saveSuccess.bg, token: tQ5.accent });
      }
      q5.downloadedFile = file ? path.relative(REPO_ROOT, file) : null;
      check("Q5.png-downloaded", file !== null, { downloadBehavior: q5.download, searched: dirs.map((d) => path.relative(REPO_ROOT, d)) });
      if (file) {
        const buf = readFileSync(file);
        const pngMagic = buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
        const dimensions = { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
        q5.pngDimensions = dimensions;
        check("Q5.png-nonempty", buf.length > 200, { bytes: buf.length });
        check("Q5.png-magic", pngMagic, { head: buf.subarray(0, 8).toString("hex") });
        check("Q5.png-fixed-design-dimensions", dimensions.width === 1261 && dimensions.height === 806, { dimensions, expected: { width: 1261, height: 806 } });
      }
      await sleep(1800);
      await shot("05-save-png", "保存 PNG 真实下载");
      record("Q5", { title: SCENARIOS[4].title, ...q5, note: "Browser.setDownloadBehavior 指定落盘；校验最新 PNG 的魔数、体积与固定设计尺寸（1261×806）" });
    }

    {
      const q6 = {};
      await closeModalIfOpen("Q6.before-close-paths");
      await expectModalOpen("Q6.close-btn");
      await mustClick(pageCdp, "Q6.close-btn-click", "关闭键", `document.querySelector('.biliscript-quote-share-close')`);
      await expectModalClosed("Q6.close-btn");
      await expectModalOpen("Q6.mask");
      const maskPoint = await pageCdp.evaluate(`(() => {
        const host = document.querySelector('.biliscript-quote-share-host');
        const dialog = host.querySelector('.biliscript-quote-share-dialog');
        const hr = host.getBoundingClientRect();
        const dr = dialog.getBoundingClientRect();
        // 取 dialog 左侧之外的 host 区域中点
        const x = (hr.left + dr.left) / 2;
        const y = (hr.top + hr.bottom) / 2;
        const hit = document.elementFromPoint(x, y);
        return { x, y, hitsMask: !!(hit && hit.classList && hit.classList.contains('biliscript-quote-share-mask')) };
      })()`);
      check("Q6.mask-point-hittable", maskPoint?.hitsMask === true, maskPoint);
      if (maskPoint?.hitsMask) {
        await dispatchClick(pageCdp, maskPoint.x, maskPoint.y);
        await expectModalClosed("Q6.mask");
      }
      await expectModalOpen("Q6.escape");
      await pressKey(pageCdp, "Escape", "Escape", 27);
      await expectModalClosed("Q6.escape");
      await expectModalOpen("Q6.reopen");
      record("Q6", { title: SCENARIOS[5].title, ...q6, note: "关闭键/遮罩/Escape 三条路径，各自随后重开" });
    }

    {
      await closeModalIfOpen("Q7.before-theme");
      await switchTheme("Q7", "dark");
      await expectModalOpen("Q7");
      await movePointer(pageCdp, 2, 2);
      await sleep(120);
      const p = await probeThemedModal("Q7");
      checkEquals("Q7.view-theme-dark", p?.view?.theme, "dark");
      await shot("07-theme-flyme-dark", "flyme 深色档：token 换值后同契约");
      record("Q7", { title: SCENARIOS[6].title, probe: p, note: "header 主题键真指针切换" });
    }

    {
      await closeModalIfOpen("Q8.before-theme");
      await switchTheme("Q8", "light");
      await switchPaletteEditorial("Q8");
      await expectModalOpen("Q8");
      await movePointer(pageCdp, 2, 2);
      await sleep(120);
      const p = await probeThemedModal("Q8");
      checkEquals("Q8.view-palette-editorial", p?.view?.palette, "editorial");
      checkEquals("Q8.view-theme-light", p?.view?.theme, "light");
      await shot("08-editorial-light", "editorial 浅色档：同契约");
      record("Q8", { title: SCENARIOS[7].title, probe: p, note: "色板经设置抽屉 select 真实保存链路切换" });
    }

    {
      await closeModalIfOpen("Q9.before-theme");
      await switchTheme("Q9", "dark");
      await expectModalOpen("Q9");
      await movePointer(pageCdp, 2, 2);
      await sleep(120);
      const p = await probeThemedModal("Q9");
      checkEquals("Q9.view-palette-editorial", p?.view?.palette, "editorial");
      checkEquals("Q9.view-theme-dark", p?.view?.theme, "dark");
      await shot("09-editorial-dark", "editorial 深色档：同契约");
      record("Q9", { title: SCENARIOS[8].title, probe: p, note: "editorial 深色档" });
    }

    {
      const q10 = {};
      await closeModalIfOpen("Q10.before-narrow");
      await pageCdp.send("Emulation.setDeviceMetricsOverride", NARROW_VIEWPORT);
      await expectModalOpen("Q10");
      q10.rect = await pageCdp.evaluate(`(() => {
        const d = document.querySelector('.biliscript-quote-share-dialog');
        const r = d.getBoundingClientRect();
        return { left: +r.left.toFixed(1), right: +r.right.toFixed(1), top: +r.top.toFixed(1), bottom: +r.bottom.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) };
      })()`);
      check("Q10.no-horizontal-overflow", q10.rect && q10.rect.left >= -0.5 && q10.rect.right <= NARROW_VIEWPORT.width + 0.5, { rect: q10.rect, viewport: NARROW_VIEWPORT.width });
      const targets = [
        ["关闭键", `document.querySelector('.biliscript-quote-share-close')`],
        ["复制图片", `document.querySelector('.biliscript-quote-copy-btn')`],
        ["保存 PNG", `document.querySelector('.biliscript-quote-download-btn')`],
        ["preset", `document.querySelector('.biliscript-quote-preset-btn')`],
        ["pattern", `document.querySelector('.biliscript-quote-pattern-btn')`]
      ];
      q10.hitTests = [];
      for (const [label, expr] of targets) {
        const ht = await hitTestElement(pageCdp, label, expr, NARROW_VIEWPORT);
        q10.hitTests.push(ht);
        check(`Q10.reachable.${label}`, ht?.ok === true, ht);
      }
      await sleep(300);
      await shot("10-narrow-viewport", "窄视口（420px）：不横向溢出、操作可达");
      await mustClick(pageCdp, "Q10.close-hittable", "关闭键", `document.querySelector('.biliscript-quote-share-close')`, NARROW_VIEWPORT);
      await expectModalClosed("Q10");
      await pageCdp.send("Emulation.setDeviceMetricsOverride", VIEWPORT);
      await expectModalOpen("Q10.restore");
      const restored = await hitTestElement(pageCdp, "保存 PNG", `document.querySelector('.biliscript-quote-download-btn')`, VIEWPORT);
      check("Q10.geometry-restored", restored?.ok === true, restored);
      record("Q10", { title: SCENARIOS[9].title, ...q10, note: "真实视口调整 → 断言 → 恢复" });
    }

    {
      const q11 = {};
      await closeModalIfOpen("Q11.before-rm");
      await pageCdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      await expectModalOpen("Q11");
      q11.styles = await pageCdp.evaluate(`(() => {
        const host = document.querySelector('.biliscript-quote-share-host');
        const close = host.querySelector('.biliscript-quote-share-close');
        const blobs = host.querySelector('.biliscript-quote-card-blobs');
        return {
          hostTransition: getComputedStyle(host).transition,
          closeTransition: getComputedStyle(close).transition,
          blobsAnimation: getComputedStyle(blobs).animationName
        };
      })()`);
      checkEquals("Q11.host-transition-none", q11.styles?.hostTransition, "none");
      checkEquals("Q11.close-transition-none", q11.styles?.closeTransition, "none");
      checkEquals("Q11.blobs-animation-none", q11.styles?.blobsAnimation, "none");
      const close = await pageCdp.evaluate(`(() => { const el = document.querySelector('.biliscript-quote-share-close'); const r = el.getBoundingClientRect(); return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; })()`);
      await movePointer(pageCdp, close.cx, close.cy);
      await pageCdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: Math.round(close.cx), y: Math.round(close.cy), button: "left", buttons: 1, clickCount: 1 });
      q11.closeActive = await pageCdp.evaluate(`(() => new Promise((resolve) => {
        const close = document.querySelector('.biliscript-quote-share-close');
        const samples = [];
        const started = Date.now();
        const timer = setInterval(() => {
          samples.push(getComputedStyle(close).transform);
          if (Date.now() - started >= 200) { clearInterval(timer); resolve(samples); }
        }, 16);
      }))()`);
      await pageCdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: Math.round(close.cx), y: Math.round(close.cy), button: "left", buttons: 0, clickCount: 1 });
      check("Q11.close-active-transform-none", (q11.closeActive || []).every((v) => v === "none"), { samples: q11.closeActive });
      await expectModalClosed("Q11.close-active-release");
      await shot("11-reduced-motion", "reduced-motion：transition/animation/active transform 全 none");
      await pageCdp.send("Emulation.setEmulatedMedia", { features: [] });
      record("Q11", { title: SCENARIOS[10].title, ...q11, note: "Emulation.setEmulatedMedia；卡片柔光/视差/导出逻辑不判" });
    }
  } catch (error) {
    evidence.scenarios.__error = { message: error.message, stack: String(error.stack || "").slice(0, 1500) };
    check("scenario-completed", false, { message: error.message });
    log(`场景执行中断：${error.message}`);
  }
}

async function captureDiagnostics() {
  try {
    if (pageCdp) {
      evidence.diagnostics = evidence.diagnostics || {};
      evidence.diagnostics.pageState = await pageCdp.evaluate(`(() => {
        const view = document.getElementById('biliscript-reading-view');
        return {
          url: location.href,
          viewOpen: view ? view.classList.contains('open') : null,
          theme: view ? view.getAttribute('data-theme') : null,
          palette: view ? view.getAttribute('data-palette') : null,
          modalOpen: !!document.querySelector('.biliscript-quote-share-host'),
          overviewActive: (() => { const b = document.getElementById('biliscript-reading-tabbody-overview'); return !!b && b.classList.contains('is-active'); })()
        };
      })()`);
    }
  } catch (error) {
    evidence.diagnostics = { pageError: error.message };
  }
}

if (fixtureOnly) {
  const ok = (() => {
    selfCheckFixture();
    return checks.every((c) => c.ok);
  })();
  console.log(
    JSON.stringify(
      {
        mode: "fixture-only",
        fixtureDir: path.relative(REPO_ROOT, FIXTURE_DIR),
        quote: QUOTE,
        checks: checks.map((c) => ({ name: c.name, ok: c.ok, detail: c.detail })),
        failed: checks.filter((c) => !c.ok).map((c) => c.name)
      },
      null,
      2
    )
  );
  log(`fixture 自检：${checks.filter((c) => c.ok).length}/${checks.length} 通过`);
  if (!ok) process.exitCode = 1;
} else {
  try {
    await main();
  } catch (error) {
    evidence.__fatal = { message: error.message, stack: String(error.stack || "").slice(0, 2000) };
    check("no-fatal", false, { message: error.message });
    log(`致命错误：${error.message}`);
    await captureDiagnostics();
  } finally {
    if (patchKeepAlive) {
      clearInterval(patchKeepAlive);
      patchKeepAlive = null;
    }
    try {
      await pageCdp.send("Emulation.setEmulatedMedia", { features: [] }).catch(() => {});
      if (pageCdp) await pausePageMedia();
    } catch {}
    const profileDir = browser?.profileDir;
    await teardown({ browser, cdps: [pageCdp, browserCdp, worker?.handle?.cdp].filter(Boolean) });
    check("profile-removed", Boolean(browser?.profileRemoved), { profileDir });
    evidence.checks = checks;
    evidence.failed = checks.filter((c) => !c.ok).map((c) => c.name);
    await writeEvidence(OUT_DIR, evidence);
    const passed = checks.length - evidence.failed.length;
    log(`结果：${passed}/${checks.length} 通过`);
    if (evidence.failed.length) {
      log(`失败项：${evidence.failed.join(", ")}`);
      process.exitCode = 1;
    }
  }
}
