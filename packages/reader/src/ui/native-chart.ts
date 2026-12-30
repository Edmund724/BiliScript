import type { NativeChartData } from "@biliscript/core/ai/native-widget-schema";

function svg<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  name: K,
  attributes: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const element = doc.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

function renderMarks(
  canvas: SVGSVGElement,
  data: NativeChartData,
  visible: Set<number>,
  y: (value: number) => number
): void {
  const doc = canvas.ownerDocument;
  const bars = data.series.filter((series, i) => series.type === "bar" && visible.has(i));
  const groupSize = data.stacked ? 1 : bars.length;
  const positives = data.labels.map(() => 0);
  const negatives = data.labels.map(() => 0);
  const fills = svg(doc, "g", {});
  const lines = svg(doc, "g", {});
  const dots = svg(doc, "g", {});
  canvas.replaceChildren(fills, lines, dots);

  data.series.forEach((series, i) => {
    if (!visible.has(i)) return;
    const color = `var(--chart-${i + 1})`;
    if (series.type === "rule") {
      const value = series.values[0];
      if (value == null) return;
      const level = `${y(value)}%`;
      lines.append(svg(doc, "line", {
        x1: 0, x2: "100%", y1: level, y2: level, stroke: color, "stroke-width": 2, "stroke-dasharray": "5 4"
      }));
      return;
    }
    if (series.type === "bar") {
      const width = data.barWidth / groupSize;
      const offset = data.stacked ? 0 : width * bars.indexOf(series);
      data.positions.forEach((position, index) => {
        const value = series.values[index];
        if (value == null) return;
        const sum = value >= 0 ? positives : negatives;
        const start = data.stacked ? sum[index] ?? 0 : 0;
        const end = start + value;
        sum[index] = end;
        const x = position - data.barWidth / 2 + offset;
        fills.append(svg(doc, "rect", {
          x: `${x * 100}%`, width: `${width * 100}%`,
          y: `${y(Math.max(start, end))}%`, height: `${Math.abs(y(start) - y(end))}%`, fill: color
        }));
      });
      return;
    }

    let path = "";
    let area = "";
    data.positions.forEach((position, index) => {
      const value = series.values[index];
      if (value == null) return;
      const x = position * 100;
      const top = y(value);
      const first = series.values[index - 1] == null;
      const last = series.values[index + 1] == null;
      if (series.type === "point" || (first && last) || data.labels.length <= 16) {
        dots.append(svg(doc, "circle", { cx: `${x}%`, cy: `${top}%`, r: 3, fill: color }));
      }
      if (series.type === "point") return;
      path += `${first ? "M" : "L"}${x} ${top}`;
      if (series.type === "area") {
        if (first) area += `M${x} ${y(0)}`;
        area += `L${x} ${top}`;
        if (last) area += `L${x} ${y(0)}Z`;
      }
    });
    if (!path) return;
    const frame = { viewBox: "0 0 100 100", preserveAspectRatio: "none", overflow: "visible" };
    if (area) {
      const underlay = svg(doc, "svg", frame);
      underlay.append(svg(doc, "path", { d: area, fill: color, "fill-opacity": 0.16 }));
      fills.prepend(underlay);
    }
    const trace = svg(doc, "svg", frame);
    trace.append(svg(doc, "path", {
      d: path, fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round",
      "vector-effect": "non-scaling-stroke"
    }));
    lines.append(trace);
  });
}

function drawAxes(frame: HTMLElement, plot: HTMLElement, data: NativeChartData, y: (value: number) => number): void {
  const doc = frame.ownerDocument;
  const scale = doc.createElement("div");
  scale.className = "biliscript-nw-scale";
  for (const { value, label: text } of data.ticks) {
    const line = doc.createElement("span");
    line.className = "biliscript-nw-gridline";
    line.style.top = `${y(value)}%`;
    line.classList.toggle("is-zero", value === 0);
    const label = doc.createElement("span");
    label.textContent = text;
    label.style.top = line.style.top;
    scale.append(label);
    plot.append(line);
  }

  const axis = doc.createElement("div");
  axis.className = "biliscript-nw-axis";
  const occupied: number[] = [];
  for (const ratio of [0, 1, 0.5, 0.25, 0.75]) {
    const index = closestPosition(data.positions, ratio);
    const x = data.positions[index];
    const text = data.labels[index];
    if (x === undefined || text === undefined || occupied.some((prior) => Math.abs(prior - x) < 0.2)) continue;
    occupied.push(x);
    const label = doc.createElement("span");
    label.style.left = `${x * 100}%`;
    label.style.translate = `-${x * 100}% 0`;
    label.textContent = text;
    axis.append(label);
  }
  frame.append(scale, plot, axis);
}

function closestPosition(positions: number[], target: number): number {
  let best = 0;
  let distance = Infinity;
  positions.forEach((x, index) => {
    const delta = Math.abs(x - target);
    if (delta >= distance) return;
    best = index;
    distance = delta;
  });
  return best;
}

export interface NativeChartViewState {
  currentIndex?: number;
  hiddenSeries?: Set<string>;
}

export function renderNativeChart(
  content: HTMLElement,
  data: NativeChartData,
  readout: HTMLElement,
  select: (label: string, timestamp?: number | null) => void,
  viewState?: NativeChartViewState
): void {
  const doc = content.ownerDocument;
  const hiddenSeries = viewState?.hiddenSeries;
  const visible = new Set(
    data.series
      .map((series, i) => ({ series, i }))
      .filter(({ series }) => !hiddenSeries?.has(series.name))
      .map(({ i }) => i)
  );
  if (visible.size === 0 && data.series.length > 0) {
    visible.add(0);
  }
  const y = (value: number) => (data.max - value) / (data.max - data.min) * 100;
  const frame = doc.createElement("div");
  frame.className = "biliscript-nw-chart";
  const plot = doc.createElement("div");
  plot.className = "biliscript-nw-plot";
  plot.tabIndex = 0;
  plot.setAttribute("role", "slider");
  plot.setAttribute("aria-label", data.title);
  plot.setAttribute("aria-valuemin", "1");
  plot.setAttribute("aria-valuemax", String(data.labels.length));
  drawAxes(frame, plot, data, y);
  const canvas = svg(doc, "svg", { width: "100%", height: "100%", "aria-hidden": "true" });
  const marker = doc.createElement("span");
  marker.className = "biliscript-nw-marker";
  plot.append(canvas, marker);
  const legend = doc.createElement("div");
  legend.className = "biliscript-nw-legend";
  let current = Math.max(0, Math.min(data.labels.length - 1, viewState?.currentIndex ?? 0));

  const keys = data.series.map((series, index) => {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "biliscript-nw-series";
    button.setAttribute("aria-label", series.name);
    button.style.setProperty("--series-color", `var(--chart-${index + 1})`);
    button.dataset.type = series.type;
    const name = doc.createElement("span");
    name.textContent = series.name;
    const result = doc.createElement("span");
    button.append(name, result);
    button.addEventListener("click", () => {
      if (visible.has(index)) {
        if (visible.size === 1) return;
        visible.delete(index);
        viewState?.hiddenSeries?.add(series.name);
      } else {
        visible.add(index);
        viewState?.hiddenSeries?.delete(series.name);
      }
      redraw();
    });
    legend.append(button);
    return { button, result, series };
  });

  function show(index: number): void {
    const label = data.labels[index];
    const position = data.positions[index];
    if (label === undefined || position === undefined) return;
    current = index;
    if (viewState) viewState.currentIndex = index;
    select(label, data.timestamps[index]);
    marker.style.left = `${position * 100}%`;
    const readings = [label];
    keys.forEach(({ result, series }, i) => {
      const value = series.values[index];
      const text = value == null ? "缺失" : `${value}${data.unit}`;
      result.textContent = visible.has(i) ? text : "";
      if (visible.has(i)) readings.push(`${series.name} ${text}`);
    });
    plot.setAttribute("aria-valuenow", String(index + 1));
    plot.setAttribute("aria-valuetext", readings.join("，"));
  }

  function redraw(): void {
    keys.forEach(({ button }, i) => {
      button.setAttribute("aria-pressed", String(visible.has(i)));
      button.setAttribute("aria-disabled", String(visible.size === 1 && visible.has(i)));
    });
    renderMarks(canvas, data, visible, y);
    show(current);
  }

  const locate = (event: PointerEvent): void => {
    const rect = plot.getBoundingClientRect();
    if (rect.width <= 0) return;
    const next = closestPosition(data.positions, (event.clientX - rect.left) / rect.width);
    if (next !== current) show(next);
  };
  plot.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    plot.setPointerCapture(event.pointerId);
    locate(event);
  });
  plot.addEventListener("pointermove", (event) => {
    if (plot.hasPointerCapture(event.pointerId)) locate(event);
  });
  plot.addEventListener("keydown", (event) => {
    const last = data.labels.length - 1;
    let next: number;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowUp": next = Math.min(current + 1, last); break;
      case "ArrowLeft":
      case "ArrowDown": next = Math.max(0, current - 1); break;
      case "Home": next = 0; break;
      case "End": next = last; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    show(next);
  });

  if (data.sample || data.unit) {
    const caption = doc.createElement("span");
    caption.className = "biliscript-nw-caption";
    caption.textContent = [data.sample ? "示例数据" : "", data.unit].filter(Boolean).join(" · ");
    content.append(caption);
  }
  readout.append(legend);
  content.append(frame, readout);
  redraw();
}
