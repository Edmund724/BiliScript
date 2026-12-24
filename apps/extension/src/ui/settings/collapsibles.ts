import { DEFAULT_AI_SYSTEM_PROMPT } from "@biliscript/core/settings/default-prompts";
import { isDefaultNoteTemplate } from "@biliscript/core/notes/template-defaults";
import { onReaderSettingsClosed } from "../../reader/settings-mode.js";
import { safeRemoveListener } from "@biliscript/reader/shared/cross-doc";
import { parseSubtitleGlossary } from "@biliscript/core/shared/subtitle-glossary";
import {
  createCollapsibleController,
  type CollapsibleController
} from "@biliscript/reader/ui/collapsible-motion";
import type { SettingsElements } from "./elements.js";

export type SettingsCollapsibleId =
  | "system-prompt"
  | "subtitle-glossary"
  | "note-export-template"
  | "about-license";

export interface SettingsCollapsibleStatus {
  readonly text: string;
  readonly modified: boolean;
}

export interface SettingsCollapsiblesController {
  isExpanded: (id: SettingsCollapsibleId) => boolean;
  setExpanded: (id: SettingsCollapsibleId, expanded: boolean) => void;
  toggle: (id: SettingsCollapsibleId) => boolean;
  collapseAll: () => void;
  syncStatuses: (id?: SettingsCollapsibleId) => void;
  dispose: () => void;
}

interface CollapsibleBinding {
  readonly id: SettingsCollapsibleId;
  readonly trigger: HTMLButtonElement;
  readonly statusEl: HTMLElement;
  readonly body: HTMLElement;
  readonly controller: CollapsibleController;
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

function createBinding(
  id: SettingsCollapsibleId,
  trigger: HTMLButtonElement,
  statusEl: HTMLElement,
  body: HTMLElement,
  computeStatus: () => SettingsCollapsibleStatus
): CollapsibleBinding {
  const controller = createCollapsibleController({
    container: trigger.closest<HTMLElement>("[data-settings-collapsible]"),
    trigger,
    body,
    initialExpanded: false
  });
  return {
    id,
    trigger,
    statusEl,
    body,
    controller,
    computeStatus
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
    | "aboutLicenseToggle"
    | "aboutLicenseStatus"
    | "aboutLicenseBody"
  >
): SettingsCollapsiblesController {
  const bindings: readonly CollapsibleBinding[] = [
    createBinding(
      "system-prompt",
      elements.aiSystemPromptToggle,
      elements.aiSystemPromptStatus,
      elements.aiSystemPromptBody,
      () => deriveSystemPromptStatus(elements.aiSystemPrompt.value)
    ),
    createBinding(
      "subtitle-glossary",
      elements.subtitleTranslateGlossaryToggle,
      elements.subtitleTranslateGlossaryStatus,
      elements.subtitleTranslateGlossaryBody,
      () => deriveSubtitleGlossaryStatus(elements.subtitleTranslateGlossary.value)
    ),
    createBinding(
      "note-export-template",
      elements.noteExportTemplateToggle,
      elements.noteExportTemplateStatus,
      elements.noteExportTemplateBody,
      () => deriveNoteExportTemplateStatus(elements.noteExportTemplate.value)
    ),
    createBinding(
      "about-license",
      elements.aboutLicenseToggle,
      elements.aboutLicenseStatus,
      elements.aboutLicenseBody,
      () => ({ text: "MITNC-1.0", modified: false })
    )
  ];

  const byId = new Map<SettingsCollapsibleId, CollapsibleBinding>(
    bindings.map((binding) => [binding.id, binding])
  );

  function isExpanded(id: SettingsCollapsibleId): boolean {
    return byId.get(id)?.controller.isExpanded() ?? false;
  }

  function setExpanded(id: SettingsCollapsibleId, expanded: boolean): void {
    const binding = byId.get(id);
    if (!binding) return;
    binding.controller.setExpanded(expanded);
  }

  function toggle(id: SettingsCollapsibleId): boolean {
    const binding = byId.get(id);
    if (!binding) return false;
    return binding.controller.toggle();
  }

  function collapseAll(): void {
    for (const binding of bindings) {
      binding.controller.setExpanded(false, { immediate: true });
    }
  }

  function syncStatuses(id?: SettingsCollapsibleId): void {
    for (const binding of bindings) {
      if (id && binding.id !== id) continue;
      const status = binding.computeStatus();
      binding.statusEl.textContent = status.text;
      binding.statusEl.dataset.modified = status.modified ? "true" : "false";
    }
  }

  const listeners: Array<{ trigger: HTMLButtonElement; onClick: () => void }> = [];
  for (const binding of bindings) {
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
    isExpanded,
    setExpanded,
    toggle,
    collapseAll,
    syncStatuses,
    dispose(): void {
      unsubscribeClosed();
      for (const { trigger, onClick } of listeners) {
        safeRemoveListener(trigger, "click", onClick);
      }
      listeners.length = 0;
      for (const binding of bindings) {
        binding.controller.destroy();
      }
    }
  };
}
