import { isRecord } from "../shared/record.js";
import { parsePlayerTimestamp } from "../shared/video-player-control.js";

export interface NativeChartSeries {
  type: "line" | "bar" | "point" | "area" | "rule";
  name: string;
  values: (number | null)[];
}

export interface NativeChartData {
  title: string;
  unit: string;
  sample: boolean;
  labels: string[];
  positions: number[];
  timestamps: (number | null)[];
  min: number;
  max: number;
  ticks: { value: number; label: string }[];
  barWidth: number;
  stacked: boolean;
  series: NativeChartSeries[];
}

export interface NativeFlowStep {
  label: string;
  detail: string;
  path: number[];
  timestamp?: number;
}

export interface NativeFlowData {
  title: string;
  parameter: string;
  nodes: string[];
  steps: NativeFlowStep[];
}

export const MAX_CHART_POINTS = 80;
export const MAX_CHART_SERIES = 6;
export const MAX_FLOW_NODES = 8;
export const MAX_FLOW_STEPS = 12;

function label(value: unknown, limit: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "";
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function chartSeries(input: unknown, count: number): NativeChartSeries | null {
  if (!isRecord(input)) return null;
  const { type, values, value } = input;
  const name = label(input.name, 60);
  if (!name) return null;
  if (type === "rule") {
    return isNumber(value) ? { type, name, values: Array<number>(count).fill(value) } : null;
  }
  if (type !== "line" && type !== "area" && type !== "bar" && type !== "point") return null;
  if (!Array.isArray(values) || values.length !== count || !values.some(isNumber)) return null;
  if (!values.every((n): n is number | null => n === null || isNumber(n))) return null;
  return { type, name, values };
}

function chartDomain(series: NativeChartSeries[], stacked: boolean) {
  let min = Infinity;
  let max = -Infinity;
  const positive: number[] = [];
  const negative: number[] = [];
  for (const item of series) {
    if (item.type === "bar" || item.type === "area") {
      min = Math.min(min, 0);
      max = Math.max(max, 0);
    }
    item.values.forEach((value, index) => {
      if (value === null) return;
      let end = value;
      if (stacked && item.type === "bar") {
        const totals = value < 0 ? negative : positive;
        end += totals[index] ?? 0;
        totals[index] = end;
      }
      min = Math.min(min, end);
      max = Math.max(max, end);
    });
  }
  if (min === max) {
    if (min > 0) min = 0;
    else max = min === 0 ? 1 : 0;
  }
  const span = max - min;
  if (!Number.isFinite(span)) return null;
  const values = [max, min];
  if (min < 0 && max > 0 && Math.min(-min, max) > span * 0.15) values.push(0);
  for (const ratio of [0.25, 0.5, 0.75]) {
    const value = min + span * ratio;
    if (values.every(tick => Math.abs(tick - value) > span * 0.15)) values.push(value);
  }
  const ticks = values.sort((a, b) => b - a).map(value => {
    let precision = 4;
    while (precision < 17 && Math.abs(Number(value.toPrecision(precision)) - value) > span * 0.005) precision++;
    const plain = String(Number(value.toPrecision(precision)));
    const compact = value.toExponential(precision - 1).replace(/\.?0+e/, "e").replace("e+", "e");
    return { value, label: compact.length < plain.length ? compact : plain };
  });
  return { min, max, ticks };
}

function chartAxis(x: unknown[], hasBars: boolean) {
  const numeric = x.every(isNumber);
  if (!numeric && !x.every(item => typeof item === "string")) return null;
  const labels = x.map(item => isNumber(item) ? String(item) : label(item, 80));
  if (labels.some(text => !text)) return null;
  const coords = numeric ? x : x.map((_, index) => index);
  const first = coords[0];
  if (first === undefined) return null;
  let last = first;
  let gap = Infinity;
  for (const current of coords.slice(1)) {
    if (current <= last) return null;
    gap = Math.min(gap, current - last);
    last = current;
  }
  const span = last - first;
  if (!Number.isFinite(span)) return null;
  const spacing = span === 0 ? 1 : gap / span;
  const pad = hasBars ? spacing / 2 : 0;
  const positions = coords.map(v => span === 0 ? 0.5 : ((v - first) / span + pad) / (1 + 2 * pad));
  const barWidth = Math.min(0.5, 0.76 * spacing / (1 + 2 * pad));
  return { labels, positions, barWidth };
}

export function normalizeChartData(input: unknown): NativeChartData | null {
  if (!isRecord(input)) return null;
  const { x, series: items, timestamps } = input;
  if (input.sample !== undefined && typeof input.sample !== "boolean") return null;
  if (input.stacked !== undefined && typeof input.stacked !== "boolean") return null;
  if (!Array.isArray(x) || !x.length || x.length > MAX_CHART_POINTS) return null;
  if (!Array.isArray(items) || !items.length || items.length > MAX_CHART_SERIES) return null;
  const series: NativeChartSeries[] = [];
  for (const item of items) {
    const parsed = chartSeries(item, x.length);
    if (!parsed) return null;
    series.push(parsed);
  }
  const stacked = input.stacked === true;
  const axis = chartAxis(x, series.some(item => item.type === "bar"));
  const domain = chartDomain(series, stacked);
  if (!axis || !domain) return null;
  const aligned = Array.isArray(timestamps) && timestamps.length === x.length;
  return {
    title: label(input.title, 80) || "数据图表",
    unit: label(input.unit, 24),
    sample: input.sample === true,
    ...axis,
    ...domain,
    timestamps: x.map((_, index) => aligned ? parsePlayerTimestamp(timestamps[index]) : null),
    stacked,
    series
  };
}

export function normalizeFlowData(input: unknown): NativeFlowData | null {
  if (!isRecord(input) || !Array.isArray(input.nodes) || !Array.isArray(input.steps)) return null;
  if (!input.nodes.length || input.nodes.length > MAX_FLOW_NODES ||
      !input.steps.length || input.steps.length > MAX_FLOW_STEPS) return null;
  const nodes = input.nodes.map(item => label(item, 40));
  if (nodes.some(name => !name)) return null;
  const steps: NativeFlowStep[] = [];
  for (const item of input.steps) {
    if (!isRecord(item)) return null;
    const { path } = item;
    if (!Array.isArray(path) || !path.length || path.length > MAX_FLOW_NODES * 2 ||
        !path.every((i): i is number => Number.isInteger(i) && i >= 0 && i < nodes.length)) return null;
    const name = label(item.label, 60);
    if (!name) return null;
    const timestamp = parsePlayerTimestamp(item.timestamp);
    steps.push({
      label: name,
      detail: label(item.detail, 240),
      path,
      ...(timestamp !== null ? { timestamp } : {})
    });
  }
  return { title: label(input.title, 80) || "分步图解", parameter: label(input.parameter, 40), nodes, steps };
}
