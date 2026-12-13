import {
  getActiveReaderDocument,
  getActiveReaderWindow,
  getOpenerDocument,
  getOpenerWindow,
} from "../shared/active-host.js";
import { isBlobLike } from "../shared/cross-doc.js";
import { BILISCRIPT_FONT_SANS, BILISCRIPT_FONT_SERIF } from "@biliscript/core/shared/font-tokens";
import { logWarn } from "@biliscript/core/shared/logging";

export type QuotePatternId = "none" | "rays" | "contours" | "soundwaves" | "dots" | "lens";

export interface QuoteCardPattern {
  id: QuotePatternId;
  name: string;
}

export const QUOTE_CARD_PATTERNS: readonly QuoteCardPattern[] = [
  { id: "none", name: "无纹样" },
  { id: "rays", name: "射线" },
  { id: "contours", name: "等高线" },
  { id: "soundwaves", name: "声波" },
  { id: "dots", name: "点阵" },
  { id: "lens", name: "透镜" }
];

export type QuotePresetId =
  | "purple-gold"
  | "slate-brown"
  | "mist-deep-sea"
  | "mist-forest-green"
  | "lavender-midnight"
  | "ash-rust";

export interface QuoteCardPreset {
  id: QuotePresetId;
  name: string;
  dotColor: string;
  base: {
    angleDeg: number;
    stops: Array<{ offset: number; color: string }>;
  };
  blobs: Array<{
    cxRatio: number;
    cyRatio: number;
    rRatio: number;
    color: string;
  }>;
}

export interface QuoteCardExportOptions {
  content: string;
  preset?: string;
  pattern?: QuotePatternId;
}

const BLOB_GEOMETRIES = [
  { cxRatio: 0.18, cyRatio: 0.18, rRatio: 0.55 },
  { cxRatio: 0.82, cyRatio: 0.2, rRatio: 0.5 },
  { cxRatio: 0.2, cyRatio: 0.82, rRatio: 0.55 },
  { cxRatio: 0.82, cyRatio: 0.8, rRatio: 0.5 }
] as const;

function definePreset(
  id: QuotePresetId,
  name: string,
  dotColor: string,
  baseStops: Array<{ offset: number; color: string }>,
  blobColors: readonly [string, string, string, string],
  angleDeg = 165
): QuoteCardPreset {
  return {
    id,
    name,
    dotColor,
    base: {
      angleDeg,
      stops: baseStops
    },
    blobs: [
      { ...BLOB_GEOMETRIES[0], color: blobColors[0] },
      { ...BLOB_GEOMETRIES[1], color: blobColors[1] },
      { ...BLOB_GEOMETRIES[2], color: blobColors[2] },
      { ...BLOB_GEOMETRIES[3], color: blobColors[3] }
    ]
  };
}

export const QUOTE_CARD_PRESETS: readonly [QuoteCardPreset, ...QuoteCardPreset[]] = [
  definePreset(
    "purple-gold",
    "紫粉·橙金",
    "linear-gradient(135deg, #dc82c8, #f5aa32)",
    [
      { offset: 0, color: "#b4bed6" },
      { offset: 0.45, color: "#9d8daa" },
      { offset: 1, color: "#b85e46" }
    ],
    [
      "rgba(167, 158, 211, 0.8)",
      "rgba(214, 164, 193, 0.72)",
      "rgba(238, 112, 77, 0.82)",
      "rgba(250, 180, 71, 0.88)"
    ]
  ),
  definePreset(
    "slate-brown",
    "灰蓝·深棕",
    "linear-gradient(135deg, #87a0b9, #c37d50)",
    [
      { offset: 0, color: "#aebdc5" },
      { offset: 0.45, color: "#66727a" },
      { offset: 1, color: "#32201b" }
    ],
    [
      "rgba(156, 173, 187, 0.72)",
      "rgba(197, 182, 165, 0.68)",
      "rgba(82, 50, 38, 0.76)",
      "rgba(212, 123, 67, 0.9)"
    ]
  ),
  definePreset(
    "mist-deep-sea",
    "雾蓝·深海",
    "linear-gradient(135deg, #73b4eb, #12325a)",
    [
      { offset: 0, color: "#c6d6df" },
      { offset: 0.45, color: "#4b8393" },
      { offset: 1, color: "#0b3544" }
    ],
    [
      "rgba(191, 212, 222, 0.75)",
      "rgba(167, 196, 212, 0.72)",
      "rgba(51, 123, 129, 0.72)",
      "rgba(16, 63, 81, 0.86)"
    ]
  ),
  definePreset(
    "mist-forest-green",
    "雾蓝·墨绿",
    "linear-gradient(135deg, #6eb0c3, #16462a)",
    [
      { offset: 0, color: "#bcccd4" },
      { offset: 0.45, color: "#68816e" },
      { offset: 1, color: "#183522" }
    ],
    [
      "rgba(188, 204, 212, 0.75)",
      "rgba(177, 194, 183, 0.65)",
      "rgba(109, 129, 63, 0.8)",
      "rgba(36, 75, 44, 0.85)"
    ]
  ),
  definePreset(
    "lavender-midnight",
    "薰衣草·深夜紫",
    "linear-gradient(135deg, #aa8cdc, #150b2e)",
    [
      { offset: 0, color: "#b7c6da" },
      { offset: 0.45, color: "#b088bd" },
      { offset: 1, color: "#1b1035" }
    ],
    [
      "rgba(170, 188, 224, 0.75)",
      "rgba(212, 175, 208, 0.8)",
      "rgba(130, 86, 165, 0.8)",
      "rgba(57, 32, 82, 0.85)"
    ]
  ),
  definePreset(
    "ash-rust",
    "天灰·锈红",
    "linear-gradient(135deg, #a5b4be, #8c2d23)",
    [
      { offset: 0, color: "#c2cbd3" },
      { offset: 0.45, color: "#dda185" },
      { offset: 1, color: "#6e2b26" }
    ],
    [
      "rgba(197, 209, 219, 0.75)",
      "rgba(240, 195, 167, 0.82)",
      "rgba(217, 111, 90, 0.82)",
      "rgba(166, 69, 55, 0.85)"
    ]
  )
];

const PRESET_BY_ID = new Map<string, QuoteCardPreset>(
  QUOTE_CARD_PRESETS.map((preset) => [preset.id, preset])
);

const NOISE_BASE_SIZE = 128;
const noiseCache = new Map<number, string>();
const patternCache = new Map<QuotePatternId, string>();

export function getQuoteShareNoiseDataUrl(customDpr?: number): string {
  const activeWin = getActiveReaderWindow();
  const dpr =
    typeof customDpr === "number" && customDpr > 0
      ? customDpr
      : typeof activeWin !== "undefined" && activeWin.devicePixelRatio > 0
      ? activeWin.devicePixelRatio
      : 1;

  const cached = noiseCache.get(dpr);
  if (cached) {
    return cached;
  }

  const dataUrl = generateNoiseDataUrl(dpr);
  noiseCache.set(dpr, dataUrl);
  return dataUrl;
}

function generateNoiseDataUrl(dpr: number): string {
  const doc = getOpenerDocument();
  if (!doc) {
    return createFallbackNoiseSvgDataUrl();
  }

  const width = Math.max(1, Math.round(NOISE_BASE_SIZE * dpr));
  const height = Math.max(1, Math.round(NOISE_BASE_SIZE * dpr));

  try {
    const canvas = doc.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return createFallbackNoiseSvgDataUrl();
    }

    const imgData = ctx.createImageData(width, height);
    const data = imgData.data;
    const len = data.length;
    for (let i = 0; i < len; i += 4) {
      const val = (Math.random() * 256) | 0;
      data[i] = val;
      data[i + 1] = val;
      data[i + 2] = val;
      data[i + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    return canvas.toDataURL("image/png");
  } catch {
    return createFallbackNoiseSvgDataUrl();
  }
}

function createFallbackNoiseSvgDataUrl(): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${NOISE_BASE_SIZE}" height="${NOISE_BASE_SIZE}"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.8" numOctaves="3" stitchTiles="stitch"/><feColorMatrix type="matrix" values="0.33 0.33 0.33 0 0  0.33 0.33 0.33 0 0  0.33 0.33 0.33 0 0  0 0 0 1 0"/></filter><rect width="100%" height="100%" filter="url(#n)"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function getQuoteSharePatternSvg(patternId: QuotePatternId): string {
  if (patternId === "none") {
    return "";
  }
  const cached = patternCache.get(patternId);
  if (cached !== undefined) {
    return cached;
  }
  const svg = generatePatternSvg(patternId);
  patternCache.set(patternId, svg);
  return svg;
}

function generatePatternSvg(patternId: Exclude<QuotePatternId, "none">): string {
  switch (patternId) {
    case "rays":
      return generateRaysSvg();
    case "contours":
      return generateContoursSvg();
    case "soundwaves":
      return generateSoundwavesSvg();
    case "dots":
      return generateDotsSvg();
    case "lens":
      return generateLensSvg();
    default: {
      const _exhaustive: never = patternId;
      void _exhaustive;
      return "";
    }
  }
}

function generateRaysSvg(): string {
  const cx = 200;
  const cy = 150;
  const r = 320;
  const count = 48;
  const lines: string[] = [];

  for (let i = 0; i < count; i++) {
    const angle = (i * 2 * Math.PI) / count;
    const x2 = Number((cx + r * Math.cos(angle)).toFixed(1));
    const y2 = Number((cy + r * Math.sin(angle)).toFixed(1));
    lines.push(`<line x1="${cx}" y1="${cy}" x2="${x2}" y2="${y2}" />`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" fill="none" stroke="#ffffff" stroke-width="0.8" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${lines.join("")}</svg>`;
}

function generateContoursSvg(): string {
  const cx = 200;
  const cy = 150;
  const numContours = 10;
  const pointsPerContour = 24;
  const paths: string[] = [];

  for (let k = 1; k <= numContours; k++) {
    const baseR = 25 * k;
    const pts: Array<{ x: number; y: number }> = [];

    for (let j = 0; j < pointsPerContour; j++) {
      const theta = (j * 2 * Math.PI) / pointsPerContour;
      const r = baseR * (1 + 0.08 * Math.sin(3 * theta + k * 0.7) + 0.05 * Math.cos(2 * theta - k * 0.5));
      const x = Number((cx + r * Math.cos(theta)).toFixed(1));
      const y = Number((cy + r * Math.sin(theta)).toFixed(1));
      pts.push({ x, y });
    }

    const n = pts.length;
    const firstPt = pts[0];
    const lastPt = pts[n - 1];
    if (!firstPt || !lastPt) continue;
    const startX = Number(((lastPt.x + firstPt.x) / 2).toFixed(1));
    const startY = Number(((lastPt.y + firstPt.y) / 2).toFixed(1));
    let d = `M ${startX} ${startY}`;

    for (let i = 0; i < n; i++) {
      const curr = pts[i];
      const next = pts[(i + 1) % n];
      if (!curr || !next) continue;
      const midX = Number(((curr.x + next.x) / 2).toFixed(1));
      const midY = Number(((curr.y + next.y) / 2).toFixed(1));
      d += ` Q ${curr.x} ${curr.y} ${midX} ${midY}`;
    }
    d += " Z";
    paths.push(`<path d="${d}" />`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" fill="none" stroke="#ffffff" stroke-width="0.8" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${paths.join("")}</svg>`;
}

function generateSoundwavesSvg(): string {
  const numWaves = 14;
  const samples = 24;
  const paths: string[] = [];

  for (let i = 0; i < numWaves; i++) {
    const baseY = 20 + i * 19;
    const pts: Array<{ x: number; y: number }> = [];

    for (let j = 0; j <= samples; j++) {
      const x = Number(((j / samples) * 400).toFixed(1));
      const normX = j / samples;
      const envelope = Math.sin(Math.PI * normX);
      const wave = Math.sin(normX * Math.PI * 6 + i * 0.8) * 12 * envelope;
      const y = Number((baseY + wave).toFixed(1));
      pts.push({ x, y });
    }

    const firstPt = pts[0];
    if (!firstPt) continue;
    let d = `M ${firstPt.x} ${firstPt.y}`;
    for (let j = 1; j < pts.length; j++) {
      const prev = pts[j - 1];
      const curr = pts[j];
      if (!prev || !curr) continue;
      const midX = Number(((prev.x + curr.x) / 2).toFixed(1));
      const midY = Number(((prev.y + curr.y) / 2).toFixed(1));
      d += ` Q ${prev.x} ${prev.y} ${midX} ${midY}`;
    }
    paths.push(`<path d="${d}" />`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" fill="none" stroke="#ffffff" stroke-width="0.8" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${paths.join("")}</svg>`;
}

function generateDotsSvg(): string {
  const circles: string[] = [];
  const stepX = 16;
  const stepY = 16;

  for (let x = 12; x <= 388; x += stepX) {
    for (let y = 12; y <= 288; y += stepY) {
      circles.push(`<circle cx="${x}" cy="${y}" r="0.8" />`);
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" fill="#ffffff" stroke="none" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${circles.join("")}</svg>`;
}

function generateLensSvg(): string {
  const cx = 200;
  const cy = 150;
  const elements: string[] = [];

  elements.push(`<line x1="${cx}" y1="10" x2="${cx}" y2="290" />`);
  elements.push(`<line x1="10" y1="${cy}" x2="390" y2="${cy}" />`);

  const numRings = 24;
  for (let n = 1; n <= numRings; n++) {
    const r = Number((48 * Math.sqrt(n)).toFixed(1));
    elements.push(`<circle cx="${cx}" cy="${cy}" r="${r}" />`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" fill="none" stroke="#ffffff" stroke-width="0.8" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${elements.join("")}</svg>`;
}

function loadImageFromDataUrl(dataUrl: string): Promise<HTMLImageElement | null> {
  if (typeof Image === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

export const QUOTE_CARD_CANONICAL_WIDTH = 408;
export const QUOTE_CARD_CANONICAL_HEIGHT = 229.5;

export const QUOTE_CARD_FONT_SERIF = BILISCRIPT_FONT_SERIF;

export const QUOTE_CARD_FONT_SANS = BILISCRIPT_FONT_SANS;

const TEXT_INSET_X = QUOTE_CARD_CANONICAL_WIDTH * 0.088;
const TEXT_INSET_Y = QUOTE_CARD_CANONICAL_WIDTH * 0.083;
const TEXT_MAX_WIDTH = QUOTE_CARD_CANONICAL_WIDTH - TEXT_INSET_X * 2;
const TEXT_AREA_HEIGHT = QUOTE_CARD_CANONICAL_HEIGHT - TEXT_INSET_Y * 2;
const BASE_FONT_SIZE = 21;
const MIN_FONT_SIZE = 14;
const FONT_STEP = 1;
const LINE_HEIGHT_RATIO = 1.5;
const MAX_LINES = 4;

export const QUOTE_CARD_TEXT_WEIGHT = 400;

export interface QuoteCardTextMeasurer {
  measure(text: string, fontSize: number): number;
}

export interface QuoteCardTextLayout {
  fontSize: number;
  lineHeight: number;
  lines: string[];
  textLeft: number;
  textTop: number;
  textWidth: number;
  truncated: boolean;
}

export function createQuoteCardTextMeasurer(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null | undefined
): QuoteCardTextMeasurer | null {
  if (!ctx) {
    return null;
  }
  const measurer: QuoteCardTextMeasurer = {
    measure(text, fontSize) {
      ctx.font = `${QUOTE_CARD_TEXT_WEIGHT} ${fontSize}px ${QUOTE_CARD_FONT_SERIF}`;
      return ctx.measureText(text).width;
    }
  };
  return measurer;
}

function createApproximateMeasurer(): QuoteCardTextMeasurer {
  return {
    measure(text, fontSize) {
      let em = 0;
      for (const char of text) {
        if (char === " ") {
          em += 0.28;
        } else if (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f\u2014\u2026\u2018\u2019\u201c\u201d]/.test(char)) {
          em += 1;
        } else {
          em += 0.52;
        }
      }
      return em * fontSize;
    }
  };
}

function wrapQuoteText(
  content: string,
  fontSize: number,
  measurer: QuoteCardTextMeasurer
): string[] {
  const normalized = content.replace(/\r\n/g, "\n").trim();
  const paragraphs = normalized.split("\n");
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (!para.trim()) {
      continue;
    }
    let current = "";
    for (const char of para) {
      const candidate = current + char;
      if (current.length > 0 && measurer.measure(candidate, fontSize) > TEXT_MAX_WIDTH) {
        lines.push(current);
        current = char === " " ? "" : char;
      } else {
        current = candidate;
      }
    }
    if (current.length > 0) {
      lines.push(current);
    }
  }

  return lines.length > 0 ? lines : [content];
}

function truncateQuoteLines(
  lines: string[],
  maxLines: number,
  fontSize: number,
  measurer: QuoteCardTextMeasurer
): string[] {
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1] ?? "";
  while (last.length > 0 && measurer.measure(`${last}…`, fontSize) > TEXT_MAX_WIDTH) {
    last = last.slice(0, -1);
  }
  kept[maxLines - 1] = `${last}…`;
  return kept;
}

export function layoutQuoteCardText(
  content: string,
  measurer?: QuoteCardTextMeasurer | null
): QuoteCardTextLayout {
  const measure = measurer ?? createApproximateMeasurer();
  const lineHeightRatio = LINE_HEIGHT_RATIO;
  let fontSize = BASE_FONT_SIZE;
  let lines: string[] = [];

  for (; fontSize >= MIN_FONT_SIZE; fontSize -= FONT_STEP) {
    lines = wrapQuoteText(content, fontSize, measure);
    if (
      lines.length <= MAX_LINES &&
      lines.length * fontSize * lineHeightRatio <= TEXT_AREA_HEIGHT + 0.01
    ) {
      break;
    }
  }

  fontSize = Math.max(MIN_FONT_SIZE, fontSize);
  const lineHeight = fontSize * lineHeightRatio;
  const maxLines = Math.max(1, Math.min(MAX_LINES, Math.floor((TEXT_AREA_HEIGHT + 0.01) / lineHeight)));
  let truncated = false;

  if (lines.length > maxLines) {
    lines = truncateQuoteLines(lines, maxLines, fontSize, measure);
    truncated = true;
  }

  const blockWidth = Math.min(
    TEXT_MAX_WIDTH,
    lines.reduce((widest, line) => Math.max(widest, measure.measure(line, fontSize)), 0)
  );

  return {
    fontSize,
    lineHeight,
    lines,
    textLeft: TEXT_INSET_X + (TEXT_MAX_WIDTH - blockWidth) / 2,
    textTop: TEXT_INSET_Y + (TEXT_AREA_HEIGHT - lines.length * lineHeight) / 2,
    textWidth: blockWidth,
    truncated
  };
}

const CORNER_SUPERELLIPSE_K = 1.25;

export function sampleContinuousCornerPoints(
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  stepsPerCorner = 24
): Array<{ x: number; y: number }> {
  if (width <= 0 || height <= 0) {
    return [];
  }
  const steps = Math.max(1, Math.floor(stepsPerCorner));
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  const exponent = 1 / (2 * CORNER_SUPERELLIPSE_K);
  const superellipseCoord = (t: number): { dx: number; dy: number } => {
    const c = Math.cos(t);
    const s = Math.sin(t);
    return {
      dx: Math.sign(c) * Math.pow(Math.abs(c), exponent) * r,
      dy: Math.sign(s) * Math.pow(Math.abs(s), exponent) * r
    };
  };

  const corners = [
    { cx: x + width - r, cy: y + r, start: -Math.PI / 2, end: 0 },
    { cx: x + width - r, cy: y + height - r, start: 0, end: Math.PI / 2 },
    { cx: x + r, cy: y + height - r, start: Math.PI / 2, end: Math.PI },
    { cx: x + r, cy: y + r, start: Math.PI, end: (3 * Math.PI) / 2 }
  ];

  const points: Array<{ x: number; y: number }> = [];
  for (const corner of corners) {
    for (let i = 0; i <= steps; i++) {
      const t = corner.start + ((corner.end - corner.start) * i) / steps;
      const { dx, dy } = superellipseCoord(t);
      points.push({ x: corner.cx + dx, y: corner.cy + dy });
    }
  }
  return points;
}

export function buildContinuousCornerSvgPath(
  width: number,
  height: number,
  radius: number,
  stepsPerCorner = 20
): string {
  if (width <= 0 || height <= 0) return "";
  const pts = sampleContinuousCornerPoints(0, 0, width, height, radius, stepsPerCorner);
  const [first, ...restPts] = pts;
  if (!first) return "";
  const fmt = (n: number) => Number(n.toFixed(2));
  const head = `M ${fmt(first.x)} ${fmt(first.y)}`;
  const rest = restPts.map((p) => `L ${fmt(p.x)} ${fmt(p.y)}`).join(" ");
  return `${head} ${rest} Z`;
}

function traceContinuousCornerRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  stepsPerCorner = 24
): void {
  const pts = sampleContinuousCornerPoints(x, y, width, height, radius, stepsPerCorner);
  const [first, ...restPts] = pts;
  if (!first) return;
  ctx.moveTo(first.x, first.y);
  for (const pt of restPts) {
    ctx.lineTo(pt.x, pt.y);
  }
  ctx.closePath();
}

const CANONICAL_SHEET_WIDTH = QUOTE_CARD_CANONICAL_WIDTH / (1 - 0.048);
const CANONICAL_SHEET_SIDE = CANONICAL_SHEET_WIDTH * 0.024;
const CANONICAL_SHEET_BAND = CANONICAL_SHEET_WIDTH * 0.08;
const CANONICAL_SHEET_HEIGHT =
  CANONICAL_SHEET_SIDE + QUOTE_CARD_CANONICAL_HEIGHT + CANONICAL_SHEET_BAND;

const EXPORT_CARD_WIDTH = 1200;
const EXPORT_SCALE = EXPORT_CARD_WIDTH / QUOTE_CARD_CANONICAL_WIDTH;

export const QUOTE_CARD_CANONICAL_RADIUS = 20;
const CARD_RADIUS = QUOTE_CARD_CANONICAL_RADIUS;
const QUOTE_MARK_SIZE = 34;
const QUOTE_MARK_LEFT = 36;
const QUOTE_MARK_CENTER_Y = 42;
const BRAND_FONT_SIZE = 11;
const MOTIF_HEIGHT = 5;
const MOTIF_LEAD_WIDTH = 16;
const MOTIF_TRACK_WIDTH = 36;
const MOTIF_GAP = 5.5;
const MOTIF_LEAD_COLOR = "#e04a75";
const MOTIF_TRACK_COLOR = "#e9ebef";

function drawQuoteCardMotif(ctx: CanvasRenderingContext2D): void {
  const centerY = CANONICAL_SHEET_SIDE + QUOTE_CARD_CANONICAL_HEIGHT + CANONICAL_SHEET_BAND / 2;
  const bars: Array<[x: number, width: number, color: string]> = [
    [CANONICAL_SHEET_SIDE, MOTIF_LEAD_WIDTH, MOTIF_LEAD_COLOR],
    [CANONICAL_SHEET_SIDE + MOTIF_LEAD_WIDTH + MOTIF_GAP, MOTIF_TRACK_WIDTH, MOTIF_TRACK_COLOR]
  ];
  ctx.save();
  for (const [x, width, color] of bars) {
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(x, centerY - MOTIF_HEIGHT / 2, width, MOTIF_HEIGHT, MOTIF_HEIGHT / 2);
    } else {
      ctx.rect(x, centerY - MOTIF_HEIGHT / 2, width, MOTIF_HEIGHT);
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  ctx.restore();
}

async function renderQuoteCardToCanvas(
  options: QuoteCardExportOptions
): Promise<HTMLCanvasElement> {
  const doc = getActiveReaderDocument();
  const canvas = doc.createElement("canvas");
  canvas.width = Math.round(CANONICAL_SHEET_WIDTH * EXPORT_SCALE);
  canvas.height = Math.round(CANONICAL_SHEET_HEIGHT * EXPORT_SCALE);

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return canvas;
  }

  ctx.scale(EXPORT_SCALE, EXPORT_SCALE);

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width / EXPORT_SCALE, canvas.height / EXPORT_SCALE);

  const cardX = CANONICAL_SHEET_SIDE;
  const cardY = CANONICAL_SHEET_SIDE;
  const cardW = QUOTE_CARD_CANONICAL_WIDTH;
  const cardH = QUOTE_CARD_CANONICAL_HEIGHT;

  ctx.save();
  ctx.beginPath();
  traceContinuousCornerRectPath(ctx, cardX, cardY, cardW, cardH, CARD_RADIUS);
  ctx.clip();

  const presetDef =
    (options.preset ? PRESET_BY_ID.get(options.preset) : undefined) ?? QUOTE_CARD_PRESETS[0];

  const angleRad = (presetDef.base.angleDeg * Math.PI) / 180;
  const len = Math.abs(cardW * Math.sin(angleRad)) + Math.abs(cardH * Math.cos(angleRad));
  const dx = (len / 2) * Math.sin(angleRad);
  const dy = -(len / 2) * Math.cos(angleRad);
  const centerX = cardX + cardW / 2;
  const centerY = cardY + cardH / 2;

  const linearGrad = ctx.createLinearGradient(centerX - dx, centerY - dy, centerX + dx, centerY + dy);
  presetDef.base.stops.forEach((stop) => {
    linearGrad.addColorStop(stop.offset, stop.color);
  });
  ctx.fillStyle = linearGrad;
  ctx.fillRect(cardX, cardY, cardW, cardH);

  for (const blob of presetDef.blobs) {
    const blobX = cardX + blob.cxRatio * cardW;
    const blobY = cardY + blob.cyRatio * cardH;
    const r = blob.rRatio * Math.max(cardW, cardH);
    const radGrad = ctx.createRadialGradient(blobX, blobY, 0, blobX, blobY, r);
    radGrad.addColorStop(0, blob.color);
    radGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = radGrad;
    ctx.fillRect(cardX, cardY, cardW, cardH);
  }

  const patternId = options.pattern ?? "none";
  if (patternId !== "none") {
    const svgContent = getQuoteSharePatternSvg(patternId);
    if (svgContent) {
      const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgContent)}`;
      const patternImg = await loadImageFromDataUrl(svgDataUrl);
      if (patternImg) {
        const tempCanvas = doc.createElement("canvas");
        tempCanvas.width = Math.round(cardW * EXPORT_SCALE);
        tempCanvas.height = Math.round(cardH * EXPORT_SCALE);
        const tempCtx = tempCanvas.getContext("2d");

        if (tempCtx) {
          tempCtx.scale(EXPORT_SCALE, EXPORT_SCALE);
          tempCtx.drawImage(patternImg, 0, 0, cardW, cardH);

          tempCtx.globalCompositeOperation = "destination-out";
          const maskGrad = tempCtx.createRadialGradient(
            cardW / 2,
            cardH / 2,
            0,
            cardW / 2,
            cardH / 2,
            Math.max(cardW, cardH) * 0.52
          );
          maskGrad.addColorStop(0, "rgba(0, 0, 0, 1)");
          maskGrad.addColorStop(0.45, "rgba(0, 0, 0, 1)");
          maskGrad.addColorStop(0.75, "rgba(0, 0, 0, 0.6)");
          maskGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
          tempCtx.fillStyle = maskGrad;
          tempCtx.fillRect(0, 0, cardW, cardH);

          ctx.save();
          ctx.globalAlpha = 0.38;
          ctx.drawImage(tempCanvas, cardX, cardY, cardW, cardH);
          ctx.restore();
        }
      }
    }
  }

  const noiseUrl = getQuoteShareNoiseDataUrl(EXPORT_SCALE);
  const noiseImg = await loadImageFromDataUrl(noiseUrl);
  if (noiseImg) {
    try {
      const noisePattern = ctx.createPattern(noiseImg, "repeat");
      if (noisePattern) {
        ctx.save();
        ctx.globalCompositeOperation = "overlay";
        ctx.globalAlpha = 0.06;
        ctx.scale(1 / EXPORT_SCALE, 1 / EXPORT_SCALE);
        ctx.fillStyle = noisePattern;
        ctx.fillRect(cardX * EXPORT_SCALE, cardY * EXPORT_SCALE, cardW * EXPORT_SCALE, cardH * EXPORT_SCALE);
        ctx.restore();
      }
    } catch {
    }
  }

  ctx.fillStyle = "rgba(0, 0, 0, 0.16)";
  ctx.fillRect(cardX, cardY, cardW, cardH);

  ctx.save();
  ctx.font = `${QUOTE_MARK_SIZE}px Georgia, "Times New Roman", serif`;
  ctx.fillStyle = "rgba(255, 255, 255, 0.6)";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("“", cardX + QUOTE_MARK_LEFT, cardY + QUOTE_MARK_CENTER_Y);
  ctx.restore();

  const layout = layoutQuoteCardText(options.content, createQuoteCardTextMeasurer(ctx));
  ctx.save();
  ctx.font = `${QUOTE_CARD_TEXT_WEIGHT} ${layout.fontSize}px ${QUOTE_CARD_FONT_SERIF}`;
  const textCtx = ctx as CanvasRenderingContext2D & { fontVariantNumeric: string };
  textCtx.fontVariantNumeric = "lining-nums";
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
  ctx.shadowBlur = 3;
  ctx.shadowOffsetY = 1;
  layout.lines.forEach((line, index) => {
    ctx.fillText(
      line,
      cardX + layout.textLeft,
      cardY + layout.textTop + layout.lineHeight / 2 + index * layout.lineHeight
    );
  });
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  traceContinuousCornerRectPath(ctx, cardX + 0.25, cardY + 0.25, cardW - 0.5, cardH - 0.5, CARD_RADIUS - 0.25);
  ctx.strokeStyle = "rgba(0, 0, 0, 0.12)";
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.restore();

  ctx.restore();

  ctx.save();
  ctx.font = `600 ${BRAND_FONT_SIZE}px ${QUOTE_CARD_FONT_SANS}`;
  try {
    if ("letterSpacing" in ctx) {
      (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${(
        -BRAND_FONT_SIZE * 0.01
      ).toFixed(2)}px`;
    }
  } catch {
  }
  ctx.fillStyle = "#17181a";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText(
    "BiliScript",
    CANONICAL_SHEET_WIDTH - CANONICAL_SHEET_SIDE,
    CANONICAL_SHEET_HEIGHT - CANONICAL_SHEET_BAND / 2
  );
  ctx.restore();

  drawQuoteCardMotif(ctx);

  ctx.save();
  ctx.strokeStyle = "rgba(0, 0, 0, 0.06)";
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, CANONICAL_SHEET_WIDTH - 1, CANONICAL_SHEET_HEIGHT - 1);
  ctx.restore();

  return canvas;
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeBase64Bytes(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === "function") {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }
  const cleaned = b64.replace(/[^A-Za-z0-9+/=]/g, "");
  const pad = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  const out = new Uint8Array(Math.max(0, Math.floor((cleaned.length * 3) / 4) - pad));
  let outIndex = 0;
  for (let i = 0; i < cleaned.length; i += 4) {
    const a = BASE64_ALPHABET.indexOf(cleaned[i] ?? "");
    const b = BASE64_ALPHABET.indexOf(cleaned[i + 1] ?? "");
    const c = cleaned[i + 2] === "=" ? 0 : BASE64_ALPHABET.indexOf(cleaned[i + 2] ?? "");
    const d = cleaned[i + 3] === "=" ? 0 : BASE64_ALPHABET.indexOf(cleaned[i + 3] ?? "");
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (outIndex < out.length) out[outIndex++] = (triple >> 16) & 0xff;
    if (outIndex < out.length) out[outIndex++] = (triple >> 8) & 0xff;
    if (outIndex < out.length) out[outIndex++] = triple & 0xff;
  }
  return out;
}

function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(",");
  const header = comma >= 0 ? dataUrl.substring(0, comma) : "";
  const match = header.match(/^data:([^;]+);base64/);
  const mime = match?.[1] ?? "image/png";
  const b64 = comma >= 0 ? dataUrl.substring(comma + 1) : dataUrl;
  return new Blob([decodeBase64Bytes(b64)], { type: mime });
}

async function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType = "image/png"
): Promise<Blob> {
  if (typeof canvas.toBlob === "function") {
    return new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob);
        } else {
          try {
            const dataUrl = canvas.toDataURL(mimeType);
            resolve(dataUrlToBlob(dataUrl));
          } catch {
            reject(new Error("Canvas toBlob failed and dataURL fallback failed"));
          }
        }
      }, mimeType);
    });
  }

  const dataUrl = canvas.toDataURL(mimeType);
  return dataUrlToBlob(dataUrl);
}

export async function renderQuoteCardBase64(options: QuoteCardExportOptions): Promise<string> {
  const canvas = await renderQuoteCardToCanvas(options);
  const data = canvas.toDataURL("image/png");
  const prefix = "data:image/png;base64,";
  if (!data.startsWith(prefix) || data.length === prefix.length) throw new Error("无法导出金句图片");
  return data.slice(prefix.length);
}

export async function renderQuoteCardBlob(
  options: QuoteCardExportOptions
): Promise<Blob> {
  const canvas = await renderQuoteCardToCanvas(options);
  return await canvasToBlob(canvas, "image/png");
}

export async function copyQuoteCardBlobToClipboard(
  blobOrPromise: Blob | Promise<Blob>,
  mimeType = "image/png"
): Promise<boolean> {
  const activeWin = getActiveReaderWindow() as Window & {
    ClipboardItem?: typeof ClipboardItem;
  };
  const openerWin = getOpenerWindow() as Window & {
    ClipboardItem?: typeof ClipboardItem;
  };
  const type = isBlobLike(blobOrPromise) ? blobOrPromise.type || mimeType : mimeType;
  const writeToWin = async (
    win: (Window & { ClipboardItem?: typeof ClipboardItem }) | undefined
  ): Promise<boolean> => {
    const clip = win?.navigator?.clipboard;
    const ItemCtor =
      win?.ClipboardItem ?? (typeof ClipboardItem !== "undefined" ? ClipboardItem : undefined);
    if (!clip || typeof clip.write !== "function" || !ItemCtor) {
      return false;
    }
    const item = new ItemCtor({ [type]: blobOrPromise });
    await clip.write([item]);
    return true;
  };
  let lastError: unknown;
  if (activeWin) {
    try {
      if (await writeToWin(activeWin)) {
        return true;
      }
    } catch (err) {
      lastError = err;
    }
  }
  if (openerWin && openerWin !== activeWin) {
    try {
      if (await writeToWin(openerWin)) {
        return true;
      }
    } catch (err) {
      lastError = err;
    }
  }
  if (lastError !== undefined) {
    logWarn("[quote-share-export] clipboard.write failed:", lastError);
  }
  return false;
}

export function downloadQuoteCardBlob(
  blob: Blob,
  filename = `biliscript-quote-${Date.now()}.png`
): void {
  const activeDoc = getActiveReaderDocument();
  const activeWin = getActiveReaderWindow() as Window & { URL?: typeof URL };
  const urlApi =
    activeWin?.URL && typeof activeWin.URL.createObjectURL === "function" ? activeWin.URL : URL;
  const url = urlApi.createObjectURL(blob);
  const a = activeDoc.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  (activeDoc.body ?? activeDoc.documentElement)?.appendChild(a);
  a.click();
  a.remove();
  const revoke = (): void => {
    try {
      urlApi.revokeObjectURL(url);
    } catch {
    }
  };
  let scheduled = false;
  try {
    if (!activeWin?.closed && typeof activeWin?.setTimeout === "function") {
      activeWin.setTimeout(revoke, 1000);
      scheduled = true;
    }
  } catch {
  }
  if (!scheduled) {
    setTimeout(revoke, 1000);
  }
}
