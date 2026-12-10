import {
  isElementNode,
  prefersActiveReducedMotion,
  resolveNodeDocument,
  resolveNodeWindow
} from "../shared/cross-doc.js";

export type NumberFlowTrend = -1 | 0 | 1;
export type NumberFlowMode = "empty" | "text" | "numeric";

export interface NumberFlowTiming {
  readonly durationMs: number;
  readonly easing: string;
}

export interface NumberFlowUpdateOptions {
  immediate?: boolean;
  trend?: NumberFlowTrend;
  numericValue?: number;
}

export interface NumberFlowOptions {
  timing?: NumberFlowTiming;
  throttleMs?: number;
  initialText?: string;
  initialNumericValue?: number;
}

export interface NumberFlowController {
  setValue(text: string, options?: NumberFlowUpdateOptions): void;
  setNumeric(
    value: number,
    format: (value: number) => string,
    options?: Omit<NumberFlowUpdateOptions, "numericValue">
  ): void;
  getText(): string;
  cancel(): void;
  destroy(): void;
}

interface DigitSlotDescriptor {
  readonly key: string;
  readonly kind: "digit" | "dot";
  readonly char: string;
  readonly order: number;
}

interface StaticSegment {
  readonly type: "static";
  readonly text: string;
}

interface NumberSegment {
  readonly type: "number";
  readonly raw: string;
  readonly numericValue: number;
  readonly slots: readonly DigitSlotDescriptor[];
}

type FlowSegment = StaticSegment | NumberSegment;

interface ParsedFlowState {
  readonly text: string;
  readonly mode: NumberFlowMode;
  readonly segments: readonly FlowSegment[];
  readonly numericValue: number | null;
}

interface SlotDom {
  readonly el: HTMLSpanElement;
  readonly curr: HTMLSpanElement;
  char: string;
  readonly kind: "digit" | "dot";
  readonly order: number;
}

interface GroupDom {
  readonly el: HTMLSpanElement;
  readonly slots: Map<string, SlotDom>;
}

const DEFAULT_THROTTLE_MS = 120;
const CROSSFADE_DURATION_MS = 140;
const CROSSFADE_EASING = "cubic-bezier(0.2, 0, 0, 1)";
const DEFAULT_SPRING_TIMING: NumberFlowTiming = {
  durationMs: 320,
  easing:
    "linear(0, 0.0688, 0.2105, 0.3661, 0.5088, 0.6289, 0.7248, 0.7989, 0.8547, 0.896, 0.9261, 0.9479, 0.9634, 0.9745, 0.9822, 0.9877, 0.9915, 0.9942, 0.996, 0.9973, 0.9981, 0.9987, 0.9991, 0.9994, 1)"
};
const NUMBER_RUN_PATTERN = /\d+(?:\.\d+)?/g;
const DIGIT_PATTERN = /\d/;

function isPanelResizing(target?: Node | null): boolean {
  const doc = resolveNodeDocument(target);
  if (doc.documentElement?.getAttribute("data-biliscript-panel-resizing") === "1") {
    return true;
  }
  if (isElementNode(target)) {
    const scope = target.closest("[data-biliscript-script-resizing]");
    if (scope?.getAttribute("data-biliscript-script-resizing") === "1") {
      return true;
    }
  }
  return doc.getElementById("biliscript-reading-view")?.getAttribute("data-biliscript-script-resizing") === "1";
}

function buildNumberSlots(raw: string): DigitSlotDescriptor[] {
  const dotIdx = raw.indexOf(".");
  const intPart = dotIdx >= 0 ? raw.slice(0, dotIdx) : raw;
  const fracPart = dotIdx >= 0 ? raw.slice(dotIdx + 1) : null;
  const slots: DigitSlotDescriptor[] = [];

  for (let i = 0; i < intPart.length; i += 1) {
    const ch = intPart.charAt(i);
    const place = intPart.length - 1 - i;
    slots.push({
      key: `i:${place}`,
      kind: "digit",
      char: ch,
      order: -10000 - place
    });
  }

  if (fracPart !== null) {
    slots.push({
      key: "dot",
      kind: "dot",
      char: ".",
      order: 0
    });
    for (let j = 0; j < fracPart.length; j += 1) {
      const ch = fracPart.charAt(j);
      slots.push({
        key: `f:${j}`,
        kind: "digit",
        char: ch,
        order: 10000 + j
      });
    }
  }

  return slots;
}

function parseFlowState(text: string, explicitNumericValue?: number): ParsedFlowState {
  if (!text) {
    return { text: "", mode: "empty", segments: [], numericValue: null };
  }
  if (!DIGIT_PATTERN.test(text)) {
    return { text, mode: "text", segments: [], numericValue: null };
  }

  const segments: FlowSegment[] = [];
  let cursor = 0;
  let numberCount = 0;
  let singleNumericValue: number | null = null;
  NUMBER_RUN_PATTERN.lastIndex = 0;

  let match = NUMBER_RUN_PATTERN.exec(text);
  while (match !== null) {
    const start = match.index;
    const raw = match[0];
    if (start > cursor) {
      segments.push({ type: "static", text: text.slice(cursor, start) });
    }
    const parsedNum = Number(raw);
    const numericValue = Number.isFinite(parsedNum) ? parsedNum : 0;
    segments.push({
      type: "number",
      raw,
      numericValue,
      slots: buildNumberSlots(raw)
    });
    numberCount += 1;
    singleNumericValue = numberCount === 1 ? numericValue : null;
    cursor = start + raw.length;
    match = NUMBER_RUN_PATTERN.exec(text);
  }

  if (cursor < text.length) {
    segments.push({ type: "static", text: text.slice(cursor) });
  }

  const resolvedNumeric =
    explicitNumericValue !== undefined && Number.isFinite(explicitNumericValue)
      ? explicitNumericValue
      : singleNumericValue;

  return {
    text,
    mode: "numeric",
    segments,
    numericValue: resolvedNumeric
  };
}

function hasCompatibleNumericStructure(
  prev: readonly FlowSegment[],
  next: readonly FlowSegment[]
): boolean {
  if (prev.length !== next.length) {
    return false;
  }
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (!a || !b || a.type !== b.type) {
      return false;
    }
    if (a.type === "static" && b.type === "static" && a.text !== b.text) {
      return false;
    }
  }
  return true;
}

function nowFromHost(host: HTMLElement): number {
  const win = resolveNodeWindow(host);
  try {
    if (typeof win.performance?.now === "function") {
      return win.performance.now();
    }
  } catch {
  }
  return Date.now();
}

function supportsAnimate(el: Element): boolean {
  return typeof el.animate === "function";
}

function measureWidthCss(el: HTMLElement, kind: "digit" | "dot"): string {
  try {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0) {
      return `${rect.width}px`;
    }
  } catch {
  }
  return kind === "digit" ? "1ch" : "0.4ch";
}

function createSlotElement(doc: Document, desc: DigitSlotDescriptor): SlotDom {
  const el = doc.createElement("span");
  el.className = "biliscript-nf-slot";
  el.dataset.nfKind = desc.kind;
  el.dataset.nfKey = desc.key;

  const curr = doc.createElement("span");
  curr.className = "biliscript-nf-glyph biliscript-nf-glyph-curr";
  curr.dataset.nfChar = desc.char;
  el.appendChild(curr);

  return {
    el,
    curr,
    char: desc.char,
    kind: desc.kind,
    order: desc.order
  };
}

function resolveSegmentTrend(
  prevSeg: NumberSegment,
  nextSeg: NumberSegment,
  prevState: ParsedFlowState,
  nextState: ParsedFlowState,
  numberSegmentCount: number,
  explicitTrend?: NumberFlowTrend
): NumberFlowTrend {
  if (explicitTrend !== undefined && explicitTrend !== 0) {
    return explicitTrend;
  }
  if (
    numberSegmentCount === 1 &&
    prevState.numericValue !== null &&
    nextState.numericValue !== null &&
    prevState.numericValue !== nextState.numericValue
  ) {
    return nextState.numericValue > prevState.numericValue ? 1 : -1;
  }
  if (nextSeg.numericValue !== prevSeg.numericValue) {
    return nextSeg.numericValue > prevSeg.numericValue ? 1 : -1;
  }
  return 0;
}

export function createNumberFlow(
  host: HTMLElement,
  options: NumberFlowOptions = {}
): NumberFlowController {
  const throttleMs = Math.max(0, options.throttleMs ?? DEFAULT_THROTTLE_MS);
  const springTiming = options.timing ?? DEFAULT_SPRING_TIMING;

  let destroyed = false;
  let hasMounted = false;
  let currentState: ParsedFlowState = parseFlowState("");
  let lastChangeMs = -Infinity;

  let srEl: HTMLSpanElement | null = null;
  let visualEl: HTMLSpanElement | null = null;
  let layerEl: HTMLSpanElement | null = null;
  let groupDoms: Array<GroupDom | null> = [];

  const activeAnimations = new Set<Animation>();
  const transientNodes = new Set<HTMLElement>();

  function trackAnimation(anim: Animation | null, onDone?: () => void): void {
    if (!anim) {
      onDone?.();
      return;
    }
    activeAnimations.add(anim);
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      activeAnimations.delete(anim);
      onDone?.();
    };
    anim.onfinish = finish;
    anim.oncancel = finish;
  }

  function runAnimation(
    el: HTMLElement,
    keyframes: Keyframe[],
    timing: KeyframeAnimationOptions,
    onDone?: () => void
  ): void {
    if (!supportsAnimate(el)) {
      onDone?.();
      return;
    }
    try {
      const anim = el.animate(keyframes, timing);
      trackAnimation(anim, onDone);
    } catch {
      onDone?.();
    }
  }

  function cancel(): void {
    const anims = Array.from(activeAnimations);
    activeAnimations.clear();
    for (const anim of anims) {
      try {
        anim.cancel();
      } catch {
      }
    }
    const nodes = Array.from(transientNodes);
    transientNodes.clear();
    for (const node of nodes) {
      try {
        node.remove();
      } catch {
      }
    }
  }

  function ensureShell(): { doc: Document; rebuilt: boolean } {
    const doc = resolveNodeDocument(host);
    host.classList.add("biliscript-nf");
    if (
      srEl &&
      visualEl &&
      srEl.parentNode === host &&
      visualEl.parentNode === host &&
      srEl.ownerDocument === doc &&
      visualEl.ownerDocument === doc
    ) {
      return { doc, rebuilt: false };
    }
    cancel();
    host.replaceChildren();
    srEl = doc.createElement("span");
    srEl.className = "biliscript-nf-sr";

    visualEl = doc.createElement("span");
    visualEl.className = "biliscript-nf-visual";
    visualEl.setAttribute("aria-hidden", "true");

    layerEl = doc.createElement("span");
    layerEl.className = "biliscript-nf-layer";
    visualEl.appendChild(layerEl);

    host.append(srEl, visualEl);
    groupDoms = [];
    return { doc, rebuilt: true };
  }

  function renderStaticLayer(doc: Document, state: ParsedFlowState): HTMLSpanElement {
    const layer = doc.createElement("span");
    layer.className = "biliscript-nf-layer";
    const nextGroups: Array<GroupDom | null> = [];

    if (state.mode === "text") {
      const textSpan = doc.createElement("span");
      textSpan.className = "biliscript-nf-text";
      textSpan.dataset.nfChar = state.text;
      layer.appendChild(textSpan);
    } else if (state.mode === "numeric") {
      for (const seg of state.segments) {
        if (seg.type === "static") {
          const staticSpan = doc.createElement("span");
          staticSpan.className = "biliscript-nf-static";
          staticSpan.dataset.nfChar = seg.text;
          layer.appendChild(staticSpan);
          nextGroups.push(null);
        } else {
          const groupEl = doc.createElement("span");
          groupEl.className = "biliscript-nf-group";
          const slotMap = new Map<string, SlotDom>();
          for (const desc of seg.slots) {
            const slotDom = createSlotElement(doc, desc);
            slotMap.set(desc.key, slotDom);
            groupEl.appendChild(slotDom.el);
          }
          layer.appendChild(groupEl);
          nextGroups.push({ el: groupEl, slots: slotMap });
        }
      }
    }

    groupDoms = nextGroups;
    return layer;
  }

  function applyStatic(doc: Document, state: ParsedFlowState): void {
    if (!visualEl) return;
    visualEl.replaceChildren();
    const nextLayer = renderStaticLayer(doc, state);
    layerEl = nextLayer;
    visualEl.appendChild(nextLayer);
  }

  function applyCrossfade(
    doc: Document,
    prevState: ParsedFlowState,
    nextState: ParsedFlowState
  ): void {
    if (!visualEl) return;
    const prevLayer = layerEl;
    if (prevState.mode === "empty" || nextState.mode === "empty" || !prevLayer) {
      applyStatic(doc, nextState);
      if (nextState.mode !== "empty" && layerEl) {
        runAnimation(
          layerEl,
          [{ opacity: 0 }, { opacity: 1 }],
          { duration: CROSSFADE_DURATION_MS, easing: CROSSFADE_EASING }
        );
      }
      return;
    }

    const ghost = doc.createElement("span");
    ghost.className = "biliscript-nf-ghost";
    ghost.setAttribute("aria-hidden", "true");
    while (prevLayer.firstChild) {
      ghost.appendChild(prevLayer.firstChild);
    }

    visualEl.replaceChildren();
    const nextLayer = renderStaticLayer(doc, nextState);
    layerEl = nextLayer;
    visualEl.append(ghost, nextLayer);
    transientNodes.add(ghost);

    runAnimation(
      ghost,
      [{ opacity: 1 }, { opacity: 0 }],
      { duration: CROSSFADE_DURATION_MS, easing: CROSSFADE_EASING },
      () => {
        transientNodes.delete(ghost);
        ghost.remove();
      }
    );
    runAnimation(
      nextLayer,
      [{ opacity: 0 }, { opacity: 1 }],
      { duration: CROSSFADE_DURATION_MS, easing: CROSSFADE_EASING }
    );
  }

  function applyNumericRoll(
    doc: Document,
    prevState: ParsedFlowState,
    nextState: ParsedFlowState,
    explicitTrend?: NumberFlowTrend
  ): void {
    const timing: KeyframeAnimationOptions = {
      duration: springTiming.durationMs,
      easing: springTiming.easing
    };
    const numberSegmentCount = nextState.segments.filter((seg) => seg.type === "number").length;
    let overallTrend: NumberFlowTrend = 0;

    interface SegmentRollPlan {
      readonly group: GroupDom;
      readonly nextSeg: NumberSegment;
      readonly enterFromY: string;
      readonly exitToY: string;
      readonly exitingEntries: Array<{ key: string; slot: SlotDom; startWidth: string }>;
      readonly enteringSlots: Array<{ slot: SlotDom; targetWidth: string }>;
      readonly changedSlots: Array<{ slot: SlotDom; prevGlyph: HTMLSpanElement }>;
    }

    const plans: SegmentRollPlan[] = [];

    for (let i = 0; i < nextState.segments.length; i += 1) {
      const prevSeg = prevState.segments[i];
      const nextSeg = nextState.segments[i];
      const group = groupDoms[i];
      if (!prevSeg || !nextSeg || prevSeg.type !== "number" || nextSeg.type !== "number" || !group) {
        continue;
      }
      if (prevSeg.raw === nextSeg.raw) {
        continue;
      }

      const trend = resolveSegmentTrend(
        prevSeg,
        nextSeg,
        prevState,
        nextState,
        numberSegmentCount,
        explicitTrend
      );
      if (overallTrend === 0 && trend !== 0) {
        overallTrend = trend;
      }
      const direction: 1 | -1 = trend < 0 ? -1 : 1;
      const enterFromY = direction > 0 ? "100%" : "-100%";
      const exitToY = direction > 0 ? "-100%" : "100%";

      const nextSlotKeys = new Set<string>();
      for (const desc of nextSeg.slots) {
        nextSlotKeys.add(desc.key);
      }

      const exitingEntries: Array<{ key: string; slot: SlotDom; startWidth: string }> = [];
      for (const [key, oldSlot] of group.slots.entries()) {
        if (!nextSlotKeys.has(key)) {
          const startWidth = measureWidthCss(oldSlot.el, oldSlot.kind);
          exitingEntries.push({ key, slot: oldSlot, startWidth });
        }
      }

      plans.push({
        group,
        nextSeg,
        enterFromY,
        exitToY,
        exitingEntries,
        enteringSlots: [],
        changedSlots: []
      });
    }

    for (const plan of plans) {
      const { group, nextSeg, exitingEntries, enteringSlots, changedSlots } = plan;
      const combinedOrder: Array<{ order: number; el: HTMLSpanElement }> = [];
      const nextSlotMap = new Map<string, SlotDom>();

      for (const desc of nextSeg.slots) {
        const existing = group.slots.get(desc.key);
        if (existing) {
          if (existing.char !== desc.char) {
            const prevChar = existing.char;
            existing.char = desc.char;
            existing.curr.dataset.nfChar = desc.char;
            const prevGlyph = doc.createElement("span");
            prevGlyph.className = "biliscript-nf-glyph biliscript-nf-glyph-prev";
            prevGlyph.dataset.nfChar = prevChar;
            existing.el.appendChild(prevGlyph);
            transientNodes.add(prevGlyph);
            changedSlots.push({ slot: existing, prevGlyph });
          }
          nextSlotMap.set(desc.key, existing);
          combinedOrder.push({ order: desc.order, el: existing.el });
        } else {
          const created = createSlotElement(doc, desc);
          nextSlotMap.set(desc.key, created);
          enteringSlots.push({ slot: created, targetWidth: "" });
          combinedOrder.push({ order: desc.order, el: created.el });
        }
      }

      for (const exitItem of exitingEntries) {
        exitItem.slot.el.dataset.nfExiting = "1";
        combinedOrder.push({ order: exitItem.slot.order, el: exitItem.slot.el });
      }

      combinedOrder.sort((a, b) => a.order - b.order);

      let cursorNode: ChildNode | null = group.el.firstChild;
      for (const item of combinedOrder) {
        if (item.el === cursorNode) {
          cursorNode = cursorNode.nextSibling;
        } else {
          group.el.insertBefore(item.el, cursorNode);
        }
      }

      group.slots.clear();
      for (const [key, slot] of nextSlotMap.entries()) {
        group.slots.set(key, slot);
      }
    }

    for (const plan of plans) {
      for (const entering of plan.enteringSlots) {
        entering.targetWidth = measureWidthCss(entering.slot.el, entering.slot.kind);
      }
    }

    for (const plan of plans) {
      const { enterFromY, exitToY, changedSlots, enteringSlots, exitingEntries } = plan;

      for (const { slot, prevGlyph } of changedSlots) {
        runAnimation(
          prevGlyph,
          [
            { transform: "translateY(0%)", opacity: 1 },
            { transform: `translateY(${exitToY})`, opacity: 0 }
          ],
          timing,
          () => {
            transientNodes.delete(prevGlyph);
            prevGlyph.remove();
          }
        );
        runAnimation(
          slot.curr,
          [
            { transform: `translateY(${enterFromY})`, opacity: 0 },
            { transform: "translateY(0%)", opacity: 1 }
          ],
          timing
        );
      }

      for (const entering of enteringSlots) {
        runAnimation(
          entering.slot.el,
          [
            { width: "0px", opacity: 0 },
            { width: entering.targetWidth, opacity: 1 }
          ],
          timing
        );
        runAnimation(
          entering.slot.curr,
          [
            { transform: `translateY(${enterFromY})`, opacity: 0 },
            { transform: "translateY(0%)", opacity: 1 }
          ],
          timing
        );
      }

      for (const exiting of exitingEntries) {
        transientNodes.add(exiting.slot.el);
        runAnimation(
          exiting.slot.el,
          [
            { width: exiting.startWidth, opacity: 1 },
            { width: "0px", opacity: 0 }
          ],
          timing,
          () => {
            transientNodes.delete(exiting.slot.el);
            exiting.slot.el.remove();
          }
        );
        runAnimation(
          exiting.slot.curr,
          [
            { transform: "translateY(0%)", opacity: 1 },
            { transform: `translateY(${exitToY})`, opacity: 0 }
          ],
          timing
        );
      }
    }

    host.dataset.nfTrend = overallTrend > 0 ? "up" : overallTrend < 0 ? "down" : "none";
  }

  function setValue(text: string, updateOptions: NumberFlowUpdateOptions = {}): void {
    if (destroyed) {
      return;
    }
    const normalized = String(text ?? "");
    const { doc, rebuilt } = ensureShell();
    const isInitialMount = !hasMounted || rebuilt;
    const nextState = parseFlowState(normalized, updateOptions.numericValue);

    if (!isInitialMount && nextState.text === currentState.text) {
      if (updateOptions.immediate) {
        cancel();
      }
      return;
    }

    const now = nowFromHost(host);
    const isRapid = !isInitialMount && throttleMs > 0 && now - lastChangeMs < throttleMs;
    lastChangeMs = now;

    const prevState = currentState;
    currentState = nextState;
    hasMounted = true;

    if (srEl) {
      srEl.textContent = nextState.text;
    }
    host.dataset.nfMode = nextState.mode;

    const shouldSkipAnimation =
      isInitialMount ||
      Boolean(updateOptions.immediate) ||
      isRapid ||
      prefersActiveReducedMotion(host) ||
      isPanelResizing(host) ||
      !supportsAnimate(host);

    cancel();

    if (shouldSkipAnimation) {
      host.dataset.nfTrend = "none";
      applyStatic(doc, nextState);
      return;
    }

    if (
      prevState.mode === "numeric" &&
      nextState.mode === "numeric" &&
      hasCompatibleNumericStructure(prevState.segments, nextState.segments)
    ) {
      applyNumericRoll(doc, prevState, nextState, updateOptions.trend);
      return;
    }

    host.dataset.nfTrend = "none";
    applyCrossfade(doc, prevState, nextState);
  }

  function setNumeric(
    value: number,
    format: (value: number) => string,
    updateOptions: Omit<NumberFlowUpdateOptions, "numericValue"> = {}
  ): void {
    setValue(format(value), {
      ...updateOptions,
      numericValue: value
    });
  }

  if (options.initialText !== undefined) {
    setValue(options.initialText, {
      immediate: true,
      ...(options.initialNumericValue !== undefined
        ? { numericValue: options.initialNumericValue }
        : {})
    });
    lastChangeMs = -Infinity;
  }

  return {
    setValue,
    setNumeric,
    getText(): string {
      return currentState.text;
    },
    cancel,
    destroy(): void {
      if (destroyed) {
        return;
      }
      destroyed = true;
      cancel();
      groupDoms = [];
      srEl = null;
      visualEl = null;
      layerEl = null;
    }
  };
}
