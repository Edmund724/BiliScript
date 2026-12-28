import {
  normalizeAsrStreamingLanguage,
  resolveAsrPresetModelAnnotation
} from "@biliscript/core/settings/presets";
import { activeById } from "../shared/active-host.js";
import { isElementNode } from "../shared/cross-doc.js";
import { escapeHtml } from "@biliscript/core/shared/string-utils";

import { ids } from "../shared/dom-ids.js";
import { hasReaderSettingsDropdownOpen } from "../views/settings-dropdown-open.js";

import { isConfirmDialogOpen } from "./confirm-dialog.js";
import { initCustomSelect } from "./custom-select.js";
import { mountPanelModalShell } from "./focus-scope.js";
import { shakeFormTarget } from "./form-error-feedback.js";
import { wireModelPicker } from "./model-picker.js";
import { FetchModelsController } from "./provider-editor-fetch-dialog.js";
import { wireBridgeSources } from "./provider-editor-bridge.js";
import { modelRowHtml, syncModelRowTailDom } from "./provider-editor-model-rows.js";
import { renderUiIcon } from "./icon-registry.js";
import {
  DRAFT_INPUT_FIELDS,
  bridgeSourceField,
  normalizeProtocolValue,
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
import {
  normalizeTencentFreeEngine,
  resolveProviderPresetPolicy
} from "./provider-preset-policy.js";
import { initToggleSwitch } from "./toggle-switch.js";
import { bindSubpageScrollState } from "./subpage-scroll-state.js";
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
  const activePreset = PROVIDER_FAMILY_ROWS[session.kind].resolvePreset(
    session.presets,
    session.draft.presetId
  );
  const streamingTest =
    session.kind === "asr" &&
    resolveProviderPresetPolicy("asr", activePreset).asrStreaming !== "none";
  const testLabel = streamingTest ? "测试连接" : "测试";

  return `
    <div class="provider-editor-mask" data-provider-editor-action="close"></div>
    <section class="provider-editor-dialog" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}" tabindex="-1">
      <header class="provider-editor-head">
        <span class="provider-editor-title">${escapeHtml(title)}</span>
        <button type="button" class="provider-editor-close" data-provider-editor-action="close" aria-label="关闭" title="关闭">${renderUiIcon("close")}</button>
      </header>
      <form class="provider-editor-form" novalidate>
        <div class="provider-editor-body">
          <p class="provider-editor-context-banner"${session.setupContextBanner ? "" : " hidden"}>${escapeHtml(session.setupContextBanner || "")}</p>
          ${blocks.preset}
          ${isAi ? `\n        ${blocks.protocol}` : ""}
          ${blocks.name}
          ${bridgeSourceField(session.kind)}
          ${blocks.baseUrl}
          ${isAsr
            ? `\n          ${blocks.streamingUrl}\n          ${blocks.streamingModel}\n          ${blocks.streamingLanguage}\n          ${blocks.streamingProtocol}`
            : ""}
          ${blocks.apiKey}
          ${isAsr ? `\n          ${blocks.tencentSecretId}\n          ${blocks.tencentSecretKey}\n          ${blocks.tencentAppId}` : ""}
          ${isAi
            ? `
        ${linkedCredentialHtml(linkedCredential)}
        <div class="provider-editor-field provider-editor-catalog">
          <div class="provider-editor-catalog-head">
            <label class="provider-editor-label">模型</label>
            <button type="button" class="provider-editor-fetch" data-provider-editor-action="fetch-models">${renderUiIcon("download", { size: 14 })}<span>获取模型</span></button>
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
        ${blocks.presetNote}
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
          <button type="button" class="provider-editor-test" data-provider-editor-action="test">${testLabel}</button>
        </div>`}
        </div>
        <p class="provider-editor-status" role="status" aria-live="polite" hidden></p>
        <footer class="provider-editor-foot">
          ${session.canDelete ? `<button type="button" class="provider-editor-delete" data-provider-editor-action="delete" title="删除该平台">${renderUiIcon("trash", { size: 14 })}<span>删除平台</span></button>` : ""}
          <div class="provider-editor-foot-actions">
            <button type="button" class="provider-editor-cancel" data-provider-editor-action="close">${escapeHtml(session.options.cancelLabel?.trim() || "取消")}</button>
            <button type="submit" class="provider-editor-save" data-provider-editor-action="save">${escapeHtml(session.options.submitLabel?.trim() || "保存")}</button>
          </div>
        </footer>
      </form>
    </section>
  `;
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
      void session.save();
    } else if (action === "test") void session.testPlatform();
    else if (action === "delete") void session.deleteProvider();
    else if (action === "linked-credential") {
      session.runLinkedCredentialAction();
    } else if (action === "add-model") {
      session.appendModels([""]);
    } else if (action === "remove-model") {
      session.removeModelRow(target.closest<HTMLElement>(".provider-editor-model-row"));
    } else if (action === "test-model") {
      const button = target.closest<HTMLButtonElement>(".provider-editor-model-test");
      if (button?.disabled) return;
      void session.runModelTest(target.closest<HTMLElement>(".provider-editor-model-row"));
    } else if (action === "fetch-models") {
      void fetchDialog.open({ retry: false });
    } else if (action === "retry-fetch") {
      void fetchDialog.open({ retry: true });
    } else if (action === "close-fetch") {
      fetchDialog.close();
    } else if (action === "confirm-fetch") {
      fetchDialog.confirmSelection();
    }
  });

  dialog.querySelector<HTMLFormElement>(".provider-editor-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void session.save();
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
        delete current.magpieKeySource;
        delete current.mcpServerName;
        delete current.mcpToolName;
        const switchedSearch = session.kind === "search" && previous?.id !== next.id;
        const switchedMagpie = session.kind === "ai" && previous?.id !== next.id &&
          (previous?.id === "magpie" || next.id === "magpie");
        if (switchedSearch || switchedMagpie) {
          current.apiKey = "";
          const keyInput = dialog.querySelector<HTMLInputElement>(".provider-editor-apikey");
          if (keyInput) keyInput.value = "";
        }
        if (session.kind === "ai") {
          const previousBaseUrl = presetBaseUrlForProtocol(previous, current.protocol);
          if (!current.protocol || current.protocol === presetProtocol(previous)) {
            current.protocol = presetProtocol(next);
          }
          if (!currentBaseUrl || currentBaseUrl === previousBaseUrl) {
            current.baseUrl = presetBaseUrlForProtocol(next, current.protocol);
          }
          const currentName = current.name.trim();
          if (!currentName || (previous && currentName === previous.name)) {
            current.name = "";
          }
        } else {
          const nextPolicy = resolveProviderPresetPolicy(session.kind, next);
          if (
            !currentBaseUrl ||
            switchedSearch ||
            nextPolicy.credentialMode === "ai-reference" ||
            nextPolicy.fixedBaseUrl !== null ||
            (previous && currentBaseUrl === String(previous.baseUrl || ""))
          ) {
            current.baseUrl = next.baseUrl || "";
          }
          if (family.editor.modelSource === "input") {
            current.model = nextPolicy.normalizeModel(next.model || "");
          }
          if (nextPolicy.asrStreaming === "none") {
            current.streamingUrl = "";
            current.streamingModel = "";
            current.streamingLanguage = "";
            current.streamingProtocol = "";
          } else {
            current.streamingUrl = next.streamingUrl || "";
            current.streamingModel = next.streamingModel || "";
            current.streamingLanguage = normalizeAsrStreamingLanguage(next.streamingLanguage);
            current.streamingProtocol =
              nextPolicy.asrStreaming === "custom"
                ? "openai-realtime"
                : next.streamingProtocol || "";
          }
          const currentName = current.name.trim();
          if (!currentName || (previous && currentName === previous.name)) {
            current.name = next.name || "";
          }
          if (next.requiresKey === false || nextPolicy.credentialMode === "none") {
            current.apiKey = "";
            current.secretId = "";
            current.secretKey = "";
            current.appId = "";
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

  const streamingLanguageSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-language");
  if (streamingLanguageSelect) {
    initCustomSelect(
      streamingLanguageSelect,
      "custom-select-wrapper provider-editor-streaming-language-wrapper"
    );
    streamingLanguageSelect.addEventListener("change", () => {
      session.applyDraft((draft) => {
        draft.streamingLanguage = normalizeAsrStreamingLanguage(streamingLanguageSelect.value);
      });
      session.clearStatus();
    });
  }

  const streamingProtocolSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-protocol");
  if (streamingProtocolSelect) {
    initCustomSelect(
      streamingProtocolSelect,
      "custom-select-wrapper provider-editor-streaming-protocol-wrapper"
    );
    streamingProtocolSelect.addEventListener("change", () => {
      session.applyDraft(
        (draft) => {
          draft.streamingProtocol =
            streamingProtocolSelect.value === "pcm-json" ? "pcm-json" : "openai-realtime";
        },
        {
          project: true,
          revalidate: "all",
          clearStatusWhenIdle: true
        }
      );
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
          : field.key === "streamingUrl"
            ? "streamingUrl"
            : field.key === "streamingModel"
              ? "streamingModel"
              : field.key !== "name" && field.key !== "appId"
                ? field.key
                : null;
    input?.addEventListener("input", () => {
      session.applyDraft(
        (draft) => {
          draft[field.key] = input.value;
          if (field.key === "apiKey" || field.key === "baseUrl") delete draft.magpieKeySource;
        },
        {
          project:
            field.key === "baseUrl" ||
            field.key === "streamingUrl" ||
            isCredentialInput ||
            (session.kind === "asr" && field.key === "model"),
          linkedCredential: field.key === "baseUrl",
          catalogMeta: field.key === "baseUrl",
          revalidate: revalidateField,
          reconfirm: field.key === "baseUrl" || field.key === "streamingUrl" || isCredentialInput,
          resetModelTests: session.kind === "ai" && (field.key === "baseUrl" || field.key === "apiKey")
        }
      );
    });
  }

  const modelList = dialog.querySelector<HTMLElement>(".provider-editor-model-list");
  modelList?.addEventListener("input", (event) => {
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
      session.resetModelRowTestState(row);
      syncModelRowTailDom(row);
    }
  });
  modelList?.addEventListener("focusin", (event) => {
    if (!isElementNode(event.target) || !event.target.classList.contains("provider-editor-model-id")) return;
    syncModelRowTailDom(event.target.closest<HTMLElement>(".provider-editor-model-row"));
  });
  modelList?.addEventListener("focusout", (event) => {
    if (!isElementNode(event.target) || !event.target.classList.contains("provider-editor-model-id")) return;
    const row = event.target.closest<HTMLElement>(".provider-editor-model-row");
    queueMicrotask(() => syncModelRowTailDom(row));
  });

  if (family.editor.modelSource === "input" && session.hasInputModelFetcher()) {
    const disposeModelPicker = wireModelPicker(dialog, {
      inputClass: "provider-editor-model",
      requestOrigins: session.options.services.permissions?.request,
      baseUrlClass: "provider-editor-baseurl",
      apiKeyClass: "provider-editor-apikey",
      statusClass: "provider-editor-status",
      showStatus: (_node, text, isError) => {
        session.showStatus(text, isError);
        if (isError) {
          shakeFormTarget(dialog.querySelector<HTMLElement>(".ai-provider-model-toggle"));
        }
      },
      fetchModels: ({ baseUrl, apiKey, providerId }) =>
        session.fetchInputModels({
          baseUrl,
          ...(apiKey !== undefined ? { apiKey } : {}),
          ...(providerId !== undefined ? { providerId } : {})
        }),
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
        const annotation = resolveAsrPresetModelAnnotation(preset, modelId);
        return annotation?.label ? `${modelId}（${annotation.label}）` : modelId;
      }
    });
    session.registerCleanup(disposeModelPicker);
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
    onRequestDismiss: () => {
      if (fetchDialog.isOpen()) {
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
  session.mountErrorFeedback();

  session.renderProjection();
  wireDialog(session, fetchDialog);
  session.resetValidation(true);
  if (session.options.initialStatus?.message) {
    session.showStatus(session.options.initialStatus.message, session.options.initialStatus.isError === true);
  }

  const dialog = session.getDialog();
  if (dialog) wireBridgeSources(session, dialog);
  const editorHead = dialog?.querySelector<HTMLElement>(".provider-editor-head") ?? null;
  const editorBody = dialog?.querySelector<HTMLElement>(".provider-editor-body") ?? null;
  const bodyScrollState =
    editorBody && editorHead
      ? bindSubpageScrollState(editorBody, { target: editorHead })
      : null;

  session.registerCleanup(() => {
    try {
      bodyScrollState?.destroy();
    } catch {}
    try {
      fetchDialog.close(false);
    } catch {}
  });

  session.primeVoices();

  if (family.editor.modelSource === "catalog") {
    session.primeModelCatalogMeta();
  }
  if (dialog && session.options.initialFocusField === "apiKey") {
    const activePreset = family.resolvePreset(session.presets, session.draft.presetId);
    const activePolicy = resolveProviderPresetPolicy(session.kind, activePreset);
    const focusSelector =
      activePolicy.credentialMode === "tencent-secret-pair"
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
