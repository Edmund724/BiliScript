import { usesAiCredentialReference } from "../core/ai-credential-reference.js";
import { BUILTIN_OFFLINE_ASR_MODEL_ID } from "../core/presets.js";
import { activeById } from "../shared/active-host.js";
import { isElementNode } from "../shared/cross-doc.js";
import { readErrorMessage } from "../shared/error-helpers.js";
import { logWarn } from "../shared/logging.js";
import { escapeHtml } from "../shared/string-utils.js";

import { ids } from "../reader/state.js";
import { hasReaderSettingsDropdownOpen } from "../reader/settings-dropdown-open.js";

import { isConfirmDialogOpen } from "./confirm-dialog.js";
import { initCustomSelect } from "./custom-select.js";
import { mountPanelModalShell } from "./focus-scope.js";
import { wireModelPicker } from "./model-picker.js";
import {
  PLATFORM_PROBE_IO,
  deleteSessionProvider,
  saveSession,
  testSessionPlatform
} from "./provider-editor-actions.js";
import { FetchModelsController } from "./provider-editor-fetch-dialog.js";
import {
  modelRowHtml,
  primeModelCatalogMeta,
  resetModelRowTestState,
  runModelTest
} from "./provider-editor-model-rows.js";
import { isBuiltinOfflineAsrProvider } from "../asr/asr-provider-normalize.js";
import {
  DRAFT_INPUT_FIELDS,
  isTencentAsrPreset,
  normalizeProtocolValue,
  normalizeTencentFreeEngine,
  presetBaseUrlForProtocol,
  presetProtocol,
  projectionBlocks
} from "./provider-editor-projection.js";
import {
  ProviderEditorSession,
  linkedCredentialInnerHtml,
  type EditorDraft,
  type EditorDraftView,
  type LinkedCredentialAction,
  type LinkedCredentialActionContext,
  type ProviderEditorDelete,
  type ProviderEditorDraftStash,
  type ProviderEditorKind,
  type ProviderEditorOpenOptions,
  type ProviderEditorSave
} from "./provider-editor-session.js";
import { PROVIDER_FAMILY_ROWS } from "./provider-family.js";
import { initToggleSwitch } from "./toggle-switch.js";
import { resolveTriggerElement } from "./trigger-motion.js";

export type {
  EditorDraft,
  EditorDraftView,
  LinkedCredentialAction,
  LinkedCredentialActionContext,
  ProviderEditorDelete,
  ProviderEditorDraftStash,
  ProviderEditorKind,
  ProviderEditorOpenOptions,
  ProviderEditorSave
};

function editorTitle(kind: ProviderEditorKind, editing: boolean): string {
  const label = PROVIDER_FAMILY_ROWS[kind].editor.title;
  return editing ? `编辑${label}` : `添加${label}`;
}

function linkedCredentialHtml(linkedCredential: LinkedCredentialAction | null): string {
  return `
        <div class="provider-editor-linked-credential"${linkedCredential ? "" : " hidden"}>
          ${linkedCredentialInnerHtml(linkedCredential)}
        </div>`;
}

function buildDialogHtml(session: ProviderEditorSession): string {
  const item = session.options.item || null;
  const blocks = projectionBlocks(session.draft, session.projectionContext());
  const isAi = session.kind === "ai";
  const isAsr = session.kind === "asr";
  const isSearch = session.kind === "search";
  const title = editorTitle(session.kind, Boolean(item?.id));
  const linkedCredential = session.currentLinkedCredential();

  return `
    <div class="provider-editor-mask" data-provider-editor-action="close"></div>
    <section class="provider-editor-dialog" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}" tabindex="-1">
      <header class="provider-editor-head">
        <span class="provider-editor-title">${escapeHtml(title)}</span>
        ${item?.id && session.onDelete ? `<button type="button" class="provider-editor-delete" data-provider-editor-action="delete" title="删除该平台">删除</button>` : ""}
      </header>
      <form class="provider-editor-form" novalidate>
        <div class="provider-editor-body">
          <p class="provider-editor-context-banner"${session.setupContextBanner ? "" : " hidden"}>${escapeHtml(session.setupContextBanner || "")}</p>
          ${blocks.preset}
          ${isAi ? `\n        ${blocks.protocol}` : ""}
          ${blocks.name}
          ${blocks.baseUrl}
          ${blocks.apiKey}
          ${isAsr ? `\n          ${blocks.tencentSecretId}\n          ${blocks.tencentSecretKey}` : ""}
          ${isAi
            ? `
        ${linkedCredentialHtml(linkedCredential)}
        <div class="provider-editor-field provider-editor-catalog">
          <div class="provider-editor-catalog-head">
            <label class="provider-editor-label">模型</label>
            <button type="button" class="provider-editor-fetch" data-provider-editor-action="fetch-models">获取可用模型</button>
          </div>
          <div class="provider-editor-model-list">
            ${session.draft.models.map((m) => modelRowHtml(m)).join("")}
          </div>
          ${blocks.catalogEmpty}
          <p class="provider-editor-catalog-error" hidden></p>
          <button type="button" class="provider-editor-model-add" data-provider-editor-action="add-model">+ 添加模型</button>
          <p class="provider-editor-field-error" id="provider-editor-error-models" hidden></p>
        </div>
        ${blocks.protocolNotes}`
            : isSearch
              ? `
        ${linkedCredentialHtml(linkedCredential)}
        <div class="provider-editor-testrow">
          <button type="button" class="provider-editor-test" data-provider-editor-action="test" title="会真实发起一次搜索，占用一次平台额度" aria-describedby="provider-editor-test-hint">测试</button>
          <p class="provider-editor-test-hint" id="provider-editor-test-hint">会真实发起一次搜索，占用一次平台额度</p>
        </div>`
              : `
        ${blocks.model}
        ${isAsr ? `\n        ${blocks.tencentEngine}` : ""}
        ${blocks.voice}
        ${blocks.liveGeminiNativeSearch}
        ${linkedCredentialHtml(linkedCredential)}
        ${blocks.presetNote}
        <div class="provider-editor-testrow">
          <button type="button" class="provider-editor-test" data-provider-editor-action="test">测试</button>
        </div>`}
        </div>
        <p class="provider-editor-status" role="status" aria-live="polite" hidden></p>
        <footer class="provider-editor-foot">
          <button type="button" class="provider-editor-cancel" data-provider-editor-action="close">${escapeHtml(session.options.cancelLabel?.trim() || "取消")}</button>
          <button type="submit" class="provider-editor-save" data-provider-editor-action="save">${escapeHtml(session.options.submitLabel?.trim() || "保存")}</button>
        </footer>
      </form>
    </section>
  `;
}

function runLinkedCredentialAction(session: ProviderEditorSession): void {
  if (!session.isOpen() || session.linkedCredentialInFlight || session.isActionBusy()) {
    return;
  }
  const onAction = session.currentLinkedCredential()?.onAction;
  if (!onAction) {
    return;
  }
  const dialog = session.getDialog();
  const capturedButtons = dialog
    ? Array.from(dialog.querySelectorAll<HTMLButtonElement>(".provider-editor-linked-credential-btn"))
    : [];
  const setActionButtonsDisabled = (disabled: boolean): void => {
    const buttons = new Set<HTMLButtonElement>(capturedButtons);
    session
      .getDialog()
      ?.querySelectorAll<HTMLButtonElement>(".provider-editor-linked-credential-btn")
      .forEach((btn) => buttons.add(btn));
    for (const btn of buttons) {
      if (btn.isConnected) {
        btn.disabled = disabled;
      }
    }
  };
  const finish = (): void => {
    session.linkedCredentialInFlight = false;
    if (session.isOpen() && !session.isActionBusy()) {
      setActionButtonsDisabled(false);
    }
  };
  const handleError = (error: unknown): void => {
    logWarn("[BILISCRIPT] linked credential action failed", error);
    if (session.isOpen()) {
      session.showStatus(readErrorMessage(error, "打开关联凭据设置失败"), true);
    }
  };
  const ctx: LinkedCredentialActionContext = {
    stashDraft: () => {
      if (!session.isOpen() || session.kind === "ai") return null;
      return session.stashDraft(session.kind);
    },
    refreshLinkedCredential: (status) => {
      if (!session.isOpen()) return;
      session.syncLinkedCredentialDom();
      if (status) {
        session.showStatus(status.message, status.isError === true);
      } else {
        session.clearStatus();
      }
    }
  };

  session.linkedCredentialInFlight = true;
  setActionButtonsDisabled(true);
  let result: Promise<void> | void;
  try {
    result = onAction(ctx);
  } catch (error) {
    handleError(error);
    finish();
    return;
  }
  if (result && (typeof result === "object" || typeof result === "function") && "then" in result && typeof result.then === "function") {
    void Promise.resolve(result).then(
      () => {
        finish();
      },
      (error) => {
        handleError(error);
        finish();
      }
    );
    return;
  }
  finish();
}

function wireDialog(session: ProviderEditorSession, fetchDialog: FetchModelsController): void {
  const dialog = session.getDialog();
  if (!dialog) return;
  const family = PROVIDER_FAMILY_ROWS[session.kind];

  session.host.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!isElementNode(event.target)) return;
    const target = event.target;
    const action = target.closest<HTMLElement>("[data-provider-editor-action]")?.dataset.providerEditorAction;
    if (action === "close") session.requestClose(false);
    else if (action === "save") {
      event.preventDefault();
      void saveSession(session);
    } else if (action === "test") void testSessionPlatform(session);
    else if (action === "delete") void deleteSessionProvider(session);
    else if (action === "linked-credential") {
      runLinkedCredentialAction(session);
    } else if (action === "add-model") {
      session.appendModels([""]);
    } else if (action === "remove-model") {
      session.removeModelRow(target.closest<HTMLElement>(".provider-editor-model-row"));
    } else if (action === "test-model") {
      const button = target.closest<HTMLButtonElement>(".provider-editor-model-test");
      if (button?.disabled) return;
      void runModelTest(session, target.closest<HTMLElement>(".provider-editor-model-row"));
    } else if (action === "fetch-models" || action === "retry-fetch") {
      void fetchDialog.open();
    } else if (action === "close-fetch") {
      fetchDialog.close();
    } else if (action === "confirm-fetch") {
      fetchDialog.confirmSelection();
    }
  });

  dialog.querySelector<HTMLFormElement>(".provider-editor-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveSession(session);
  });

  const presetSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-preset");
  presetSelect?.addEventListener("change", () => {
    const next = family.resolvePreset(session.presets, presetSelect.value);
    if (!next) return;
    const previous = family.resolvePreset(session.presets, session.draft.presetId);
    const currentBaseUrl = session.draft.baseUrl.trim();
    session.applyDraft(
      (current) => {
        current.presetId = next.id;
        if (session.kind === "ai") {
          if (!current.protocol || current.protocol === presetProtocol(previous)) {
            current.protocol = presetProtocol(next);
          }
          const previousBaseUrl = previous ? presetBaseUrlForProtocol(previous, current.protocol) : "";
          if (!currentBaseUrl || currentBaseUrl === previousBaseUrl) {
            current.baseUrl = presetBaseUrlForProtocol(next, current.protocol);
          }
          const currentName = current.name.trim();
          if (!currentName || (previous && currentName === previous.name)) {
            current.name = "";
          }
        } else {
          if (
            !currentBaseUrl ||
            usesAiCredentialReference(session.kind, next.id) ||
            (!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
              session.kind === "asr" &&
              isBuiltinOfflineAsrProvider(next)) ||
            (previous && currentBaseUrl === String(previous.baseUrl || ""))
          ) {
            current.baseUrl = next.baseUrl || "";
          }
          if (family.editor.modelSource === "input") {
            current.model =
              session.kind === "asr" && isTencentAsrPreset(next)
                ? normalizeTencentFreeEngine(next.model || "")
                : next.model || "";
          }
          const currentName = current.name.trim();
          if (!currentName || (previous && currentName === previous.name)) {
            current.name = next.name || "";
          }
          if (next.requiresKey === false) {
            current.apiKey = "";
            current.secretId = "";
            current.secretKey = "";
          }
        }
      },
      {
        project: true,
        linkedCredential: true,
        catalogMeta: true,
        voices: true,
        revalidate: "all",
        clearStatusWhenIdle: true,
        reconfirm: true,
        resetModelTests: session.kind === "ai"
      }
    );
  });
  if (presetSelect) {
    initCustomSelect(presetSelect, "custom-select-wrapper provider-editor-preset-wrapper");
  }

  const protocolSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-protocol");
  if (protocolSelect) {
    initCustomSelect(protocolSelect, "custom-select-wrapper provider-editor-protocol-wrapper");
    protocolSelect.addEventListener("change", () => {
      session.applyDraft(
        (current) => {
          if (session.kind !== "ai") return;
          const previous = normalizeProtocolValue(current.protocol);
          const next = normalizeProtocolValue(protocolSelect.value);
          current.protocol = next;
          const preset = family.resolvePreset(session.presets, current.presetId);
          const currentBaseUrl = current.baseUrl.trim();
          if (preset && (!currentBaseUrl || currentBaseUrl === presetBaseUrlForProtocol(preset, previous))) {
            current.baseUrl = presetBaseUrlForProtocol(preset, next);
          }
        },
        {
          project: true,
          linkedCredential: true,
          catalogMeta: true,
          revalidate: "all",
          reconfirm: true,
          resetModelTests: session.kind === "ai"
        }
      );
    });
  }

  const geminiSearchInput = dialog.querySelector<HTMLInputElement>(".provider-editor-gemini-search");
  if (geminiSearchInput) {
    initToggleSwitch(geminiSearchInput);
    geminiSearchInput.addEventListener("change", () => {
      session.applyDraft((draft) => {
        draft.liveGeminiNativeSearch = geminiSearchInput.checked;
      });
    });
  }

  const voiceSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-voice");
  if (voiceSelect) {
    initCustomSelect(voiceSelect, "custom-select-wrapper provider-editor-voice-wrapper");
    voiceSelect.addEventListener("change", () => {
      session.applyDraft((draft) => {
        draft.voiceId = voiceSelect.value;
      });
      session.clearStatus();
    });
  }

  const tencentEngineSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-tencent-engine");
  if (tencentEngineSelect) {
    initCustomSelect(tencentEngineSelect, "custom-select-wrapper provider-editor-tencent-engine-wrapper");
    tencentEngineSelect.addEventListener("change", () => {
      session.applyDraft(
        (draft) => {
          draft.model = normalizeTencentFreeEngine(tencentEngineSelect.value);
        },
        {
          revalidate: "model",
          clearStatusWhenIdle: true
        }
      );
    });
  }

  for (const field of DRAFT_INPUT_FIELDS) {
    const input = dialog.querySelector<HTMLInputElement>(field.selector);
    const isCredentialInput = field.key === "apiKey" || field.key === "secretId" || field.key === "secretKey";
    const revalidateField =
      field.key === "secretId"
        ? "tencentSecretId"
        : field.key === "secretKey"
          ? "tencentSecretKey"
          : field.key !== "name"
            ? field.key
            : null;
    input?.addEventListener("input", () => {
      session.applyDraft(
        (draft) => {
          draft[field.key] = input.value;
        },
        {
          project:
            field.key === "baseUrl" ||
            isCredentialInput ||
            (session.kind === "asr" && field.key === "model"),
          linkedCredential: field.key === "baseUrl",
          catalogMeta: field.key === "baseUrl",
          revalidate: revalidateField,
          reconfirm: field.key === "baseUrl" || isCredentialInput,
          resetModelTests: session.kind === "ai" && (field.key === "baseUrl" || field.key === "apiKey")
        }
      );
    });
  }

  dialog.querySelector<HTMLElement>(".provider-editor-model-list")?.addEventListener("input", (event) => {
    if (!isElementNode(event.target)) return;
    const target = event.target;
    if (!target.classList.contains("provider-editor-model-id")) return;
    const list = target.closest<HTMLElement>(".provider-editor-model-list");
    if (!list) return;
    const row = target.closest<HTMLElement>(".provider-editor-model-row");
    session.applyDraft(
      (draft) => {
        draft.models = Array.from(list.querySelectorAll<HTMLInputElement>(".provider-editor-model-id")).map(
          (input) => input.value
        );
      },
      {
        catalogMeta: true,
        revalidate: "models"
      }
    );
    if (row) {
      resetModelRowTestState(session, row);
    }
  });

  const fetchModels = PLATFORM_PROBE_IO[session.kind]?.fetchModels;
  if (family.editor.modelSource === "input" && fetchModels) {
    wireModelPicker(dialog, {
      inputClass: "provider-editor-model",
      baseUrlClass: "provider-editor-baseurl",
      apiKeyClass: "provider-editor-apikey",
      statusClass: "provider-editor-status",
      showStatus: (_node, text, isError) => session.showStatus(text, isError),
      fetchModels: ({ baseUrl, apiKey, providerId }) => {
        const preset = family.resolvePreset(session.presets, session.draft.presetId);
        if (
          !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
          session.kind === "asr" &&
          isBuiltinOfflineAsrProvider(preset)
        ) {
          return Promise.resolve({ ok: true, models: [preset?.model || BUILTIN_OFFLINE_ASR_MODEL_ID] });
        }
        const reconfirm = session.resolveKeyReconfirm();
        return fetchModels({
          baseUrl,
          apiKey,
          providerId: reconfirm.changed ? "" : providerId || session.editingId,
          ...(preset?.type !== undefined ? { type: preset.type } : {})
        });
      },
      isKeyRequired: () => {
        const preset = family.resolvePreset(session.presets, session.draft.presetId);
        if (preset?.requiresKey === false) return false;
        try {
          const url = new URL(session.draft.baseUrl || "");
          if (url.hostname === "localhost" || url.hostname === "127.0.0.1") return false;
        } catch {}
        return family.editor.isKeyRequired(preset);
      },
      hasSavedKey: () => session.resolveKeyReconfirm().effectiveHasSavedKey,
      formatOptionLabel: (modelId) => {
        const preset = family.resolvePreset(session.presets, session.draft.presetId);
        const annotations = preset?.modelAnnotations;
        if (!annotations) return modelId;
        const lower = modelId.trim().toLowerCase();
        for (const [key, meta] of Object.entries(annotations)) {
          if (key.toLowerCase() === lower && meta.label) {
            return `${modelId}（${meta.label}）`;
          }
        }
        return modelId;
      }
    });
  }
}

function mountSession(
  session: ProviderEditorSession,
  mountHost: HTMLElement,
  trigger: Element | null
): void {
  const family = PROVIDER_FAMILY_ROWS[session.kind];
  const fetchDialog = new FetchModelsController(session);

  const shell = mountPanelModalShell({
    hostClassName: "provider-editor-host",
    html: buildDialogHtml(session),
    dialogSelector: ".provider-editor-dialog",
    maskSelector: ".provider-editor-mask",
    mountHost,
    trigger,
    isTopLayer: () => session.isOpen() && !isConfirmDialogOpen() && !hasReaderSettingsDropdownOpen(),
    isFocusActive: () => !isConfirmDialogOpen() && (!session.isMounted() || !fetchDialog.isOpen()),
    enterMotion: { scale: 0.94, durationMs: 200 },
    exitMotion: { scale: 0.94, durationMs: 140 },
    onRequestDismiss: (reason) => {
      if (reason === "escape" && fetchDialog.isOpen()) {
        fetchDialog.close();
        return;
      }
      session.requestClose(false);
    },
    onForceDismiss: () => {
      session.dispose();
    }
  });
  session.attachShell(shell);

  session.renderProjection();
  wireDialog(session, fetchDialog);
  session.resetValidation();
  if (session.options.initialStatus?.message) {
    session.showStatus(session.options.initialStatus.message, session.options.initialStatus.isError === true);
  }

  session.registerCleanup(() => {
    try {
      fetchDialog.close(false);
    } catch {}
  });

  session.primeVoices();

  if (family.editor.modelSource === "catalog") {
    primeModelCatalogMeta(session);
  }
  const dialog = session.getDialog();
  if (dialog && session.options.initialFocusField === "apiKey") {
    const activePreset = family.resolvePreset(session.presets, session.draft.presetId);
    const focusSelector =
      session.kind === "asr" && isTencentAsrPreset(activePreset)
        ? ".provider-editor-tencent-secret-id"
        : ".provider-editor-apikey";
    dialog.querySelector<HTMLElement>(focusSelector)?.focus({ preventScroll: true });
  } else if (dialog && session.options.initialFocusField === "models") {
    dialog
      .querySelector<HTMLElement>(
        '[data-provider-editor-action="add-model"], .provider-editor-model-input, .provider-editor-model'
      )
      ?.focus({ preventScroll: true });
  }
}

let activeSession: ProviderEditorSession | null = null;

export function openProviderEditor(options: ProviderEditorOpenOptions): void {
  const mountHost = options.mountHost || activeById(ids.readingView);
  if (!mountHost) {
    return;
  }
  const trigger = resolveTriggerElement();
  activeSession?.dispose();
  const session = new ProviderEditorSession(options, () => {
    if (activeSession === session) {
      activeSession = null;
    }
  });
  activeSession = session;
  mountSession(session, mountHost, trigger);
}

export function closeProviderEditor(force = false): void {
  if (!activeSession) return;
  activeSession.requestClose(force);
}

export function isProviderEditorOpen(): boolean {
  return activeSession !== null && activeSession.isOpen();
}
