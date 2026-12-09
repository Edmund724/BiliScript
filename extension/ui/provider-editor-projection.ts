import { escapeHtml } from "../shared/string-utils.js";
import { usesAiCredentialReference } from "../core/ai-credential-reference.js";
import {
  BUILTIN_OFFLINE_ASR_MODEL_ID,
  DEEPSEEK_ASR_BASE_URL,
  SILICONFLOW_ASR_PRESET_ID,
  SILICONFLOW_SENSEVOICE_BADGE_LABEL,
  SILICONFLOW_SENSEVOICE_MODEL_ID,
  TENCENT_ASR_AUTO_ENGINE,
  TENCENT_ASR_FREE_ENGINES,
  TENCENT_ASR_PRESET_ID,
  TENCENT_ASR_UI_ENGINES,
  presetBaseUrlForProtocol,
  resolveAsrPresetModelAnnotation,
  type TencentAsrEngineSetting
} from "../core/presets.js";
import { isBuiltinOfflineAsrProvider } from "../asr/asr-provider-normalize.js";
import { resolvePresetCredentialMeta } from "./preset-credentials.js";
import { PROTOCOL_ADAPTERS, PROTOCOL_OPTIONS, resolveAdapter, type AiProtocol } from "../ai/protocol-adapter.js";
import { isDeepSeekAsrPreset, isGeminiLivePreset } from "./ai-credential-link.js";
import { buildModelPickerField } from "./model-picker.js";
import { rebuildCustomSelectOptions, setCustomSelectValue } from "./custom-select.js";
import {
  PROVIDER_FAMILY_ROWS,
  type FamilyEditorDeclaration,
  type ProviderEditorKind
} from "./provider-family.js";
import type { ProviderRowPreset } from "./provider-row.js";
import type { LiveVoice } from "../live/live-provider-store.js";

export interface EditorDraft {
  presetId: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  secretId?: string;
  secretKey?: string;
  appId?: string;
  protocol: AiProtocol | "";
  models: string[];
  model: string;
  liveGeminiNativeSearch?: boolean;
  voiceId?: string;
}

export type EditorDraftView = Readonly<Omit<EditorDraft, "models">> & { readonly models: readonly string[] };

export { presetBaseUrlForProtocol };

export const KEY_RECONFIRM_MESSAGE = "已切换平台或地址，请重新确认 API Key";

export function normalizeProtocolValue(value: unknown): AiProtocol {
  return typeof value === "string" && value in PROTOCOL_ADAPTERS ? (value as AiProtocol) : "openai";
}

export function presetProtocol(preset: ProviderRowPreset | null): AiProtocol {
  return normalizeProtocolValue(preset?.protocol);
}

export function protocolNotes(protocol: unknown): string {
  const unsupported = resolveAdapter(protocol).capabilities.unsupported;
  const text = Object.values(unsupported).join("；");
  return text ? `该协议限制：${text}` : "";
}

export function isMossLivePreset(preset: { id?: string; type?: string } | null | undefined): boolean {
  return preset?.type === "moss-live" || preset?.id === "moss-live";
}

export function isTencentAsrPreset(preset: ProviderRowPreset | null | undefined): boolean {
  if (!preset) return false;
  if (preset.type === "tencent-asr" || preset.id === TENCENT_ASR_PRESET_ID) {
    return true;
  }
  return "credentialMode" in preset && preset.credentialMode === "tencent-secret-pair";
}

export function normalizeTencentFreeEngine(model: string | null | undefined): TencentAsrEngineSetting {
  const trimmed = String(model || "").trim();
  if (trimmed === TENCENT_ASR_AUTO_ENGINE) {
    return TENCENT_ASR_AUTO_ENGINE;
  }
  const matched = TENCENT_ASR_FREE_ENGINES.find((engine) => engine === trimmed);
  return matched ?? TENCENT_ASR_AUTO_ENGINE;
}

const TENCENT_ENGINE_LABELS: Record<TencentAsrEngineSetting, string> = {
  auto: "auto（自动 · 按视频标题推断 · 默认）",
  "16k_zh": "16k_zh（中文普通话）",
  "16k_zh-PY": "16k_zh-PY（中英粤混合）",
  "16k_en": "16k_en（英语）",
  "16k_yue": "16k_yue（粤语）",
  "16k_zh-TW": "16k_zh-TW（中文繁体）",
  "16k_zh_medical": "16k_zh_medical（中文医疗）",
  "16k_ja": "16k_ja（日语）",
  "16k_ko": "16k_ko（韩语）",
  "16k_vi": "16k_vi（越南语）",
  "16k_ms": "16k_ms（马来语）",
  "16k_id": "16k_id（印尼语）",
  "16k_fil": "16k_fil（菲律宾语）",
  "16k_th": "16k_th（泰语）",
  "16k_pt": "16k_pt（葡萄牙语）",
  "16k_tr": "16k_tr（土耳其语）",
  "16k_ar": "16k_ar（阿拉伯语）",
  "16k_es": "16k_es（西班牙语）",
  "16k_hi": "16k_hi（印地语）",
  "16k_fr": "16k_fr（法语）",
  "16k_de": "16k_de（德语）"
};

const TENCENT_SAVED_KEY_PLACEHOLDER = "已保存（留空保持不变）";
const TENCENT_APP_ID_PLACEHOLDER = "填写账号信息中的纯数字 APPID，非账号 ID（UIN）";

export interface ProjectionContext {
  kind: ProviderEditorKind;
  presets: readonly ProviderRowPreset[];
  hasSavedKey: boolean;
  reconfirmKey?: boolean;
  voices?: readonly LiveVoice[];
}

export interface FieldProjection {
  value?: string;
  placeholder?: string;
  required?: boolean;
  hidden?: boolean;
  text?: string;
  checked?: boolean;
  linkHidden?: boolean;
  linkHref?: string;
  linkLabel?: string;
}

export type ProjectionFieldKey =
  | "preset"
  | "protocol"
  | "name"
  | "baseUrl"
  | "apiKey"
  | "tencentSecretId"
  | "tencentSecretKey"
  | "tencentAppId"
  | "model"
  | "tencentEngine"
  | "voice"
  | "protocolNotes"
  | "presetNote"
  | "catalogEmpty"
  | "liveGeminiNativeSearch";

export type DraftInputKey = "name" | "baseUrl" | "apiKey" | "secretId" | "secretKey" | "appId" | "model";

interface ProjectionScope {
  ctx: ProjectionContext;
  family: FamilyEditorDeclaration;
  preset: ProviderRowPreset | null;
}

interface FieldSpec {
  project(scope: ProjectionScope, draft: EditorDraftView): FieldProjection;
  html(projection: FieldProjection, scope: ProjectionScope): string;
  apply(dialog: HTMLElement, projection: FieldProjection, scope: ProjectionScope): void;
  input?: { draftKey: DraftInputKey; selector: string };
}

function resolveApiKeyCredentialLink(scope: ProjectionScope): { href: string; label: string } | null {
  if (scope.ctx.kind !== "ai" && scope.ctx.kind !== "asr") return null;
  const meta = resolvePresetCredentialMeta(scope.ctx.kind, scope.preset?.id);
  return meta ? { href: meta.href, label: meta.label } : null;
}

function scopeOf(draft: EditorDraftView, ctx: ProjectionContext): ProjectionScope {
  const family = PROVIDER_FAMILY_ROWS[ctx.kind];
  return { ctx, family: family.editor, preset: family.resolvePreset(ctx.presets, draft.presetId) };
}

function fieldBlock(
  label: string,
  control: string,
  controlId?: string,
  errorId?: string,
  hidden = false
): string {
  return `<div class="provider-editor-field"${hidden ? " hidden" : ""}>
          <label class="provider-editor-label"${controlId ? ` for="${controlId}"` : ""}>${label}</label>
          ${control}
          ${errorId ? `<p class="provider-editor-field-error" id="${errorId}" hidden></p>` : ""}
        </div>`;
}

function inputValue(projection: FieldProjection): string {
  return escapeHtml(projection.value ?? "");
}

function tencentEngineOptionValues(current: TencentAsrEngineSetting): readonly TencentAsrEngineSetting[] {
  return TENCENT_ASR_UI_ENGINES.some((engine) => engine === current)
    ? TENCENT_ASR_UI_ENGINES
    : [...TENCENT_ASR_UI_ENGINES, current];
}

function tencentEngineOptionsHtml(selected: string): string {
  const current = normalizeTencentFreeEngine(selected);
  return tencentEngineOptionValues(current)
    .map(
      (engine) =>
        `<option value="${escapeHtml(engine)}" ${engine === current ? "selected" : ""}>${escapeHtml(TENCENT_ENGINE_LABELS[engine])}</option>`
    )
    .join("");
}

function voiceOptionsHtml(scope: ProjectionScope, selected: string): string {
  const current = selected.trim();
  const voices = scope.ctx.voices ?? [];
  const options = voices.map((voice) => ({ id: voice.id, name: voice.name || voice.id }));
  if (current && !options.some((voice) => voice.id === current)) {
    options.unshift({ id: current, name: current });
  }
  return [
    `<option value="" ${current ? "" : "selected"}>默认音色</option>`,
    ...options.map(
      (voice) =>
        `<option value="${escapeHtml(voice.id)}" ${voice.id === current ? "selected" : ""}>${escapeHtml(voice.name)}</option>`
    )
  ].join("");
}

const FIELDS: Record<ProjectionFieldKey, FieldSpec> = {
  preset: {
    project: (_scope, draft) => ({ value: draft.presetId }),
    html: (projection, scope) => {
      const options = scope.ctx.presets
        .map(
          (preset) =>
            `<option value="${escapeHtml(preset.id)}" ${preset.id === projection.value ? "selected" : ""}>${escapeHtml(preset.name)}</option>`
        )
        .join("");
      return `<div class="provider-editor-field">
          <label class="provider-editor-label">平台预设</label>
          <select class="provider-editor-preset">
            ${options}
          </select>
        </div>`;
    },
    apply: (dialog, projection) => {
      const select = dialog.querySelector<HTMLSelectElement>(".provider-editor-preset");
      if (!select || projection.value === undefined) return;
      if (Array.from(select.options).some((option) => option.value === projection.value)) {
        setCustomSelectValue(select, projection.value);
      }
    }
  },

  protocol: {
    project: (scope, draft) => (scope.family.usesProtocol ? { value: normalizeProtocolValue(draft.protocol) } : {}),
    html: (projection) => {
      const options = PROTOCOL_OPTIONS.map(
        (option) =>
          `<option value="${option.value}" ${option.value === projection.value ? "selected" : ""}>${escapeHtml(option.label)}</option>`
      ).join("");
      return `<div class="provider-editor-field">
          <label class="provider-editor-label">协议</label>
          <select class="provider-editor-protocol">
            ${options}
          </select>
        </div>`;
    },
    apply: (dialog, projection) => {
      const select = dialog.querySelector<HTMLSelectElement>(".provider-editor-protocol");
      if (!select || projection.value === undefined) return;
      setCustomSelectValue(select, projection.value);
    }
  },

  name: {
    input: { draftKey: "name", selector: ".provider-editor-name" },
    project: (scope, draft) => ({
      value: draft.name,
      placeholder: scope.ctx.kind === "ai" ? scope.preset?.name || "" : "平台名称"
    }),
    html: (projection) =>
      fieldBlock(
        "名称",
        `<input class="provider-editor-name" id="provider-editor-name" type="text" placeholder="${escapeHtml(projection.placeholder ?? "")}" value="${inputValue(projection)}" />`,
        "provider-editor-name"
      ),
    apply: (dialog, projection) => {
      const input = dialog.querySelector<HTMLInputElement>(".provider-editor-name");
      if (!input) return;
      input.value = projection.value ?? "";
      input.placeholder = projection.placeholder ?? "";
    }
  },

  baseUrl: {
    input: { draftKey: "baseUrl", selector: ".provider-editor-baseurl" },
    project: (scope, draft) => {
      if (scope.ctx.kind === "asr" && isDeepSeekAsrPreset(scope.preset)) {
        return { value: DEEPSEEK_ASR_BASE_URL, hidden: true, required: false };
      }
      if (
        !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
        scope.ctx.kind === "asr" &&
        isBuiltinOfflineAsrProvider(scope.preset)
      ) {
        return { value: "", hidden: true, required: false };
      }
      return { value: draft.baseUrl, hidden: false, required: true };
    },
    html: (projection) =>
      fieldBlock(
        "API 地址",
        `<input class="provider-editor-baseurl" id="provider-editor-baseurl" type="text"${projection.required === false ? "" : " required"} pattern="https?://.+" placeholder="如 https://api.openai.com/v1" value="${inputValue(projection)}" />`,
        "provider-editor-baseurl",
        "provider-editor-error-baseurl",
        projection.hidden === true
      ),
    apply: (dialog, projection) => {
      const input = dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl");
      if (!input) return;
      const field = input.closest<HTMLElement>(".provider-editor-field");
      if (field) field.hidden = projection.hidden === true;
      input.required = projection.required !== false;
      const nextValue = projection.value ?? "";
      if (input.value !== nextValue) input.value = nextValue;
    }
  },

  apiKey: {
    input: { draftKey: "apiKey", selector: ".provider-editor-apikey" },
    project: (scope, draft) => {
      if (usesAiCredentialReference(scope.ctx.kind, scope.preset?.id)) {
        return { hidden: true, required: false, linkHidden: true };
      }
      if (scope.ctx.kind === "asr" && isTencentAsrPreset(scope.preset)) {
        return { hidden: true, required: false, linkHidden: true };
      }
      if (
        !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
        scope.ctx.kind === "asr" &&
        isBuiltinOfflineAsrProvider(scope.preset)
      ) {
        return { hidden: true, required: false, linkHidden: true };
      }
      const keyRequired = scope.family.isKeyRequired(scope.preset);
      const placeholder =
        scope.ctx.reconfirmKey && keyRequired
          ? KEY_RECONFIRM_MESSAGE
          : scope.family.apiKeyPlaceholder(scope.preset, scope.ctx.hasSavedKey);
      const credentialLink = resolveApiKeyCredentialLink(scope);
      const projection: FieldProjection = {
        placeholder,
        required: keyRequired && !scope.ctx.hasSavedKey,
        linkHidden: !credentialLink,
        ...(credentialLink ? { linkHref: credentialLink.href, linkLabel: credentialLink.label } : {})
      };
      if (scope.ctx.kind !== "ai") projection.value = draft.apiKey;
      return projection;
    },
    html: (projection) =>
      `<div class="provider-editor-field" ${projection.hidden ? "hidden" : ""}>
          <div class="provider-editor-label-row">
            <label class="provider-editor-label" for="provider-editor-apikey">API Key</label>
            <a class="provider-editor-helper-link provider-editor-apikey-link" href="${escapeHtml(projection.linkHref ?? "")}" target="_blank" rel="noopener noreferrer"${projection.linkHidden !== false ? " hidden" : ""}>${escapeHtml(projection.linkLabel ?? "")}</a>
          </div>
          <input class="provider-editor-apikey" id="provider-editor-apikey" type="password" placeholder="${escapeHtml(projection.placeholder ?? "")}" autocomplete="off" ${projection.required ? "required" : ""} />
          <p class="provider-editor-field-error" id="provider-editor-error-apikey" hidden></p>
        </div>`,
    apply: (dialog, projection) => {
      const input = dialog.querySelector<HTMLInputElement>(".provider-editor-apikey");
      if (!input) return;
      const field = input.closest<HTMLElement>(".provider-editor-field");
      if (field) field.hidden = projection.hidden === true;
      const link = dialog.querySelector<HTMLAnchorElement>(".provider-editor-apikey-link");
      if (link) {
        link.hidden = projection.linkHidden !== false;
        if (projection.linkHref) link.setAttribute("href", projection.linkHref);
        if (projection.linkLabel) link.textContent = projection.linkLabel;
      }
      input.placeholder = projection.placeholder ?? "";
      input.required = projection.required === true;
      if (projection.value !== undefined && input.value !== projection.value) input.value = projection.value;
    }
  },

  tencentSecretId: {
    input: { draftKey: "secretId", selector: ".provider-editor-tencent-secret-id" },
    project: (scope, draft) => {
      if (scope.ctx.kind !== "asr" || !isTencentAsrPreset(scope.preset)) {
        return { hidden: true, required: false, linkHidden: true };
      }
      const keyRequired = scope.family.isKeyRequired(scope.preset);
      const placeholder =
        scope.ctx.reconfirmKey && keyRequired
          ? KEY_RECONFIRM_MESSAGE
          : scope.ctx.hasSavedKey
            ? TENCENT_SAVED_KEY_PLACEHOLDER
            : "填写腾讯云 SecretId";
      const credentialLink = resolveApiKeyCredentialLink(scope);
      return {
        hidden: false,
        value: String(draft.secretId || ""),
        placeholder,
        required: keyRequired && !scope.ctx.hasSavedKey,
        linkHidden: !credentialLink,
        ...(credentialLink ? { linkHref: credentialLink.href, linkLabel: credentialLink.label } : {})
      };
    },
    html: (projection) =>
      `<div class="provider-editor-field provider-editor-field-tencent-secret-id"${projection.hidden ? " hidden" : ""}>
          <div class="provider-editor-label-row">
            <label class="provider-editor-label" for="provider-editor-tencent-secret-id">SecretId</label>
            <a class="provider-editor-helper-link provider-editor-tencent-key-link" href="${escapeHtml(projection.linkHref ?? "")}" target="_blank" rel="noopener noreferrer"${projection.linkHidden !== false ? " hidden" : ""}>${escapeHtml(projection.linkLabel ?? "")}</a>
          </div>
          <input class="provider-editor-tencent-secret-id" id="provider-editor-tencent-secret-id" type="text" placeholder="${escapeHtml(projection.placeholder ?? "")}" value="${inputValue(projection)}" autocomplete="off" ${projection.required ? "required" : ""} />
          <p class="provider-editor-field-error" id="provider-editor-error-tencent-secret-id" hidden></p>
        </div>`,
    apply: (dialog, projection) => {
      const input = dialog.querySelector<HTMLInputElement>(".provider-editor-tencent-secret-id");
      if (!input) return;
      const field = input.closest<HTMLElement>(".provider-editor-field");
      if (field) field.hidden = projection.hidden === true;
      const link = dialog.querySelector<HTMLAnchorElement>(".provider-editor-tencent-key-link");
      if (link) {
        link.hidden = projection.linkHidden !== false;
        if (projection.linkHref) link.setAttribute("href", projection.linkHref);
        if (projection.linkLabel) link.textContent = projection.linkLabel;
      }
      input.placeholder = projection.placeholder ?? "";
      input.required = projection.required === true;
      if (projection.value !== undefined && input.value !== projection.value) input.value = projection.value;
    }
  },

  tencentSecretKey: {
    input: { draftKey: "secretKey", selector: ".provider-editor-tencent-secret-key" },
    project: (scope, draft) => {
      if (scope.ctx.kind !== "asr" || !isTencentAsrPreset(scope.preset)) {
        return { hidden: true, required: false };
      }
      const keyRequired = scope.family.isKeyRequired(scope.preset);
      const placeholder =
        scope.ctx.reconfirmKey && keyRequired
          ? KEY_RECONFIRM_MESSAGE
          : scope.ctx.hasSavedKey
            ? TENCENT_SAVED_KEY_PLACEHOLDER
            : "填写腾讯云 SecretKey";
      return {
        hidden: false,
        value: String(draft.secretKey || ""),
        placeholder,
        required: keyRequired && !scope.ctx.hasSavedKey
      };
    },
    html: (projection) =>
      `<div class="provider-editor-field provider-editor-field-tencent-secret-key"${projection.hidden ? " hidden" : ""}>
          <label class="provider-editor-label" for="provider-editor-tencent-secret-key">SecretKey</label>
          <input class="provider-editor-tencent-secret-key" id="provider-editor-tencent-secret-key" type="password" placeholder="${escapeHtml(projection.placeholder ?? "")}" value="${inputValue(projection)}" autocomplete="off" ${projection.required ? "required" : ""} />
          <p class="provider-editor-field-error" id="provider-editor-error-tencent-secret-key" hidden></p>
        </div>`,
    apply: (dialog, projection) => {
      const input = dialog.querySelector<HTMLInputElement>(".provider-editor-tencent-secret-key");
      if (!input) return;
      const field = input.closest<HTMLElement>(".provider-editor-field");
      if (field) field.hidden = projection.hidden === true;
      input.placeholder = projection.placeholder ?? "";
      input.required = projection.required === true;
      if (projection.value !== undefined && input.value !== projection.value) input.value = projection.value;
    }
  },

  tencentAppId: {
    input: { draftKey: "appId", selector: ".provider-editor-tencent-app-id" },
    project: (scope, draft) => {
      if (scope.ctx.kind !== "asr" || !isTencentAsrPreset(scope.preset)) {
        return { hidden: true, required: false };
      }
      return {
        hidden: false,
        value: String(draft.appId || ""),
        placeholder: TENCENT_APP_ID_PLACEHOLDER,
        required: false
      };
    },
    html: (projection) =>
      `<div class="provider-editor-field provider-editor-field-tencent-app-id"${projection.hidden ? " hidden" : ""}>
          <label class="provider-editor-label" for="provider-editor-tencent-app-id">AppID（可选，用于开启极速版 5h/月免费额度）</label>
          <input class="provider-editor-tencent-app-id" id="provider-editor-tencent-app-id" type="text" placeholder="${escapeHtml(projection.placeholder ?? "")}" value="${inputValue(projection)}" autocomplete="off" />
        </div>`,
    apply: (dialog, projection) => {
      const input = dialog.querySelector<HTMLInputElement>(".provider-editor-tencent-app-id");
      if (!input) return;
      const field = input.closest<HTMLElement>(".provider-editor-field");
      if (field) field.hidden = projection.hidden === true;
      input.placeholder = projection.placeholder ?? "";
      input.required = false;
      if (projection.value !== undefined && input.value !== projection.value) input.value = projection.value;
    }
  },

  model: {
    input: { draftKey: "model", selector: ".provider-editor-model" },
    project: (scope, draft) => {
      if (scope.family.modelSource !== "input") return {};
      if (scope.ctx.kind === "asr" && isDeepSeekAsrPreset(scope.preset)) {
        return { value: "", hidden: true, required: false };
      }
      if (scope.ctx.kind === "asr" && isTencentAsrPreset(scope.preset)) {
        return { value: normalizeTencentFreeEngine(draft.model), hidden: true, required: false };
      }
      if (
        !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
        scope.ctx.kind === "asr" &&
        isBuiltinOfflineAsrProvider(scope.preset)
      ) {
        return { value: draft.model.trim() || scope.preset?.model || BUILTIN_OFFLINE_ASR_MODEL_ID, hidden: false, required: true };
      }
      return { value: draft.model, hidden: false, required: true };
    },
    html: (projection) =>
      `<div class="provider-editor-field"${projection.hidden ? " hidden" : ""}>
          <label class="provider-editor-label" for="provider-editor-model">模型</label>
          ${buildModelPickerField({
            inputClass: "provider-editor-model",
            inputId: "provider-editor-model",
            placeholder: "模型名",
            value: projection.value ?? ""
          })}
          <p class="provider-editor-field-error" id="provider-editor-error-model" hidden></p>
        </div>`,
    apply: (dialog, projection, scope) => {
      const input = dialog.querySelector<HTMLInputElement>(".provider-editor-model");
      if (!input) return;
      const field = input.closest<HTMLElement>(".provider-editor-field");
      if (field) field.hidden = projection.hidden === true;
      if (!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox")) {
        const isBuiltinOffline = scope.ctx.kind === "asr" && isBuiltinOfflineAsrProvider(scope.preset);
        input.readOnly = isBuiltinOffline;
        const toggle = field?.querySelector<HTMLElement>(".ai-provider-model-toggle");
        if (toggle) toggle.hidden = isBuiltinOffline;
      }
      const nextValue = projection.value ?? "";
      if (input.value !== nextValue) {
        input.value = nextValue;
      }
      input.required = projection.required === true;
    }
  },

  tencentEngine: {
    project: (scope, draft) => {
      if (scope.ctx.kind !== "asr" || !isTencentAsrPreset(scope.preset)) {
        return { hidden: true };
      }
      return { hidden: false, value: normalizeTencentFreeEngine(draft.model) };
    },
    html: (projection) =>
      `<div class="provider-editor-field provider-editor-field-tencent-engine"${projection.hidden ? " hidden" : ""}>
          <label class="provider-editor-label" for="provider-editor-tencent-engine">识别引擎（免费通用）</label>
          <select class="provider-editor-tencent-engine" id="provider-editor-tencent-engine">${tencentEngineOptionsHtml(projection.value ?? TENCENT_ASR_AUTO_ENGINE)}</select>
        </div>`,
    apply: (dialog, projection) => {
      const field = dialog.querySelector<HTMLElement>(".provider-editor-field-tencent-engine");
      if (field) field.hidden = projection.hidden === true;
      const select = dialog.querySelector<HTMLSelectElement>(".provider-editor-tencent-engine");
      if (select && projection.value !== undefined) {
        const current = normalizeTencentFreeEngine(projection.value);
        const desiredValues = tencentEngineOptionValues(current);
        const existingValues = Array.from(select.options).map((opt) => opt.value);
        const optionsChanged =
          existingValues.length !== desiredValues.length ||
          existingValues.some((val, index) => val !== desiredValues[index]);
        if (optionsChanged) {
          select.innerHTML = tencentEngineOptionsHtml(current);
          rebuildCustomSelectOptions(select);
        }
        setCustomSelectValue(select, current);
      }
    }
  },

  protocolNotes: {
    project: (scope, draft) => {
      if (!scope.family.usesProtocol) return {};
      const text = protocolNotes(draft.protocol);
      return { hidden: !text, text };
    },
    html: (projection) =>
      `<p class="provider-editor-protocol-notes" ${projection.hidden ? "hidden" : ""}>${escapeHtml(projection.text ?? "")}</p>`,
    apply: (dialog, projection) => {
      const node = dialog.querySelector<HTMLElement>(".provider-editor-protocol-notes");
      if (!node) return;
      node.hidden = projection.hidden === true;
      node.textContent = projection.text ?? "";
    }
  },

  presetNote: {
    project: (scope, draft) => {
      if (scope.ctx.kind !== "asr") {
        return { hidden: true, text: "" };
      }
      if (scope.preset?.id === SILICONFLOW_ASR_PRESET_ID) {
        const annotation = resolveAsrPresetModelAnnotation(scope.preset, draft.model);
        if (annotation?.note) {
          return { hidden: false, text: annotation.note };
        }
        const baseNote = String(scope.preset.note || "").trim();
        const hint = `免费模型可选 ${SILICONFLOW_SENSEVOICE_MODEL_ID}（${SILICONFLOW_SENSEVOICE_BADGE_LABEL}）。`;
        const text = baseNote ? `${baseNote} ${hint}` : hint;
        return { hidden: false, text };
      }
      if (
        !isDeepSeekAsrPreset(scope.preset) &&
        !(!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
          isBuiltinOfflineAsrProvider(scope.preset))
      ) {
        return { hidden: true, text: "" };
      }
      const text = String(scope.preset?.note || "").trim();
      return { hidden: !text, text };
    },
    html: (projection) =>
      `<p class="provider-editor-protocol-notes provider-editor-preset-note" ${projection.hidden ? "hidden" : ""}>${escapeHtml(projection.text ?? "")}</p>`,
    apply: (dialog, projection) => {
      const node = dialog.querySelector<HTMLElement>(".provider-editor-preset-note");
      if (!node) return;
      node.hidden = projection.hidden === true;
      node.textContent = projection.text ?? "";
    }
  },

  voice: {
    project: (scope, draft) => {
      if (scope.ctx.kind !== "live" || !isMossLivePreset(scope.preset)) return { hidden: true };
      return { hidden: false, value: String(draft.voiceId || "") };
    },
    html: (projection, scope) =>
      `<div class="provider-editor-field provider-editor-field-voice" ${projection.hidden ? "hidden" : ""}>
          <label class="provider-editor-label">音色</label>
          <select class="provider-editor-voice">${voiceOptionsHtml(scope, projection.value ?? "")}</select>
        </div>`,
    apply: (dialog, projection, scope) => {
      const field = dialog.querySelector<HTMLElement>(".provider-editor-field-voice");
      if (field) field.hidden = projection.hidden === true;
      const select = dialog.querySelector<HTMLSelectElement>(".provider-editor-voice");
      if (select) {
        select.innerHTML = voiceOptionsHtml(scope, projection.value ?? "");
        if (projection.value !== undefined) {
          setCustomSelectValue(select, projection.value);
        }
        rebuildCustomSelectOptions(select);
      }
    }
  },

  catalogEmpty: {
    project: (scope, draft) => (scope.family.modelSource === "catalog" ? { hidden: draft.models.length > 0 } : {}),
    html: (projection) =>
      `<p class="provider-editor-catalog-empty" ${projection.hidden ? "hidden" : ""}>未添加模型</p>`,
    apply: (dialog, projection) => {
      const node = dialog.querySelector<HTMLElement>(".provider-editor-catalog-empty");
      if (node) node.hidden = projection.hidden === true;
    }
  },

  liveGeminiNativeSearch: {
    project: (scope, draft) => {
      const isGeminiLive = scope.ctx.kind === "live" && isGeminiLivePreset(scope.preset);
      return {
        hidden: !isGeminiLive,
        checked: isGeminiLive && draft.liveGeminiNativeSearch === true
      };
    },
    html: (projection) =>
      `<div class="provider-editor-field provider-editor-field-gemini-search" ${projection.hidden ? "hidden" : ""}>
        <div class="biliscript-toggle-row">
          <span class="biliscript-toggle-text">Gemini 伴看使用原生 Google 搜索</span>
          <label class="biliscript-toggle-switch">
            <input class="provider-editor-gemini-search biliscript-toggle-input" type="checkbox" ${projection.checked ? "checked" : ""} aria-label="Gemini 伴看使用原生 Google 搜索" />
            <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
          </label>
        </div>
      </div>`,
    apply: (dialog, projection) => {
      const container = dialog.querySelector<HTMLElement>(".provider-editor-field-gemini-search");
      if (container) container.hidden = projection.hidden === true;
      const input = dialog.querySelector<HTMLInputElement>(".provider-editor-gemini-search");
      if (input && projection.checked !== undefined) {
        input.checked = projection.checked;
      }
    }
  }
};

export function projectEditorFields(
  draft: EditorDraftView,
  ctx: ProjectionContext
): Record<ProjectionFieldKey, FieldProjection> {
  const scope = scopeOf(draft, ctx);
  return Object.fromEntries(
    (Object.entries(FIELDS) as [ProjectionFieldKey, FieldSpec][]).map(([key, spec]) => [
      key,
      spec.project(scope, draft)
    ])
  ) as Record<ProjectionFieldKey, FieldProjection>;
}

export function projectionBlocks(
  draft: EditorDraftView,
  ctx: ProjectionContext
): Record<ProjectionFieldKey, string> {
  const scope = scopeOf(draft, ctx);
  return Object.fromEntries(
    (Object.entries(FIELDS) as [ProjectionFieldKey, FieldSpec][]).map(([key, spec]) => [
      key,
      spec.html(spec.project(scope, draft), scope)
    ])
  ) as Record<ProjectionFieldKey, string>;
}

export function applyFieldProjection(dialog: HTMLElement, draft: EditorDraftView, ctx: ProjectionContext): void {
  const scope = scopeOf(draft, ctx);
  for (const spec of Object.values(FIELDS)) {
    spec.apply(dialog, spec.project(scope, draft), scope);
  }
}

export const DRAFT_INPUT_FIELDS: readonly { key: DraftInputKey; selector: string }[] = (
  Object.values(FIELDS) as FieldSpec[]
).flatMap((spec) => (spec.input ? [{ key: spec.input.draftKey, selector: spec.input.selector }] : []));

export type EditorFieldKey =
  | "baseUrl"
  | "apiKey"
  | "tencentSecretId"
  | "tencentSecretKey"
  | "model"
  | "models";

export interface EditorFieldIssue {
  field: EditorFieldKey;
  message: string;
}

const VALIDATION_FIELD_DOM: Record<EditorFieldKey, { control: string; error: string }> = {
  baseUrl: { control: ".provider-editor-baseurl", error: "provider-editor-error-baseurl" },
  apiKey: { control: ".provider-editor-apikey", error: "provider-editor-error-apikey" },
  tencentSecretId: {
    control: ".provider-editor-tencent-secret-id",
    error: "provider-editor-error-tencent-secret-id"
  },
  tencentSecretKey: {
    control: ".provider-editor-tencent-secret-key",
    error: "provider-editor-error-tencent-secret-key"
  },
  model: { control: ".provider-editor-model", error: "provider-editor-error-model" },
  models: { control: '[data-provider-editor-action="add-model"]', error: "provider-editor-error-models" }
};

export const VALIDATION_FIELD_ORDER: readonly EditorFieldKey[] = [
  "baseUrl",
  "apiKey",
  "tencentSecretId",
  "tencentSecretKey",
  "model",
  "models"
];
const HTTP_URL_RE = /^https?:\/\/.+/i;

export interface EditorValidationOptions {
  firstSetup: boolean;
  reconfirmRequired: boolean;
}

export interface IssueForEditorFieldParams {
  field: EditorFieldKey;
  draft: EditorDraftView;
  ctx: ProjectionContext;
  options: EditorValidationOptions;
}

export interface ValidateEditorFieldsParams {
  draft: EditorDraftView;
  ctx: ProjectionContext;
  options: EditorValidationOptions;
  fields?: readonly EditorFieldKey[];
}

export function issueForEditorField({
  field,
  draft,
  ctx,
  options
}: IssueForEditorFieldParams): EditorFieldIssue | null {
  const family = PROVIDER_FAMILY_ROWS[ctx.kind];
  const preset = family.resolvePreset(ctx.presets, draft.presetId);
  if (field === "baseUrl") {
    const projection = projectEditorFields(draft, ctx).baseUrl;
    if (projection.hidden) return null;
    const baseUrl = draft.baseUrl.trim();
    if (!baseUrl) return { field, message: "请填写 API 地址" };
    if (!HTTP_URL_RE.test(baseUrl)) return { field, message: "API 地址需以 http:// 或 https:// 开头" };
    try {
      new URL(baseUrl);
    } catch {
      return { field, message: "请输入合法的 API 地址" };
    }
    return null;
  }
  if (field === "apiKey") {
    const projection = projectEditorFields(draft, ctx).apiKey;
    if (projection.hidden) return null;
    if (projection.required && !draft.apiKey.trim()) {
      if (options.reconfirmRequired) {
        return { field, message: KEY_RECONFIRM_MESSAGE };
      }
      const name = draft.name.trim() || preset?.name || "自定义";
      return { field, message: `平台「${name}」需要填写 API Key` };
    }
    return null;
  }
  if (field === "tencentSecretId") {
    const projection = projectEditorFields(draft, ctx).tencentSecretId;
    if (projection.hidden) return null;
    if (projection.required && !String(draft.secretId || "").trim()) {
      if (options.reconfirmRequired) {
        return { field, message: KEY_RECONFIRM_MESSAGE };
      }
      return { field, message: "请填写腾讯云 SecretId" };
    }
    return null;
  }
  if (field === "tencentSecretKey") {
    const projection = projectEditorFields(draft, ctx).tencentSecretKey;
    if (projection.hidden) return null;
    if (projection.required && !String(draft.secretKey || "").trim()) {
      if (options.reconfirmRequired) {
        return { field, message: KEY_RECONFIRM_MESSAGE };
      }
      return { field, message: "请填写腾讯云 SecretKey" };
    }
    return null;
  }
  if (field === "model") {
    if (family.editor.modelSource !== "input") return null;
    const projection = projectEditorFields(draft, ctx).model;
    if (projection.hidden) return null;
    if (!draft.model.trim()) return { field, message: "请填写模型名" };
    return null;
  }
  if (options.firstSetup && ctx.kind === "ai" && !draft.models.some((model) => model.trim())) {
    return { field, message: "请至少添加一个模型后再保存" };
  }
  return null;
}

export function validateEditorFields({
  draft,
  ctx,
  options,
  fields = VALIDATION_FIELD_ORDER
}: ValidateEditorFieldsParams): EditorFieldIssue[] {
  return fields.flatMap((field) => {
    const issue = issueForEditorField({ field, draft, ctx, options });
    return issue ? [issue] : [];
  });
}

function controlOfField(dialog: HTMLElement, field: EditorFieldKey): HTMLElement | null {
  if (field === "models") {
    const empty = Array.from(dialog.querySelectorAll<HTMLInputElement>(".provider-editor-model-id")).find(
      (input) => !input.value.trim()
    );
    if (empty) return empty;
  }
  return dialog.querySelector<HTMLElement>(VALIDATION_FIELD_DOM[field].control) ?? null;
}

export function applyFieldIssueDom(dialog: HTMLElement, field: EditorFieldKey, issue: EditorFieldIssue | null): void {
  const { control: selector, error: errorId } = VALIDATION_FIELD_DOM[field];
  const error = dialog.querySelector<HTMLElement>(`#${errorId}`);
  const controls =
    field === "models"
      ? [
          ...Array.from(dialog.querySelectorAll<HTMLElement>(".provider-editor-model-id")),
          ...Array.from(dialog.querySelectorAll<HTMLElement>(selector))
        ]
      : Array.from(dialog.querySelectorAll<HTMLElement>(selector));
  for (const control of controls) {
    control.removeAttribute("aria-invalid");
    if (control.getAttribute("aria-describedby") === errorId) {
      control.removeAttribute("aria-describedby");
    }
  }
  if (error) {
    error.hidden = !issue;
    error.textContent = issue?.message ?? "";
  }
  if (issue) {
    const target = controlOfField(dialog, field);
    target?.setAttribute("aria-invalid", "true");
    target?.setAttribute("aria-describedby", errorId);
  }
}

export function renderEditorFieldIssues(
  dialog: HTMLElement,
  issues: readonly EditorFieldIssue[],
  fields: readonly EditorFieldKey[] = VALIDATION_FIELD_ORDER
): void {
  for (const field of fields) {
    applyFieldIssueDom(dialog, field, issues.find((entry) => entry.field === field) ?? null);
  }
}

export function focusEditorField(dialog: HTMLElement, field: EditorFieldKey): void {
  const control = controlOfField(dialog, field);
  const error = dialog.querySelector<HTMLElement>(`#${VALIDATION_FIELD_DOM[field].error}`);
  control?.focus();
  control?.scrollIntoView?.({ block: "nearest" });
  error?.scrollIntoView?.({ block: "nearest" });
}
