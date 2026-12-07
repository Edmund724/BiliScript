import {
  DEEPSEEK_API_KEY_URL,
  DEEPSEEK_ASR_PRESET_ID,
  MODELSCOPE_API_KEY_URL,
  SILICONFLOW_API_KEY_URL,
  SILICONFLOW_ASR_PRESET_ID
} from "../core/presets.js";
import { BILISCRIPT_FONT_SANS } from "../shared/font-tokens.js";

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
        title: "在左侧「账户管理」点击「API 密钥」，再点上方「新建 API 密钥」（描述随便填，如 biliscript）",
        imageSrc: "./assets/onboarding/siliconflow-keys.webp",
        imageAlt: "硅基流动控制台页面，依次高亮左侧 API 密钥与上方新建 API 密钥按钮",
        width: 629,
        height: 553,
        boxes: [
          { x: 8, y: 508, w: 192, h: 38, rx: 8 },
          { x: 224, y: 67, w: 156, h: 40, rx: 10 }
        ],
        arrows: [{ from: [204, 496], ctrl: [212, 290], to: [244, 111] }],
        cursors: [{ x: 356, y: 96 }],
        badges: [
          { x: 196, y: 510, text: "1" },
          { x: 378, y: 69, text: "2" }
        ],
        note: "新建密钥仅在创建成功时展示一次明文，请及时复制保存。"
      }
    ]
  },
  {
    id: "deepseek",
    tabLabel: "DeepSeek",
    summary: "填写 sk- 开头的官方 Key，同时支持总结对话与按秒语音转写。",
    portalLabel: "前往 DeepSeek 开放平台 ↗",
    portalUrl: DEEPSEEK_API_KEY_URL,
    steps: [
      {
        title: "在左侧点击「API keys」，再点右下角「创建 API key」并立即复制",
        imageSrc: "./assets/onboarding/deepseek-keys.webp",
        imageAlt: "DeepSeek 开放平台页面，依次高亮左侧 API keys 与右下创建 API key 按钮",
        width: 746,
        height: 279,
        boxes: [
          { x: 10, y: 118, w: 236, h: 42, rx: 14 },
          { x: 609, y: 231, w: 111, h: 37, rx: 18 }
        ],
        arrows: [{ from: [248, 156], ctrl: [365, 222], to: [626, 228] }],
        cursors: [{ x: 696, y: 251 }],
        badges: [
          { x: 242, y: 120, text: "1" },
          { x: 718, y: 233, text: "2" }
        ],
        note: "API key 仅在创建弹窗中可见一次，请立即复制保存。"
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
        "font-family": BILISCRIPT_FONT_SANS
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

  let activeId: KeyGuideProviderId = "modelscope";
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
