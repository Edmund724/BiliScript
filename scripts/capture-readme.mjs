#!/usr/bin/env node

import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import {
  REPO_ROOT,
  attachPage,
  createWorkerSession,
  launchBrowser,
  log,
  sleep,
  teardown,
  waitFor
} from "./browser-harness/harness.mjs";

const argv = process.argv.slice(2);
const headed = argv.includes("--headed");
const positionalOut = argv.find((arg) => !arg.startsWith("--"));
const OUT_DIR = path.resolve(REPO_ROOT, positionalOut || "assets");

const SAMPLE = {
  bvid: "BV1mAam6tEL8",
  cid: "42393338874",
  aid: "117370433574328",
  url: "https://www.bilibili.com/video/BV1mAam6tEL8/"
};
const FIXTURE_DIR = path.join(REPO_ROOT, "tests", "fixtures", "bilibili", "bilingual-walkthrough");
const VIEWPORT = { width: 1600, height: 1100, deviceScaleFactor: 2, mobile: false };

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

const bundles = JSON.parse(readFileSync(path.join(FIXTURE_DIR, "bundles.json"), "utf8"));
const bodies = JSON.parse(readFileSync(path.join(FIXTURE_DIR, "bodies.json"), "utf8"));

const subtitleCopy = [
  "真正的进步，不只是模型记住了更多内容。",
  "更重要的是，它能否在复杂问题里保持清晰的推理。",
  "长上下文给了我们更大的工作空间。",
  "但空间越大，信息组织就越重要。",
  "如果关键线索被淹没，再长的窗口也无法替我们思考。",
  "所以，压缩率和理解力必须一起提升。",
  "好的工具应当帮我们找到重点，而不是制造更多噪声。",
  "这也是我们把章节、金句和对话放在一起的原因。",
  "你可以先读概览，再沿着时间戳回到原视频。",
  "遇到疑问时，继续追问，不必离开当前页面。",
  "阅读因此变成了一条连续的路径。",
  "从快速了解，到深入理解，再到自己的表达。"
];

const continuation = [
  "先建立整体结构，再决定哪些段落值得细读。",
  "时间戳让每个观点都能回到原始语境。",
  "重点引用保留了值得回看的表达。",
  "对话则把被动阅读变成主动探索。",
  "当信息有了层次，复杂内容也更容易掌握。",
  "这不是替代视频，而是提供另一条进入视频的路径。",
  "最终，我们记住的不是窗口长度，而是真正理解的内容。",
  "工具的边界越清晰，使用过程就越自然。"
];

const zh = bodies[`${SAMPLE.bvid}-zh`].body;
subtitleCopy.forEach((content, index) => {
  if (zh[index]) zh[index].content = content;
});
zh.forEach((item, index) => {
  if (index >= subtitleCopy.length) {
    item.content = continuation[(index - subtitleCopy.length) % continuation.length];
  }
});

const quotes = [
  { from: 96, content: "好的工具应当帮我们找到重点，而不是制造更多噪声。" },
  { from: 268, content: "最终我们记住的不是上下文窗口的长度，而是真正理解并内化的结构。" }
];

const overview = {
  summary:
    "长上下文的价值不只在容量，更在于模型能否筛出关键信息。真正有效的长文本能力，需要同时提升信息压缩、结构组织与多步推理质量。",
  chapters: [
    {
      from: 0,
      to: 120,
      title: "长上下文：更大的空间，不等于更好的理解",
      summary: "从上下文窗口的增长谈起，区分单纯的信息容量与真正有效的跨段推理能力。"
    },
    {
      from: 120,
      to: 245,
      title: "压缩率与智能：模型为什么必须学会取舍",
      summary: "当关键线索被次要信息稀释，注意力分配、筛选与结构化压缩直接决定回答质量。"
    },
    {
      from: 245,
      to: 360,
      title: "证据锚定：让每次总结都能回到原始语境",
      summary: "利用时间戳定位与区间逐字稿回查，避免长视频摘要脱离原片细节产生幻觉。"
    },
    {
      from: 360,
      to: 461,
      title: "从阅读到追问：把被动观看变成主动探索",
      summary: "先用章节建立全局骨架，再用金句与笔记沉淀重点，最后围绕疑点连续追问。"
    }
  ],
  quotes
};

let browser;
let pageCdp;
let worker;
let patchTimer;
let readerContextId = null;
const contexts = new Set();

function patchExpression() {
  return `(() => {
    const FIX = ${JSON.stringify({ bundles, bodies })};
    const g = globalThis;
    g.__readmeCapture = { bundles: FIX.bundles, bodies: FIX.bodies };
    const orig = g.__readmeCaptureOrig || (g.__readmeCaptureOrig = g.fetch.bind(g));
    g.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : ((input && input.url) || String(input));
      if (/x\\/player\\/(?:wbi\\/)?v2/.test(url)) {
        const bvid = (url.match(/bvid=([A-Za-z0-9]+)/) || [])[1] || '';
        return new Response(
          JSON.stringify(g.__readmeCapture.bundles[bvid] || { code: 0, data: { subtitle: { subtitles: [] } } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      const m = url.match(/walkthrough-fixture\\/([A-Za-z0-9\\-]+)\\.json/);
      if (m) {
        const payload = g.__readmeCapture.bodies[m[1]];
        return new Response(
          JSON.stringify(payload || { body: [] }),
          { status: payload ? 200 : 404, headers: { 'content-type': 'application/json' } }
        );
      }
      return orig(input, init);
    };
    return 'ready';
  })()`;
}

async function ensureWatchForeground() {
  if (!worker) return;
  await worker
    .evaluate(`(async () => {
      const tabs = await chrome.tabs.query({ url: chrome.runtime.getURL('onboarding.html') });
      const ids = tabs.map((t) => t.id).filter((id) => typeof id === 'number');
      if (ids.length) await chrome.tabs.remove(ids);
      return ids.length;
    })()`)
    .catch(() => {});
  await pageCdp?.send("Page.bringToFront").catch(() => {});
}

async function sanitizeHostPage() {
  await pageCdp
    .evaluate(`(() => {
      document.querySelectorAll('video,audio').forEach((m) => { try { m.pause(); } catch {} });
      const hideSelectors = [
        '.bili-mini-mask',
        '.login-panel-popover',
        '.login-tip',
        '.lt-row',
        '.bpx-player-toast-wrap',
        '.bpx-player-cmd-dm-wrap',
        '.right-container',
        '.right-container-inner',
        '.rec-list'
      ];
      for (const sel of hideSelectors) {
        document.querySelectorAll(sel).forEach((el) => {
          el.style.setProperty('display', 'none', 'important');
        });
      }
    })()`)
    .catch(() => {});
}

async function click(expression) {
  const point = await waitFor(
    `点击目标可见：${expression}`,
    () =>
      pageCdp.evaluate(`(() => {
        const el = ${expression};
        if (!el || !el.isConnected) return null;
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return null;
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
      })()`),
    { timeoutMs: 8000, intervalMs: 150 }
  );
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none" });
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1 });
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", buttons: 0, clickCount: 1 });
  await sleep(320);
}

async function evalReader(expression) {
  if (!readerContextId) {
    await waitFor(
      "内容脚本上下文",
      async () => {
        for (const id of contexts) {
          const result = await pageCdp
            .send("Runtime.evaluate", {
              expression: `typeof chrome === 'object' && typeof chrome.runtime?.getURL === 'function'`,
              contextId: id,
              returnByValue: true
            })
            .catch(() => null);
          if (result?.result?.value) {
            readerContextId = id;
            return id;
          }
        }
        return null;
      },
      { timeoutMs: 15000 }
    );
  }
  const result = await pageCdp.send("Runtime.evaluate", {
    expression,
    contextId: readerContextId,
    awaitPromise: true,
    returnByValue: true
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  }
  return result.result?.value;
}

async function waitAnimationsSettled() {
  await waitFor(
    "界面过渡动画结束",
    () =>
      pageCdp.evaluate(`(() => {
        const roots = [
          document.getElementById('biliscript-reading-view'),
          document.querySelector('.biliscript-quote-share-host')
        ].filter(Boolean);
        return roots.every((root) =>
          root
            .getAnimations({ subtree: true })
            .filter((a) => a.playState === 'running' && a.effect?.getTiming?.().iterations !== Infinity).length === 0
        );
      })()`),
    { timeoutMs: 5000, intervalMs: 100 }
  ).catch(() => {});
}

async function toOpaquePngBuffer(base64Png, targetWidth, targetHeight, bgHex = "#f3f5f7") {
  const dataUrl = await pageCdp.evaluate(`(async () => {
    const src = ${JSON.stringify(`data:image/png;base64,${base64Png}`)};
    const img = new Image();
    img.decoding = 'sync';
    img.src = src;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = ${targetWidth};
    canvas.height = ${targetHeight};
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = ${JSON.stringify(bgHex)};
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  })()`);
  const commaIdx = String(dataUrl).indexOf(",");
  return Buffer.from(String(dataUrl).slice(commaIdx + 1), "base64");
}

async function capture(name) {
  await sanitizeHostPage();
  await pageCdp.evaluate(`(() => {
    const v = document.getElementById('biliscript-reading-view');
    if (!v || v.getAttribute('data-theme') !== 'light' || (v.getAttribute('data-palette') || 'flyme') !== 'flyme') {
      throw new Error('主题不是 Flyme 浅色：theme=' + v?.getAttribute('data-theme') + ' palette=' + v?.getAttribute('data-palette'));
    }
    const active = document.activeElement;
    if (active && typeof active.blur === 'function' && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) {
      active.blur();
    }
  })()`);
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 16, y: 16, button: "none" });
  await waitAnimationsSettled();
  await sleep(350);

  const clip = await pageCdp.evaluate(`(() => {
    const panel = document.querySelector('.biliscript-reading-script-panel');
    if (!panel) return null;
    const r = panel.getBoundingClientRect();
    return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height, scale: 1 };
  })()`);
  if (!clip || clip.width <= 0 || clip.height <= 0) {
    throw new Error(`找不到可裁切的文摘面板：${name}`);
  }

  const segGl = await pageCdp.evaluate(`(() => {
    const tabs = document.querySelector('#biliscript-reading-view .biliscript-reading-tabs');
    return tabs ? tabs.getAttribute('data-seg-gl-active') === '1' : false;
  })()`);
  const raw = await pageCdp.send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: false,
    clip
  });
  const outW = Math.round(clip.width * VIEWPORT.deviceScaleFactor);
  const outH = Math.round(clip.height * VIEWPORT.deviceScaleFactor);
  const buf = await toOpaquePngBuffer(raw.data, outW, outH, "#f3f5f7");
  const file = path.join(OUT_DIR, name);
  await writeFile(file, buf);
  const pngW = buf.readUInt32BE(16);
  const pngH = buf.readUInt32BE(20);
  log(`已输出 ${path.relative(REPO_ROOT, file)} (${pngW}x${pngH}, ${(buf.length / 1024).toFixed(1)} KB, segGl=${segGl})`);
}

function renderOverviewScript() {
  return `(async () => {
    const rt = globalThis.__BILISCRIPT_RT__?.['reader/lazy-reader.ts'];
    const fac = globalThis.__BILISCRIPT_CHUNK_FACTORIES__?.['reader/index.ts'];
    const mod = rt?.ensureReaderDomain
      ? await rt.ensureReaderDomain()
      : typeof fac === 'function'
        ? fac()
        : null;
    if (!mod || typeof mod.renderReadingOverview !== 'function') {
      throw new Error('无法加载 reader 模块导出 renderReadingOverview');
    }
    mod.renderReadingOverview({
      phase: 'ready',
      analysis: ${JSON.stringify(overview)},
      aiChapters: true,
      generatedFor: ${JSON.stringify(`${SAMPLE.bvid}|${SAMPLE.cid}`)},
      sections: { summary: true, chapters: true, quotes: true }
    });
    if (typeof mod.stopReadingViewSync === 'function' && typeof mod.syncReadingViewPlayback === 'function') {
      mod.stopReadingViewSync();
      mod.syncReadingViewPlayback(false, 180);
      mod.stopReadingViewSync();
    }
    return Boolean(document.querySelector('#biliscript-reading-overview-body .biliscript-reading-ov-quote-share'));
  })()`;
}

try {
  await mkdir(OUT_DIR, { recursive: true });
  browser = await launchBrowser({
    headless: !headed,
    disableGpu: false,
    edgePath: resolveBrowserPath(),
    viewport: VIEWPORT,
    extraArgs: [`--force-device-scale-factor=${VIEWPORT.deviceScaleFactor}`]
  });
  const page = await attachPage(browser, { viewport: VIEWPORT });
  pageCdp = page.cdp;
  pageCdp.on("Runtime.executionContextCreated", ({ context }) => {
    if (context.auxData?.isDefault === false) contexts.add(context.id);
  });
  pageCdp.on("Runtime.executionContextDestroyed", ({ executionContextId }) => {
    contexts.delete(executionContextId);
    if (readerContextId === executionContextId) readerContextId = null;
  });
  pageCdp.on("Runtime.executionContextsCleared", () => {
    contexts.clear();
    readerContextId = null;
  });

  worker = createWorkerSession({
    pageCdp,
    browser,
    onReconnect: async (handle) => {
      await handle.cdp.evaluate(patchExpression(), { sessionId: handle.sessionId, timeoutMs: 30000 });
    }
  });
  await worker.ensureAlive();

  const providers = [
    {
      id: "readme-modelscope",
      presetId: "modelscope",
      name: "ModelScope",
      baseUrl: "https://api-inference.modelscope.cn/v1",
      models: ["deepseek-ai/DeepSeek-V4.1-Flash-1017"],
      requiresKey: true,
      enabled: true
    },
    {
      id: "readme-gemini",
      presetId: "gemini",
      name: "Gemini",
      protocol: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com",
      models: ["gemini-4-neon"],
      requiresKey: true,
      enabled: true
    },
    {
      id: "readme-deepseek",
      presetId: "deepseek",
      name: "DeepSeek",
      protocol: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      models: ["deepseek-flash"],
      requiresKey: true,
      enabled: true
    }
  ];

  const widgetHtml = [
    "<style>",
    ".gw{display:flex;flex-direction:column;gap:10px}",
    ".gw-head{display:flex;align-items:center;justify-content:space-between;gap:8px}",
    ".gw-title{font-size:13px;font-weight:600;color:var(--foreground)}",
    ".gw-seg{display:inline-flex;padding:2px;border-radius:8px;background:var(--background);border:1px solid var(--border);gap:2px}",
    ".gw-seg button{border:0;background:transparent;padding:3px 8px;border-radius:6px;font-size:11px;color:var(--muted-foreground)}",
    ".gw-seg button[data-active='true']{background:var(--primary);color:var(--primary-foreground)}",
    ".gw-slider{display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:9px;background:var(--background);border:1px solid var(--border)}",
    ".gw-slider input{flex:1}",
    ".gw-val{font-family:var(--font-mono);font-size:12px;font-weight:600;color:var(--primary);min-width:80px;text-align:right}",
    ".gw-kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}",
    ".gw-kpi{padding:8px 10px;border-radius:9px;background:var(--background);border:1px solid var(--border)}",
    ".gw-kpi-l{font-size:11px;color:var(--muted-foreground);margin-bottom:2px}",
    ".gw-kpi-v{font-family:var(--font-mono);font-size:16px;font-weight:700;line-height:1.2}",
    ".gw-kpi-v.is-p{color:var(--primary)}",
    ".gw-kpi-v.is-w{color:var(--chart-5)}",
    ".gw-kpi-v.is-s{color:var(--success)}",
    ".gw-chart{padding:8px 10px 6px;border-radius:10px;background:var(--background);border:1px solid var(--border)}",
    ".gw-legend{display:flex;align-items:center;justify-content:space-between;font-size:11px;color:var(--muted-foreground);margin-bottom:4px}",
    ".gw-dots{display:flex;gap:10px;align-items:center}",
    ".gw-dot{display:inline-flex;align-items:center;gap:4px}",
    ".gw-dot i{display:inline-block;width:8px;height:8px;border-radius:99px}",
    ".gw-seeks{display:flex;gap:6px;flex-wrap:wrap}",
    ".gw-seek{padding:4px 9px;border-radius:99px;font-size:11px;background:var(--background);border:1px solid var(--border);color:var(--foreground)}",
    ".gw-seek b{font-family:var(--font-mono);color:var(--primary);font-weight:600}",
    "</style>",
    "<div class='gw'>",
    "<div class='gw-head'>",
    "<span class='gw-title'>上下文长度与有效检索精度</span>",
    "<div class='gw-seg'>",
    "<button type='button' id='m-both' data-active='true'>双曲线对比</button>",
    "<button type='button' id='m-route' data-active='false'>仅章节路由</button>",
    "</div></div>",
    "<div class='gw-slider'>",
    "<span class='muted'>上下文窗口</span>",
    "<input id='ctx-range' type='range' min='0' max='3' step='1' value='2' aria-label='上下文窗口长度'>",
    "<span id='ctx-label' class='gw-val'>256K tokens</span>",
    "</div>",
    "<div class='gw-kpis'>",
    "<div class='gw-kpi'><div class='gw-kpi-l'>章节路由召回</div><div id='k-route' class='gw-kpi-v is-p'>94%</div></div>",
    "<div class='gw-kpi'><div class='gw-kpi-l'>全量输入召回</div><div id='k-raw' class='gw-kpi-v is-w'>61%</div></div>",
    "<div class='gw-kpi'><div class='gw-kpi-l'>有效信噪比</div><div id='k-snr' class='gw-kpi-v is-s'>+3.4×</div></div>",
    "</div>",
    "<div class='gw-chart'>",
    "<div class='gw-legend'>",
    "<div class='gw-dots'>",
    "<span class='gw-dot'><i style='background:var(--primary)'></i>章节路由 + 精读</span>",
    "<span class='gw-dot'><i style='background:var(--chart-5)'></i>全量逐字稿塞入</span>",
    "</div>",
    "<span id='k-gap' class='mono' style='color:var(--primary);font-weight:600'>精度差 +33%</span>",
    "</div>",
    "<svg id='chart-svg' viewBox='0 0 360 132' width='100%' aria-label='上下文检索精度折线图'></svg>",
    "</div>",
    "<div class='gw-seeks'>",
    "<button type='button' class='gw-seek' data-sec='0'><b>00:00</b> 窗口边界</button>",
    "<button type='button' class='gw-seek' data-sec='120'><b>02:00</b> 压缩取舍</button>",
    "<button type='button' class='gw-seek' data-sec='360'><b>06:00</b> 结构先行</button>",
    "</div></div>",
    "<script>",
    "(function(){",
    "var pts=[",
    "{k:'8K',route:97,raw:93,snr:'+1.2×'},",
    "{k:'64K',route:96,raw:79,snr:'+2.1×'},",
    "{k:'256K',route:94,raw:61,snr:'+3.4×'},",
    "{k:'1M',route:91,raw:38,snr:'+5.2×'}",
    "];",
    "var idx=2,showRaw=true;",
    "var svg=document.getElementById('chart-svg');",
    "var rng=document.getElementById('ctx-range');",
    "var lbl=document.getElementById('ctx-label');",
    "var kRoute=document.getElementById('k-route');",
    "var kRaw=document.getElementById('k-raw');",
    "var kSnr=document.getElementById('k-snr');",
    "var kGap=document.getElementById('k-gap');",
    "var bBoth=document.getElementById('m-both');",
    "var bRoute=document.getElementById('m-route');",
    "function xAt(i){return 34+i*100;}",
    "function yAt(v){return 112-((v-20)/85)*98;}",
    "function draw(){",
    "var cur=pts[idx];",
    "lbl.textContent=cur.k+' tokens';",
    "kRoute.textContent=cur.route+'%';",
    "kRaw.textContent=cur.raw+'%';",
    "kSnr.textContent=cur.snr;",
    "kGap.textContent='精度差 +'+(cur.route-cur.raw)+'%';",
    "var rPath=pts.map(function(p,i){return (i?'L':'M')+xAt(i)+','+yAt(p.route).toFixed(1);}).join(' ');",
    "var rArea=rPath+' L'+xAt(3)+',112 L'+xAt(0)+',112 Z';",
    "var wPath=pts.map(function(p,i){return (i?'L':'M')+xAt(i)+','+yAt(p.raw).toFixed(1);}).join(' ');",
    "var cx=xAt(idx),yr=yAt(cur.route),yw=yAt(cur.raw);",
    "var grid=[40,70,100].map(function(v){var y=yAt(v).toFixed(1);return '<line x1=\"28\" y1=\"'+y+'\" x2=\"346\" y2=\"'+y+'\" stroke=\"var(--border)\" stroke-dasharray=\"3 3\" stroke-width=\"1\"/><text x=\"24\" y=\"'+(Number(y)+3.5)+'\" text-anchor=\"end\" font-size=\"9.5\" fill=\"var(--muted-foreground)\" font-family=\"var(--font-mono)\">'+v+'%</text>';}).join('');",
    "var xTicks=pts.map(function(p,i){var active=i===idx;return '<text x=\"'+xAt(i)+'\" y=\"126\" text-anchor=\"middle\" font-size=\"10\" font-weight=\"'+(active?'700':'500')+'\" fill=\"'+(active?'var(--primary)':'var(--muted-foreground)')+'\" font-family=\"var(--font-mono)\">'+p.k+'</text>';}).join('');",
    "var rawLayer=showRaw?('<path d=\"'+wPath+'\" fill=\"none\" stroke=\"var(--chart-5)\" stroke-width=\"2.2\" stroke-dasharray=\"5 3\" stroke-linecap=\"round\"/><circle cx=\"'+cx+'\" cy=\"'+yw.toFixed(1)+'\" r=\"4.5\" fill=\"var(--chart-5)\" stroke=\"var(--card)\" stroke-width=\"2\"/>'):'';",
    "svg.innerHTML='<defs><linearGradient id=\"rg\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0%\" stop-color=\"var(--primary)\" stop-opacity=\"0.22\"/><stop offset=\"100%\" stop-color=\"var(--primary)\" stop-opacity=\"0.01\"/></linearGradient></defs>'+grid+'<line x1=\"'+cx+'\" y1=\"12\" x2=\"'+cx+'\" y2=\"112\" stroke=\"var(--primary)\" stroke-opacity=\"0.35\" stroke-dasharray=\"3 3\" stroke-width=\"1.2\"/><path d=\"'+rArea+'\" fill=\"url(#rg)\"/><path d=\"'+rPath+'\" fill=\"none\" stroke=\"var(--primary)\" stroke-width=\"2.5\" stroke-linecap=\"round\"/>'+rawLayer+'<circle cx=\"'+cx+'\" cy=\"'+yr.toFixed(1)+'\" r=\"5\" fill=\"var(--primary)\" stroke=\"var(--card)\" stroke-width=\"2\"/>'+xTicks;",
    "}",
    "rng.addEventListener('input',function(){idx=Number(rng.value);draw();});",
    "bBoth.addEventListener('click',function(){showRaw=true;bBoth.dataset.active='true';bRoute.dataset.active='false';draw();});",
    "bRoute.addEventListener('click',function(){showRaw=false;bBoth.dataset.active='false';bRoute.dataset.active='true';draw();});",
    "document.querySelectorAll('.gw-seek').forEach(function(btn){btn.addEventListener('click',function(){if(window.biliscriptSeek){window.biliscriptSeek(Number(btn.dataset.sec));}});});",
    "draw();",
    "})();",
    "</script>"
  ].join("\n");

  const now = Date.now();
  const baseContextRef = {
    site: "bilibili",
    bvid: SAMPLE.bvid,
    cid: SAMPLE.cid,
    aid: SAMPLE.aid,
    url: SAMPLE.url,
    title: "AI 与长上下文",
    isVideoContext: true
  };

  const conversation = {
    id: "readme-demo",
    kind: "ordinary",
    title: "长文本为什么反而影响理解？",
    createdAt: now,
    updatedAt: now,
    contextKey: `video:${SAMPLE.bvid}|${SAMPLE.cid}`,
    contextTitle: "AI 与长上下文",
    contextUrl: SAMPLE.url,
    isVideoContext: true,
    pinnedContext: true,
    contextRef: baseContextRef,
    messages: [
      { role: "user", content: "长文本为什么反而影响理解？" },
      {
        role: "assistant",
        content:
          "关键不只是上下文有多长，而是模型能否从其中筛出真正决定结论的线索。\n\n**核心矛盾：窗口容量与信息压缩率**\n\n- **有效信号稀释**（[00:00]）：窗口越大，混入的次要背景越多，注意力容易被无关细节分散。\n- **筛选与取舍**（[02:00]）：长文本能力必须与**信息压缩、层次组织和因果推理**同步演进。\n- **结构先行**（[06:00]）：先用章节建立全局骨架，再顺着时间戳回到原片细节持续追问，比盲目塞入整篇逐字稿更可靠。"
      }
    ]
  };

  const generativeUiConversation = {
    id: "readme-generative-ui",
    kind: "ordinary",
    title: "对比长上下文全量输入与章节路由检索",
    createdAt: now - 60000,
    updatedAt: now - 60000,
    contextKey: `video:${SAMPLE.bvid}|${SAMPLE.cid}`,
    contextTitle: "AI 与长上下文",
    contextUrl: SAMPLE.url,
    isVideoContext: true,
    pinnedContext: true,
    contextRef: baseContextRef,
    messages: [
      { role: "user", content: "/generative_ui 对比长上下文与章节路由的检索精度" },
      {
        role: "assistant",
        content: [
          "拖动滑块可切换上下文窗口规模，直观对比**章节路由 + 区间精读**与**全量逐字稿塞入**的检索精度差异：",
          "",
          "```widget",
          widgetHtml,
          "```",
          "",
          "- **拐点观察**（[02:00]）：超过 64K 后全量输入的有效线索迅速被次要内容稀释，精度明显下滑。",
          "- **实践路径**（[06:00]）：先通过章节建立全局骨架，再定向精读目标区间逐字稿，在 256K–1M 窗口下仍能保持高位召回。"
        ].join("\n")
      }
    ]
  };

  await worker.evaluate(`(async () => {
    await chrome.storage.local.set({
      biliscript_ai_conversations_v1: [${JSON.stringify(conversation)}, ${JSON.stringify(generativeUiConversation)}],
      biliscript_ai_selected_provider: 'readme-modelscope\\u0001deepseek-ai/DeepSeek-V4.1-Flash-1017',
      biliscript_ai_thinking_level: 'max',
      aiProviderKeys: {
        'readme-modelscope': 'ms-readme-fixture-placeholder',
        'readme-gemini': 'AIza-readme-fixture-placeholder',
        'readme-deepseek': 'sk-readme-fixture-placeholder'
      }
    });
    await chrome.storage.sync.set({
      aiProviders: ${JSON.stringify(providers)},
      defaultModel: 'readme-modelscope',
      defaultAiModel: 'deepseek-ai/DeepSeek-V4.1-Flash-1017',
      readerTheme: 'light',
      readerThemeUserSet: true,
      readerPalette: 'flyme',
      aiThinkingLevel: 'max',
      customPanelWidthEnabled: true,
      customPanelWidth: 540,
      readerSplitLayout: false,
      autoGenerateOverview: false,
      bilingualSubtitles: false,
      webSearchEnabled: true
    });
    return true;
  })()`);

  await ensureWatchForeground();
  await worker.evaluate(patchExpression());
  patchTimer = setInterval(() => {
    void worker.evaluate(patchExpression()).catch(() => {});
  }, 1500);
  patchTimer.unref?.();

  await pageCdp.send("Page.navigate", { url: SAMPLE.url });
  await waitFor(
    "扩展按钮挂载",
    async () => {
      await ensureWatchForeground();
      return pageCdp.evaluate(`(() => {
        const el = document.getElementById('biliscript-script-button');
        if (!el || !el.isConnected) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })()`);
    },
    { timeoutMs: 35000, intervalMs: 300 }
  );
  await worker.evaluate(patchExpression());
  await sanitizeHostPage();

  await click(`document.getElementById('biliscript-script-button')`);
  await waitFor(
    "文摘面板就绪",
    () =>
      pageCdp.evaluate(`(() => {
        const v = document.getElementById('biliscript-reading-view');
        return Boolean(v && v.classList.contains('open') && v.getAttribute('data-biliscript-reader-ready') !== '0');
      })()`),
    { timeoutMs: 30000, intervalMs: 250 }
  );
  await waitFor(
    "字幕列表上屏",
    () =>
      pageCdp.evaluate(
        `document.querySelectorAll('#biliscript-reading-subtitle .biliscript-reading-item').length >= 12 && Boolean(document.getElementById('biliscript-reading-subtitle')?.innerText.includes('真正的进步'))`
      ),
    { timeoutMs: 45000, intervalMs: 300 }
  );
  await capture("demo-subtitle.png");

  await click(`document.getElementById('biliscript-reading-tab-overview')`);
  await waitFor(
    "概览页签激活",
    () =>
      pageCdp.evaluate(`(() => {
        const body = document.getElementById('biliscript-reading-tabbody-overview');
        return Boolean(body && body.classList.contains('is-active') && !body.hidden);
      })()`),
    { timeoutMs: 8000, intervalMs: 150 }
  );
  await waitFor("概览快照渲染完成", () => evalReader(renderOverviewScript()), {
    timeoutMs: 10000,
    intervalMs: 250
  });
  await capture("demo-overview.png");

  await click(`document.getElementById('biliscript-reading-tab-chat')`);
  await waitFor(
    "多轮对话恢复渲染",
    () =>
      pageCdp.evaluate(`(() => {
        const body = document.getElementById('biliscript-reading-tabbody-chat');
        const msgs = document.querySelectorAll('#biliscript-reading-chat-messages .chat-msg-assistant');
        const chip = document.getElementById('biliscript-reading-chat-model-chip');
        return Boolean(body && body.classList.contains('is-active') && msgs.length > 0 && chip?.dataset.selectedValue);
      })()`),
    { timeoutMs: 20000, intervalMs: 250 }
  );
  await capture("demo-ai-chat.png");

  await click(`document.getElementById('biliscript-reading-chat-model-chip')`);
  await waitFor(
    "模型与思考强度弹层展开",
    () =>
      pageCdp.evaluate(`(() => {
        const panel = document.getElementById('biliscript-reading-chat-model-panel');
        return Boolean(panel && !panel.hidden && panel.querySelector('.chat-thinking-track'));
      })()`),
    { timeoutMs: 8000, intervalMs: 150 }
  );
  await capture("demo-model-thinking.png");

  await click(`document.getElementById('biliscript-reading-chat-model-chip')`);
  await waitFor(
    "模型弹层关闭",
    () =>
      pageCdp.evaluate(`(() => {
        const panel = document.getElementById('biliscript-reading-chat-model-panel');
        return Boolean(!panel || panel.hidden);
      })()`),
    { timeoutMs: 5000, intervalMs: 120 }
  );

  await click(`document.getElementById('biliscript-reading-chat-more-btn')`);
  await click(`document.getElementById('biliscript-reading-chat-history-btn')`);
  await waitFor(
    "历史对话列表展开",
    () =>
      pageCdp.evaluate(`(() => {
        const pop = document.getElementById('biliscript-reading-chat-history-popover');
        return Boolean(pop && !pop.hidden && pop.querySelector('.chat-history-item:not(.is-active) .chat-history-open'));
      })()`),
    { timeoutMs: 8000, intervalMs: 150 }
  );
  await click(`document.querySelector('#biliscript-reading-chat-history-list .chat-history-item:not(.is-active) .chat-history-open')`);
  await waitFor(
    "交互图解沙箱微件渲染完成",
    () =>
      pageCdp.evaluate(`(() => {
        const pop = document.getElementById('biliscript-reading-chat-history-popover');
        const frame = document.querySelector('#biliscript-reading-chat-messages .biliscript-md-widget iframe.biliscript-md-widget-frame');
        const fallback = document.querySelector('#biliscript-reading-chat-messages .biliscript-md-widget-fallback');
        if (!frame || fallback || (pop && !pop.hidden)) return false;
        const r = frame.getBoundingClientRect();
        return r.width > 240 && r.height >= 260;
      })()`),
    { timeoutMs: 15000, intervalMs: 200 }
  );
  await sleep(400);
  await capture("demo-generative-ui.png");
} finally {
  if (patchTimer) clearInterval(patchTimer);
  if (pageCdp) {
    await pageCdp
      .evaluate(`document.querySelectorAll('video,audio').forEach((m) => { try { m.pause(); m.removeAttribute('src'); m.load(); } catch {} })`)
      .catch(() => {});
  }
  await teardown({ browser, cdps: [pageCdp, worker?.handle?.cdp].filter(Boolean) });
}
