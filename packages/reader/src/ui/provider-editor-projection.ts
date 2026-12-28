import { escapeHtml } from "@biliscript/core/shared/string-utils";
import {
  ASR_CUSTOM_STREAMING_PROTOCOL_OPTIONS,
  ASR_STREAMING_LANGUAGE_OPTIONS,
  SILICONFLOW_ASR_PRESET_ID,
  SILICONFLOW_SENSEVOICE_BADGE_LABEL,
  SILICONFLOW_SENSEVOICE_MODEL_ID,
  TENCENT_ASR_AUTO_ENGINE,
  TENCENT_ASR_UI_ENGINES,
  normalizeAsrStreamingLanguage,
  presetBaseUrlForProtocol,
  resolveAsrPresetModelAnnotation,
  type AsrStreamingProtocol,
  type TencentAsrEngineSetting
} from "@biliscript/core/settings/presets";
import { validateStreamingUrl } from "@biliscript/core/asr/streaming";
import { resolvePresetCredentialMeta } from "./preset-credentials.js";
import { PROTOCOL_ADAPTERS, PROTOCOL_OPTIONS, resolveAdapter, type AiProtocol } from "@biliscript/core/ai/protocol-adapter";
import { buildModelPickerField } from "./model-picker.js";
import { rebuildCustomSelectOptions, setCustomSelectValue } from "./custom-select.js";
import {
  PROVIDER_FAMILY_ROWS,
  type FamilyEditorDeclaration,
  type ProviderEditorKind
} from "./provider-family.js";
import {
  normalizeTencentFreeEngine,
  resolveProviderPresetPolicy,
  type ProviderPresetPolicy
} from "./provider-preset-policy.js";
import type { ProviderRowPreset } from "./provider-row.js";
export interface LiveVoice { id: string; name: string }

export interface EditorDraft {
  mcpServerName?: string;
  mcpToolName?: string;
  magpieKeySource?: string;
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
  streamingUrl?: string;
  streamingModel?: string;
  streamingLanguage?: string;
  streamingProtocol?: string;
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
  readOnly?: boolean;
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
  | "streamingUrl"
  | "streamingModel"
  | "streamingLanguage"
  | "streamingProtocol"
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

export type DraftInputKey =
  | "name"
  | "baseUrl"
  | "streamingUrl"
  | "streamingModel"
  | "apiKey"
  | "secretId"
  | "secretKey"
  | "appId"
  | "model";

interface ProjectionScope {
  ctx: ProjectionContext;
  family: FamilyEditorDeclaration;
  preset: ProviderRowPreset | null;
  policy: ProviderPresetPolicy;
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
  const preset = family.resolvePreset(ctx.presets, draft.presetId);
  return {
    ctx,
    family: family.editor,
    preset,
    policy: resolveProviderPresetPolicy(ctx.kind, preset)
  };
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

export function bridgeSourceField(kind: ProviderEditorKind): string {
  if (kind !== "search" && kind !== "ai") return "";
  return fieldBlock(
    kind === "search" ? "MCP 搜索工具" : "复用 Magpie MCP 配置",
    '<select id="provider-editor-bridge" class="provider-editor-bridge"></select>',
    "provider-editor-bridge", undefined, true
  );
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

function streamingLanguageOptionsHtml(selected: string): string {
  const current = normalizeAsrStreamingLanguage(selected);
  return ASR_STREAMING_LANGUAGE_OPTIONS.map(
    (option) =>
      `<option value="${escapeHtml(option.value)}" ${option.value === current ? "selected" : ""}>${escapeHtml(option.label)}</option>`
  ).join("");
}

function normalizeCustomStreamingProtocol(value: unknown): AsrStreamingProtocol {
  return value === "pcm-json" ? "pcm-json" : "openai-realtime";
}

function customStreamingProtocolOptionsHtml(selected: string): string {
  const current = normalizeCustomStreamingProtocol(selected);
  return ASR_CUSTOM_STREAMING_PROTOCOL_OPTIONS.map(
    (option) =>
      `<option value="${escapeHtml(option.value)}" ${option.value === current ? "selected" : ""}>${escapeHtml(option.label)}</option>`
  ).join("");
}

function streamingModelLabel(scope: ProjectionScope): string {
  return scope.preset?.type === "tencent-asr" ? "流式识别引擎" : "流式模型";
}

function streamingModelPlaceholder(scope: ProjectionScope): string {
  if (scope.preset?.type === "tencent-asr") return "如 16k_zh";
  if (scope.preset?.type === "dashscope-paraformer") return "如 paraformer-realtime-v2";
  return "如 gpt-4o-transcribe";
}

function streamingModelValue(scope: ProjectionScope, draft: EditorDraftView): string {
  const value = draft.streamingModel;
  if (typeof value === "string") return value;
  return String(scope.preset?.streamingModel || "");
}

const FIELDS: Record<ProjectionFieldKey, FieldSpec> = {
  preset: {
    project: (_scope, draft) => ({ value: draft.presetId }),
    html: (projection, scope) => {
      const options = scope.ctx.presets
        .map((preset) => {
          const logoAttr =
            preset.id !== "custom"
              ? ` data-provider-logo="${escapeHtml(preset.id)}"`
              : "";
          return `<option value="${escapeHtml(preset.id)}"${logoAttr} ${preset.id === projection.value ? "selected" : ""}>${escapeHtml(preset.name)}</option>`;
        })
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
      if (scope.policy.fixedBaseUrl !== null) {
        return { value: scope.policy.fixedBaseUrl, hidden: true, required: false };
      }
      const placeholder = scope.preset?.id === "searxng" ? "如 https://search.example.org" : "如 https://api.openai.com/v1";
      return { value: draft.baseUrl, hidden: false, required: true, placeholder };
    },
    html: (projection) =>
      fieldBlock(
        "API 地址",
        `<input class="provider-editor-baseurl" id="provider-editor-baseurl" type="text"${projection.required === false ? "" : " required"} pattern="https?://.+" placeholder="${escapeHtml(projection.placeholder ?? "")}" value="${inputValue(projection)}" />`,
        "provider-editor-baseurl",
        "provider-editor-error-baseurl",
        projection.hidden === true
      ),
    apply: (dialog, projection) => {
      const input = dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl");
      if (!input) return;
      input.placeholder = projection.placeholder ?? "";
      const field = input.closest<HTMLElement>(".provider-editor-field");
      if (field) field.hidden = projection.hidden === true;
      input.required = projection.required !== false;
      const nextValue = projection.value ?? "";
      if (input.value !== nextValue) input.value = nextValue;
    }
  },

  streamingUrl: {
    input: { draftKey: "streamingUrl", selector: ".provider-editor-streaming-url" },
    project: (scope, draft) => {
      if (scope.policy.asrStreaming === "none") {
        return { hidden: true, required: false, readOnly: true, value: "" };
      }
      if (scope.policy.asrStreaming === "custom") {
        return { value: draft.streamingUrl ?? "", hidden: false, required: true, readOnly: false };
      }
      return {
        value: String(scope.preset?.streamingUrl || draft.streamingUrl || ""),
        hidden: false,
        required: false,
        readOnly: true
      };
    },
    html: (projection) =>
      fieldBlock(
        "流式 WebSocket 地址",
        `<input class="provider-editor-streaming-url" id="provider-editor-streaming-url" type="text"${projection.required ? " required" : ""}${projection.readOnly ? " readonly" : ""} placeholder="wss://example.com/realtime（回环地址可用 ws://）" value="${inputValue(projection)}" />`,
        "provider-editor-streaming-url",
        "provider-editor-error-streaming-url",
        projection.hidden === true
      ),
    apply: (dialog, projection) => {
      const input = dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-url");
      if (!input) return;
      const field = input.closest<HTMLElement>(".provider-editor-field");
      if (field) field.hidden = projection.hidden === true;
      input.required = projection.required === true;
      input.readOnly = projection.readOnly === true;
      const nextValue = projection.value ?? "";
      if (input.value !== nextValue) input.value = nextValue;
    }
  },

  streamingModel: {
    input: { draftKey: "streamingModel", selector: ".provider-editor-streaming-model" },
    project: (scope, draft) => {
      if (scope.policy.asrStreaming === "none") {
        return { hidden: true, required: false, value: "" };
      }
      const required =
        scope.policy.asrStreaming === "custom" &&
        normalizeCustomStreamingProtocol(draft.streamingProtocol) === "openai-realtime";
      return {
        value: streamingModelValue(scope, draft),
        placeholder: streamingModelPlaceholder(scope),
        hidden: false,
        required
      };
    },
    html: (projection, scope) =>
      fieldBlock(
        streamingModelLabel(scope),
        `<input class="provider-editor-streaming-model" id="provider-editor-streaming-model" type="text"${projection.required ? " required" : ""} placeholder="${escapeHtml(projection.placeholder ?? "")}" value="${inputValue(projection)}" />`,
        "provider-editor-streaming-model",
        "provider-editor-error-streaming-model",
        projection.hidden === true
      ),
    apply: (dialog, projection, scope) => {
      const input = dialog.querySelector<HTMLInputElement>(".provider-editor-streaming-model");
      if (!input) return;
      const field = input.closest<HTMLElement>(".provider-editor-field");
      if (field) {
        field.hidden = projection.hidden === true;
        const label = field.querySelector<HTMLLabelElement>(".provider-editor-label");
        if (label) label.textContent = streamingModelLabel(scope);
      }
      input.required = projection.required === true;
      input.placeholder = projection.placeholder ?? "";
      const nextValue = projection.value ?? "";
      if (input.value !== nextValue) input.value = nextValue;
    }
  },

  streamingLanguage: {
    project: (scope, draft) => {
      if (scope.policy.asrStreaming === "none") return { hidden: true };
      return {
        hidden: false,
        value: normalizeAsrStreamingLanguage(draft.streamingLanguage ?? scope.preset?.streamingLanguage)
      };
    },
    html: (projection) =>
      `<div class="provider-editor-field provider-editor-field-streaming-language"${projection.hidden ? " hidden" : ""}>
          <label class="provider-editor-label" for="provider-editor-streaming-language">流式语言</label>
          <select class="provider-editor-streaming-language" id="provider-editor-streaming-language">${streamingLanguageOptionsHtml(projection.value ?? "zh")}</select>
        </div>`,
    apply: (dialog, projection) => {
      const field = dialog.querySelector<HTMLElement>(".provider-editor-field-streaming-language");
      if (field) field.hidden = projection.hidden === true;
      const select = dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-language");
      if (select && projection.value !== undefined) {
        setCustomSelectValue(select, normalizeAsrStreamingLanguage(projection.value));
      }
    }
  },

  streamingProtocol: {
    project: (scope, draft) => {
      if (scope.policy.asrStreaming !== "custom") return { hidden: true, value: "" };
      return {
        hidden: false,
        value: normalizeCustomStreamingProtocol(draft.streamingProtocol)
      };
    },
    html: (projection) =>
      `<div class="provider-editor-field provider-editor-field-streaming-protocol"${projection.hidden ? " hidden" : ""}>
          <label class="provider-editor-label" for="provider-editor-streaming-protocol">流式协议</label>
          <select class="provider-editor-streaming-protocol" id="provider-editor-streaming-protocol">${customStreamingProtocolOptionsHtml(projection.value ?? "openai-realtime")}</select>
        </div>`,
    apply: (dialog, projection) => {
      const field = dialog.querySelector<HTMLElement>(".provider-editor-field-streaming-protocol");
      if (field) field.hidden = projection.hidden === true;
      const select = dialog.querySelector<HTMLSelectElement>(".provider-editor-streaming-protocol");
      if (select && projection.value !== undefined) {
        setCustomSelectValue(select, normalizeCustomStreamingProtocol(projection.value));
      }
    }
  },

  apiKey: {
    input: { draftKey: "apiKey", selector: ".provider-editor-apikey" },
    project: (scope, draft) => {
      if (scope.policy.credentialMode !== "api-key") {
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
      if (draft.magpieKeySource) projection.placeholder = "将复用 " + draft.magpieKeySource + " 的 Key";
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
      if (scope.policy.credentialMode !== "tencent-secret-pair") {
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
      if (scope.policy.credentialMode !== "tencent-secret-pair") {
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
      if (scope.policy.credentialMode !== "tencent-secret-pair") {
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
      if (scope.policy.modelMode === "hidden") {
        return { value: "", hidden: true, required: false };
      }
      if (scope.policy.modelMode === "tencent-engine") {
        return { value: scope.policy.normalizeModel(draft.model), hidden: true, required: false };
      }
      if (scope.policy.modelMode === "readonly-offline") {
        return { value: scope.policy.normalizeModel(draft.model, { trim: true }), hidden: false, required: true };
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
      const isBuiltinOffline = scope.policy.modelMode === "readonly-offline";
      input.readOnly = isBuiltinOffline;
      const toggle = field?.querySelector<HTMLElement>(".ai-provider-model-toggle");
      if (toggle) toggle.hidden = isBuiltinOffline;
      const nextValue = projection.value ?? "";
      if (input.value !== nextValue) {
        input.value = nextValue;
      }
      input.required = projection.required === true;
    }
  },

  tencentEngine: {
    project: (scope, draft) => {
      if (scope.policy.modelMode !== "tencent-engine") {
        return { hidden: true };
      }
      return { hidden: false, value: scope.policy.normalizeModel(draft.model) };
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
      if (scope.ctx.kind === "asr" && scope.preset?.id === SILICONFLOW_ASR_PRESET_ID) {
        const annotation = resolveAsrPresetModelAnnotation(scope.preset, draft.model);
        if (annotation?.note) {
          return { hidden: false, text: annotation.note };
        }
        const baseNote = String(scope.preset.note || "").trim();
        const hint = `免费模型可选 ${SILICONFLOW_SENSEVOICE_MODEL_ID}（${SILICONFLOW_SENSEVOICE_BADGE_LABEL}）。`;
        const text = baseNote ? `${baseNote} ${hint}` : hint;
        return { hidden: false, text };
      }
      if (!scope.policy.showPresetNote) {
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
      if (scope.policy.liveFeatures !== "moss-voice") return { hidden: true };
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
      const isGeminiLive = scope.policy.liveFeatures === "gemini-native-search";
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
  | "streamingUrl"
  | "apiKey"
  | "tencentSecretId"
  | "tencentSecretKey"
  | "streamingModel"
  | "model"
  | "models";

export interface EditorFieldIssue {
  field: EditorFieldKey;
  message: string;
}

const VALIDATION_FIELD_DOM: Record<EditorFieldKey, { control: string; error: string }> = {
  baseUrl: { control: ".provider-editor-baseurl", error: "provider-editor-error-baseurl" },
  streamingUrl: {
    control: ".provider-editor-streaming-url",
    error: "provider-editor-error-streaming-url"
  },
  apiKey: { control: ".provider-editor-apikey", error: "provider-editor-error-apikey" },
  tencentSecretId: {
    control: ".provider-editor-tencent-secret-id",
    error: "provider-editor-error-tencent-secret-id"
  },
  tencentSecretKey: {
    control: ".provider-editor-tencent-secret-key",
    error: "provider-editor-error-tencent-secret-key"
  },
  streamingModel: {
    control: ".provider-editor-streaming-model",
    error: "provider-editor-error-streaming-model"
  },
  model: { control: ".provider-editor-model", error: "provider-editor-error-model" },
  models: { control: '[data-provider-editor-action="add-model"]', error: "provider-editor-error-models" }
};

export const VALIDATION_FIELD_ORDER: readonly EditorFieldKey[] = [
  "baseUrl",
  "streamingUrl",
  "apiKey",
  "tencentSecretId",
  "tencentSecretKey",
  "streamingModel",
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
  if (field === "streamingUrl") {
    if (ctx.kind !== "asr") return null;
    const projection = projectEditorFields(draft, ctx).streamingUrl;
    if (projection.hidden) return null;
    const policy = resolveProviderPresetPolicy(ctx.kind, preset);
    if (policy.asrStreaming === "preset") return null;
    const validation = validateStreamingUrl(draft.streamingUrl ?? "");
    if (!validation.ok) {
      return { field, message: validation.error || "WebSocket 地址无效" };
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
  if (field === "streamingModel") {
    if (ctx.kind !== "asr") return null;
    const projection = projectEditorFields(draft, ctx).streamingModel;
    if (projection.hidden) return null;
    if (projection.required && !String(draft.streamingModel ?? "").trim()) {
      return { field, message: "请填写流式模型名" };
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
