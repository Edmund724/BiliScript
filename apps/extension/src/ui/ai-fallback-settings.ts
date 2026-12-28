import { buildModelChoices, buildModelOptionValue } from "@biliscript/core/shared/selected-provider";
import type { ProviderRowItem } from "@biliscript/reader/ui/provider-row";
import { initToggleSwitch, syncToggleSwitch } from "@biliscript/reader/ui/toggle-switch";
import { SETTINGS_PANEL_DOM_IDS } from "@biliscript/reader/ui/settings/dom-ids";
import {
  AI_FALLBACK_PREFS_KEY,
  fallbackBaseUrl,
  loadAiFallbackPrefs,
  normalizeAiFallbackPrefs,
  saveAiFallbackPrefs,
  type AiFallbackPrefs,
  type AiFallbackTarget
} from "../core/ai-fallback-prefs.js";

interface ModelChoice {
  label: string;
  target: AiFallbackTarget;
}

function modelChoices(providers: readonly ProviderRowItem[]): Map<string, ModelChoice> {
  const choices = new Map<string, ModelChoice>();
  for (const { provider, providerId, label, models } of buildModelChoices(providers, "chat")) {
    const baseUrl = fallbackBaseUrl(provider.baseUrl);
    if (!baseUrl) continue;
    for (const model of models) {
      choices.set(buildModelOptionValue(providerId, model), {
        label: `${label || providerId} / ${model}`,
        target: { providerId, model, baseUrl }
      });
    }
  }
  return choices;
}

export function createAiFallbackSettings({ root, reportStatus }: {
  root: HTMLElement;
  reportStatus: (message: string, isError?: boolean) => void;
}) {
  const toggle = root.querySelector<HTMLInputElement>(`#${SETTINGS_PANEL_DOM_IDS.aiRateLimitFallback}`);
  const card = toggle?.closest<HTMLElement>(".biliscript-set-card");
  const details = card?.querySelector<HTMLElement>(".biliscript-set-row-stack");
  const list = card?.querySelector<HTMLElement>(".biliscript-fallback-models");
  const arrow = card?.querySelector<HTMLTemplateElement>(".biliscript-fallback-arrow")?.content;
  if (!toggle || !details || !list) return null;

  let disposed = false;
  let providers: readonly ProviderRowItem[] = [];
  let committed: AiFallbackPrefs | undefined;
  let prefs: AiFallbackPrefs | undefined;
  let writes = Promise.resolve();

  function save(next: AiFallbackPrefs, focus?: ModelChoice): void {
    prefs = next;
    paint(focus);
    writes = writes.then(async () => {
      try {
        await saveAiFallbackPrefs(next);
        committed = next;
      } catch {
        if (disposed || prefs !== next) return;
        prefs = committed;
        paint(focus);
        reportStatus("备用模型设置保存失败，请重试", true);
      }
    });
  }

  function renderChoice(choice: ModelChoice, selected: ModelChoice[], index: number): HTMLElement {
    const doc = root.ownerDocument;
    const row = doc.createElement("div");
    const label = doc.createElement("label");
    label.className = "biliscript-set-check";
    const checkbox = doc.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = index < selected.length;
    label.append(checkbox, choice.label);
    row.append(label);

    const saveSelection = (items: ModelChoice[]) => {
      save({ enabled: true, targets: items.map((item) => item.target) }, choice);
    };
    checkbox.addEventListener("change", () => {
      saveSelection(checkbox.checked ? [...selected, choice] : selected.filter((item) => item !== choice));
    });
    if (!checkbox.checked || selected.length < 2) return row;
    for (const step of [-1, 1]) {
      const button = doc.createElement("button");
      button.className = "biliscript-slider-reset-btn";
      button.type = "button";
      button.title = step === -1 ? "上移" : "下移";
      button.setAttribute("aria-label", `${button.title} ${choice.label}`);
      if (arrow) button.append(arrow.cloneNode(true));
      button.disabled = !selected[index + step];
      button.addEventListener("click", () => {
        const reordered = selected.slice();
        reordered.splice(index, 1);
        reordered.splice(index + step, 0, choice);
        saveSelection(reordered);
      });
      row.append(button);
    }
    return row;
  }

  function paint(focus?: ModelChoice): void {
    if (disposed || !prefs || !toggle || !details || !list) return;
    toggle.disabled = false;
    if (toggle.checked !== prefs.enabled) {
      toggle.checked = prefs.enabled;
      syncToggleSwitch(toggle);
    }
    details.hidden = !prefs.enabled;
    if (!prefs.enabled) {
      list.replaceChildren();
      return;
    }
    const remaining = modelChoices(providers);
    if (!remaining.size) {
      const empty = root.ownerDocument.createElement("p");
      empty.className = "biliscript-set-hint";
      empty.textContent = "暂无可选模型，请先添加并启用 AI 平台。";
      list.replaceChildren(empty);
      return;
    }
    const selected: ModelChoice[] = [];
    for (const { providerId, model, baseUrl } of prefs.targets) {
      const key = buildModelOptionValue(providerId, model);
      const choice = remaining.get(key);
      if (choice?.target.baseUrl !== baseUrl) continue;
      remaining.delete(key);
      selected.push(choice);
    }
    const ordered = [...selected, ...remaining.values()];
    const rows = ordered.map((choice, index) => renderChoice(choice, selected, index));
    list.replaceChildren(...rows);
    if (focus) {
      const index = ordered.findIndex(({ target }) =>
        target.providerId === focus.target.providerId && target.model === focus.target.model);
      rows[index]?.querySelector("input")?.focus();
    }
  }

  const changeEnabled = () => {
    if (prefs) save({ ...prefs, enabled: toggle.checked });
  };
  const apply = (next: AiFallbackPrefs) => {
    committed = prefs = next;
    paint();
  };
  const storageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    const change = changes[AI_FALLBACK_PREFS_KEY];
    if (area !== "local" || !change || prefs !== committed) return;
    const next = normalizeAiFallbackPrefs(change.newValue);
    if (JSON.stringify(prefs) !== JSON.stringify(next)) apply(next);
  };

  initToggleSwitch(toggle);
  toggle.addEventListener("change", changeEnabled);
  const storage = typeof chrome === "undefined" ? undefined : chrome.storage;
  storage?.onChanged?.addListener(storageChanged);
  void loadAiFallbackPrefs().then((stored) => {
    if (!prefs) apply(stored);
  });

  return {
    render(rows: readonly ProviderRowItem[]) {
      providers = rows;
      paint();
    },
    dispose() {
      disposed = true;
      storage?.onChanged?.removeListener(storageChanged);
      toggle.removeEventListener("change", changeEnabled);
      list.replaceChildren();
    }
  };
}
