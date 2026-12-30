import {
  coerceUiStateValue,
  createInitialUiState,
  evaluateUiExpression,
  formatUiNumber,
  interpolateUiTemplate,
  isUiStateEqual,
  serializeUiStateSnapshot,
  UI_EXPR_FALLBACK,
  type NativeUiData,
  type UiNode,
  type UiStateValue,
  type UiStateValues
} from "@biliscript/core/ai/ui-primitives";
import { formatPlayerClock } from "@biliscript/core/shared/video-player-control";
import {
  resolveNodeDocument,
  setInnerHtmlPreservingOpenerRealm
} from "../shared/cross-doc.js";
import { initCustomSelect, setCustomSelectValue } from "./custom-select.js";
import { renderUiIcon } from "./icon-registry.js";
import { widgetHost } from "./widget-player.js";

const PLAY_ICON = renderUiIcon("play", { size: 13 });
const RESET_ICON = renderUiIcon("reset", { size: 13 });

let nextUiFieldSeq = 0;

export interface NativeUiInteractionState {
  kind: "ui";
  values: UiStateValues;
  byId: Record<string, UiStateValue>;
}

export interface NativeUiRenderDeps {
  seek: (seconds: number) => Promise<string | null>;
  applyTimestampRangeGuard: (btn: HTMLButtonElement, seconds: number) => boolean;
  getOutOfRangeLimit: (seconds: number) => number | null;
}

function createIconSpan(doc: Document, svgHtml: string): HTMLSpanElement {
  const span = doc.createElement("span");
  span.className = "biliscript-nw-icon";
  span.setAttribute("aria-hidden", "true");
  setInnerHtmlPreservingOpenerRealm(span, svgHtml);
  return span;
}

function collectControlIdsByBind(nodes: readonly UiNode[], out: Map<string, string>): void {
  for (const node of nodes) {
    if (node.type === "stack" || node.type === "row" || node.type === "grid" || node.type === "section") {
      collectControlIdsByBind(node.children, out);
    } else if (
      node.type === "slider" ||
      node.type === "toggle" ||
      node.type === "select" ||
      node.type === "checklist"
    ) {
      if (!out.has(node.bind)) {
        out.set(node.bind, node.id);
      }
    }
  }
}

function resolveDisplayText(
  expr: string | undefined,
  template: string,
  values: UiStateValues
): string {
  if (expr) {
    const res = evaluateUiExpression(expr, values);
    return res.ok ? res.display : UI_EXPR_FALLBACK;
  }
  return interpolateUiTemplate(template, values);
}

export function renderNativeUiWidget(
  block: Element,
  data: NativeUiData,
  saved: NativeUiInteractionState,
  deps: NativeUiRenderDeps
): HTMLElement {
  const doc = resolveNodeDocument(block);
  const initialValues = createInitialUiState(data);
  const stateKeys = Object.keys(data.state);
  const controlIdByBind = new Map<string, string>();
  collectControlIdsByBind(data.body, controlIdByBind);

  const currentValues: UiStateValues = {};
  for (const key of stateKeys) {
    const decl = data.state[key];
    if (!decl) continue;
    const controlId = controlIdByBind.get(key);
    const hasSavedByKey = Object.hasOwn(saved.values, key);
    const hasSavedById = controlId !== undefined && Object.hasOwn(saved.byId, controlId);
    const rawSaved = hasSavedByKey
      ? saved.values[key]
      : hasSavedById
        ? saved.byId[controlId]
        : decl.value;
    const coerced = coerceUiStateValue(decl, rawSaved);
    currentValues[key] = coerced;
    saved.values[key] = coerced;
    if (controlId !== undefined) {
      saved.byId[controlId] = coerced;
    }
  }

  const stage = doc.createElement("section");
  stage.className = "biliscript-nw-stage biliscript-nw-ui";
  stage.setAttribute("aria-label", data.title || "交互卡片");

  const canQuote =
    stateKeys.length > 0 &&
    Boolean(widgetHost?.quoteWidgetState) &&
    (widgetHost?.canQuoteWidgetState ? widgetHost.canQuoteWidgetState() : true);

  const resetBtn = doc.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "biliscript-nw-btn biliscript-nw-ui-reset";
  resetBtn.hidden = true;
  resetBtn.append(createIconSpan(doc, RESET_ICON));
  const resetLabel = doc.createElement("span");
  resetLabel.textContent = "重置";
  resetBtn.append(resetLabel);

  const quoteBtn = canQuote ? doc.createElement("button") : null;
  if (quoteBtn) {
    quoteBtn.type = "button";
    quoteBtn.className = "biliscript-nw-btn biliscript-nw-ui-quote";
    quoteBtn.textContent = "引用当前参数";
    quoteBtn.addEventListener("click", () => {
      const snapshot = serializeUiStateSnapshot(data, currentValues);
      widgetHost?.quoteWidgetState?.(block, snapshot);
    });
  }

  if (data.title || data.subtitle || stateKeys.length > 0) {
    const header = doc.createElement("div");
    header.className = "biliscript-nw-header biliscript-nw-ui-header";

    const titleWrap = doc.createElement("div");
    titleWrap.className = "biliscript-nw-ui-title-block";

    const titleEl = doc.createElement("span");
    titleEl.className = "biliscript-nw-title";
    titleEl.textContent = data.title || "交互卡片";
    titleWrap.append(titleEl);

    if (data.subtitle) {
      const subtitleEl = doc.createElement("span");
      subtitleEl.className = "biliscript-nw-ui-subtitle";
      subtitleEl.textContent = data.subtitle;
      titleWrap.append(subtitleEl);
    }

    const actions = doc.createElement("div");
    actions.className = "biliscript-nw-actions";
    if (quoteBtn) actions.append(quoteBtn);
    if (stateKeys.length > 0) actions.append(resetBtn);

    header.append(titleWrap);
    if (actions.childNodes.length > 0) {
      header.append(actions);
    }
    stage.append(header);
  }

  const alertEl = doc.createElement("div");
  alertEl.className = "biliscript-nw-alert";
  alertEl.setAttribute("role", "alert");
  alertEl.hidden = true;
  stage.append(alertEl);

  const setAlert = (message: string): void => {
    alertEl.textContent = message;
    alertEl.hidden = !message;
  };

  const displayUpdaters: Array<() => void> = [];
  const controlSyncers: Array<() => void> = [];

  const updateDerivedViews = (): void => {
    for (const run of displayUpdaters) {
      run();
    }
    if (stateKeys.length > 0) {
      resetBtn.hidden = isUiStateEqual(currentValues, initialValues, stateKeys);
    }
  };

  const setBoundState = (bind: string, controlId: string, nextValue: UiStateValue): void => {
    const decl = data.state[bind];
    const coerced = decl ? coerceUiStateValue(decl, nextValue) : nextValue;
    currentValues[bind] = coerced;
    saved.values[bind] = coerced;
    saved.byId[controlId] = coerced;
    updateDerivedViews();
  };

  resetBtn.addEventListener("click", () => {
    setAlert("");
    for (const key of stateKeys) {
      const initial = initialValues[key];
      if (initial === undefined) continue;
      const cloned = Array.isArray(initial) ? [...initial] : initial;
      currentValues[key] = cloned;
      saved.values[key] = cloned;
      const controlId = controlIdByBind.get(key);
      if (controlId !== undefined) {
        saved.byId[controlId] = cloned;
      }
    }
    for (const sync of controlSyncers) {
      sync();
    }
    updateDerivedViews();
  });

  const renderNode = (node: UiNode): HTMLElement => {
    if (node.type === "stack") {
      const el = doc.createElement("div");
      el.className = "biliscript-nw-ui-stack";
      if (node.gap) el.dataset.gap = node.gap;
      for (const child of node.children) {
        el.append(renderNode(child));
      }
      return el;
    }

    if (node.type === "row") {
      const el = doc.createElement("div");
      el.className = "biliscript-nw-ui-row";
      if (node.gap) el.dataset.gap = node.gap;
      if (node.align) el.dataset.align = node.align;
      if (node.justify) el.dataset.justify = node.justify;
      if (node.wrap === false) el.dataset.wrap = "false";
      for (const child of node.children) {
        el.append(renderNode(child));
      }
      return el;
    }

    if (node.type === "grid") {
      const el = doc.createElement("div");
      el.className = "biliscript-nw-ui-grid";
      el.dataset.cols = String(node.columns ?? 2);
      if (node.gap) el.dataset.gap = node.gap;
      for (const child of node.children) {
        el.append(renderNode(child));
      }
      return el;
    }

    if (node.type === "section") {
      const el = doc.createElement("div");
      el.className = "biliscript-nw-ui-section";
      if (node.title || node.subtitle) {
        const head = doc.createElement("div");
        head.className = "biliscript-nw-ui-section-head";
        if (node.title) {
          const title = doc.createElement("div");
          title.className = "biliscript-nw-ui-section-title";
          title.textContent = node.title;
          head.append(title);
        }
        if (node.subtitle) {
          const sub = doc.createElement("div");
          sub.className = "biliscript-nw-ui-section-subtitle";
          sub.textContent = node.subtitle;
          head.append(sub);
        }
        el.append(head);
      }
      const body = doc.createElement("div");
      body.className = "biliscript-nw-ui-section-body";
      for (const child of node.children) {
        body.append(renderNode(child));
      }
      el.append(body);
      return el;
    }

    if (node.type === "text") {
      const p = doc.createElement("p");
      p.className = "biliscript-nw-ui-text";
      if (node.tone) p.dataset.tone = node.tone;
      if (node.emphasis) p.dataset.emphasis = node.emphasis;
      const update = (): void => {
        p.textContent = resolveDisplayText(node.expr, node.content, currentValues);
      };
      displayUpdaters.push(update);
      update();
      return p;
    }

    if (node.type === "metric") {
      const card = doc.createElement("div");
      card.className = "biliscript-nw-ui-metric";
      if (node.tone) card.dataset.tone = node.tone;

      const labelEl = doc.createElement("div");
      labelEl.className = "biliscript-nw-ui-metric-label";
      labelEl.textContent = node.label;

      const valueEl = doc.createElement("div");
      valueEl.className = "biliscript-nw-ui-metric-value";

      const deltaEl = node.delta || node.deltaExpr ? doc.createElement("div") : null;
      if (deltaEl) {
        deltaEl.className = "biliscript-nw-ui-metric-delta";
      }

      const update = (): void => {
        if (node.expr) {
          const res = evaluateUiExpression(node.expr, currentValues);
          if (!res.ok) {
            valueEl.textContent = UI_EXPR_FALLBACK;
          } else if (typeof res.value === "number") {
            valueEl.textContent = formatUiNumber(res.value, {
              format: node.format,
              decimals: node.decimals,
              unit: node.unit
            });
          } else {
            valueEl.textContent = node.unit ? `${res.display} ${node.unit}` : res.display;
          }
        } else if (typeof node.value === "number") {
          valueEl.textContent = formatUiNumber(node.value, {
            format: node.format,
            decimals: node.decimals,
            unit: node.unit
          });
        } else {
          const rawText = interpolateUiTemplate(String(node.value ?? ""), currentValues);
          valueEl.textContent = node.unit && rawText ? `${rawText} ${node.unit}` : rawText;
        }
        if (deltaEl) {
          deltaEl.textContent = resolveDisplayText(node.deltaExpr, node.delta ?? "", currentValues);
        }
      };

      displayUpdaters.push(update);
      update();
      card.append(labelEl, valueEl);
      if (deltaEl) card.append(deltaEl);
      return card;
    }

    if (node.type === "table") {
      const wrap = doc.createElement("div");
      wrap.className = "biliscript-nw-ui-table-wrap";
      const table = doc.createElement("table");
      table.className = "biliscript-nw-ui-table";

      const thead = doc.createElement("thead");
      const headRow = doc.createElement("tr");
      for (const col of node.columns) {
        const th = doc.createElement("th");
        th.scope = "col";
        th.textContent = col;
        headRow.append(th);
      }
      thead.append(headRow);
      table.append(thead);

      const tbody = doc.createElement("tbody");
      for (const row of node.rows) {
        const tr = doc.createElement("tr");
        for (const cell of row) {
          const td = doc.createElement("td");
          if (cell.tone) td.dataset.tone = cell.tone;
          if (cell.expr || (cell.text && cell.text.includes("{{"))) {
            const update = (): void => {
              td.textContent = resolveDisplayText(cell.expr, cell.text ?? "", currentValues);
            };
            displayUpdaters.push(update);
            update();
          } else {
            td.textContent = cell.text ?? "";
          }
          tr.append(td);
        }
        tbody.append(tr);
      }
      table.append(tbody);
      wrap.append(table);
      return wrap;
    }

    if (node.type === "badge") {
      const span = doc.createElement("span");
      span.className = "biliscript-nw-ui-badge";
      span.dataset.tone = node.tone ?? "neutral";
      const update = (): void => {
        span.textContent = resolveDisplayText(node.expr, node.label, currentValues);
      };
      displayUpdaters.push(update);
      update();
      return span;
    }

    if (node.type === "progress") {
      const wrap = doc.createElement("div");
      wrap.className = "biliscript-nw-ui-progress";
      if (node.tone) wrap.dataset.tone = node.tone;

      const head = doc.createElement("div");
      head.className = "biliscript-nw-ui-progress-head";
      const labelEl = doc.createElement("span");
      labelEl.className = "biliscript-nw-ui-progress-label";
      labelEl.textContent = node.label ?? "";
      const readoutEl = doc.createElement("span");
      readoutEl.className = "biliscript-nw-ui-progress-value";
      head.append(labelEl, readoutEl);

      const track = doc.createElement("div");
      track.className = "biliscript-nw-ui-progress-track";
      track.setAttribute("role", "progressbar");
      track.setAttribute("aria-valuemin", "0");
      if (node.label) track.setAttribute("aria-label", node.label);

      const fill = doc.createElement("div");
      fill.className = "biliscript-nw-ui-progress-fill";
      track.append(fill);

      const update = (): void => {
        let currentNum: number | null = null;
        if (node.expr) {
          const res = evaluateUiExpression(node.expr, currentValues);
          if (res.ok) {
            if (typeof res.value === "number") currentNum = res.value;
            else if (Array.isArray(res.value)) currentNum = res.value.length;
            else if (typeof res.value === "boolean") currentNum = res.value ? 1 : 0;
          }
        } else if (typeof node.value === "number") {
          currentNum = node.value;
        }

        let maxNum: number | null = node.max ?? 100;
        if (node.maxExpr) {
          const maxRes = evaluateUiExpression(node.maxExpr, currentValues);
          if (maxRes.ok && typeof maxRes.value === "number" && maxRes.value > 0) {
            maxNum = maxRes.value;
          } else {
            maxNum = null;
          }
        }

        if (currentNum === null || maxNum === null || !(maxNum > 0)) {
          fill.style.width = "0%";
          track.setAttribute("aria-valuemax", "100");
          track.setAttribute("aria-valuenow", "0");
          readoutEl.textContent = UI_EXPR_FALLBACK;
          return;
        }

        const ratio = Math.min(1, Math.max(0, currentNum / maxNum));
        const pct = Math.round(ratio * 100);
        fill.style.width = `${pct}%`;
        track.setAttribute("aria-valuemax", String(maxNum));
        track.setAttribute("aria-valuenow", String(currentNum));
        if (node.showPercent === false || node.unit) {
          const curStr = formatUiNumber(currentNum, { unit: node.unit });
          const maxStr = formatUiNumber(maxNum, { unit: node.unit });
          readoutEl.textContent = `${curStr} / ${maxStr}`;
        } else {
          readoutEl.textContent = `${pct}%`;
        }
      };

      displayUpdaters.push(update);
      update();
      wrap.append(head, track);
      return wrap;
    }

    if (node.type === "timestamp") {
      const clock = formatPlayerClock(node.seconds);
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "biliscript-nw-ts-btn biliscript-nw-ui-ts";
      btn.setAttribute("data-timestamp-seconds", String(node.seconds));
      btn.setAttribute(
        "aria-label",
        node.label ? `跳转到 ${clock}：${node.label}` : `跳转到视频 ${clock}`
      );
      btn.append(createIconSpan(doc, PLAY_ICON));
      const textSpan = doc.createElement("span");
      textSpan.textContent = node.label ? `${clock} · ${node.label}` : clock;
      btn.append(textSpan);
      const outOfRange = deps.applyTimestampRangeGuard(btn, node.seconds);
      btn.addEventListener("click", async () => {
        if (outOfRange || deps.getOutOfRangeLimit(node.seconds) !== null) {
          return;
        }
        setAlert("");
        const err = await deps.seek(node.seconds);
        if (err) {
          setAlert(err);
        }
      });
      return btn;
    }

    if (node.type === "slider") {
      const field = doc.createElement("div");
      field.className = "biliscript-nw-ui-field biliscript-nw-ui-slider";
      const inputId = `biliscript-ui-f-${++nextUiFieldSeq}`;

      const head = doc.createElement("div");
      head.className = "biliscript-nw-ui-field-head";
      const labelEl = doc.createElement("label");
      labelEl.className = "biliscript-nw-ui-field-label";
      labelEl.htmlFor = inputId;
      labelEl.textContent = node.label;

      const valueEl = doc.createElement("span");
      valueEl.className = "biliscript-nw-ui-field-value";
      head.append(labelEl, valueEl);

      const input = doc.createElement("input");
      input.id = inputId;
      input.type = "range";
      input.className = "biliscript-nw-ui-range";
      input.min = String(node.min);
      input.max = String(node.max);
      input.step = String(node.step);
      input.dataset.uiId = node.id;
      input.dataset.uiBind = node.bind;

      const syncControl = (): void => {
        const val = currentValues[node.bind];
        const num = typeof val === "number" ? val : node.min;
        input.value = String(num);
        valueEl.textContent = formatUiNumber(num, { unit: node.unit });
      };

      const onInput = (): void => {
        const nextNum = Number(input.value);
        if (!Number.isFinite(nextNum)) return;
        valueEl.textContent = formatUiNumber(nextNum, { unit: node.unit });
        setBoundState(node.bind, node.id, nextNum);
      };

      input.addEventListener("input", onInput);
      input.addEventListener("change", onInput);
      controlSyncers.push(syncControl);
      syncControl();

      field.append(head, input);
      return field;
    }

    if (node.type === "toggle") {
      const row = doc.createElement("div");
      row.className = "biliscript-nw-ui-toggle-row";
      const labelId = `biliscript-ui-t-${++nextUiFieldSeq}`;

      const copy = doc.createElement("div");
      copy.className = "biliscript-nw-ui-toggle-copy";
      const labelEl = doc.createElement("span");
      labelEl.id = labelId;
      labelEl.className = "biliscript-nw-ui-field-label";
      labelEl.textContent = node.label;
      copy.append(labelEl);
      if (node.description) {
        const desc = doc.createElement("span");
        desc.className = "biliscript-nw-ui-toggle-desc";
        desc.textContent = node.description;
        copy.append(desc);
      }

      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "biliscript-nw-ui-switch";
      btn.setAttribute("role", "switch");
      btn.setAttribute("aria-labelledby", labelId);
      btn.dataset.uiId = node.id;
      btn.dataset.uiBind = node.bind;

      const thumb = doc.createElement("span");
      thumb.className = "biliscript-nw-ui-switch-thumb";
      thumb.setAttribute("aria-hidden", "true");
      btn.append(thumb);

      const syncControl = (): void => {
        const checked = currentValues[node.bind] === true;
        btn.setAttribute("aria-checked", checked ? "true" : "false");
        btn.classList.toggle("is-checked", checked);
      };

      btn.addEventListener("click", () => {
        const nextChecked = currentValues[node.bind] !== true;
        setBoundState(node.bind, node.id, nextChecked);
        syncControl();
      });

      controlSyncers.push(syncControl);
      syncControl();
      row.append(copy, btn);
      return row;
    }

    if (node.type === "select") {
      const field = doc.createElement("div");
      field.className = "biliscript-nw-ui-field biliscript-nw-ui-select-field";
      const selectId = `biliscript-ui-s-${++nextUiFieldSeq}`;

      const labelEl = doc.createElement("label");
      labelEl.className = "biliscript-nw-ui-field-label";
      labelEl.htmlFor = selectId;
      labelEl.textContent = node.label;

      const select = doc.createElement("select");
      select.id = selectId;
      select.dataset.uiId = node.id;
      select.dataset.uiBind = node.bind;

      for (const opt of node.options) {
        const optionEl = doc.createElement("option");
        optionEl.value = opt.value;
        optionEl.textContent = opt.label;
        select.append(optionEl);
      }

      const syncControl = (): void => {
        const val = currentValues[node.bind];
        if (typeof val === "string") {
          setCustomSelectValue(select, val);
        }
      };

      select.addEventListener("change", () => {
        setBoundState(node.bind, node.id, select.value);
      });

      controlSyncers.push(syncControl);
      syncControl();
      field.append(labelEl, select);
      initCustomSelect(select);
      return field;
    }

    const fieldset = doc.createElement("fieldset");
    fieldset.className = "biliscript-nw-ui-checklist";
    fieldset.dataset.uiId = node.id;
    fieldset.dataset.uiBind = node.bind;

    const head = doc.createElement("div");
    head.className = "biliscript-nw-ui-field-head";
    if (node.label) {
      const legend = doc.createElement("legend");
      legend.className = "biliscript-nw-ui-field-label";
      legend.textContent = node.label;
      head.append(legend);
    }
    const countEl = doc.createElement("span");
    countEl.className = "biliscript-nw-meta biliscript-nw-ui-check-count";
    head.append(countEl);
    fieldset.append(head);

    const list = doc.createElement("div");
    list.className = "biliscript-nw-ui-check-list";
    const checkboxes: Array<{ id: string; input: HTMLInputElement; row: HTMLLabelElement }> = [];

    for (const item of node.items) {
      const itemLabel = doc.createElement("label");
      itemLabel.className = "biliscript-nw-ui-check-item";

      const checkbox = doc.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "biliscript-nw-ui-checkbox";
      checkbox.value = item.id;
      checkbox.dataset.uiItemId = item.id;

      const copy = doc.createElement("span");
      copy.className = "biliscript-nw-ui-check-copy";
      const text = doc.createElement("span");
      text.className = "biliscript-nw-ui-check-label";
      text.textContent = item.label;
      copy.append(text);

      if (item.detail) {
        const detail = doc.createElement("span");
        detail.className = "biliscript-nw-ui-check-detail";
        detail.textContent = item.detail;
        copy.append(detail);
      }

      checkbox.addEventListener("change", () => {
        const checkedIds = checkboxes
          .filter((entry) => entry.input.checked)
          .map((entry) => entry.id);
        setBoundState(node.bind, node.id, checkedIds);
        syncControl();
      });

      itemLabel.append(checkbox, copy);
      list.append(itemLabel);
      checkboxes.push({ id: item.id, input: checkbox, row: itemLabel });
    }

    const syncControl = (): void => {
      const raw = currentValues[node.bind];
      const checkedSet = new Set(Array.isArray(raw) ? raw : []);
      for (const entry of checkboxes) {
        const isChecked = checkedSet.has(entry.id);
        entry.input.checked = isChecked;
        entry.row.classList.toggle("is-checked", isChecked);
      }
      countEl.textContent = `${checkedSet.size} / ${node.items.length}`;
    };

    controlSyncers.push(syncControl);
    syncControl();
    fieldset.append(list);
    return fieldset;
  };

  const bodyEl = doc.createElement("div");
  bodyEl.className = "biliscript-nw-ui-body";
  for (const node of data.body) {
    bodyEl.append(renderNode(node));
  }
  stage.append(bodyEl);
  updateDerivedViews();

  return stage;
}
