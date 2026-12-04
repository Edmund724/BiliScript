import { DEFAULT_AI_SYSTEM_PROMPT } from "../../core/default-prompts.js";
import { isDefaultNoteTemplate } from "../../notes/template-defaults.js";
import { onReaderSettingsClosed } from "../../reader/settings-mode.js";
import { parseSubtitleGlossary } from "../../shared/subtitle-glossary.js";
import type { SettingsElements } from "./elements.js";

export type SettingsCollapsibleId =
  | "system-prompt"
  | "subtitle-glossary"
  | "note-export-template";

export interface SettingsCollapsibleStatus {
  readonly text: string;
  readonly modified: boolean;
}

export interface SettingsCollapsiblesController {
  isExpanded: (id: SettingsCollapsibleId) => boolean;
  setExpanded: (id: SettingsCollapsibleId, expanded: boolean) => void;
  toggle: (id: SettingsCollapsibleId) => boolean;
  collapseAll: () => void;
  syncStatuses: () => void;
  dispose: () => void;
}

interface CollapsibleBinding {
  readonly id: SettingsCollapsibleId;
  readonly trigger: HTMLButtonElement;
  readonly statusEl: HTMLElement;
  readonly body: HTMLElement;
  readonly computeStatus: () => SettingsCollapsibleStatus;
}

export function deriveSystemPromptStatus(value: string): SettingsCollapsibleStatus {
  const isDefault = value.trim() === DEFAULT_AI_SYSTEM_PROMPT.trim();
  return {
    text: isDefault ? "默认" : "已修改",
    modified: !isDefault
  };
}

export function deriveSubtitleGlossaryStatus(value: string): SettingsCollapsibleStatus {
  const count = parseSubtitleGlossary(value).length;
  if (count > 0) {
    return {
      text: `已设 ${count} 条`,
      modified: true
    };
  }
  return {
    text: "未设置",
    modified: false
  };
}

export function deriveNoteExportTemplateStatus(value: string): SettingsCollapsibleStatus {
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  const isDefault = isDefaultNoteTemplate(normalized);
  return {
    text: isDefault ? "默认" : "已修改",
    modified: !isDefault
  };
}

export function bindSettingsCollapsibles(
  elements: Pick<
    SettingsElements,
    | "aiSystemPrompt"
    | "aiSystemPromptToggle"
    | "aiSystemPromptStatus"
    | "aiSystemPromptBody"
    | "subtitleTranslateGlossary"
    | "subtitleTranslateGlossaryToggle"
    | "subtitleTranslateGlossaryStatus"
    | "subtitleTranslateGlossaryBody"
    | "noteExportTemplate"
    | "noteExportTemplateToggle"
    | "noteExportTemplateStatus"
    | "noteExportTemplateBody"
  >
): SettingsCollapsiblesController {
  const expandedIds = new Set<SettingsCollapsibleId>();
  const bindings: readonly CollapsibleBinding[] = [
    {
      id: "system-prompt",
      trigger: elements.aiSystemPromptToggle,
      statusEl: elements.aiSystemPromptStatus,
      body: elements.aiSystemPromptBody,
      computeStatus: () => deriveSystemPromptStatus(elements.aiSystemPrompt.value)
    },
    {
      id: "subtitle-glossary",
      trigger: elements.subtitleTranslateGlossaryToggle,
      statusEl: elements.subtitleTranslateGlossaryStatus,
      body: elements.subtitleTranslateGlossaryBody,
      computeStatus: () => deriveSubtitleGlossaryStatus(elements.subtitleTranslateGlossary.value)
    },
    {
      id: "note-export-template",
      trigger: elements.noteExportTemplateToggle,
      statusEl: elements.noteExportTemplateStatus,
      body: elements.noteExportTemplateBody,
      computeStatus: () => deriveNoteExportTemplateStatus(elements.noteExportTemplate.value)
    }
  ];

  const byId = new Map<SettingsCollapsibleId, CollapsibleBinding>(
    bindings.map((binding) => [binding.id, binding])
  );

  function applyExpanded(binding: CollapsibleBinding, expanded: boolean): void {
    binding.trigger.setAttribute("aria-expanded", expanded ? "true" : "false");
    binding.body.hidden = !expanded;
    const card = binding.trigger.closest<HTMLElement>("[data-settings-collapsible]");
    if (card) {
      card.dataset.expanded = expanded ? "true" : "false";
    }
  }

  function setExpanded(id: SettingsCollapsibleId, expanded: boolean): void {
    const binding = byId.get(id);
    if (!binding) return;
    if (expanded) {
      expandedIds.add(id);
    } else {
      expandedIds.delete(id);
    }
    applyExpanded(binding, expanded);
  }

  function toggle(id: SettingsCollapsibleId): boolean {
    const next = !expandedIds.has(id);
    setExpanded(id, next);
    return next;
  }

  function collapseAll(): void {
    expandedIds.clear();
    for (const binding of bindings) {
      applyExpanded(binding, false);
    }
  }

  function syncStatuses(): void {
    for (const binding of bindings) {
      const status = binding.computeStatus();
      binding.statusEl.textContent = status.text;
      binding.statusEl.dataset.modified = status.modified ? "true" : "false";
    }
  }

  const listeners: Array<{ trigger: HTMLButtonElement; onClick: () => void }> = [];
  for (const binding of bindings) {
    applyExpanded(binding, false);
    const onClick = () => {
      toggle(binding.id);
    };
    binding.trigger.addEventListener("click", onClick);
    listeners.push({ trigger: binding.trigger, onClick });
  }
  syncStatuses();

  const unsubscribeClosed = onReaderSettingsClosed(() => {
    collapseAll();
  });

  return {
    isExpanded: (id) => expandedIds.has(id),
    setExpanded,
    toggle,
    collapseAll,
    syncStatuses,
    dispose(): void {
      unsubscribeClosed();
      for (const { trigger, onClick } of listeners) {
        trigger.removeEventListener("click", onClick);
      }
      listeners.length = 0;
      expandedIds.clear();
    }
  };
}
