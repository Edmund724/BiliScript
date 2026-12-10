#!/usr/bin/env node

import path from "node:path";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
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
const offlineBili = argv.includes("--offline");
const withSixth = argv.includes("--with-sixth");
const cleanOld = argv.includes("--clean");
const positionalOut = argv.find((arg) => !arg.startsWith("--"));
const OUT_DIR = path.resolve(REPO_ROOT, positionalOut || path.join("assets", "store"));

const VIEWPORT = { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false };
const TARGET_W = 1280;
const TARGET_H = 800;

const BILI_SAMPLE = {
  bvid: "BV1mAam6tEL8",
  cid: "42393338874",
  aid: "117370433574328",
  url: "https://www.bilibili.com/video/BV1mAam6tEL8/"
};

const YT_VIDEO_ID = "ytDemo01234";
const YT_WATCH_URL = `https://www.youtube.com/watch?v=${YT_VIDEO_ID}`;
const YT_SAMPLE_WEBM_URL = "https://www.youtube.com/__fixture__/sample.webm";
const SAMPLE_WEBM_B64 =
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBlk27i1OrhBZUrmtTrIHLTbuMU6uEElTDZ1OsggEY7AEAAAAAAABdAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFUmpZrAq17GDD0JATYCMTGF2ZjYzLjEuMTAyV0GMTGF2ZjYzLjEuMTAyRImIQM1MAAAAAAAWVK5ryK4BAAAAAAAAP9eBAXPFiEAGnpy++JISnIEAIrWcg3VuZIiBAIaFVl9WUDiDgQEj44OEHc1lAOCQsIFAuoFAmoECVbCEVbmBARJUw2fWc3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2My4xLjEwMnNzsWPAi2PFiEAGnpy++JISZ8igRaOHRU5DT0RFUkSHk0xhdmM2My4xLjEwMiBsaWJ2cHgfQ7Z19+eBAKOsgQAAgPACAJ0BKkAAQAAARwiFhYiFhIgCAgAGcDxCYAqyIPcwAP7/ab2JeACjloEB9ADRAQAFEKwAGAAYWC/0AAiOgACjrIED6IDwAgCdASpAAEAAAEcIhYWIhYSIAgIABnA8QmAKsiD3MAD+/2m9iXgAH0O2deLnggXco5aBAAAA0QEABRCsABgAGFgv9AAIjoAAo6yBAfSA8AIAnQEqQABAAABHCIWFiIWEiAICAAZwPEJgCrIg9zAA/v9pvYl4AKOWgQPoANEBAAUQrAAYABhYL/QACI6AAB9DtnX454ILuKOsgQAAgPACAJ0BKkAAQAAARwiFhYiFhIgCAgAGcDxCYAqyIPcwAP7/ab2JeACjloEB9ADRAQAFEKwAGAAYWC/0AAiOgACjrIED6IDwAgCdASpAAEAAAEcIhYWIhYSIAgIABnA8QmAKsiD3MAD+/2m9iXgAH0O2deLnghGUo5aBAAAA0QEABRCsABgAGFgv9AAIjoAAo6yBAfSA8AIAnQEqQABAAABHCIWFiIWEiAICAAZwPEJgCrIg9zAA/v9pvYl4AKOWgQPoANEBAAUQrAAYABhYL/QACI6AAB9DtnX454IXcKOsgQAAgPACAJ0BKkAAQAAARwiFhYiFhIgCAgAGcDxCYAqyIPcwAP7/ab2JeACjloEB9ADRAQAFEKwAGAAYWC/0AAiOgACjrIED6IDwAgCdASpAAEAAAEcIhYWIhYSIAgIABnA8QmAKsiD3MAD+/2m9iXgAH0O2deLngh1Mo5aBAAAA0QEABRCsABgAGFgv9AAIjoAAo6yBAfSA8AIAnQEqQABAAABHCIWFiIWEiAICAAZwPEJgCrIg9zAA/v9pvYl4AKOWgQPoANEBAAUQrAAYABhYL/QACI6AAB9DtnX454IjKKOsgQAAgPACAJ0BKkAAQAAARwiFhYiFhIgCAgAGcDxCYAqyIPcwAP7/ab2JeACjloEB9ADRAQAFEKwAGAAYWC/0AAiOgACjrIED6IDwAgCdASpAAEAAAEcIhYWIhYSIAgIABnA8QmAKsiD3MAD+/2m9iXgAH0O2deLngikEo5aBAAAA0QEABRCsABgAGFgv9AAIjoAAo6yBAfSA8AIAnQEqQABAAABHCIWFiIWEiAICAAZwPEJgCrIg9zAA/v9pvYl4AKOWgQPoANEBAAUQrAAYABhYL/QACI6AAB9DtnX454Iu4KOsgQAAgPACAJ0BKkAAQAAARwiFhYiFhIgCAgAGcDxCYAqyIPcwAP7/ab2JeACjloEB9ADRAQAFEKwAGAAYWC/0AAiOgACjrIED6IDwAgCdASpAAEAAAEcIhYWIhYSIAgIABnA8QmAKsiD3MAD+/2m9iXgAH0O2deLngjS8o5aBAAAA0QEABRCsABgAGFgv9AAIjoAAo6yBAfSA8AIAnQEqQABAAABHCIWFiIWEiAICAAZwPEJgCrIg9zAA/v9pvYl4AKOWgQPoANEBAAUQrAAYABhYL/QACI6AAA==";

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

const BILI_FIXTURE_DIR = path.join(REPO_ROOT, "tests", "fixtures", "bilibili", "bilingual-walkthrough");
const YT_FIXTURE_DIR = path.join(REPO_ROOT, "tests", "fixtures", "youtube");

const bundles = JSON.parse(readFileSync(path.join(BILI_FIXTURE_DIR, "bundles.json"), "utf8"));
const bodies = JSON.parse(readFileSync(path.join(BILI_FIXTURE_DIR, "bodies.json"), "utf8"));

const zhLines = [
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

const enLines = [
  "Real progress is more than a model memorizing longer context.",
  "What matters is sustaining clear reasoning across complex problems.",
  "Long context gives us a much larger workspace.",
  "Yet the larger the workspace, the more structure matters.",
  "When key clues get buried in noise, window size alone cannot think for us.",
  "Compression efficiency and comprehension have to scale together.",
  "A good tool should surface what matters instead of adding noise.",
  "That is why chapters, key quotes, and Q&A live side by side here.",
  "Skim the overview first, then jump straight back via timestamps.",
  "Ask follow-up questions in place without leaving the video page.",
  "Watching and reading merge into one continuous workflow.",
  "From quick orientation to deep understanding and your own notes."
];

const zhSegments = bodies[`${BILI_SAMPLE.bvid}-zh`]?.body ?? [];
zhSegments.forEach((seg, idx) => {
  seg.content = zhLines[idx % zhLines.length];
});

const enSegments = bodies[`${BILI_SAMPLE.bvid}-en`]?.body ?? [];
enSegments.forEach((seg, idx) => {
  seg.content = enLines[idx % enLines.length];
});

const overview = {
  summary:
    "长上下文的价值不只在容量，更在于模型能否筛出关键信息。真正有效的长文本能力，需要同时提升信息压缩、结构组织与推理质量。",
  chapters: [
    {
      from: 0,
      to: 120,
      title: "长上下文：更大的空间，不等于更好的理解",
      summary: "区分上下文容量与跨段推理质量，定位长视频信息过载的根源。"
    },
    {
      from: 120,
      to: 245,
      title: "压缩率与智能：模型为什么必须学会取舍",
      summary: "关键线索的筛选与结构化压缩，决定了复杂问题下的回答准确度。"
    },
    {
      from: 245,
      to: 360,
      title: "证据锚定：让每次总结都能回到原始语境",
      summary: "通过时间戳跳播与区间逐字稿核查，让每个结论都可回溯验证。"
    },
    {
      from: 360,
      to: 461,
      title: "从阅读到追问：把被动观看变成主动探索",
      summary: "用章节建立骨架，用金句沉淀重点，再带着问题连续深挖细节。"
    }
  ],
  quotes: [
    { from: 96, content: "好的工具应当帮我们找到重点，而不是制造更多噪声。" },
    { from: 268, content: "最终我们记住的不是窗口长度，而是真正理解并内化的结构。" }
  ]
};

const rawYtPlayerResponse = JSON.parse(readFileSync(path.join(YT_FIXTURE_DIR, "player-response.json"), "utf8"));
const rawYtInitialData = JSON.parse(readFileSync(path.join(YT_FIXTURE_DIR, "initial-data.json"), "utf8"));

const ytPlayerResponse = {
  ...rawYtPlayerResponse,
  videoDetails: {
    ...(rawYtPlayerResponse.videoDetails || {}),
    videoId: YT_VIDEO_ID,
    title: "Long-Context Architecture & Information Compression in Modern LLMs",
    author: "Systems & AI Lab",
    lengthSeconds: "240"
  }
};

const ytCues = [
  { start: 0, dur: 24000, en: "Welcome back. Today we examine why longer context windows still struggle with dense reasoning.", zh: "欢迎回来，今天我们探讨为什么超长上下文窗口在高密度推理中依然面临挑战。" },
  { start: 24000, dur: 24000, en: "Attention dilution happens whenever irrelevant tokens outweigh the true causal signal.", zh: "当无关词元稀释了真正的因果线索时，注意力分散就会随之发生。" },
  { start: 48000, dur: 26000, en: "Structured compression turns raw transcripts into navigable chapters and verifiable anchors.", zh: "结构化压缩能将原始逐字稿转化为可导航的章节与可溯源的时间戳锚点。" },
  { start: 74000, dur: 26000, en: "Pairing bilingual subtitles with timestamped Q&A keeps every claim grounded in the source video.", zh: "将双语字幕与带时间戳的多轮问答结合，让每条结论都扎根于原片证据。" },
  { start: 100000, dur: 25000, en: "Notice how switching themes or languages never interrupts playback or clutters the player frame.", zh: "切换明暗色板或双语轨道时不会打断播放，也不会遮挡视频核心画面。" },
  { start: 125000, dur: 25000, en: "Let us walk through three concrete benchmarks on retrieval precision versus context length.", zh: "下面我们通过三组基准测试，对比不同上下文长度下的检索精度变化。" },
  { start: 150000, dur: 25000, en: "Hierarchical indexing cuts token overhead in half while keeping recall consistently high.", zh: "分层索引在保持高召回率的同时，将上下文令牌开销降低了一半。" },
  { start: 175000, dur: 25000, en: "In the final section, we compare citation accuracy across long-form technical lectures.", zh: "最后我们对比长篇技术讲座场景下，不同检索策略的证据引用准确率。" }
];

const ytTimedtextEn = {
  wireMagic: "pb3",
  pens: [{}],
  wsWinStyles: [{}],
  wpWinPositions: [{}],
  events: ytCues.map((c) => ({
    tStartMs: c.start,
    dDurationMs: c.dur,
    segs: [{ utf8: c.en }]
  }))
};

const ytTimedtextZh = {
  wireMagic: "pb3",
  pens: [{}],
  wsWinStyles: [{}],
  wpWinPositions: [{}],
  events: ytCues.map((c) => ({
    tStartMs: c.start,
    dDurationMs: c.dur,
    segs: [{ utf8: c.zh }]
  }))
};

const ytGetTranscript = JSON.parse(readFileSync(path.join(YT_FIXTURE_DIR, "get-transcript.json"), "utf8"));

function buildOfflineBiliWatchHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>AI 与长上下文：信息压缩、结构组织与推理边界_哔哩哔哩_bilibili</title>
<style>
html, body {
  margin: 0;
  padding: 0;
  background: #f6f7f8;
  color: #18191c;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}
html.dark, html.dark body {
  background: #141517;
  color: #e7e9ec;
}
.bili-header-bar {
  height: 56px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 24px;
  background: #ffffff;
  border-bottom: 1px solid rgba(0, 0, 0, 0.06);
}
html.dark .bili-header-bar {
  background: #1b1d20;
  border-bottom-color: rgba(255, 255, 255, 0.08);
}
.bili-brand {
  display: flex;
  align-items: center;
  gap: 18px;
  font-weight: 600;
  font-size: 14px;
}
.bili-brand-mark {
  color: #00aeec;
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.02em;
}
.bili-nav-items {
  display: flex;
  gap: 16px;
  color: #61666d;
  font-weight: 500;
}
html.dark .bili-nav-items { color: #9499a0; }
.bili-search-stub {
  width: 260px;
  height: 34px;
  border-radius: 8px;
  background: #f1f2f3;
  display: flex;
  align-items: center;
  padding: 0 12px;
  font-size: 13px;
  color: #9499a0;
}
html.dark .bili-search-stub {
  background: #26292e;
  color: #757a82;
}
.video-container-v1 {
  max-width: 1220px;
  margin: 0 auto;
  padding: 18px 24px 32px;
  display: flex;
  gap: 24px;
  align-items: flex-start;
  box-sizing: border-box;
}
.left-container {
  flex: 1 1 auto;
  min-width: 0;
}
.video-info-title {
  font-size: 19px;
  font-weight: 600;
  line-height: 1.4;
  margin: 0 0 8px;
}
.video-info-meta {
  font-size: 13px;
  color: #9499a0;
  margin-bottom: 14px;
  display: flex;
  gap: 16px;
}
#bilibili-player {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: 12px;
  overflow: hidden;
  background: #0d131d;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.14);
}
.slide-stage {
  position: absolute;
  inset: 0;
  padding: 40px 48px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  background: radial-gradient(circle at 82% 20%, rgba(56, 139, 253, 0.22), transparent 48%), linear-gradient(145deg, #0f1724 0%, #152033 55%, #0e1520 100%);
  color: #f0f4f9;
}
.slide-kicker {
  font-size: 12px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #7ab8ff;
  font-weight: 600;
}
.slide-heading {
  font-size: 28px;
  font-weight: 700;
  line-height: 1.28;
  max-width: 520px;
  margin: 10px 0 14px;
}
.slide-sub {
  font-size: 14px;
  color: rgba(235, 242, 252, 0.76);
  max-width: 480px;
  line-height: 1.6;
}
.slide-metrics {
  display: flex;
  gap: 14px;
}
.slide-metric-card {
  padding: 10px 16px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.11);
}
.slide-metric-val {
  font-size: 17px;
  font-weight: 700;
  color: #ffffff;
}
.slide-metric-lbl {
  font-size: 12px;
  color: rgba(235, 242, 252, 0.68);
}
#arc_toolbar_report, .video-toolbar-container {
  margin-top: 14px;
  padding: 10px 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid rgba(0, 0, 0, 0.06);
}
html.dark #arc_toolbar_report { border-bottom-color: rgba(255, 255, 255, 0.08); }
.video-toolbar-left, .video-toolbar-right {
  display: flex;
  align-items: center;
  gap: 18px;
  font-size: 14px;
  color: #61666d;
}
html.dark .video-toolbar-left, html.dark .video-toolbar-right { color: #9499a0; }
.right-container {
  width: 350px;
  flex: 0 0 350px;
}
.up-panel-card {
  padding: 14px 16px;
  border-radius: 12px;
  background: #ffffff;
  border: 1px solid rgba(0, 0, 0, 0.06);
}
html.dark .up-panel-card {
  background: #1e2024;
  border-color: rgba(255, 255, 255, 0.08);
}
</style>
</head>
<body>
<header class="bili-header-bar">
  <div class="bili-brand">
    <span class="bili-brand-mark">bilibili</span>
    <div class="bili-nav-items"><span>首页</span><span>番剧</span><span>知识</span><span>科技</span></div>
  </div>
  <div class="bili-search-stub">搜索知识与公开课视频</div>
</header>
<div class="video-container-v1">
  <div class="left-container">
    <h1 class="video-info-title">AI 与长上下文：为什么窗口越大，信息压缩与结构化推理越关键？</h1>
    <div class="video-info-meta"><span>8.6万播放</span><span>312弹幕</span><span>公开课 · 计算机科学</span></div>
    <div id="bilibili-player" class="bpx-player-container">
      <div class="bpx-player-primary-area">
        <div class="bpx-player-video-area">
          <div class="bpx-player-video-wrap">
            <video preload="auto" playsinline></video>
          </div>
          <div class="slide-stage">
            <div>
              <div class="slide-kicker">Lecture 04 · Context &amp; Reasoning</div>
              <div class="slide-heading">窗口容量 ≠ 有效推理：长文本中的信号筛选与结构压缩</div>
              <div class="slide-sub">先建立全局章节骨架，再沿着时间戳回到原始语境核查细节，让长视频学习形成连续闭环。</div>
            </div>
            <div class="slide-metrics">
              <div class="slide-metric-card"><div class="slide-metric-val">128K → 1M</div><div class="slide-metric-lbl">上下文容量演进</div></div>
              <div class="slide-metric-card"><div class="slide-metric-val">章节 + 金句</div><div class="slide-metric-lbl">零迷失结构索引</div></div>
              <div class="slide-metric-card"><div class="slide-metric-val">时间戳溯源</div><div class="slide-metric-lbl">逐句跳播与深挖</div></div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <div id="arc_toolbar_report" class="video-toolbar-container">
      <div class="video-toolbar-left"><span>点赞 4.2K</span><span>投币 1.9K</span><span>收藏 3.5K</span><span>转发 640</span></div>
      <div class="video-toolbar-right"></div>
    </div>
  </div>
  <div class="right-container" id="danmukuBox">
    <div class="up-panel-card">
      <div class="up-name" style="font-weight:600;font-size:15px;">公开课讲堂 · 认知与智能</div>
      <div style="font-size:12px;color:#9499a0;margin-top:4px;">系统架构与大模型推理专题系列</div>
    </div>
  </div>
</div>
<script>
window.__INITIAL_STATE__ = {
  bvid: ${JSON.stringify(BILI_SAMPLE.bvid)},
  aid: ${Number(BILI_SAMPLE.aid)},
  p: 1,
  videoData: {
    bvid: ${JSON.stringify(BILI_SAMPLE.bvid)},
    aid: ${Number(BILI_SAMPLE.aid)},
    cid: ${Number(BILI_SAMPLE.cid)},
    title: "AI 与长上下文：为什么窗口越大，信息压缩与结构化推理越关键？",
    duration: 461,
    owner: { name: "公开课讲堂" },
    pages: [{ cid: ${Number(BILI_SAMPLE.cid)}, page: 1, part: "正片", duration: 461 }]
  }
};
</script>
</body>
</html>`;
}

function buildOfflineYoutubeWatchHtml() {
  const ytcfgObj = {
    INNERTUBE_API_KEY: "fixture-innertube-key",
    INNERTUBE_CONTEXT: {
      client: {
        clientName: "WEB",
        clientVersion: "2.20261123.00.00"
      }
    }
  };
  return `<!doctype html>
<html lang="zh-CN" dark>
<head>
<meta charset="utf-8">
<title>Long-Context Architecture &amp; Information Compression - YouTube</title>
<style>
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  min-height: 100%;
  background: #0f0f0f;
  color: #f1f1f1;
  font-family: Roboto, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
}
#masthead-stub {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 56px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 24px;
  background: rgba(15, 15, 15, 0.96);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  z-index: 100;
}
.yt-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.02em;
}
.yt-brand-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 18px;
  border-radius: 5px;
  background: #ff0033;
  color: #ffffff;
  font-size: 10px;
}
.yt-search-bar {
  width: 340px;
  height: 36px;
  border-radius: 18px;
  background: #181818;
  border: 1px solid rgba(255, 255, 255, 0.14);
  display: flex;
  align-items: center;
  padding: 0 16px;
  font-size: 13px;
  color: #8e8e8e;
}
ytd-watch-flexy {
  display: block;
  padding-top: 70px;
}
ytd-watch-flexy #columns {
  display: flex;
  align-items: flex-start;
  gap: 20px;
  max-width: 1260px;
  margin: 0 auto;
  padding: 0 20px 28px;
  box-sizing: border-box;
}
ytd-watch-flexy #primary {
  flex: 1 1 auto;
  min-width: 0;
}
ytd-watch-flexy #movie_player {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  background: #0b0d12;
  border-radius: 12px;
  overflow: hidden;
}
ytd-watch-flexy #movie_player video.html5-main-video {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: contain;
  opacity: 0.02;
}
.yt-slide-overlay {
  position: absolute;
  inset: 0;
  padding: 34px 40px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  background: radial-gradient(circle at 18% 22%, rgba(224, 131, 103, 0.18), transparent 46%), linear-gradient(140deg, #161412 0%, #211d1a 58%, #131110 100%);
  pointer-events: none;
}
.yt-slide-tag {
  font-size: 12px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #e08367;
  font-weight: 600;
}
.yt-slide-title {
  font-size: 25px;
  font-weight: 700;
  line-height: 1.3;
  color: #f5f0ea;
  margin: 8px 0 10px;
  max-width: 480px;
}
.yt-slide-desc {
  font-size: 13px;
  line-height: 1.6;
  color: rgba(236, 231, 225, 0.74);
  max-width: 460px;
}
.yt-slide-foot {
  display: flex;
  gap: 12px;
}
.yt-chip {
  padding: 7px 13px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.1);
  font-size: 12px;
  color: #ece7e1;
}
ytd-watch-flexy #above-the-fold {
  margin-top: 14px;
}
ytd-watch-flexy #title-row {
  font-size: 18px;
  font-weight: 600;
  line-height: 1.38;
  margin-bottom: 12px;
}
.yt-bar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.yt-channel-meta {
  display: flex;
  align-items: center;
  gap: 10px;
}
.yt-avatar {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: #2d2825;
  color: #e08367;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 14px;
}
.yt-channel-name {
  font-size: 14px;
  font-weight: 600;
}
.yt-channel-sub {
  font-size: 12px;
  color: #aaaaaa;
}
ytd-watch-flexy #actions, ytd-watch-flexy #top-level-buttons-computed {
  display: flex;
  align-items: center;
  gap: 8px;
}
.yt-action-pill {
  height: 36px;
  padding: 0 15px;
  border-radius: 18px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.08);
  color: #f1f1f1;
  font-size: 13px;
}
ytd-watch-flexy #secondary {
  width: 460px;
  flex: 0 0 460px;
  min-height: 680px;
}
html[data-biliscript-reader-mode="1"] ytd-watch-flexy #secondary,
body[data-biliscript-reader-mode="1"] ytd-watch-flexy #secondary {
  display: none;
}
html[data-biliscript-reader-mode="1"] #masthead-stub,
body[data-biliscript-reader-mode="1"] #masthead-stub {
  padding: 0 20px;
}
</style>
</head>
<body>
<header id="masthead-stub">
  <div class="yt-brand"><span class="yt-brand-pill">▶</span><span>YouTube</span></div>
  <div class="yt-search-bar">Search lectures, talks, tutorials</div>
  <div style="width:64px;"></div>
</header>
<ytd-watch-flexy>
  <div id="columns">
    <div id="primary">
      <div id="movie_player">
        <video class="html5-main-video" preload="auto" playsinline crossorigin="anonymous" src="${YT_SAMPLE_WEBM_URL}"></video>
        <div class="yt-slide-overlay">
          <div>
            <div class="yt-slide-tag">Systems &amp; AI Seminar · Session 07</div>
            <div class="yt-slide-title">Long-Context Architecture &amp; Structured Compression</div>
            <div class="yt-slide-desc">Side-by-side bilingual subtitles, instant chapter navigation, and grounded multi-turn Q&amp;A across YouTube &amp; Bilibili.</div>
          </div>
          <div class="yt-slide-foot">
            <span class="yt-chip">00:40 Structured Compression</span>
            <span class="yt-chip">EN / 中文 Bilingual</span>
            <span class="yt-chip">Editorial Dark</span>
          </div>
        </div>
      </div>
      <div id="above-the-fold">
        <div id="title-row">Long-Context Architecture &amp; Information Compression in Modern LLMs</div>
        <div class="yt-bar-row">
          <div class="yt-channel-meta">
            <div class="yt-avatar">SA</div>
            <div>
              <div class="yt-channel-name">Systems &amp; AI Lab</div>
              <div class="yt-channel-sub">142K subscribers · 54K views</div>
            </div>
          </div>
          <div id="actions">
            <div id="actions-inner">
              <ytd-menu-renderer>
                <div id="top-level-buttons-computed">
                  <button type="button" class="yt-action-pill">2.8K</button>
                  <button type="button" class="yt-action-pill">Share</button>
                </div>
              </ytd-menu-renderer>
            </div>
          </div>
        </div>
      </div>
    </div>
    <div id="secondary"></div>
  </div>
</ytd-watch-flexy>
<script>
window.ytInitialPlayerResponse = ${JSON.stringify(ytPlayerResponse)};
window.ytInitialData = ${JSON.stringify(rawYtInitialData)};
window.ytcfg = {
  data_: ${JSON.stringify(ytcfgObj)},
  get(key) { return this.data_[key]; }
};
const mp = document.getElementById("movie_player");
mp.getPlayerResponse = () => window.ytInitialPlayerResponse;
mp.getVideoData = () => ({
  video_id: window.ytInitialPlayerResponse.videoDetails.videoId,
  title: window.ytInitialPlayerResponse.videoDetails.title,
  author: window.ytInitialPlayerResponse.videoDetails.author
});
mp.getDuration = () => Number(window.ytInitialPlayerResponse.videoDetails.lengthSeconds || 0);
const flexy = document.querySelector("ytd-watch-flexy");
flexy.playerData = window.ytInitialPlayerResponse;
flexy.data = window.ytInitialData;
</script>
</body>
</html>`;
}

let browser;
let pageCdp;
let worker;
let patchTimer;
let readerContextId = null;
let interceptOfflineBili = offlineBili;
const contexts = new Set();

function patchWorkerExpression() {
  return `(() => {
    const FIX = ${JSON.stringify({ bundles, bodies })};
    const g = globalThis;
    g.__storeCapture = { bundles: FIX.bundles, bodies: FIX.bodies };
    const orig = g.__storeCaptureOrig || (g.__storeCaptureOrig = g.fetch.bind(g));
    g.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : ((input && input.url) || String(input));
      if (/x\\/player\\/(?:wbi\\/)?v2/.test(url)) {
        const bvid = (url.match(/bvid=([A-Za-z0-9]+)/) || [])[1] || '';
        return new Response(
          JSON.stringify(g.__storeCapture.bundles[bvid] || { code: 0, data: { subtitle: { subtitles: [] } } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      const m = url.match(/walkthrough-fixture\\/([A-Za-z0-9\\-]+)\\.json/);
      if (m) {
        const payload = g.__storeCapture.bodies[m[1]];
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

async function installPageInterceptors() {
  await pageCdp.send("Fetch.enable", {
    patterns: [
      { urlPattern: "https://www.youtube.com/*", requestStage: "Request" },
      { urlPattern: "https://www.bilibili.com/video/*", requestStage: "Request" },
      { urlPattern: "https://api.bilibili.com/x/player/*", requestStage: "Request" },
      { urlPattern: "https://aisubtitle.hdslb.com/*", requestStage: "Request" }
    ]
  });

  pageCdp.on("Fetch.requestPaused", async (params) => {
    const url = params.request?.url || "";
    try {
      if (interceptOfflineBili && params.resourceType === "Document" && url.startsWith("https://www.bilibili.com/video/")) {
        await pageCdp.send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: "content-type", value: "text/html; charset=utf-8" }],
          body: Buffer.from(buildOfflineBiliWatchHtml()).toString("base64")
        });
        return;
      }
      if (/x\/player\/(?:wbi\/)?v2/.test(url)) {
        const bvid = (url.match(/bvid=([A-Za-z0-9]+)/) || [])[1] || BILI_SAMPLE.bvid;
        const payload = bundles[bvid] || { code: 0, data: { subtitle: { subtitles: [] } } };
        await pageCdp.send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [
            { name: "content-type", value: "application/json; charset=utf-8" },
            { name: "access-control-allow-origin", value: "https://www.bilibili.com" },
            { name: "access-control-allow-credentials", value: "true" }
          ],
          body: Buffer.from(JSON.stringify(payload)).toString("base64")
        });
        return;
      }
      const walkMatch = url.match(/walkthrough-fixture\/([A-Za-z0-9-]+)\.json/);
      if (walkMatch) {
        const payload = bodies[walkMatch[1]] || { body: [] };
        await pageCdp.send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [
            { name: "content-type", value: "application/json; charset=utf-8" },
            { name: "access-control-allow-origin", value: "*" }
          ],
          body: Buffer.from(JSON.stringify(payload)).toString("base64")
        });
        return;
      }
      if (url.startsWith(YT_SAMPLE_WEBM_URL)) {
        await pageCdp.send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [
            { name: "content-type", value: "video/webm" },
            { name: "accept-ranges", value: "bytes" },
            { name: "cache-control", value: "no-store" }
          ],
          body: SAMPLE_WEBM_B64
        });
        return;
      }
      if (url.startsWith("https://www.youtube.com/") && url.includes("/favicon.ico")) {
        await pageCdp.send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 204,
          responseHeaders: []
        });
        return;
      }
      if (params.resourceType === "Document" && url.startsWith("https://www.youtube.com/watch")) {
        await pageCdp.send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: "content-type", value: "text/html; charset=utf-8" }],
          body: Buffer.from(buildOfflineYoutubeWatchHtml()).toString("base64")
        });
        return;
      }
      if (url.includes("/api/timedtext")) {
        const parsed = new URL(url);
        const lang = (parsed.searchParams.get("lang") || "").toLowerCase();
        const payload = lang.startsWith("zh") ? ytTimedtextZh : ytTimedtextEn;
        await pageCdp.send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: "content-type", value: "application/json; charset=utf-8" }],
          body: Buffer.from(JSON.stringify(payload)).toString("base64")
        });
        return;
      }
      if (url.includes("/youtubei/v1/get_transcript")) {
        await pageCdp.send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: "content-type", value: "application/json; charset=utf-8" }],
          body: Buffer.from(JSON.stringify(ytGetTranscript)).toString("base64")
        });
        return;
      }
      await pageCdp.send("Fetch.continueRequest", { requestId: params.requestId });
    } catch {}
  });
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

async function sanitizeHostChrome() {
  await pageCdp
    .evaluate(`(() => {
      try { document.activeElement?.blur?.(); } catch {}
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
      document.querySelectorAll('video,audio').forEach((m) => { try { m.pause(); } catch {} });
      const hideSelectors = [
        '.bili-mini-mask',
        '.login-panel-popover',
        '.login-tip',
        '.lt-row',
        '.bpx-player-toast-wrap',
        '.bpx-player-cmd-dm-wrap',
        '.bili-header .header-login-entry',
        '.nav-search-input'
      ];
      for (const sel of hideSelectors) {
        document.querySelectorAll(sel).forEach((el) => {
          if (sel === '.nav-search-input') {
            el.value = '';
            el.setAttribute('placeholder', '搜索视频与公开课');
          } else if (sel !== '.bili-header .header-login-entry') {
            el.style.setProperty('display', 'none', 'important');
          }
        });
      }
      if (location.hostname.includes('bilibili.com')) {
        if (!document.getElementById('biliscript-store-host-polish')) {
          const st = document.createElement('style');
          st.id = 'biliscript-store-host-polish';
          st.textContent = [
            '.bili-header .left-entry { display: flex !important; align-items: center !important; gap: 2px !important; }',
            '.bili-header .left-entry .v-popover-wrap:first-child .default-entry, .bili-header .left-entry .entry-title { display: inline-flex !important; align-items: center !important; width: auto !important; gap: 6px !important; }',
            '.bili-header .left-entry .zhuzhan-icon, .bili-header .left-entry .mini-header__logo { position: static !important; margin-right: 4px !important; flex-shrink: 0 !important; }',
            '.bili-header .left-entry > li:nth-child(n+7) { display: none !important; }'
          ].join('\\n');
          document.head.appendChild(st);
        }
        document.querySelectorAll('.bili-header .left-entry a').forEach((a) => {
          const svgs = a.querySelectorAll('svg');
          if (svgs.length > 0 && a.textContent && a.textContent.includes('首页')) {
            a.style.setProperty('display', 'inline-flex', 'important');
            a.style.setProperty('align-items', 'center', 'important');
            a.style.setProperty('width', 'auto', 'important');
            a.style.setProperty('gap', '6px', 'important');
            svgs[0].style.setProperty('position', 'static', 'important');
            svgs[0].style.setProperty('margin-right', '4px', 'important');
            svgs[0].style.setProperty('flex-shrink', '0', 'important');
          }
        });
      }
    })()`)
    .catch(() => {});
}

async function openReaderPanel() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await click(`document.getElementById('biliscript-script-button')`);
    const opened = await waitFor(
      "文摘面板展开",
      () =>
        pageCdp.evaluate(`(() => {
          const v = document.getElementById('biliscript-reading-view');
          return Boolean(v && v.classList.contains('open'));
        })()`),
      { timeoutMs: 3500, intervalMs: 150 }
    ).catch(() => false);
    if (opened) return;
    await sleep(300);
  }
  throw new Error("点击文摘按钮后侧边栏未展开");
}

async function click(expression) {
  const point = await pageCdp.evaluate(`(() => {
    const el = ${expression};
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`);
  if (!point || !point.w || !point.h) throw new Error(`点击目标不可见：${expression}`);
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none" });
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1 });
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", buttons: 0, clickCount: 1 });
  await sleep(320);
}

async function evalReader(expression) {
  if (!readerContextId) {
    await waitFor(
      "内容脚本执行上下文",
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

async function applyAppearance({ theme, palette, splitLayout = true, panelWidth = 460 }) {
  await worker.evaluate(`(async () => {
    await chrome.storage.sync.set({
      readerTheme: ${JSON.stringify(theme)},
      readerThemeUserSet: true,
      readerPalette: ${JSON.stringify(palette)},
      readerSplitLayout: ${Boolean(splitLayout)},
      customPanelWidthEnabled: true,
      customPanelWidth: ${Number(panelWidth)}
    });
    return true;
  })()`);
  await pageCdp
    .evaluate(`(() => {
      document.documentElement.classList.toggle('dark', ${theme === "dark" ? "true" : "false"});
    })()`)
    .catch(() => {});
  await waitFor(
    `外观切换至 ${palette}-${theme}`,
    () =>
      pageCdp.evaluate(`(() => {
        const v = document.getElementById('biliscript-reading-view');
        return Boolean(
          v &&
            v.getAttribute('data-theme') === ${JSON.stringify(theme)} &&
            (v.getAttribute('data-palette') || 'flyme') === ${JSON.stringify(palette)}
        );
      })()`),
    { timeoutMs: 12000, intervalMs: 150 }
  );
}

async function enableBilingualInPanel() {
  const subtitleTabActive = await pageCdp.evaluate(`(() => {
    const b = document.getElementById('biliscript-reading-tabbody-subtitle');
    return Boolean(b && b.classList.contains('is-active') && !b.hidden);
  })()`);
  if (!subtitleTabActive) {
    await click(`document.getElementById('biliscript-reading-tab-subtitle')`);
    await waitFor(
      "字幕页签激活",
      () =>
        pageCdp.evaluate(`(() => {
          const b = document.getElementById('biliscript-reading-tabbody-subtitle');
          return Boolean(b && b.classList.contains('is-active') && !b.hidden);
        })()`),
      { timeoutMs: 6000, intervalMs: 120 }
    );
  }

  const alreadyReady = await pageCdp.evaluate(
    `document.querySelectorAll('#biliscript-reading-subtitle .biliscript-reading-subtext[data-state="ready"]').length > 0`
  );
  if (alreadyReady) return;

  await waitFor(
    "字幕选轨触发器可见",
    () =>
      pageCdp.evaluate(`(() => {
        const el = document.querySelector('.biliscript-reading-track-picker .custom-select-trigger');
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })()`),
    { timeoutMs: 8000, intervalMs: 120 }
  );

  await click(`document.querySelector('.biliscript-reading-track-picker .custom-select-trigger')`);
  await waitFor(
    "字幕选轨弹层展开",
    () =>
      pageCdp.evaluate(`(() => {
        const d = document.querySelector('.biliscript-reading-track-picker .custom-select-dropdown');
        return Boolean(d && !d.hidden);
      })()`),
    { timeoutMs: 6000, intervalMs: 120 }
  );

  const switchPressed = await pageCdp.evaluate(`(() => {
    const sw = document.querySelector('.biliscript-bilingual-switch');
    return sw?.getAttribute('aria-checked') === 'true' || sw?.classList.contains('is-on');
  })()`);
  if (!switchPressed) {
    await click(`document.querySelector('.biliscript-bilingual-switch')`);
  }

  const readyDirect = await waitFor(
    "双语副字幕就绪",
    () =>
      pageCdp.evaluate(
        `document.querySelectorAll('#biliscript-reading-subtitle .biliscript-reading-subtext[data-state="ready"]').length >= 4`
      ),
    { timeoutMs: 8000, intervalMs: 150 }
  ).catch(() => false);

  if (!readyDirect) {
    const hasAltOption = await pageCdp.evaluate(
      `!!document.querySelector('.biliscript-bilingual-col[data-col="sub"] .custom-select-option:not(.is-selected)')`
    );
    if (hasAltOption) {
      await click(
        `document.querySelector('.biliscript-bilingual-col[data-col="sub"] .custom-select-option:not(.is-selected)')`
      );
      await waitFor(
        "选定副轨后双语就绪",
        () =>
          pageCdp.evaluate(
            `document.querySelectorAll('#biliscript-reading-subtitle .biliscript-reading-subtext[data-state="ready"]').length >= 4`
          ),
        { timeoutMs: 10000, intervalMs: 150 }
      );
    }
  }

  const dropdownStillOpen = await pageCdp.evaluate(`(() => {
    const d = document.querySelector('.biliscript-reading-track-picker .custom-select-dropdown');
    return Boolean(d && !d.hidden);
  })()`);
  if (dropdownStillOpen) {
    await click(`document.querySelector('.biliscript-reading-track-picker .custom-select-trigger')`);
  }
}

async function waitAnimationsSettled() {
  await waitFor(
    "界面动画静止",
    () =>
      pageCdp.evaluate(`(() => {
        const root = document.getElementById('biliscript-reading-view');
        if (!root) return true;
        return root.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length === 0;
      })()`),
    { timeoutMs: 5000, intervalMs: 100 }
  ).catch(() => {});
}

const PNG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function pngCrc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = PNG_CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(pngCrc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgb24Png(rgbBuffer, width, height) {
  const stride = width * 3;
  const filtered = Buffer.allocUnsafe((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const srcRow = y * stride;
    const dstRow = y * (stride + 1);
    filtered[dstRow] = 1;
    for (let x = 0; x < stride; x += 1) {
      const cur = rgbBuffer[srcRow + x];
      const left = x >= 3 ? rgbBuffer[srcRow + x - 3] : 0;
      filtered[dstRow + 1 + x] = (cur - left) & 0xff;
    }
  }
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(filtered, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", idat),
    makePngChunk("IEND", Buffer.alloc(0))
  ]);
}

async function captureStoreShot(filename, bgHex = "#0f1215") {
  await sanitizeHostChrome();
  await pageCdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 10, button: "none" });
  await waitAnimationsSettled();
  await sleep(350);

  const raw = await pageCdp.send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: false
  });

  const rgbBase64 = await pageCdp.evaluate(`(async () => {
    const img = new Image();
    img.decoding = 'sync';
    img.src = ${JSON.stringify(`data:image/png;base64,${raw.data}`)};
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = ${TARGET_W};
    canvas.height = ${TARGET_H};
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = ${JSON.stringify(bgHex)};
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const rgb = new Uint8Array(canvas.width * canvas.height * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      rgb[j] = rgba[i];
      rgb[j + 1] = rgba[i + 1];
      rgb[j + 2] = rgba[i + 2];
    }
    let bin = '';
    const step = 0x8000;
    for (let off = 0; off < rgb.length; off += step) {
      bin += String.fromCharCode.apply(null, rgb.subarray(off, Math.min(off + step, rgb.length)));
    }
    return btoa(bin);
  })()`);

  const rgbBuf = Buffer.from(String(rgbBase64), "base64");
  if (rgbBuf.length !== TARGET_W * TARGET_H * 3) {
    throw new Error(`商店图 RGB 缓冲区长度异常 ${filename}: ${rgbBuf.length}`);
  }
  const buf = encodeRgb24Png(rgbBuf, TARGET_W, TARGET_H);
  const pngW = buf.readUInt32BE(16);
  const pngH = buf.readUInt32BE(20);
  const bitDepth = buf[24];
  const colorType = buf[25];
  if (pngW !== TARGET_W || pngH !== TARGET_H || bitDepth !== 8 || colorType !== 2) {
    throw new Error(`商店图规格校验失败 ${filename}: ${pngW}x${pngH} depth=${bitDepth} colorType=${colorType}`);
  }
  const outFile = path.join(OUT_DIR, filename);
  await writeFile(outFile, buf);
  log(
    `已输出商店截图 ${path.relative(REPO_ROOT, outFile)} (${pngW}x${pngH}, RGB24, ${(buf.length / 1024).toFixed(1)} KB)`
  );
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
      throw new Error('无法加载 reader 模块');
    }
    mod.renderReadingOverview({
      phase: 'ready',
      analysis: ${JSON.stringify(overview)},
      aiChapters: true,
      generatedFor: ${JSON.stringify(`${BILI_SAMPLE.bvid}|${BILI_SAMPLE.cid}`)},
      sections: { summary: true, chapters: true, quotes: true }
    });
    if (typeof mod.stopReadingViewSync === 'function' && typeof mod.syncReadingViewPlayback === 'function') {
      mod.stopReadingViewSync();
      mod.syncReadingViewPlayback(false, 140);
      mod.stopReadingViewSync();
    }
    return Boolean(document.querySelector('#biliscript-reading-overview-body .biliscript-reading-ov-quote-share'));
  })()`;
}

try {
  await mkdir(OUT_DIR, { recursive: true });
  if (cleanOld) {
    for (const entry of readdirSync(OUT_DIR)) {
      if (/^0[1-6]-.*\.png$/i.test(entry)) {
        await unlink(path.join(OUT_DIR, entry)).catch(() => {});
      }
    }
  }

  browser = await launchBrowser({
    headless: !headed,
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

  await installPageInterceptors();

  worker = createWorkerSession({
    pageCdp,
    browser,
    onReconnect: async (handle) => {
      await handle.cdp.evaluate(patchWorkerExpression(), { sessionId: handle.sessionId, timeoutMs: 30000 });
    }
  });
  await worker.ensureAlive();

  const provider = {
    id: "store-openrouter",
    presetId: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    models: ["openai/gpt-5.2", "anthropic/claude-sonnet-4.5", "google/gemini-3-pro-preview"],
    requiresKey: true,
    enabled: true
  };

  const widgetHtml = [
    "<style>",
    ".gw{display:flex;flex-direction:column;gap:8px}",
    ".gw-head{display:flex;align-items:center;justify-content:space-between;gap:6px}",
    ".gw-title{font-size:12.5px;font-weight:600;color:var(--foreground);white-space:nowrap}",
    ".gw-seg{display:inline-flex;padding:2px;border-radius:8px;background:var(--background);border:1px solid var(--border);gap:2px;flex-shrink:0}",
    ".gw-seg button{border:0;background:transparent;padding:3px 7px;border-radius:6px;font-size:11px;color:var(--muted-foreground);white-space:nowrap}",
    ".gw-seg button[data-active='true']{background:var(--primary);color:var(--primary-foreground)}",
    ".gw-slider{display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:9px;background:var(--background);border:1px solid var(--border)}",
    ".gw-slider .muted{font-size:11.5px;white-space:nowrap;flex-shrink:0}",
    ".gw-slider input{flex:1;min-width:0}",
    ".gw-val{font-family:var(--font-mono);font-size:11.5px;font-weight:600;color:var(--primary);min-width:74px;text-align:right;white-space:nowrap;flex-shrink:0}",
    ".gw-kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}",
    ".gw-kpi{padding:6px 8px;border-radius:9px;background:var(--background);border:1px solid var(--border)}",
    ".gw-kpi-l{font-size:10.5px;color:var(--muted-foreground);margin-bottom:2px;white-space:nowrap}",
    ".gw-kpi-v{font-family:var(--font-mono);font-size:15px;font-weight:700;line-height:1.2}",
    ".gw-kpi-v.is-p{color:var(--primary)}",
    ".gw-kpi-v.is-w{color:var(--chart-5)}",
    ".gw-kpi-v.is-s{color:var(--success)}",
    ".gw-chart{padding:7px 9px 5px;border-radius:10px;background:var(--background);border:1px solid var(--border)}",
    ".gw-legend{display:flex;align-items:center;justify-content:space-between;font-size:10.5px;color:var(--muted-foreground);margin-bottom:3px;gap:6px}",
    ".gw-dots{display:flex;gap:8px;align-items:center;white-space:nowrap}",
    ".gw-dot{display:inline-flex;align-items:center;gap:4px}",
    ".gw-dot i{display:inline-block;width:7px;height:7px;border-radius:99px}",
    ".gw-seeks{display:flex;gap:6px;flex-wrap:nowrap}",
    ".gw-seek{padding:4px 8px;border-radius:99px;font-size:10.5px;background:var(--background);border:1px solid var(--border);color:var(--foreground);white-space:nowrap}",
    ".gw-seek b{font-family:var(--font-mono);color:var(--primary);font-weight:600}",
    "</style>",
    "<div class='gw'>",
    "<div class='gw-head'>",
    "<span class='gw-title'>上下文与检索精度</span>",
    "<div class='gw-seg'>",
    "<button type='button' id='m-both' data-active='true'>双曲线对比</button>",
    "<button type='button' id='m-route' data-active='false'>仅章节路由</button>",
    "</div></div>",
    "<div class='gw-slider'>",
    "<span class='muted'>窗口规模</span>",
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
    "<span class='gw-dot'><i style='background:var(--primary)'></i>章节路由精读</span>",
    "<span class='gw-dot'><i style='background:var(--chart-5)'></i>全量逐字稿</span>",
    "</div>",
    "<span id='k-gap' class='mono' style='color:var(--primary);font-weight:600;white-space:nowrap'>精度差 +33%</span>",
    "</div>",
    "<svg id='chart-svg' viewBox='0 0 360 116' width='100%' aria-label='上下文检索精度折线图'></svg>",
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
    "function yAt(v){return 96-((v-20)/85)*84;}",
    "function draw(){",
    "var cur=pts[idx];",
    "lbl.textContent=cur.k+' tokens';",
    "kRoute.textContent=cur.route+'%';",
    "kRaw.textContent=cur.raw+'%';",
    "kSnr.textContent=cur.snr;",
    "kGap.textContent='精度差 +'+(cur.route-cur.raw)+'%';",
    "var rPath=pts.map(function(p,i){return (i?'L':'M')+xAt(i)+','+yAt(p.route).toFixed(1);}).join(' ');",
    "var rArea=rPath+' L'+xAt(3)+',96 L'+xAt(0)+',96 Z';",
    "var wPath=pts.map(function(p,i){return (i?'L':'M')+xAt(i)+','+yAt(p.raw).toFixed(1);}).join(' ');",
    "var cx=xAt(idx),yr=yAt(cur.route),yw=yAt(cur.raw);",
    "var grid=[40,70,100].map(function(v){var y=yAt(v).toFixed(1);return '<line x1=\"28\" y1=\"'+y+'\" x2=\"346\" y2=\"'+y+'\" stroke=\"var(--border)\" stroke-dasharray=\"3 3\" stroke-width=\"1\"/><text x=\"24\" y=\"'+(Number(y)+3.5)+'\" text-anchor=\"end\" font-size=\"9.5\" fill=\"var(--muted-foreground)\" font-family=\"var(--font-mono)\">'+v+'%</text>';}).join('');",
    "var xTicks=pts.map(function(p,i){var active=i===idx;return '<text x=\"'+xAt(i)+'\" y=\"110\" text-anchor=\"middle\" font-size=\"10\" font-weight=\"'+(active?'700':'500')+'\" fill=\"'+(active?'var(--primary)':'var(--muted-foreground)')+'\" font-family=\"var(--font-mono)\">'+p.k+'</text>';}).join('');",
    "var rawLayer=showRaw?('<path d=\"'+wPath+'\" fill=\"none\" stroke=\"var(--chart-5)\" stroke-width=\"2.2\" stroke-dasharray=\"5 3\" stroke-linecap=\"round\"/><circle cx=\"'+cx+'\" cy=\"'+yw.toFixed(1)+'\" r=\"4.5\" fill=\"var(--chart-5)\" stroke=\"var(--card)\" stroke-width=\"2\"/>'):'';",
    "svg.innerHTML='<defs><linearGradient id=\"rg\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0%\" stop-color=\"var(--primary)\" stop-opacity=\"0.22\"/><stop offset=\"100%\" stop-color=\"var(--primary)\" stop-opacity=\"0.01\"/></linearGradient></defs>'+grid+'<line x1=\"'+cx+'\" y1=\"10\" x2=\"'+cx+'\" y2=\"96\" stroke=\"var(--primary)\" stroke-opacity=\"0.35\" stroke-dasharray=\"3 3\" stroke-width=\"1.2\"/><path d=\"'+rArea+'\" fill=\"url(#rg)\"/><path d=\"'+rPath+'\" fill=\"none\" stroke=\"var(--primary)\" stroke-width=\"2.5\" stroke-linecap=\"round\"/>'+rawLayer+'<circle cx=\"'+cx+'\" cy=\"'+yr.toFixed(1)+'\" r=\"5\" fill=\"var(--primary)\" stroke=\"var(--card)\" stroke-width=\"2\"/>'+xTicks;",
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
    bvid: BILI_SAMPLE.bvid,
    cid: BILI_SAMPLE.cid,
    aid: BILI_SAMPLE.aid,
    url: BILI_SAMPLE.url,
    title: "AI 与长上下文",
    isVideoContext: true
  };

  const conversation = {
    id: "store-demo",
    kind: "ordinary",
    title: "长文本为什么反而影响理解？",
    createdAt: now,
    updatedAt: now,
    contextKey: `video:${BILI_SAMPLE.bvid}|${BILI_SAMPLE.cid}`,
    contextTitle: "AI 与长上下文",
    contextUrl: BILI_SAMPLE.url,
    isVideoContext: true,
    pinnedContext: true,
    contextRef: baseContextRef,
    messages: [
      { role: "user", content: "为什么上下文窗口变大后，仍然需要章节与压缩检索？" },
      {
        role: "assistant",
        content:
          "核心原因在于**信息容量不等于有效注意力**。\n\n- **避免关键线索稀释**（[00:00]）：窗口拉长后背景噪声成倍增加，模型容易在跨段推理时遗漏前置约束。\n- **提升信噪比与可验证性**（[02:00]）：先用章节骨架定位核心区间，再结合时间戳逐句回查原片（[04:05]），既省 Token 又能杜绝脱离原视频的幻觉。"
      }
    ]
  };

  const generativeUiConversation = {
    id: "store-generative-ui",
    kind: "ordinary",
    title: "对比长上下文全量输入与章节路由检索",
    createdAt: now - 60000,
    updatedAt: now - 60000,
    contextKey: `video:${BILI_SAMPLE.bvid}|${BILI_SAMPLE.cid}`,
    contextTitle: "AI 与长上下文",
    contextUrl: BILI_SAMPLE.url,
    isVideoContext: true,
    pinnedContext: true,
    contextRef: baseContextRef,
    messages: [
      { role: "user", content: "/generative_ui 对比长上下文与章节路由的检索精度" },
      {
        role: "assistant",
        content: [
          "拖动滑块切换上下文规模，直观对比**章节路由**与**全量输入**的检索精度：",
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
      biliscript_ai_selected_provider: 'store-openrouter\\u0001openai/gpt-5.2',
      biliscript_ai_thinking_level: 'high',
      aiProviderKeys: { 'store-openrouter': 'sk-store-fixture-placeholder' }
    });
    await chrome.storage.sync.set({
      aiProviders: [${JSON.stringify(provider)}],
      defaultModel: 'store-openrouter',
      defaultAiModel: 'openai/gpt-5.2',
      readerTheme: 'light',
      readerThemeUserSet: true,
      readerPalette: 'flyme',
      aiThinkingLevel: 'high',
      customPanelWidthEnabled: true,
      customPanelWidth: 460,
      readerSplitLayout: true,
      autoGenerateOverview: false,
      bilingualSubtitles: false,
      secondarySubtitleLang: 'en',
      webSearchEnabled: true,
      enablePlayerLiveQuickAction: false
    });
    return true;
  })()`);

  await ensureWatchForeground();
  await worker.evaluate(patchWorkerExpression());
  patchTimer = setInterval(() => {
    void worker.evaluate(patchWorkerExpression()).catch(() => {});
  }, 1500);
  patchTimer.unref?.();

  await pageCdp.send("Page.navigate", { url: BILI_SAMPLE.url });
  const mounted = await waitFor(
    "B 站扩展按钮挂载",
    async () => {
      await ensureWatchForeground();
      return pageCdp.evaluate(`(() => {
        const el = document.getElementById('biliscript-script-button');
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })()`);
    },
    { timeoutMs: interceptOfflineBili ? 18000 : 25000, intervalMs: 300 }
  ).catch(() => false);

  if (!mounted && !interceptOfflineBili) {
    log("在线 B 站页面未在预期时间内就绪，自动切换至无痕离线 B 站宿主壳层继续出图");
    interceptOfflineBili = true;
    await pageCdp.send("Page.navigate", { url: BILI_SAMPLE.url });
    await waitFor(
      "离线 B 站扩展按钮挂载",
      async () => {
        await ensureWatchForeground();
        return pageCdp.evaluate(`!!document.getElementById('biliscript-script-button')`);
      },
      { timeoutMs: 20000, intervalMs: 250 }
    );
  }

  await sanitizeHostChrome();
  await openReaderPanel();
  await waitFor(
    "B 站文摘面板展开并载入字幕",
    () =>
      pageCdp.evaluate(
        `document.querySelectorAll('#biliscript-reading-subtitle .biliscript-reading-item').length >= 10`
      ),
    { timeoutMs: 40000, intervalMs: 300 }
  );

  await applyAppearance({ theme: "light", palette: "flyme", splitLayout: true, panelWidth: 460 });
  await click(`document.getElementById('biliscript-reading-tab-overview')`);
  await waitFor("概览内容渲染就绪", () => evalReader(renderOverviewScript()), {
    timeoutMs: 10000,
    intervalMs: 250
  });
  await captureStoreShot("01-overview-flyme-light.png", "#f6f7f8");

  await applyAppearance({ theme: "dark", palette: "flyme", splitLayout: true, panelWidth: 460 });
  await click(`document.getElementById('biliscript-reading-tab-subtitle')`);
  await waitFor(
    "字幕页签激活",
    () =>
      pageCdp.evaluate(`(() => {
        const b = document.getElementById('biliscript-reading-tabbody-subtitle');
        return Boolean(b && b.classList.contains('is-active') && !b.hidden);
      })()`),
    { timeoutMs: 6000, intervalMs: 120 }
  );
  await enableBilingualInPanel();
  await captureStoreShot("02-bilingual-flyme-dark.png", "#141517");

  await applyAppearance({ theme: "light", palette: "editorial", splitLayout: true, panelWidth: 460 });
  await click(`document.getElementById('biliscript-reading-tab-chat')`);
  await waitFor(
    "Editorial 对话页签就绪",
    () =>
      pageCdp.evaluate(
        `document.querySelectorAll('#biliscript-reading-chat-messages .chat-msg-assistant').length > 0`
      ),
    { timeoutMs: 15000, intervalMs: 200 }
  );
  await captureStoreShot("03-ai-chat-editorial-light.png", "#faf6f0");

  await applyAppearance({ theme: "light", palette: "flyme", splitLayout: true, panelWidth: 460 });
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
  await click(
    `document.querySelector('#biliscript-reading-chat-history-list .chat-history-item:not(.is-active) .chat-history-open')`
  );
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
  await pageCdp.evaluate(`(() => {
    const scroller = document.getElementById('biliscript-reading-chat-messages');
    const widget = document.querySelector('#biliscript-reading-chat-messages .biliscript-md-widget');
    if (scroller && widget) {
      const sr = scroller.getBoundingClientRect();
      const wr = widget.getBoundingClientRect();
      const overflowBottom = wr.bottom - sr.bottom + 14;
      if (overflowBottom > 0) {
        scroller.scrollTop += overflowBottom;
      }
    }
  })()`);
  await sleep(200);
  await captureStoreShot("04-generative-ui-flyme-light.png", "#f6f7f8");

  if (withSixth) {
    await applyAppearance({ theme: "dark", palette: "flyme", splitLayout: true, panelWidth: 460 });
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
    await captureStoreShot("06-model-thinking-flyme-dark.png", "#141517");
  }

  readerContextId = null;
  contexts.clear();
  await worker.evaluate(`(async () => {
    await chrome.storage.sync.set({
      readerTheme: 'dark',
      readerThemeUserSet: true,
      readerPalette: 'editorial',
      customPanelWidthEnabled: true,
      customPanelWidth: 460,
      bilingualSubtitles: false
    });
    return true;
  })()`);

  await pageCdp.send("Page.navigate", { url: YT_WATCH_URL });
  await waitFor(
    "YouTube 视频元数据就绪",
    () =>
      pageCdp.evaluate(`(() => {
        const v = document.querySelector('#movie_player video');
        return Boolean(v && v.readyState >= 2);
      })()`),
    { timeoutMs: 15000, intervalMs: 200 }
  ).catch(() => {});
  await waitFor(
    "YouTube 扩展按钮挂载",
    async () => {
      await ensureWatchForeground();
      return pageCdp.evaluate(`(() => {
        const el = document.getElementById('biliscript-script-button');
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })()`);
    },
    { timeoutMs: 20000, intervalMs: 200 }
  );
  await openReaderPanel();
  await waitFor(
    "YouTube 字幕面板展开",
    () =>
      pageCdp.evaluate(
        `document.querySelectorAll('#biliscript-reading-subtitle .biliscript-reading-item').length >= 4`
      ),
    { timeoutMs: 20000, intervalMs: 200 }
  );
  await enableBilingualInPanel();
  await captureStoreShot("05-youtube-editorial-dark.png", "#0f0f0f");

  const legacyFiles = [
    "01-subtitle-reader.png",
    "02-overview.png",
    "03-ai-chat.png",
    "04-subtitle-flyme-dark.png",
    "05-overview-flyme-light.png",
    "06-ai-chat-flyme-dark.png"
  ].filter((name) => existsSync(path.join(OUT_DIR, name)));
  if (legacyFiles.length > 0) {
    log(`提示：目录内仍保留旧命名截图 (${legacyFiles.join(", ")})；确认新图无误后可加 --clean 自动清理旧文件。`);
  }
} finally {
  if (patchTimer) clearInterval(patchTimer);
  if (pageCdp) {
    await pageCdp.send("Fetch.disable").catch(() => {});
    await pageCdp
      .evaluate(`document.querySelectorAll('video,audio').forEach((m) => { try { m.pause(); m.removeAttribute('src'); m.load(); } catch {} })`)
      .catch(() => {});
  }
  await teardown({ browser, cdps: [pageCdp, worker?.handle?.cdp].filter(Boolean) });
}
