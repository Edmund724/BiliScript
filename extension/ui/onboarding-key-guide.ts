import {
  DEEPSEEK_API_KEY_URL,
  DEEPSEEK_ASR_PRESET_ID,
  MODELSCOPE_API_KEY_URL,
  SILICONFLOW_API_KEY_URL,
  SILICONFLOW_ASR_PRESET_ID
} from "../core/presets.js";

export type KeyGuideProviderId = "deepseek" | "modelscope" | "siliconflow";

interface BoxAnnotation {
  x: number;
  y: number;
  w: number;
  h: number;
  rx: number;
}

interface ArrowAnnotation {
  from: readonly [number, number];
  ctrl: readonly [number, number];
  to: readonly [number, number];
}

interface CursorAnnotation {
  x: number;
  y: number;
}

interface BadgeAnnotation {
  x: number;
  y: number;
  text: string;
}

interface KeyGuideStep {
  title: string;
  imageSrc: string;
  imageAlt: string;
  width: number;
  height: number;
  boxes: readonly BoxAnnotation[];
  arrows: readonly ArrowAnnotation[];
  cursors: readonly CursorAnnotation[];
  badges?: readonly BadgeAnnotation[];
  note?: string;
}

export interface KeyGuideProviderSpec {
  id: KeyGuideProviderId;
  tabLabel: string;
  summary: string;
  portalLabel: string;
  portalUrl: string;
  steps: readonly KeyGuideStep[];
}

export const KEY_GUIDE_PROVIDERS: readonly KeyGuideProviderSpec[] = [
  {
    id: "deepseek",
    tabLabel: "DeepSeek",
    summary: "填写 sk- 开头的官方 Key，同时支持总结对话与按秒语音转写。",
    portalLabel: "前往 DeepSeek 开放平台 ↗",
    portalUrl: DEEPSEEK_API_KEY_URL,
    steps: [
      {
        title: "登录 DeepSeek 开放平台，点击左侧导航中的「API keys」",
        imageSrc: "./assets/onboarding/deepseek-nav.webp",
        imageAlt: "DeepSeek 开放平台左侧导航栏，高亮指向 API keys",
        width: 279,
        height: 277,
        boxes: [{ x: 18, y: 126, w: 238, h: 42, rx: 14 }],
        arrows: [{ from: [212, 212], ctrl: [198, 192], to: [176, 174] }],
        cursors: [{ x: 158, y: 148 }]
      },
      {
        title: "点击右侧「创建 API key」，复制生成的密钥并粘贴回引导页",
        imageSrc: "./assets/onboarding/deepseek-create.webp",
        imageAlt: "DeepSeek API keys 页面，高亮指向右侧创建 API key 按钮",
        width: 978,
        height: 252,
        boxes: [{ x: 844, y: 154, w: 114, h: 40, rx: 20 }],
        arrows: [{ from: [760, 126], ctrl: [822, 126], to: [868, 150] }],
        cursors: [{ x: 936, y: 182 }],
        note: "API key 仅在创建弹窗中可见一次，请立即复制保存。"
      }
    ]
  },
  {
    id: "modelscope",
    tabLabel: "ModelScope（魔搭）",
    summary: "填写 ms- 开头的访问令牌，每日签到可领取免费推理积分；首次使用需先绑定阿里云账号。",
    portalLabel: "前往 ModelScope 访问令牌页 ↗",
    portalUrl: MODELSCOPE_API_KEY_URL,
    steps: [
      {
        title: "登录后点击右上角头像展开菜单，选择底部的「设置」",
        imageSrc: "./assets/onboarding/modelscope-menu.webp",
        imageAlt: "ModelScope 右上角头像下拉菜单，高亮指向底部设置项",
        width: 412,
        height: 442,
        boxes: [{ x: 130, y: 394, w: 270, h: 34, rx: 10 }],
        arrows: [{ from: [66, 344], ctrl: [76, 404], to: [122, 410] }],
        cursors: [{ x: 212, y: 412 }]
      },
      {
        title: "在左侧进入「访问令牌」，再点击「新建访问令牌」并复制令牌",
        imageSrc: "./assets/onboarding/modelscope-token.webp",
        imageAlt: "ModelScope 设置页，依次高亮左侧访问令牌与右侧新建访问令牌按钮",
        width: 927,
        height: 399,
        boxes: [
          { x: 10, y: 162, w: 190, h: 42, rx: 10 },
          { x: 272, y: 104, w: 122, h: 36, rx: 8 }
        ],
        arrows: [{ from: [204, 180], ctrl: [236, 172], to: [268, 130] }],
        cursors: [{ x: 374, y: 130 }],
        badges: [
          { x: 196, y: 164, text: "1" },
          { x: 392, y: 106, text: "2" }
        ],
        note: "未绑定阿里云账号直接调用会返回 401，请先在「账号基础信息」中完成绑定。"
      }
    ]
  },
  {
    id: "siliconflow",
    tabLabel: "硅基流动",
    summary: "填写 sk- 开头的 API 密钥，用于无字幕视频的免费/高速语音转写。",
    portalLabel: "前往硅基流动 API 密钥页 ↗",
    portalUrl: SILICONFLOW_API_KEY_URL,
    steps: [
      {
        title: "登录硅基流动控制台，在左侧「账户管理」下点击「API 密钥」",
        imageSrc: "./assets/onboarding/siliconflow-nav.webp",
        imageAlt: "硅基流动左侧导航栏，高亮指向账户管理下的 API 密钥",
        width: 227,
        height: 694,
        boxes: [{ x: 12, y: 514, w: 192, h: 38, rx: 8 }],
        arrows: [{ from: [174, 466], ctrl: [164, 492], to: [142, 510] }],
        cursors: [{ x: 146, y: 536 }]
      },
      {
        title: "点击「新建 API 密钥」（描述随便填，如 biliscript），创建后立即复制",
        imageSrc: "./assets/onboarding/siliconflow-create.webp",
        imageAlt: "硅基流动 API 密钥页面，高亮指向新建 API 密钥按钮",
        width: 955,
        height: 283,
        boxes: [{ x: 18, y: 66, w: 158, h: 42, rx: 10 }],
        arrows: [{ from: [252, 87], ctrl: [222, 87], to: [184, 87] }],
        cursors: [{ x: 156, y: 98 }],
        note: "新建密钥仅在创建成功时展示一次明文，请及时复制保存。"
      }
    ]
  }
];

const SVG_NS = "http://www.w3.org/2000/svg";
const ACCENT_STROKE = "#E11D48";
const SPOTLIGHT_SHADE = "rgba(15, 23, 42, 0.24)";

function roundedRectSubpath(box: BoxAnnotation): string {
  const r = Math.min(box.rx, box.w / 2, box.h / 2);
  const x0 = box.x;
  const y0 = box.y;
  const x1 = box.x + box.w;
  const y1 = box.y + box.h;
  return [
    `M ${x0 + r} ${y0}`,
    `H ${x1 - r}`,
    `A ${r} ${r} 0 0 1 ${x1} ${y0 + r}`,
    `V ${y1 - r}`,
    `A ${r} ${r} 0 0 1 ${x1 - r} ${y1}`,
    `H ${x0 + r}`,
    `A ${r} ${r} 0 0 1 ${x0} ${y1 - r}`,
    `V ${y0 + r}`,
    `A ${r} ${r} 0 0 1 ${x0 + r} ${y0}`,
    "Z"
  ].join(" ");
}

export function resolveKeyGuideId(presetId: string | null | undefined): KeyGuideProviderId | null {
  const normalized = typeof presetId === "string" ? presetId.trim() : "";
  if (normalized === "deepseek" || normalized === DEEPSEEK_ASR_PRESET_ID) {
    return "deepseek";
  }
  if (normalized === "modelscope") {
    return "modelscope";
  }
  if (normalized === "siliconflow" || normalized === SILICONFLOW_ASR_PRESET_ID) {
    return "siliconflow";
  }
  return null;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function buildAnnotationSvg(step: KeyGuideStep): SVGSVGElement {
  const svg = svgEl("svg", {
    class: "key-guide-overlay",
    viewBox: `0 0 ${step.width} ${step.height}`,
    "aria-hidden": "true"
  });

  const scale = Math.max(0.85, Math.min(1.25, Math.max(step.width, step.height) / 520));

  if (step.boxes.length > 0) {
    const outer = `M 0 0 H ${step.width} V ${step.height} H 0 Z`;
    const holes = step.boxes.map(roundedRectSubpath).join(" ");
    svg.appendChild(
      svgEl("path", {
        d: `${outer} ${holes}`,
        fill: SPOTLIGHT_SHADE,
        "fill-rule": "evenodd"
      })
    );
  }

  for (const box of step.boxes) {
    svg.appendChild(
      svgEl("rect", {
        x: box.x,
        y: box.y,
        width: box.w,
        height: box.h,
        rx: box.rx,
        fill: "none",
        stroke: "#FFFFFF",
        "stroke-width": (5 * scale).toFixed(2)
      })
    );
    svg.appendChild(
      svgEl("rect", {
        x: box.x,
        y: box.y,
        width: box.w,
        height: box.h,
        rx: box.rx,
        fill: "none",
        stroke: ACCENT_STROKE,
        "stroke-width": (2.6 * scale).toFixed(2)
      })
    );
  }

  for (const arrow of step.arrows) {
    const [x1, y1] = arrow.from;
    const [cx, cy] = arrow.ctrl;
    const [x2, y2] = arrow.to;
    const d = `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
    svg.appendChild(
      svgEl("path", {
        d,
        fill: "none",
        stroke: "#FFFFFF",
        "stroke-width": (6 * scale).toFixed(2),
        "stroke-linecap": "round"
      })
    );
    svg.appendChild(
      svgEl("path", {
        d,
        fill: "none",
        stroke: ACCENT_STROKE,
        "stroke-width": (3 * scale).toFixed(2),
        "stroke-linecap": "round"
      })
    );

    const angle = Math.atan2(y2 - cy, x2 - cx);
    const headLen = 12 * scale;
    const headSpread = 0.52;
    const ax1 = x2 - headLen * Math.cos(angle - headSpread);
    const ay1 = y2 - headLen * Math.sin(angle - headSpread);
    const ax2 = x2 - headLen * Math.cos(angle + headSpread);
    const ay2 = y2 - headLen * Math.sin(angle + headSpread);
    const points = `${x2.toFixed(1)},${y2.toFixed(1)} ${ax1.toFixed(1)},${ay1.toFixed(1)} ${ax2.toFixed(1)},${ay2.toFixed(1)}`;
    svg.appendChild(
      svgEl("polygon", {
        points,
        fill: ACCENT_STROKE,
        stroke: "#FFFFFF",
        "stroke-width": (1.6 * scale).toFixed(2),
        "stroke-linejoin": "round"
      })
    );
  }

  for (const cursor of step.cursors) {
    const g = svgEl("g", {
      transform: `translate(${cursor.x}, ${cursor.y}) scale(${(1.15 * scale).toFixed(2)})`
    });
    g.appendChild(
      svgEl("path", {
        d: "M 1.5 2 L 1.5 21 L 6.8 16.2 L 10.6 24 L 13.6 22.5 L 9.8 14.8 L 16.4 14.8 Z",
        fill: "rgba(15, 23, 42, 0.28)"
      })
    );
    g.appendChild(
      svgEl("path", {
        d: "M 0 0 L 0 19 L 5.3 14.2 L 9.1 22 L 12.1 20.5 L 8.3 12.8 L 14.9 12.8 Z",
        fill: "#FFFFFF",
        stroke: "#0F172A",
        "stroke-width": "1.6",
        "stroke-linejoin": "round"
      })
    );
    svg.appendChild(g);
  }

  if (step.badges) {
    for (const badge of step.badges) {
      const r = 11 * scale;
      svg.appendChild(
        svgEl("circle", {
          cx: badge.x,
          cy: badge.y,
          r: r.toFixed(1),
          fill: ACCENT_STROKE,
          stroke: "#FFFFFF",
          "stroke-width": (2 * scale).toFixed(2)
        })
      );
      const label = svgEl("text", {
        x: badge.x,
        y: badge.y + 4 * scale,
        "text-anchor": "middle",
        fill: "#FFFFFF",
        "font-size": (12 * scale).toFixed(1),
        "font-weight": "700",
        "font-family": "system-ui, -apple-system, sans-serif"
      });
      label.textContent = badge.text;
      svg.appendChild(label);
    }
  }

  return svg;
}

export interface KeyGuideController {
  open(providerId: KeyGuideProviderId, opener?: HTMLElement | null): void;
  close(): void;
  getActiveProvider(): KeyGuideProviderId;
}

export function createKeyGuideController(
  dialog: HTMLDialogElement,
  signal?: AbortSignal
): KeyGuideController {
  const tabsHost = dialog.querySelector<HTMLElement>("#keyGuideTabs");
  const bodyHost = dialog.querySelector<HTMLElement>("#keyGuideBody");
  const closeBtn = dialog.querySelector<HTMLButtonElement>("#keyGuideCloseBtn");

  let activeId: KeyGuideProviderId = "deepseek";
  let lastOpener: HTMLElement | null = null;
  const tabButtons = new Map<KeyGuideProviderId, HTMLButtonElement>();

  function renderBody(providerId: KeyGuideProviderId): void {
    const spec = KEY_GUIDE_PROVIDERS.find((p) => p.id === providerId) ?? KEY_GUIDE_PROVIDERS[0];
    if (!spec) return;
    activeId = spec.id;

    for (const [id, btn] of tabButtons) {
      const selected = id === activeId;
      btn.setAttribute("aria-selected", selected ? "true" : "false");
      btn.tabIndex = selected ? 0 : -1;
    }

    if (!bodyHost) return;
    bodyHost.replaceChildren();

    const meta = document.createElement("div");
    meta.className = "key-guide-meta";

    const summary = document.createElement("p");
    summary.className = "key-guide-summary";
    summary.textContent = spec.summary;

    const openLink = document.createElement("a");
    openLink.className = "key-guide-open-link";
    openLink.href = spec.portalUrl;
    openLink.target = "_blank";
    openLink.rel = "noopener noreferrer";
    openLink.textContent = spec.portalLabel;

    meta.append(summary, openLink);
    bodyHost.appendChild(meta);

    const list = document.createElement("ol");
    list.className = "key-guide-steps";

    spec.steps.forEach((step, idx) => {
      const item = document.createElement("li");
      item.className = "key-guide-step";

      const head = document.createElement("div");
      head.className = "key-guide-step-head";

      const badge = document.createElement("span");
      badge.className = "key-guide-step-index";
      badge.setAttribute("aria-hidden", "true");
      badge.textContent = String(idx + 1);

      const title = document.createElement("p");
      title.className = "key-guide-step-title";
      title.textContent = step.title;

      head.append(badge, title);
      item.appendChild(head);

      const figure = document.createElement("figure");
      figure.className = "key-guide-figure";

      const stage = document.createElement("div");
      stage.className = "key-guide-stage";

      const img = document.createElement("img");
      img.className = "key-guide-img";
      img.src = step.imageSrc;
      img.alt = step.imageAlt;
      img.width = step.width;
      img.height = step.height;
      img.loading = "lazy";

      stage.append(img, buildAnnotationSvg(step));
      figure.appendChild(stage);
      item.appendChild(figure);

      if (step.note) {
        const note = document.createElement("p");
        note.className = "key-guide-note";
        note.textContent = step.note;
        item.appendChild(note);
      }

      list.appendChild(item);
    });

    bodyHost.appendChild(list);
    bodyHost.scrollTop = 0;
  }

  if (tabsHost) {
    tabsHost.replaceChildren();
    KEY_GUIDE_PROVIDERS.forEach((provider, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "key-guide-tab";
      btn.setAttribute("role", "tab");
      btn.dataset.guideProvider = provider.id;
      btn.textContent = provider.tabLabel;
      btn.setAttribute("aria-selected", index === 0 ? "true" : "false");
      btn.tabIndex = index === 0 ? 0 : -1;
      btn.addEventListener("click", () => {
        renderBody(provider.id);
      });
      btn.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        const delta = event.key === "ArrowRight" ? 1 : -1;
        const nextIdx = (index + delta + KEY_GUIDE_PROVIDERS.length) % KEY_GUIDE_PROVIDERS.length;
        const nextProvider = KEY_GUIDE_PROVIDERS[nextIdx];
        if (!nextProvider) return;
        renderBody(nextProvider.id);
        tabButtons.get(nextProvider.id)?.focus();
      });
      tabButtons.set(provider.id, btn);
      tabsHost.appendChild(btn);
    });
  }

  function close(): void {
    if (typeof dialog.close === "function" && dialog.open) {
      dialog.close();
    } else {
      dialog.removeAttribute("open");
    }
    if (lastOpener && lastOpener.isConnected) {
      lastOpener.focus();
    }
    lastOpener = null;
  }

  function open(providerId: KeyGuideProviderId, opener?: HTMLElement | null): void {
    lastOpener = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    renderBody(providerId);
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") {
        dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
    }
    tabButtons.get(providerId)?.focus();
  }

  const listenerOpts = signal ? { signal } : undefined;

  closeBtn?.addEventListener("click", () => {
    close();
  }, listenerOpts);

  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      close();
    }
  }, listenerOpts);

  dialog.addEventListener("close", () => {
    if (lastOpener && lastOpener.isConnected) {
      lastOpener.focus();
    }
    lastOpener = null;
  }, listenerOpts);

  renderBody(activeId);

  return {
    open,
    close,
    getActiveProvider: () => activeId
  };
}
