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
    viewport: VIEWPORT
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

  const provider = {
    id: "readme-openrouter",
    presetId: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    models: ["openai/gpt-5.2", "anthropic/claude-sonnet-4.5", "google/gemini-3-pro-preview"],
    requiresKey: true,
    enabled: true
  };

  const conversation = {
    id: "readme-demo",
    kind: "ordinary",
    title: "长文本为什么反而影响理解？",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    contextKey: `video:${SAMPLE.bvid}|${SAMPLE.cid}`,
    contextTitle: "AI 与长上下文",
    contextUrl: SAMPLE.url,
    isVideoContext: true,
    pinnedContext: true,
    contextRef: {
      site: "bilibili",
      bvid: SAMPLE.bvid,
      cid: SAMPLE.cid,
      aid: SAMPLE.aid,
      url: SAMPLE.url,
      title: "AI 与长上下文",
      isVideoContext: true
    },
    messages: [
      { role: "user", content: "长文本为什么反而影响理解？" },
      {
        role: "assistant",
        content:
          "关键不只是上下文有多长，而是模型能否从其中筛出真正决定结论的线索。\n\n**核心矛盾：窗口容量与信息压缩率**\n\n- **有效信号稀释**（[00:00]）：窗口越大，混入的次要背景越多，注意力容易被无关细节分散。\n- **筛选与取舍**（[02:00]）：长文本能力必须与**信息压缩、层次组织和因果推理**同步演进。\n- **结构先行**（[06:00]）：先用章节建立全局骨架，再顺着时间戳回到原片细节持续追问，比盲目塞入整篇逐字稿更可靠。"
      }
    ]
  };

  await worker.evaluate(`(async () => {
    await chrome.storage.local.set({
      biliscript_ai_conversations_v1: [${JSON.stringify(conversation)}],
      biliscript_ai_selected_provider: 'readme-openrouter\\u0001openai/gpt-5.2',
      biliscript_ai_thinking_level: 'high',
      aiProviderKeys: { 'readme-openrouter': 'sk-readme-fixture-placeholder' }
    });
    await chrome.storage.sync.set({
      aiProviders: [${JSON.stringify(provider)}],
      defaultModel: 'readme-openrouter',
      defaultAiModel: 'openai/gpt-5.2',
      readerTheme: 'light',
      readerThemeUserSet: true,
      readerPalette: 'flyme',
      aiThinkingLevel: 'high',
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

  await click(`document.querySelector('#biliscript-reading-overview-body .biliscript-reading-ov-quote-share')`);
  await waitFor(
    "金句分享卡片弹窗展开",
    () => pageCdp.evaluate(`!!document.querySelector('.biliscript-quote-share-host')`),
    { timeoutMs: 8000, intervalMs: 150 }
  );
  await capture("demo-quote-share.png");
  await click(`document.querySelector('.biliscript-quote-share-close')`);
  await waitFor(
    "金句分享卡片弹窗关闭",
    () => pageCdp.evaluate(`!document.querySelector('.biliscript-quote-share-host')`),
    { timeoutMs: 5000, intervalMs: 120 }
  );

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
} finally {
  if (patchTimer) clearInterval(patchTimer);
  if (pageCdp) {
    await pageCdp
      .evaluate(`document.querySelectorAll('video,audio').forEach((m) => { try { m.pause(); m.removeAttribute('src'); m.load(); } catch {} })`)
      .catch(() => {});
  }
  await teardown({ browser, cdps: [pageCdp, worker?.handle?.cdp].filter(Boolean) });
}
