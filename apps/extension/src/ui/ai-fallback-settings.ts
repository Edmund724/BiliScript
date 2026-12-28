import { buildModelChoices, buildModelOptionValue } from "@biliscript/core/shared/selected-provider";
import type { ProviderRowItem } from "@biliscript/reader/ui/provider-row";
import { wireProviderRowDrag } from "@biliscript/reader/ui/provider-row-drag";
import { initToggleSwitch, syncToggleSwitch } from "@biliscript/reader/ui/toggle-switch";
import { SETTINGS_PANEL_DOM_IDS } from "@biliscript/reader/ui/settings/dom-ids";
import {
  AI_COOLDOWNS_KEY,
  AI_FALLBACK_PREFS_KEY,
  aiCooldownKey,
  fallbackBaseUrl,
  loadAiFallbackPrefs,
  normalizeAiFallbackPrefs,
  saveAiFallbackPrefs,
  type AiFallbackPrefs,
  type AiFallbackTarget
} from "../core/ai-fallback-prefs.js";
import { watchProviderCooldowns } from "./provider-cooldowns.js";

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
  const list = card?.querySelector<HTMLElement>(".biliscript-fallback-models");
  const selectedList = list?.querySelector<HTMLElement>(".biliscript-fallback-selected");
  const available = list?.querySelector<HTMLElement>(".biliscript-fallback-available");
  const grip = card?.querySelector<HTMLTemplateElement>(".biliscript-fallback-grip")?.content;
  const upgrade = card?.querySelector<HTMLButtonElement>(".biliscript-fallback-upgrade");
  const legacy = card?.querySelector<HTMLElement>(".biliscript-fallback-legacy");
  if (!toggle || !list || !selectedList || !available || !upgrade || !legacy) return null;

  const cooldowns = watchProviderCooldowns(AI_COOLDOWNS_KEY);
  let disposed = false;
  let providers: readonly ProviderRowItem[] = [];
  let selected: ModelChoice[] = [];
  let committed: AiFallbackPrefs | undefined;
  let prefs: AiFallbackPrefs | undefined;
  let writes = Promise.resolve();

  function persist(next: AiFallbackPrefs, focus?: ModelChoice): void {
    prefs = next;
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

  function saveSelection(focus?: ModelChoice): void {
    if (!prefs) return;
    persist({ ...prefs, targets: selected.map(item => item.target) }, focus);
    if (focus) paint(focus);
  }

  const releaseDrag = wireProviderRowDrag(selectedList, {
    onCommit(ids) {
      const choices = new Map(selected.map(choice => [choiceId(choice), choice]));
      const ordered = ids.flatMap(id => choices.get(id) ?? []);
      if (ordered.length !== selected.length) return;
      selected = ordered;
      saveSelection();
    }
  });

  function choiceId({ target }: ModelChoice): string {
    return buildModelOptionValue(target.providerId, target.model);
  }

  function renderChoice(choice: ModelChoice, checked: boolean): HTMLElement {
    const doc = root.ownerDocument;
    const row = doc.createElement("div");
    row.className = "biliscript-fallback-model";
    row.dataset.providerId = choiceId(choice);
    const label = doc.createElement("label");
    label.className = "biliscript-set-check";
    const checkbox = doc.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = checked;
    label.append(checkbox, choice.label);
    row.append(label);

    checkbox.addEventListener("change", () => {
      selected = checkbox.checked ? [...selected, choice] : selected.filter(item => item !== choice);
      saveSelection(choice);
    });
    if (!checkbox.checked || selected.length < 2) return row;
    const button = doc.createElement("button");
    button.className = "provider-row-drag-handle";
    button.type = "button";
    button.title = "拖拽或按上下方向键调整备用模型顺序";
    button.setAttribute("aria-label", `调整 ${choice.label} 顺序`);
    if (grip) button.append(grip.cloneNode(true));
    row.append(button);
    return row;
  }

  const paint = (focus?: ModelChoice): void => {
    if (disposed || !prefs) return;
    toggle.disabled = false;
    if (toggle.checked !== prefs.enabled) {
      toggle.checked = prefs.enabled;
      syncToggleSwitch(toggle);
    }
    upgrade.hidden = !prefs.enabled || prefs.expanded === true;
    legacy.hidden = upgrade.hidden;
    list.hidden = !prefs.enabled;
    selected = [];
    selectedList.replaceChildren();
    available.replaceChildren();
    if (!prefs.enabled) {
      cooldowns.render(new Map());
      return;
    }
    const remaining = modelChoices(providers);
    if (!remaining.size) {
      const empty = root.ownerDocument.createElement("p");
      empty.className = "biliscript-set-hint";
      empty.textContent = "暂无可选模型，请先添加并启用 AI 平台。";
      available.append(empty);
      cooldowns.render(new Map());
      return;
    }
    for (const { providerId, model, baseUrl } of prefs.targets) {
      const key = buildModelOptionValue(providerId, model);
      const choice = remaining.get(key);
      if (choice?.target.baseUrl !== baseUrl) continue;
      remaining.delete(key);
      selected.push(choice);
    }
    const keys = new Map<HTMLElement, string>();
    for (const choice of [...selected, ...remaining.values()]) {
      const checked = !remaining.has(choiceId(choice));
      const row = renderChoice(choice, checked);
      (checked ? selectedList : available).append(row);
      if (prefs.expanded) keys.set(row, aiCooldownKey(choice.target));
      if (focus && choiceId(focus) === choiceId(choice)) row.querySelector("input")?.focus();
    }
    cooldowns.render(keys);
  };

  const changeEnabled = () => {
    if (!prefs) return;
    persist({ enabled: toggle.checked, targets: prefs.targets, ...(toggle.checked ? { expanded: true } : {}) });
    paint();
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
  upgrade.addEventListener("click", changeEnabled);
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
      upgrade.removeEventListener("click", changeEnabled);
      releaseDrag();
      cooldowns.dispose();
      selectedList.replaceChildren();
      available.replaceChildren();
    }
  };
}
