export const REPO_URL = "https://github.com/Edmund724/BiliScript";
export const REPO_BLOB_BASE = `${REPO_URL}/blob/main/`;
export const CHROME_STORE_URL =
  "https://chromewebstore.google.com/detail/phffdhelmfigcncecodfdjhlocbeommh";
export const EDGE_STORE_URL =
  "https://microsoftedge.microsoft.com/addons/detail/nhjeecahklhcjknimgapihnjbeiolpmn";
export const FIREFOX_AMO_URL =
  "https://addons.mozilla.org/zh-CN/firefox/addon/biliscript/";
export const RELEASES_URL = `${REPO_URL}/releases`;
export const DEMO_VIDEO_URL = "https://www.bilibili.com/video/BV1zwWh61E8D";

export const HOME_REFERENCED_ASSETS = [
  "assets/biliscript-logo.svg",
  "assets/demo-overview.png",
  "assets/demo-subtitle.png",
  "assets/demo-ai-chat.png",
  "assets/demo-quote-share.png",
  "assets/demo-model-thinking.png"
];

export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function escapeAttr(text) {
  return escapeHtml(text);
}

const ICONS = {
  sun: `<svg class="theme-icon-sun" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`,
  moon: `<svg class="theme-icon-moon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`,
  menu: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`,
  close: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>`,
  github: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22"/></svg>`,
  copy: `<svg class="icon-copy" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  check: `<svg class="icon-check" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>`,
  play: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
  arrowRight: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`,
  info: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>`,
  globe: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`,
  share: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.59 13.51 6.83 3.98M15.41 6.51l-6.82 3.98"/></svg>`,
  send: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>`,
  chevronDown: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`
};

export function renderCopyControl(targetId, label) {
  return `<span class="copy-wrap"><button type="button" class="copy-btn" command="--copy" commandfor="${escapeAttr(targetId)}" aria-label="${escapeAttr(label)}">${ICONS.copy}${ICONS.check}</button><span class="copy-tip" role="status"></span></span>`;
}

export function renderCalloutIcon() {
  return ICONS.info;
}

function renderPaletteSwitch() {
  return `<div class="palette-switch" role="group" aria-label="界面色板">
    <button type="button" class="palette-btn" data-palette-option="flyme" aria-pressed="true">蓝雾</button>
    <button type="button" class="palette-btn" data-palette-option="editorial" aria-pressed="false">刊物</button>
  </div>`;
}

function renderTopHeader({ pages, currentOut, activeNavOut, siteUrl, basePath }) {
  const logoUrl = `${basePath}assets/biliscript-logo.svg`;
  const homeUrl = siteUrl("index.html");
  const navLinks = pages
    .filter((p) => p.inNav !== false)
    .map((p) => {
      const currentAttr = p.out === activeNavOut ? ' aria-current="page"' : "";
      return `<a href="${escapeAttr(siteUrl(p.out))}"${currentAttr}>${escapeHtml(p.topLabel)}</a>`;
    })
    .join("");

  return `<header class="site-header">
    <div class="site-header-bar">
      <div class="site-header-inner">
        <a class="brand" href="${escapeAttr(homeUrl)}">
          <img src="${escapeAttr(logoUrl)}" width="28" height="28" alt="" />
          <span class="brand-name">BiliScript</span>
        </a>

        <nav class="top-nav" aria-label="站点导航">${navLinks}</nav>

        <div class="header-controls">
          ${renderPaletteSwitch()}
          <button type="button" class="icon-btn" data-theme-toggle aria-label="切换明暗模式" title="切换明暗模式">
            ${ICONS.sun}${ICONS.moon}
          </button>
          <a class="icon-btn" href="${escapeAttr(REPO_URL)}" target="_blank" rel="noopener noreferrer" aria-label="GitHub 仓库" title="GitHub 仓库">
            ${ICONS.github}
          </a>
          <button type="button" class="icon-btn nav-menu-btn" data-drawer-open aria-label="打开导航菜单" aria-expanded="false" aria-controls="mobile-drawer">
            ${ICONS.menu}
          </button>
        </div>
      </div>
    </div>
  </header>`;
}

function renderMobileDrawer({ pages, activeNavOut, siteUrl }) {
  const navLinks = pages
    .filter((p) => p.inNav !== false)
    .map((p) => {
      const currentAttr = p.out === activeNavOut ? ' aria-current="page"' : "";
      return `<a href="${escapeAttr(siteUrl(p.out))}"${currentAttr}>${escapeHtml(p.navTitle)}</a>`;
    })
    .join("");

  return `<dialog id="mobile-drawer" class="mobile-drawer" closedby="any" aria-label="导航菜单">
    <div class="drawer-head">
      <span class="drawer-title">BiliScript</span>
      <button type="button" class="icon-btn" data-drawer-close aria-label="关闭菜单" autofocus>${ICONS.close}</button>
    </div>
    <nav class="drawer-nav" aria-label="移动端导航">${navLinks}</nav>
    <div class="drawer-palette">
      <div class="drawer-section-label">界面色板</div>
      ${renderPaletteSwitch()}
    </div>
    <div class="drawer-links">
      <a href="${escapeAttr(CHROME_STORE_URL)}" target="_blank" rel="noopener noreferrer">Chrome 应用商店</a>
      <a href="${escapeAttr(EDGE_STORE_URL)}" target="_blank" rel="noopener noreferrer">Edge 应用市场</a>
      <a href="${escapeAttr(FIREFOX_AMO_URL)}" target="_blank" rel="noopener noreferrer">Firefox 附加组件</a>
      <a href="${escapeAttr(RELEASES_URL)}" target="_blank" rel="noopener noreferrer">GitHub Releases</a>
    </div>
  </dialog>`;
}

function renderFooter({ page, version, siteUrl }) {
  const sourceLink = page.out === "index.html"
    ? `<a href="${escapeAttr(REPO_URL)}" target="_blank" rel="noopener noreferrer">GitHub 仓库</a>`
    : `<a href="${escapeAttr(`${REPO_BLOB_BASE}${page.src}`)}" target="_blank" rel="noopener noreferrer">查看本页源码</a>`;

  return `<footer class="site-footer">
    <div class="site-footer-inner">
      <span>BiliScript v${escapeHtml(version)} · 开源浏览器扩展 · MIT License</span>
      <div class="site-footer-links">
        <a href="${escapeAttr(siteUrl("docs/guide.html"))}">配置与排障</a>
        <a href="${escapeAttr(siteUrl("docs/agent-bridge.html"))}">Agent 桥接</a>
        <a href="${escapeAttr(siteUrl("privacy.html"))}">隐私政策</a>
        ${sourceLink}
      </div>
    </div>
  </footer>`;
}

function renderInteractiveWorkbench(img) {
  const chapters = [
    {
      time: "00:00",
      pct: "8%",
      title: "长上下文：更大的空间，不等于更好的理解",
      summary: "区分上下文容量与有效推理能力，先看问题边界再谈窗口长度。",
      en: "A longer context window expands workspace, not necessarily reasoning accuracy.",
      zh: "更长的上下文扩展了工作空间，却并不自动带来更准确的推理。"
    },
    {
      time: "04:18",
      pct: "34%",
      title: "压缩率与智能：模型为何必须学会取舍",
      summary: "当关键线索被次要信息淹没时，筛选、压缩与结构化组织决定了回答上限。",
      en: "When key evidence is buried in noise, compression determines reasoning quality.",
      zh: "当关键线索被大量噪声淹没，信息压缩率直接决定推理质量。"
    },
    {
      time: "11:05",
      pct: "74%",
      title: "从章节到追问：把视频变成连续阅读路径",
      summary: "先通过概览建立全片骨架，再顺着时间戳回到原句并带着具体问题追问。",
      en: "Start with chapter structure, jump to exact moments, then ask focused follow-ups.",
      zh: "先建立章节骨架，再沿时间戳回到原句，带着明确问题继续追问。"
    }
  ];

  const subtitleLines = [
    {
      time: "00:00",
      pct: "8%",
      en: "A longer context window expands workspace, not necessarily reasoning accuracy.",
      zh: "更长的上下文扩展了工作空间，却并不自动带来更准确的推理。"
    },
    {
      time: "00:19",
      pct: "14%",
      en: "Space alone helps little if the model loses track of earlier constraints.",
      zh: "如果模型在后半段遗忘前置约束，再大的空间也无济于事。"
    },
    {
      time: "04:18",
      pct: "34%",
      en: "When key evidence is buried in noise, compression determines reasoning quality.",
      zh: "当关键线索被大量噪声淹没，信息压缩率直接决定推理质量。"
    },
    {
      time: "07:42",
      pct: "54%",
      en: "Structured chapters let readers verify claims without rewatching forty minutes.",
      zh: "结构化章节让读者不必重看四十分钟，就能直接回到原话核验。"
    },
    {
      time: "11:05",
      pct: "74%",
      en: "Start with chapter structure, jump to exact moments, then ask focused follow-ups.",
      zh: "先建立章节骨架，再沿时间戳回到原句，带着明确问题继续追问。"
    }
  ];

  const chaptersHtml = chapters
    .map(
      (c, idx) => `<button type="button" class="wb-chapter-item${idx === 0 ? " is-active" : ""}" data-wb-seek data-time="${escapeAttr(c.time)}" data-pct="${escapeAttr(c.pct)}" data-en="${escapeAttr(c.en)}" data-zh="${escapeAttr(c.zh)}" data-chapter="${escapeAttr(c.title)}">
        <span class="wb-time">${escapeHtml(c.time)}</span>
        <span class="wb-chapter-copy">
          <span class="wb-chapter-title">${escapeHtml(c.title)}</span>
          <span class="wb-chapter-summary">${escapeHtml(c.summary)}</span>
        </span>
      </button>`
    )
    .join("");

  const subtitlesHtml = subtitleLines
    .map(
      (line, idx) => `<button type="button" class="wb-sub-item${idx === 0 ? " is-active" : ""}" data-wb-seek data-time="${escapeAttr(line.time)}" data-pct="${escapeAttr(line.pct)}" data-en="${escapeAttr(line.en)}" data-zh="${escapeAttr(line.zh)}" data-chapter="${escapeAttr(line.zh)}">
        <span class="wb-time">${escapeHtml(line.time)}</span>
        <span class="wb-sub-copy">
          <span class="wb-sub-zh">${escapeHtml(line.zh)}</span>
          <span class="wb-sub-en">${escapeHtml(line.en)}</span>
        </span>
      </button>`
    )
    .join("");

  const realShots = [
    {
      label: "概览",
      src: img("demo-overview.png"),
      alt: "BiliScript 概览标签页真机截图",
      caption: "AI 章节分段、重点金句与时间戳跳播"
    },
    {
      label: "字幕",
      src: img("demo-subtitle.png"),
      alt: "BiliScript 字幕标签页真机截图",
      caption: "逐句时间轴跟随、搜索过滤与多格式导出"
    },
    {
      label: "对话",
      src: img("demo-ai-chat.png"),
      alt: "BiliScript AI 对话标签页真机截图",
      caption: "围绕当前视频内容的多轮问答与证据溯源"
    },
    {
      label: "思考强度",
      src: img("demo-model-thinking.png"),
      alt: "BiliScript 模型与思考强度选择弹层真机截图",
      caption: "随时切换模型并调节思考深度"
    },
    {
      label: "金句分享卡",
      src: img("demo-quote-share.png"),
      alt: "BiliScript 金句分享卡片弹窗真机截图",
      caption: "多套渐变配色与纹样一键导出高清 PNG"
    }
  ];

  const shotLinksHtml = realShots
    .map(
      (shot) => `<button type="button" class="stage-shot-link" data-lightbox-src="${escapeAttr(shot.src)}" data-lightbox-alt="${escapeAttr(shot.alt)}" data-lightbox-caption="${escapeAttr(shot.caption)}">${escapeHtml(shot.label)}</button>`
    )
    .join("");

  return `<div class="workbench-wrap">
    <div class="workbench" data-wb-site="bilibili">
      <div class="wb-chrome">
        <div class="wb-dots" aria-hidden="true">
          <span></span><span></span><span></span>
        </div>
        <div class="wb-site-switch" role="group" aria-label="切换演示站点">
          <button type="button" class="wb-site-btn" data-wb-site-btn="bilibili" aria-pressed="true">bilibili.com</button>
          <button type="button" class="wb-site-btn" data-wb-site-btn="youtube" aria-pressed="false">youtube.com</button>
        </div>
        <div class="wb-address" id="wb-address-text">bilibili.com/video/BV1zwWh61E8D</div>
      </div>

      <div class="wb-viewport">
        <div class="wb-host">
          <div class="wb-player">
            <div class="wb-player-screen">
              <div class="wb-player-ambient" aria-hidden="true"></div>
              <div class="wb-player-frame-meta">
                <span id="wb-player-chapter" class="wb-player-chapter">长上下文：更大的空间，不等于更好的理解</span>
                <span id="wb-player-clock" class="wb-player-clock">00:00 / 15:00</span>
              </div>
              <div class="wb-player-play" aria-hidden="true">${ICONS.play}</div>
              <div class="wb-player-caption" id="wb-player-caption">
                <p id="wb-caption-zh" class="wb-caption-zh">更长的上下文扩展了工作空间，却并不自动带来更准确的推理。</p>
                <p id="wb-caption-en" class="wb-caption-en">A longer context window expands workspace, not necessarily reasoning accuracy.</p>
              </div>
            </div>

            <div class="wb-player-controls">
              <div class="wb-progress-track" aria-hidden="true">
                <div class="wb-progress-fill" id="wb-progress-fill" style="--wb-progress: 8%"></div>
                <span class="wb-chapter-mark" style="--mark-pos: 34%"></span>
                <span class="wb-chapter-mark" style="--mark-pos: 74%"></span>
              </div>
              <div class="wb-control-row">
                <span class="wb-control-meta" id="wb-control-site-label">B 站播放器 · 双语字幕叠层</span>
                <button type="button" class="wb-bilingual-btn" id="wb-bilingual-toggle" aria-pressed="true">双语字幕：开</button>
              </div>
            </div>
          </div>

          <div class="wb-video-meta">
            <div class="wb-video-title" id="wb-video-title">深度对话：长上下文模型为何仍会遗漏重点，以及多模态推理的边界</div>
            <div class="wb-video-sub">
              <span id="wb-video-author">极客访谈室 · 42.7 万次观看</span>
              <span class="wb-video-trigger">文摘面板已展开</span>
            </div>
          </div>
        </div>

        <aside class="wb-panel" aria-label="BiliScript 文摘面板交互预览">
          <div class="wb-panel-head">
            <span class="wb-panel-author" id="wb-panel-author">UP 主：极客访谈室</span>
            <div class="wb-panel-head-actions">
              <button type="button" class="wb-mini-icon-btn" data-theme-toggle aria-label="切换明暗模式" title="切换明暗模式">
                ${ICONS.sun}${ICONS.moon}
              </button>
            </div>
          </div>

          <div class="wb-tabs" role="tablist" aria-label="文摘面板视图">
            <button type="button" id="wb-tab-overview" class="wb-tab" role="tab" aria-selected="true" tabindex="0" data-wb-tab="overview">概览</button>
            <button type="button" id="wb-tab-subtitle" class="wb-tab" role="tab" aria-selected="false" tabindex="-1" data-wb-tab="subtitle">字幕</button>
            <button type="button" id="wb-tab-chat" class="wb-tab" role="tab" aria-selected="false" tabindex="-1" data-wb-tab="chat">AI 对话</button>
          </div>

          <div class="wb-panels">
            <div id="wb-panel-overview" role="tabpanel" aria-labelledby="wb-tab-overview" data-wb-panel="overview">
              <div class="wb-panel-scroll">
                <div class="wb-group-label">章节</div>
                <div class="wb-chapter-list">${chaptersHtml}</div>

                <div class="wb-group-label">金句</div>
                <div class="wb-quote-card">
                  <p class="wb-quote-text">「好的工具应当帮我们找到重点，而不是制造更多噪声。」</p>
                  <div class="wb-quote-foot">
                    <button type="button" class="wb-time-btn" data-wb-seek data-time="04:18" data-pct="34%" data-en="When key evidence is buried in noise, compression determines reasoning quality." data-zh="当关键线索被大量噪声淹没，信息压缩率直接决定推理质量。" data-chapter="压缩率与智能：模型为何必须学会取舍">
                      ${ICONS.play}<span>04:18</span>
                    </button>
                    <button type="button" class="wb-quote-action" data-lightbox-src="${escapeAttr(img("demo-quote-share.png"))}" data-lightbox-alt="BiliScript 金句分享卡片弹窗" data-lightbox-caption="多套渐变配色与纹样一键导出高清金句卡片">
                      ${ICONS.share}<span>生成卡片</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div id="wb-panel-subtitle" role="tabpanel" aria-labelledby="wb-tab-subtitle" data-wb-panel="subtitle" hidden="until-found">
              <div class="wb-panel-scroll">
                <div class="wb-sub-list">${subtitlesHtml}</div>
              </div>
            </div>

            <div id="wb-panel-chat" role="tabpanel" aria-labelledby="wb-tab-chat" data-wb-panel="chat" hidden="until-found">
              <div class="wb-panel-scroll wb-chat-view">
                <div class="wb-user-msg">长文本为什么反而影响推理判断？</div>

                <details class="wb-thinking">
                  <summary>思考过程 ${ICONS.chevronDown}</summary>
                  <p>已定位视频 04:18 与 11:05 两处论述，比对容量增长与信息压缩率之间的关系。</p>
                </details>

                <div class="wb-ai-msg">
                  <p>核心矛盾在于<strong>窗口容量</strong>与<strong>信息压缩率</strong>的张力：窗口变长后，筛选关键线索的成本同步上升。</p>
                  <p>主讲人在 <button type="button" class="wb-inline-time" data-wb-seek data-time="04:18" data-pct="34%" data-en="When key evidence is buried in noise, compression determines reasoning quality." data-zh="当关键线索被大量噪声淹没，信息压缩率直接决定推理质量。" data-chapter="压缩率与智能：模型为何必须学会取舍">04:18</button> 指出压缩决定上限，并在 <button type="button" class="wb-inline-time" data-wb-seek data-time="11:05" data-pct="74%" data-en="Start with chapter structure, jump to exact moments, then ask focused follow-ups." data-zh="先建立章节骨架，再沿时间戳回到原句，带着明确问题继续追问。" data-chapter="从章节到追问：把视频变成连续阅读路径">11:05</button> 给出了先章节后追问的方法。</p>
                </div>

                <div class="wb-composer">
                  <span class="wb-composer-placeholder">继续追问当前视频，@ 引用，/ 技能</span>
                  <div class="wb-composer-bar">
                    <span class="wb-composer-meta">${ICONS.globe}<span>免 Key 联网 · ModelScope</span></span>
                    <span class="wb-send-dot" aria-hidden="true">${ICONS.send}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>

    <div class="stage-bar">
      <span class="stage-bar-label">点击上方章节或时间戳可联动播放器，也可查看扩展真机截图：</span>
      <div class="stage-shot-list">${shotLinksHtml}</div>
    </div>
  </div>`;
}

export function renderLandingBody({ siteUrl, basePath }) {
  const img = (name) => `${basePath}assets/${name}`;
  const unixCmd = "curl -fsSL https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.sh | sh";
  const winCmd = "irm https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.ps1 | iex";
  const dshSource = "github:Edmund724/BiliScript#path:/packages/dsh-plugin";
  const agentPrompt = "请把这个项目下载或克隆到我选择的长期保留文件夹，告诉我准确的完整路径，并指导我在浏览器加载扩展：Chrome / Edge 在扩展管理页开启开发者模式后「加载已解压的扩展程序」选择该文件夹；桌面端 Firefox 在 about:debugging#/runtime/this-firefox 点击「临时载入附加组件」选择该文件夹中的 manifest.json。如果我在第一次安装时需要位置建议，可以推荐 macOS 或 Linux 上的 ~/Documents/biliscript，或 Windows 上的 %USERPROFILE%\\Documents\\biliscript，但不要假设我一定使用这些路径。请用简单易懂的语言一步一步指导我完成安装和配置。https://github.com/Edmund724/BiliScript";

  return `<main id="main-content" class="landing-main">
    <section class="hero" aria-labelledby="hero-title">
      <div class="hero-intro">
        <h1 id="hero-title" class="hero-title">把长视频读成可追问的知识手稿</h1>
        <p class="hero-copy">在 B 站与 YouTube 视频页右侧展开文摘面板：免 Key 双语字幕、AI 章节概览、多模态追问与本地 Agent 桥接，全部免费可用。</p>
        <div class="hero-cta-area">
          <a
            id="hero-install-cta"
            class="btn-primary"
            href="${escapeAttr(CHROME_STORE_URL)}"
            target="_blank"
            rel="noopener noreferrer"
            data-chrome-url="${escapeAttr(CHROME_STORE_URL)}"
            data-edge-url="${escapeAttr(EDGE_STORE_URL)}"
            data-firefox-url="${escapeAttr(FIREFOX_AMO_URL)}"
          >前往 Chrome 应用商店安装</a>
          <p class="hero-channels">
            <a href="${escapeAttr(CHROME_STORE_URL)}" target="_blank" rel="noopener noreferrer">Chrome</a>
            <a href="${escapeAttr(EDGE_STORE_URL)}" target="_blank" rel="noopener noreferrer">Edge</a>
            <a href="${escapeAttr(FIREFOX_AMO_URL)}" target="_blank" rel="noopener noreferrer">Firefox 桌面端</a>
            <a href="${escapeAttr(RELEASES_URL)}" target="_blank" rel="noopener noreferrer">离线包下载</a>
            <a href="${escapeAttr(DEMO_VIDEO_URL)}" target="_blank" rel="noopener noreferrer">观看演示视频</a>
          </p>
        </div>
      </div>

      ${renderInteractiveWorkbench(img)}
    </section>

    <section class="workflow-section" aria-labelledby="features-heading">
      <div class="section-header">
        <h2 id="features-heading" class="section-title">围绕视频理解的完整工作流</h2>
        <p class="section-desc">从字幕采集、结构化精读到多模态问答和本地编码 Agent 联动，全部原生融入 B 站与 YouTube 播放页，支持侧边分栏、置顶画中画与双主题切换。</p>
      </div>

      <div class="workflow-list">
        <article class="workflow-row">
          <div class="workflow-copy">
            <h3 class="workflow-title">字幕精读、免 Key 双语翻译与流式转写</h3>
            <p class="workflow-text">逐句时间轴跳播、划词区间复读、关键词搜索与多格式导出（Markdown / SRT / WebVTT / TXT）。内置免 Key <code>Index-Translate</code> 与 Chrome 本地翻译，支持播放器双语叠层及画中画同步跟随；遇到无字幕视频，自动走阿里云百炼、Groq（需国外网络）、腾讯云 ASR、DeepSeek 或本地 Whisper 边转边看。</p>
            <a class="text-link" href="${escapeAttr(siteUrl("docs/guide.html"))}#语音识别无字幕视频转写">查看翻译与 ASR 配置 ${ICONS.arrowRight}</a>
          </div>
          <div class="workflow-media">
            <button type="button" class="shot-figure" data-lightbox-src="${escapeAttr(img("demo-subtitle.png"))}" data-lightbox-alt="BiliScript 字幕精读与检索" data-lightbox-caption="逐句时间轴、关键词检索与多格式导出" aria-label="查看大图：字幕精读与检索">
              <img src="${escapeAttr(img("demo-subtitle.png"))}" alt="BiliScript 字幕标签页" width="538" height="1098" loading="lazy" />
            </button>
          </div>
        </article>

        <article class="workflow-row workflow-row--reverse">
          <div class="workflow-copy">
            <h3 class="workflow-title">章节概览、金句分享与视频笔记</h3>
            <p class="workflow-text">优先读取简介时间轴零 Token 构建骨架，按需或自动生成 AI 章节摘要与精选金句，支持纳入评论区与 B 站弹幕，YouTube 公开视频接入 Gemini 官方接口可直接原生看片。内置全标签页常驻的笔记草稿抽屉，一键导出内嵌关键帧的 Markdown 笔记或高清金句 PNG。</p>
            <a class="text-link" href="${escapeAttr(siteUrl("docs/guide.html"))}#ai-模型平台总结对话与可选翻译">了解模型平台选择 ${ICONS.arrowRight}</a>
          </div>
          <div class="workflow-media workflow-media--pair">
            <button type="button" class="shot-figure" data-lightbox-src="${escapeAttr(img("demo-overview.png"))}" data-lightbox-alt="BiliScript 章节概览与重点金句" data-lightbox-caption="AI 章节分段与重点金句提炼" aria-label="查看大图：章节概览">
              <img src="${escapeAttr(img("demo-overview.png"))}" alt="BiliScript 概览标签页" width="538" height="1098" loading="lazy" />
            </button>
            <button type="button" class="shot-figure shot-figure--center" data-lightbox-src="${escapeAttr(img("demo-quote-share.png"))}" data-lightbox-alt="BiliScript 金句分享卡片弹窗" data-lightbox-caption="多种渐变配色与纹样一键导出高清金句卡片" aria-label="查看大图：金句分享卡片">
              <img src="${escapeAttr(img("demo-quote-share.png"))}" alt="BiliScript 金句分享卡片弹窗" width="538" height="1098" loading="lazy" />
            </button>
          </div>
        </article>

        <article class="workflow-row">
          <div class="workflow-copy">
            <h3 class="workflow-title">长视频多模态追问与交互图解</h3>
            <p class="workflow-text">长视频走章节路由 + BM25 混合召回与区间逐字稿精读，支持 <code>@</code> 跨视频引用、<code>/</code> 技能指令、划词解释、粘贴图片与多时间点截帧。内置思考强度调节与免 Key 联网搜索，还能在对话中直接渲染交互图解、看点连播单、时间戳自测卡与 Anki 抽认卡。</p>
            <a class="text-link" href="${escapeAttr(siteUrl("docs/guide.html"))}#联网搜索免-key-开箱即用">了解联网搜索与模型能力 ${ICONS.arrowRight}</a>
          </div>
          <div class="workflow-media workflow-media--pair">
            <button type="button" class="shot-figure shot-figure--bottom" data-lightbox-src="${escapeAttr(img("demo-ai-chat.png"))}" data-lightbox-alt="BiliScript 多轮 AI 对话" data-lightbox-caption="围绕视频内容的连续追问与证据溯源" aria-label="查看大图：多轮 AI 对话">
              <img src="${escapeAttr(img("demo-ai-chat.png"))}" alt="BiliScript AI 对话标签页" width="538" height="1098" loading="lazy" />
            </button>
            <button type="button" class="shot-figure shot-figure--bottom" data-lightbox-src="${escapeAttr(img("demo-model-thinking.png"))}" data-lightbox-alt="BiliScript 模型与思考强度选择弹层" data-lightbox-caption="随时切换模型并调节思考深度" aria-label="查看大图：模型与思考强度调节">
              <img src="${escapeAttr(img("demo-model-thinking.png"))}" alt="BiliScript 模型与思考强度选择弹层" width="538" height="1098" loading="lazy" />
            </button>
          </div>
        </article>
      </div>

      <div class="capabilities-band">
        <div class="capability-col">
          <h3 class="workflow-title">实时音画伴看</h3>
          <p class="workflow-text">Chrome 与 Edge 端支持接入 MOSS Live 和 Gemini Live，边看视频或直播边语音交流，可直接语音控播倍速、进度与音量，也支持视频原声压低与文字插话。</p>
          <a class="text-link" href="${escapeAttr(siteUrl("docs/guide.html"))}">查看伴看配置说明 ${ICONS.arrowRight}</a>
        </div>
        <div class="capability-col">
          <h3 class="workflow-title">本地 Agent 桥接</h3>
          <p class="workflow-text">通过本机 WebSocket 与 4 位配对码安全连接，支持 DSH 原生插件（免装 CLI）、Skill + CLI（Claude Code、Cursor、Codex）与 MCP 桌面客户端直接读取 B 站和 YouTube 字幕、热评与关键帧。</p>
          <a class="text-link" href="${escapeAttr(siteUrl("docs/agent-bridge.html"))}">配置本地 Agent 桥接 ${ICONS.arrowRight}</a>
        </div>
      </div>
    </section>

    <section class="quickstart-section" id="quickstart" aria-labelledby="quickstart-heading">
      <div class="section-header">
        <h2 id="quickstart-heading" class="section-title">三步上手</h2>
        <p class="section-desc">所有请求由浏览器直连目标服务商，无后端中转；详细排障与模型对比见 <a href="${escapeAttr(siteUrl("docs/guide.html"))}">配置与排障指南</a>。</p>
      </div>

      <ol class="steps-list">
        <li class="step-item">
          <span class="step-index" aria-hidden="true">1</span>
          <h3 class="step-title">从应用商店安装或加载离线包</h3>
          <p class="step-body">推荐直接从 <a href="${escapeAttr(CHROME_STORE_URL)}" target="_blank" rel="noopener noreferrer">Chrome 应用商店</a>、<a href="${escapeAttr(EDGE_STORE_URL)}" target="_blank" rel="noopener noreferrer">Edge 加载项商店</a> 或 <a href="${escapeAttr(FIREFOX_AMO_URL)}" target="_blank" rel="noopener noreferrer">Firefox 附加组件</a> 安装并自动更新；也可在 <a href="${escapeAttr(RELEASES_URL)}" target="_blank" rel="noopener noreferrer">Releases</a> 下载 <code>Chromium.zip</code> 或 <code>Firefox.zip</code> 离线加载。</p>
          <details class="agent-prompt-details">
            <summary>让编程 Agent 一步步引导安装</summary>
            <p id="agent-install-prompt">${escapeHtml(agentPrompt)}</p>
            <div class="prompt-copy-row">
              ${renderCopyControl("agent-install-prompt", "复制引导提示词")}
              <span class="prompt-copy-note">请勿把 API Key 发给 Agent</span>
            </div>
          </details>
        </li>

        <li class="step-item">
          <span class="step-index" aria-hidden="true">2</span>
          <h3 class="step-title">开箱即用，按需填入免费 Key</h3>
          <p class="step-body">内置 <code>Index-Translate</code> 双语字幕翻译与联网搜索无需任何配置。如需 AI 章节总结、多轮问答或无字幕转写，可在首次安装引导页或面板设置中选用 <a href="https://modelscope.cn/" target="_blank" rel="noopener noreferrer">ModelScope</a>、商汤、AMD、书生·端砚，或阿里云百炼、Groq（需国外网络）、腾讯云 ASR 等免费额度平台，亦支持任意 OpenAI / Anthropic / Gemini 接口。</p>
        </li>

        <li class="step-item">
          <span class="step-index" aria-hidden="true">3</span>
          <h3 class="step-title">按需接入本地 Agent（可选）</h3>
          <div class="cmd-switcher">
            <div class="cmd-tabs" role="tablist" aria-label="选择接入方式或操作系统">
              <button type="button" id="cmd-tab-dsh" class="cmd-tab" role="tab" aria-selected="true" tabindex="0" data-cmd-tab="dsh">DSH 插件</button>
              <button type="button" id="cmd-tab-unix" class="cmd-tab" role="tab" aria-selected="false" tabindex="-1" data-cmd-tab="unix">macOS / Linux</button>
              <button type="button" id="cmd-tab-win" class="cmd-tab" role="tab" aria-selected="false" tabindex="-1" data-cmd-tab="win">Windows</button>
            </div>
            <div class="cmd-panels">
              <div role="tabpanel" aria-labelledby="cmd-tab-dsh" data-cmd-panel="dsh">
                <div class="code-block" data-lang="text">
                  <pre tabindex="0"><code id="install-cmd-dsh">${escapeHtml(dshSource)}</code></pre>
                  ${renderCopyControl("install-cmd-dsh", "复制 DSH 插件地址")}
                </div>
              </div>
              <div role="tabpanel" aria-labelledby="cmd-tab-unix" data-cmd-panel="unix" hidden="until-found">
                <div class="code-block" data-lang="text">
                  <pre tabindex="0"><code id="install-cmd-unix">${escapeHtml(unixCmd)}</code></pre>
                  ${renderCopyControl("install-cmd-unix", "复制 macOS / Linux 安装命令")}
                </div>
              </div>
              <div role="tabpanel" aria-labelledby="cmd-tab-win" data-cmd-panel="win" hidden="until-found">
                <div class="code-block" data-lang="text">
                  <pre tabindex="0"><code id="install-cmd-win">${escapeHtml(winCmd)}</code></pre>
                  ${renderCopyControl("install-cmd-win", "复制 Windows 安装命令")}
                </div>
              </div>
            </div>
          </div>
          <p class="step-body">DSH 在「插件 → 添加插件」填入上方地址即可免 CLI 接入；Skill / MCP 方式需 Node.js 22.20+，详见 <a href="${escapeAttr(siteUrl("docs/agent-bridge.html"))}">本地 Agent 桥接指南</a>。</p>
        </li>
      </ol>
    </section>

    <section class="privacy-band" aria-label="隐私与运行架构声明">
      <p class="privacy-statement">无后端服务器，不售卖或中转 API Key；所有密钥、缓存与对话记录均仅保存在本机浏览器，请求直连你选定的服务商。</p>
      <div class="privacy-links">
        <a class="text-link" href="${escapeAttr(siteUrl("privacy.html"))}">查看权限与隐私说明 ${ICONS.arrowRight}</a>
      </div>
    </section>

    <dialog id="shot-lightbox" class="lightbox-dialog" closedby="any" aria-label="扩展截图预览">
      <div class="lightbox-head">
        <span id="lightbox-caption" class="lightbox-caption"></span>
        <button type="button" id="lightbox-close" class="icon-btn" aria-label="关闭预览" autofocus>${ICONS.close}</button>
      </div>
      <img id="lightbox-img" class="lightbox-img" src="" alt="" />
    </dialog>
  </main>`;
}

function renderToc(headings) {
  if (!headings || headings.length === 0) return "";
  const items = headings
    .map(
      (h) =>
        `<li class="toc-level-${h.level}"><a href="#${escapeAttr(h.id)}">${escapeHtml(h.text)}</a></li>`
    )
    .join("\n");
  return `<aside class="toc-rail" aria-label="本页目录">
    <div class="toc-title">本页目录</div>
    <nav class="toc-nav">
      <ul>${items}</ul>
    </nav>
  </aside>`;
}

function renderPager(pages, currentPage, siteUrl) {
  if (currentPage.inNav === false) {
    const parent = currentPage.parentOut
      ? pages.find((p) => p.out === currentPage.parentOut)
      : null;
    if (!parent) return "";
    return `<nav class="doc-pager" aria-label="返回上级文档"><a href="${escapeAttr(siteUrl(parent.out))}">← 返回：${escapeHtml(parent.navTitle)}</a><span></span></nav>`;
  }
  const navPages = pages.filter((p) => p.inNav !== false);
  const currentIndex = navPages.findIndex((p) => p.out === currentPage.out);
  const prev = currentIndex > 0 ? navPages[currentIndex - 1] : null;
  const next = currentIndex >= 0 && currentIndex < navPages.length - 1 ? navPages[currentIndex + 1] : null;
  if (!prev && !next) return "";
  const prevHtml = prev
    ? `<a href="${escapeAttr(siteUrl(prev.out))}">← 上一篇：${escapeHtml(prev.navTitle)}</a>`
    : `<span></span>`;
  const nextHtml = next
    ? `<a href="${escapeAttr(siteUrl(next.out))}">下一篇：${escapeHtml(next.navTitle)} →</a>`
    : `<span></span>`;
  return `<nav class="doc-pager" aria-label="上下篇导航">${prevHtml}${nextHtml}</nav>`;
}

export function renderPageHtml({
  pages,
  page,
  pageIndex,
  version,
  title,
  bodyHtml,
  headings,
  siteUrl,
  basePath
}) {
  const isHome = page.out === "index.html";
  const activeNavOut = page.parentOut || page.out;
  const fullTitle = isHome ? "BiliScript · B 站与 YouTube 视频文摘" : `${title} · BiliScript 文档`;
  const logoUrl = `${basePath}assets/biliscript-logo.svg`;
  const cssUrl = `${basePath}assets/docs.css`;
  const jsUrl = `${basePath}assets/docs.js`;

  const mainHtml = isHome
    ? renderLandingBody({ siteUrl, basePath })
    : `<div class="doc-shell${headings.length === 0 ? " no-toc" : ""}">
        <main id="main-content" class="doc-main">
          <article class="markdown-body">${bodyHtml}</article>
          ${renderPager(pages, page, siteUrl)}
        </main>
        ${renderToc(headings)}
      </div>`;

  return `<!doctype html>
<html lang="zh-CN" data-palette="flyme">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <script>
    try {
      var savedTheme = localStorage.getItem("biliscript-docs-theme");
      if (savedTheme === "light" || savedTheme === "dark") {
        document.querySelector('meta[name="color-scheme"]').setAttribute("content", savedTheme);
      }
      var savedPalette = localStorage.getItem("biliscript-docs-palette");
      if (savedPalette === "flyme" || savedPalette === "editorial") {
        document.documentElement.setAttribute("data-palette", savedPalette);
      }
    } catch (_) {}
  </script>
  <title>${escapeHtml(fullTitle)}</title>
  <meta name="description" content="${escapeAttr(page.description)}" />
  <link rel="icon" type="image/svg+xml" href="${escapeAttr(logoUrl)}" />
  <link rel="stylesheet" href="${escapeAttr(cssUrl)}" />
</head>
<body class="${isHome ? "page-home" : "page-doc"}">
  <div class="site-backdrop" aria-hidden="true"></div>
  <a class="skip-link" href="#main-content">跳至正文</a>

  ${renderTopHeader({ pages, currentOut: page.out, activeNavOut, siteUrl, basePath })}
  ${renderMobileDrawer({ pages, activeNavOut, siteUrl })}

  ${mainHtml}

  ${renderFooter({ page, version, siteUrl })}

  <script src="${escapeAttr(jsUrl)}" defer></script>
</body>
</html>
`;
}
