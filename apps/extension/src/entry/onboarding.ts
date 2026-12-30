import { installDesktopReaderControls } from "../ui/desktop-controls.js";
import { describeProviderFailure } from "@biliscript/reader/ui/provider-feedback";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { READING_CHEVRON_DOWN_ICON } from "@biliscript/reader/ui/reading-icons";
import {
  getAiCredentialStatusText,
  isAiCredentialKeyOptional,
  resolveAiCredentialEndpointBaseUrl,
  resolveAiCredentialReference,
  resolveAiCredentialTargetForConsumer
} from "@biliscript/core/settings/ai-credential-reference";
import { formatAsrProbeFailureMessage } from "@biliscript/core/settings/asr-failure-notice";
import { DEFAULT_SETTINGS, type Settings } from "@biliscript/core/settings/defaults";
import {
  ASR_PROVIDER_PRESETS,
  BAILIAN_ASR_PRESET_ID,
  DEEPSEEK_ASR_BASE_URL,
  DEEPSEEK_ASR_PRESET_ID,
  GROQ_ASR_PRESET_ID,
  MAGPIE_ASR_MODEL_ID,
  MAGPIE_ASR_PRESET_ID,
  OPENROUTER_ASR_PRESET_ID,
  SILICONFLOW_ASR_PRESET_ID,
  TENCENT_ASR_GUIDE_URL,
  TENCENT_ASR_PRESET_ID,
  TENCENT_ASR_UI_ENGINES,
  normalizeBaseUrl,
  presetBaseUrlForProtocol,
  type AiProviderPreset,
  type AsrProviderPreset
} from "@biliscript/core/settings/presets";
import { EXTENSION_AI_PRESETS as PRESETS } from "../core/ai-presets.js";
import { resolvePresetCredentialMeta } from "@biliscript/reader/ui/preset-credentials";
import {
  normalizeAsrAutoFallback,
  normalizeReaderPalette,
  validateAiProviders
} from "@biliscript/core/settings/validators";
import {
  resolveEffectiveTheme,
  resolveReaderThemeMode,
  writeThemeSnapshot
} from "../shared/host-theme.js";
import { collectPermissionMatchPatterns, hasHostPermissionViaBackground, requestProviderOriginsViaBackground } from "../core/host-permissions.js";
import { PROTOCOL_OPTIONS, resolveAdapter, type AiProtocol } from "@biliscript/core/ai/protocol-adapter";
import { fetchProviderModels, resolveAiModelListTarget } from "../ai/provider-models.js";
import { testAiProviderConnection } from "../ai/provider-test.js";
import {
  normalizeAsrProvider,
  resolveActiveAsrProviderId
} from "@biliscript/core/asr/asr-provider-normalize";
import { listAsrModels } from "../asr/provider-models.js";
import { testAsrConnection } from "../asr/provider-test.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { isFirefoxRuntime } from "../shared/runtime-capabilities.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import type { AsrProviderListEntry, ProviderListEntry } from "../shared/messaging-protocol.js";
import { normalizeProviderModels, resolveCatalogModel } from "@biliscript/core/shared/selected-provider";
import {
  closeAllCustomSelects,
  initCustomSelect,
  setCustomSelectValue
} from "@biliscript/reader/ui/custom-select";
import { createModelCombobox, type ModelComboboxClasses } from "@biliscript/reader/ui/model-picker";
import {
  cancelFormShake,
  shakeFormTarget,
  shakeFormTargets,
  upgradeFormErrorSlot,
  type FormErrorSlotController
} from "@biliscript/reader/ui/form-error-feedback";
import { createKeyGuideController, resolveKeyGuideId } from "../ui/onboarding-key-guide.js";
import {
  DEEPSEEK_ASR_ACTIVE_TEXT,
  DEEPSEEK_ASR_PAID_HINT,
  buildDeepSeekAsrQuickUpsert,
  findDeepSeekAsrProvider,
  isDeepSeekAsrActive,
  isOfficialDeepSeekAiDraft
} from "@biliscript/reader/ui/ai-credential-link";
import {
  packProviderCredentialDraft,
  resolveProviderPermissionOrigins,
  resolveProviderPresetPolicy
} from "../ui/provider-preset-policy.js";
import { createProviderTransactions } from "../ui/provider-transaction.js";
import type { ProviderRowItem } from "@biliscript/reader/ui/provider-row";
import { bindSubpageScrollState } from "@biliscript/reader/ui/subpage-scroll-state";

const ONBOARDING_MODEL_COMBOBOX_CLASSES: ModelComboboxClasses = {
  wrapperSelector: ".model-picker-wrapper",
  openDropdownSelector: ".model-picker-dropdown:not([hidden])",
  triggerSelector: ".model-picker-toggle",
  optionClass: "model-picker-option custom-select-option",
  searchItemClass: "model-picker-search-item",
  searchInputClass: "model-picker-search-input",
  emptyItemClass: "model-picker-message model-picker-empty",
  messageClass: "model-picker-message",
  countClass: "model-picker-count"
};

const DEFAULT_AI_PRESET_ID = "modelscope";
const DEFAULT_ASR_PRESET_ID = BAILIAN_ASR_PRESET_ID;

const SUGGESTED_AI_MODELS: Readonly<Record<string, readonly string[]>> = {
  modelscope: [
    "deepseek-ai/DeepSeek-V4.1-Flash-1214",
    "Qwen/Qwen4-35B-A3B"
  ],
  deepseek: ["deepseek-flash", "deepseek-v4-pro"],
  qwen: ["qwen-plus", "qwen-max", "qwen-turbo"],
  zhipu: ["glm-4-plus", "glm-4-flash"],
  moonshot: ["kimi-k2-0905-preview"],
  minimax: ["MiniMax-M2.5"],
  mimo: ["mimo-v2-flash"],
  opencodego: ["glm-5"],
  openrouter: ["openai/gpt-4o-mini", "anthropic/claude-3.5-sonnet"],
  stepfun: ["step-2-mini"],
  amd: ["DeepSeek-V4.1-Flash", "Qwen3.8-Flash-Next"],
  sensenova: ["deepseek-v4.1-flash"],
  ollama: ["qwen3:8b"],
  gemini: ["gemini-2.5-flash", "gemini-2.5-pro"]
};

const SUGGESTED_ASR_MODELS: Readonly<Record<string, readonly string[]>> = {
  [BAILIAN_ASR_PRESET_ID]: ["paraformer-v2"],
  [GROQ_ASR_PRESET_ID]: ["whisper-large-v3-turbo", "whisper-large-v3"],
  [TENCENT_ASR_PRESET_ID]: [...TENCENT_ASR_UI_ENGINES],
  [OPENROUTER_ASR_PRESET_ID]: ["fish-audio/transcribe-2-pro:free"],
  [SILICONFLOW_ASR_PRESET_ID]: [
    "XingChenAGI/XingChenASR-V3.2",
    "XingChenAGI/XingChenASR-Diarize-V3.0",
    "XingChenAGI/XingChenASR-V3.2-Ultra",
    "FunAudioLLM/SenseVoiceSmall"
  ],
  "local-whisper": ["whisper-large-v3"],
  [MAGPIE_ASR_PRESET_ID]: [MAGPIE_ASR_MODEL_ID]
};

const AI_ENDPOINT_SUFFIX_RE = /(\/(?:chat\/completions|completions|messages|responses|models))+\/?$/i;
const ASR_ENDPOINT_SUFFIX_RE = /(\/(?:audio\/transcriptions|transcriptions|audio\/translations))+\/?$/i;
const CONSOLE_URL_PATH_RE = /\/(?:api[_-]?keys?|apikeys?|console|my\/settings|account\/ak|tokenfactory|token-plan)(?:\/|$)/i;

interface KeyMismatchWarning {
  message: string;
  switchPresetId?: string;
  switchLabel?: string;
}

interface BaseUrlSuggestion {
  message: string;
  suggestedUrl?: string;
}

function detectKeyMismatchWarning(
  kind: "ai" | "asr",
  presetId: string,
  rawKey: string
): KeyMismatchWarning | null {
  const key = rawKey.trim();
  if (key.length < 4) return null;
  if (kind === "ai") {
    if (presetId === "modelscope" && /^sk-/i.test(key)) {
      return {
        message: "检测到 sk- 开头（常见于 DeepSeek 或阿里云百炼），ModelScope 需填写 ms- 开头的 Key。",
        switchPresetId: "deepseek",
        switchLabel: "切到 DeepSeek"
      };
    }
    if (presetId === "deepseek" && /^ms[-_]/i.test(key)) {
      return {
        message: "检测到 ms- 开头（像是 ModelScope Key），是否要切换到 ModelScope？",
        switchPresetId: "modelscope",
        switchLabel: "切到 ModelScope"
      };
    }
    if (presetId === "deepseek" && /^AIza/.test(key)) {
      return {
        message: "检测到 AIza 开头（像是 Gemini Key），是否要切换到 Gemini？",
        switchPresetId: "gemini",
        switchLabel: "切到 Gemini"
      };
    }
    if (presetId === "gemini" && /^(?:sk-|ms[-_]|rc-)/i.test(key)) {
      return {
        message: "Gemini 官方 Key 通常以 AIza 开头，请确认是否选错平台。"
      };
    }
    return null;
  }

  if (presetId === BAILIAN_ASR_PRESET_ID) {
    if (/^gsk_/i.test(key)) {
      return {
        message: "检测到 gsk_ 开头（像是 Groq Key），是否要切换到 Groq？",
        switchPresetId: GROQ_ASR_PRESET_ID,
        switchLabel: "切到 Groq"
      };
    }
    if (/^ms[-_]/i.test(key)) {
      return {
        message: "检测到 ms- 开头（像是 ModelScope Key），此处需填写阿里云百炼 API Key。"
      };
    }
    if (/^AIza/.test(key)) {
      return {
        message: "检测到 AIza 开头（像是 Gemini Key），此处需填写阿里云百炼 API Key。"
      };
    }
  }
  if (presetId === GROQ_ASR_PRESET_ID) {
    if (/^(?:sk-|ms[-_]|AIza)/i.test(key)) {
      return {
        message: "Groq API Key 通常以 gsk_ 开头，请确认是否选错平台。"
      };
    }
  }
  if (presetId === SILICONFLOW_ASR_PRESET_ID) {
    if (/^gsk_/i.test(key)) {
      return {
        message: "检测到 gsk_ 开头（像是 Groq Key），此处需填写硅基流动 API Key。"
      };
    }
    if (/^ms[-_]/i.test(key)) {
      return {
        message: "检测到 ms- 开头（像是 ModelScope Key），此处需填写硅基流动 API Key。"
      };
    }
    if (/^AIza/.test(key)) {
      return {
        message: "检测到 AIza 开头（像是 Gemini Key），此处需填写硅基流动 API Key。"
      };
    }
  }
  return null;
}

function detectBaseUrlSuggestion(kind: "ai" | "asr", rawUrl: string): BaseUrlSuggestion | null {
  const trimmed = normalizeBaseUrl(rawUrl);
  if (!trimmed || !isValidHttpUrl(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    const suffixRe = kind === "ai" ? AI_ENDPOINT_SUFFIX_RE : ASR_ENDPOINT_SUFFIX_RE;
    if (suffixRe.test(parsed.pathname)) {
      const strippedPath = parsed.pathname.replace(suffixRe, "");
      const suggestedUrl = normalizeBaseUrl(`${parsed.origin}${strippedPath}`);
      return {
        message:
          kind === "ai"
            ? `API 地址只需填到前缀（无需包含具体接口路径），建议改为 ${suggestedUrl}`
            : `转写 API 地址只需填到前缀（无需包含 /audio/transcriptions），建议改为 ${suggestedUrl}`,
        suggestedUrl
      };
    }
    if (CONSOLE_URL_PATH_RE.test(parsed.pathname) || CONSOLE_URL_PATH_RE.test(parsed.hash)) {
      return {
        message: "这看起来是控制台网页链接，不是 API 接口地址，请确认后填写。"
      };
    }
  } catch {
    return null;
  }
  return null;
}

function extractUrlHost(rawUrl: string): string {
  const trimmed = normalizeBaseUrl(rawUrl);
  if (!trimmed) return "";
  try {
    return new URL(trimmed).host;
  } catch {
    return "";
  }
}

function formatProtocolShortLabel(protocol: AiProtocol): string {
  const opt = PROTOCOL_OPTIONS.find((item) => item.value === protocol);
  return opt?.label ?? protocol;
}

function applyRootAppearance(settings: Partial<Settings>, doc: Document = document): void {
  const root = doc.documentElement;
  root.setAttribute("data-biliscript-onboarding", "1");
  const mode = resolveReaderThemeMode(settings);
  const theme = resolveEffectiveTheme(mode, doc);
  const palette = normalizeReaderPalette(settings.readerPalette);
  root.setAttribute("data-theme", theme);
  root.setAttribute("data-palette", palette);
  const schemeMeta = doc.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (schemeMeta) {
    schemeMeta.setAttribute("content", mode === "dark" || mode === "light" ? mode : "light dark");
  }
  const paletteBtns = doc.querySelectorAll<HTMLButtonElement>("[data-palette-option]");
  for (const btn of paletteBtns) {
    btn.setAttribute("aria-pressed", btn.dataset.paletteOption === palette ? "true" : "false");
  }
  const themeBtn = doc.getElementById("onboardingThemeBtn");
  if (themeBtn) {
    const label = theme === "dark" ? "切换到浅色模式" : "切换到深色模式";
    themeBtn.setAttribute("aria-label", label);
    themeBtn.setAttribute("title", label);
  }
  writeThemeSnapshot({ mode, palette, resolved: theme });
}

function setFieldIssue(input: HTMLInputElement, errorEl: HTMLElement | null, message: string | null): void {
  if (message) {
    input.setAttribute("aria-invalid", "true");
    if (errorEl) {
      const slot = upgradeFormErrorSlot(errorEl, { role: "alert", ariaLive: "assertive" });
      slot.show(message, { isError: true });
      input.setAttribute("aria-describedby", errorEl.id);
    }
    return;
  }
  input.setAttribute("aria-invalid", "false");
  if (errorEl) {
    const slot = upgradeFormErrorSlot(errorEl, { role: "alert", ariaLive: "assertive" });
    slot.clear();
    if (input.getAttribute("aria-describedby") === errorEl.id) {
      input.removeAttribute("aria-describedby");
    }
  }
}

function setStatusLine(
  el: HTMLElement | null,
  message: string,
  tone: "neutral" | "error" | "success" = "neutral"
): void {
  if (!el) return;
  const slot = upgradeFormErrorSlot(el, {
    role: "status",
    ariaLive: "polite",
    manageHidden: false,
    toneMode: "status"
  });
  if (message) {
    slot.show(message, { tone });
    el.dataset.error = tone === "error" ? "true" : "false";
    el.dataset.success = tone === "success" ? "true" : "false";
    return;
  }
  slot.clear();
  el.dataset.error = "false";
  el.dataset.success = "false";
}

function renderInlineWarning(
  doc: Document,
  container: HTMLElement | null,
  message: string | null,
  action?: { label: string; onClick: () => void }
): void {
  if (!container) return;
  container.innerHTML = "";
  if (!message) {
    container.hidden = true;
    return;
  }
  const text = doc.createElement("span");
  text.textContent = message;
  container.appendChild(text);
  if (action) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "inline-action-btn";
    btn.textContent = action.label;
    btn.addEventListener("click", action.onClick);
    container.appendChild(btn);
  }
  container.hidden = false;
}

function bindPasswordToggle(
  input: HTMLInputElement,
  button: HTMLButtonElement | null,
  signal?: AbortSignal
): void {
  if (!button) return;
  button.addEventListener("click", () => {
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    button.setAttribute("aria-pressed", show ? "true" : "false");
    button.textContent = show ? "隐藏" : "显示";
    button.setAttribute("aria-label", show ? "隐藏 API Key" : "显示 API Key");
  }, signal ? { signal } : undefined);
}

function resolveAiPreset(presetId: string): AiProviderPreset {
  const preset =
    PRESETS.find((p) => p.id === presetId) ?? PRESETS.find((p) => p.id === DEFAULT_AI_PRESET_ID) ?? PRESETS[0];
  if (!preset) {
    throw new Error("缺少默认 AI 预设");
  }
  return preset;
}

function resolveAsrPreset(presetId: string): AsrProviderPreset {
  const presets = ASR_PROVIDER_PRESETS;
  const preset =
    presets.find((p) => p.id === presetId) ??
    presets.find((p) => p.id === DEFAULT_ASR_PRESET_ID) ??
    presets[0];
  if (!preset) {
    throw new Error("缺少默认 ASR 预设");
  }
  return preset;
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function formatAiPresetOptionLabel(preset: AiProviderPreset): string {
  if (preset.id === DEFAULT_AI_PRESET_ID) return "ModelScope（免费，推荐）";
  return preset.name;
}

function formatAsrPresetOptionLabel(preset: AsrProviderPreset): string {
  if (preset.id === BAILIAN_ASR_PRESET_ID) return "阿里云百炼（推荐 · 国内直连 · 每月 10h 免费）";
  if (preset.id === GROQ_ASR_PRESET_ID) return "Groq（推荐 · 需国外网络 · 每日 8h 免费）";
  if (preset.id === TENCENT_ASR_PRESET_ID) return "腾讯云 ASR（国内直连 · 每月 10h 免费）";
  if (preset.id === OPENROUTER_ASR_PRESET_ID) return "OpenRouter（需国外网络 · 免费模型）";
  if (preset.id === SILICONFLOW_ASR_PRESET_ID) return "SiliconFlow 硅基流动（按量计费）";
  if (preset.id === DEEPSEEK_ASR_PRESET_ID) return "DeepSeek（按秒计费，无时间戳，复用左侧 Key）";
  return preset.name;
}

function formatAsrKeyLabel(preset: AsrProviderPreset): string {
  const meta = resolvePresetCredentialMeta("asr", preset.id);
  if (meta?.inputLabel) return meta.inputLabel;
  if (preset.requiresKey === false) return "API Key（可选）";
  if (preset.id === "custom") return "转写服务 API Key";
  return `${preset.name} API Key`;
}

export interface OnboardingController {
  refresh(): Promise<void>;
  dispose(): void;
}

export async function mountOnboardingPage(doc: Document = document): Promise<OnboardingController> {
  installDesktopReaderControls();
  const mountAbort = new AbortController();
  const { signal } = mountAbort;
  const win = doc.defaultView ?? window;
  let disposed = false;
  let unwatch: (() => void) | null = null;
  let colorSchemeMedia: MediaQueryList | null = null;
  let onColorSchemeChange: (() => void) | null = null;

  function byId(id: string): HTMLElement | null;
  function byId<K extends keyof HTMLElementTagNameMap>(
    id: string,
    tag: K
  ): HTMLElementTagNameMap[K] | null;
  function byId(id: string, tag?: keyof HTMLElementTagNameMap): HTMLElement | null {
    const el = doc.getElementById(id);
    if (!el) {
      return null;
    }
    if (tag !== undefined) {
      return typeof el.tagName === "string" && el.tagName.toLowerCase() === tag ? el : null;
    }
    return el;
  }

  const topbarEl = doc.querySelector<HTMLElement>(".onboarding-topbar");
  const topbarScrollState = topbarEl ? bindSubpageScrollState(win, { target: topbarEl }) : null;
  const versionEl = byId("onboardingVersion");
  const themeBtn = byId("onboardingThemeBtn", "button");
  if (themeBtn) {
    themeBtn.innerHTML = renderUiIcon("sun", { className: "theme-icon-sun", size: 18 })
      + renderUiIcon("moon", { className: "theme-icon-moon", size: 18 });
  }
  const lockIcon = byId("privacyLockIcon");
  if (lockIcon) lockIcon.outerHTML = renderUiIcon("lock", { size: 15 });
  const closeBtn = byId("keyGuideCloseBtn", "button");
  if (closeBtn) closeBtn.innerHTML = renderUiIcon("close", { size: 18 });
  const paletteBtns = Array.from(doc.querySelectorAll<HTMLButtonElement>("[data-palette-option]"));

  const aiForm = byId("onboardingAiForm", "form");
  const aiReadyBadge = byId("aiReadyBadge");
  const aiPresetSelect = byId("aiPresetSelect", "select");
  const aiProtocolSelect = byId("aiProtocolSelect", "select");
  const aiBaseUrlInput = byId("aiBaseUrlInput", "input");
  const aiBaseUrlHint = byId("aiBaseUrlHint");
  const aiBaseUrlError = byId("aiBaseUrlError");
  const aiAdvancedDetails = byId("aiAdvancedDetails", "details");
  const aiAdvancedSummaryMeta = byId("aiAdvancedSummaryMeta");
  const aiApiKeyInput = byId("aiApiKeyInput", "input");
  const aiApiKeyWarning = byId("aiApiKeyWarning");
  const aiApiKeyError = byId("aiApiKeyError");
  const aiApiKeyToggle = byId("aiApiKeyToggle", "button");
  const aiKeyGuideBtn = byId("aiKeyGuideBtn", "button");
  const aiCredentialLink = byId("aiCredentialLink", "a");
  const aiDeepSeekAsrShortcut = byId("aiDeepSeekAsrShortcut");
  const aiDeepSeekAsrHint = byId("aiDeepSeekAsrHint");
  const aiDeepSeekAsrBtn = byId("aiDeepSeekAsrBtn", "button");
  const aiModelInput = byId("aiModelInput", "input");
  const aiModelError = byId("aiModelError");
  const aiModelDropdownToggle = byId("aiModelDropdownToggle", "button");
  const aiModelDropdown = byId("aiModelDropdown");
  const aiSaveBtn = byId("aiSaveBtn", "button");
  const aiSaveDirectBtn = byId("aiSaveDirectBtn", "button");
  const aiPermissionHint = byId("aiPermissionHint");
  const aiStatus = byId("aiStatus");
  const aiRetryPermissionBtn = byId("aiRetryPermissionBtn", "button");

  const asrForm = byId("onboardingAsrForm", "form");
  const asrReadyBadge = byId("asrReadyBadge");
  const asrPresetSelect = byId("asrPresetSelect", "select");
  const asrLinkedHint = byId("asrLinkedHint");
  const asrAdvancedDetails = byId("asrAdvancedDetails", "details");
  const asrAdvancedSummaryMeta = byId("asrAdvancedSummaryMeta");
  const asrModelInput = byId("asrModelInput", "input");
  const asrModelError = byId("asrModelError");
  const asrModelDropdownToggle = byId("asrModelDropdownToggle", "button");
  const asrModelDropdown = byId("asrModelDropdown");
  const asrBaseUrlInput = byId("asrBaseUrlInput", "input");
  const asrBaseUrlHint = byId("asrBaseUrlHint");
  const asrBaseUrlError = byId("asrBaseUrlError");
  const asrApiKeyLabel = byId("asrApiKeyLabel");
  const asrSecretIdGroup = byId("asrSecretIdGroup");
  const asrSecretIdInput = byId("asrSecretIdInput", "input");
  const asrSecretIdError = byId("asrSecretIdError");
  const asrAppIdGroup = byId("asrAppIdGroup");
  const asrAppIdInput = byId("asrAppIdInput", "input");
  const asrApiKeyInput = byId("asrApiKeyInput", "input");
  const asrApiKeyWarning = byId("asrApiKeyWarning");
  const asrApiKeyError = byId("asrApiKeyError");
  const asrApiKeyToggle = byId("asrApiKeyToggle", "button");
  const asrKeyGuideBtn = byId("asrKeyGuideBtn", "button");
  const asrCredentialLink = byId("asrCredentialLink", "a");
  const keyGuideDialog = byId("keyGuideDialog", "dialog");
  const keyGuideController = keyGuideDialog
    ? createKeyGuideController(keyGuideDialog, signal)
    : null;
  const asrAutoFallbackSelect = byId("asrAutoFallbackSelect", "select");
  const asrSaveBtn = byId("asrSaveBtn", "button");
  const asrSaveDirectBtn = byId("asrSaveDirectBtn", "button");
  const asrPermissionHint = byId("asrPermissionHint");
  const asrStatus = byId("asrStatus");
  const asrRetryPermissionBtn = byId("asrRetryPermissionBtn", "button");

  const errorSlots: FormErrorSlotController[] = [];
  for (const fieldErrorEl of [
    aiBaseUrlError,
    aiApiKeyError,
    aiModelError,
    asrBaseUrlError,
    asrModelError,
    asrSecretIdError,
    asrApiKeyError
  ]) {
    if (fieldErrorEl) {
      errorSlots.push(upgradeFormErrorSlot(fieldErrorEl, { role: "alert", ariaLive: "assertive" }));
    }
  }
  for (const statusLineEl of [aiStatus, asrStatus]) {
    if (statusLineEl) {
      errorSlots.push(
        upgradeFormErrorSlot(statusLineEl, {
          role: "status",
          ariaLive: "polite",
          manageHidden: false,
          toneMode: "status"
        })
      );
    }
  }

  function clearStatusIfError(el: HTMLElement | null): void {
    if (el?.dataset.error === "true") {
      setStatusLine(el, "");
    }
  }

  const tryBilibiliBtn = byId("tryBilibiliBtn", "a");
  const ctaNavLinks = [
    tryBilibiliBtn,
    byId("skipToBilibiliBtn", "a"),
    byId("tryYoutubeBtn", "a")
  ].filter((el): el is HTMLAnchorElement => Boolean(el));

  if (versionEl) {
    const version = globalThis.chrome?.runtime?.getManifest?.()?.version || "";
    versionEl.textContent = version ? `v${version}` : "";
  }

  const isFirefox = isFirefoxRuntime();
  const extMenuTitle = doc.getElementById("onboardingExtMenuTitle");
  const pinCaption = doc.getElementById("onboardingPinCaption");
  const chromiumPinIcon = doc.getElementById("onboardingPinIconChromium");
  const firefoxPinIcon = doc.getElementById("onboardingPinIconFirefox");
  if (extMenuTitle) {
    extMenuTitle.textContent = isFirefox ? "扩展" : "扩展程序";
  }
  if (pinCaption) {
    pinCaption.textContent = isFirefox ? "点齿轮选择固定到工具栏" : "点击图钉固定到工具栏";
  }
  if (chromiumPinIcon) {
    if (isFirefox) {
      chromiumPinIcon.setAttribute("display", "none");
      chromiumPinIcon.setAttribute("hidden", "");
    } else {
      chromiumPinIcon.removeAttribute("display");
      chromiumPinIcon.removeAttribute("hidden");
    }
  }
  if (firefoxPinIcon) {
    if (isFirefox) {
      firefoxPinIcon.removeAttribute("display");
      firefoxPinIcon.removeAttribute("hidden");
    } else {
      firefoxPinIcon.setAttribute("display", "none");
      firefoxPinIcon.setAttribute("hidden", "");
    }
  }

  let currentSettings: Settings = { ...DEFAULT_SETTINGS };
  let aiProviders: ProviderListEntry[] = [];
  let asrProviders: AsrProviderListEntry[] = [];
  let editingAsrId = "";
  let editingAsrHasSavedKey = false;
  let editingAsrSavedAppId = "";
  let refreshSeq = 0;
  const edits = { ai: 0, asr: 0 };
  let aiBaseUrlEdited = false;
  let aiModelEdited = false;
  let liveModelFetchSeq = 0;
  let fetchedAiModelsKey = "";
  let liveAsrModelFetchSeq = 0;
  let fetchedAsrModelsKey = "";
  type PermissionHint = { key: string; timer?: number };
  const permissionHints: Partial<Record<"ai" | "asr", PermissionHint>> = {};
  let retryAiAction: (() => void) | null = null;
  let retryAsrAction: (() => void) | null = null;

  function bindModelPicker(
    input: HTMLInputElement | null,
    toggle: HTMLButtonElement | null,
    dropdown: HTMLElement | null,
    label: string,
    open: () => void,
    onEdit: (input: HTMLInputElement) => void
  ) {
    if (!input || !toggle || !dropdown) return null;
    toggle.innerHTML = READING_CHEVRON_DOWN_ICON;
    const picker = createModelCombobox({
      input,
      toggle,
      dropdown,
      classes: ONBOARDING_MODEL_COMBOBOX_CLASSES,
      searchPlaceholder: "搜索" + label + "...",
      searchAriaLabel: "搜索" + label,
      emptyMessage: "暂无推荐模型，填写 API Key 后展开下拉自动拉取",
      bindToggleClick: false,
      focusInputOnSelect: true,
      onArrowDownOpen: open,
      onSelect: () => onEdit(input),
      onInput: () => onEdit(input),
      signal
    });
    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      if (picker.isOpen()) picker.close(false);
      else open();
    }, { signal });
    return picker;
  }

  const aiModelCombobox = bindModelPicker(
    aiModelInput, aiModelDropdownToggle, aiModelDropdown, "模型", openAiModelDropdown, (input) => {
      edits.ai += 1;
      aiModelEdited = true;
      setFieldIssue(input, aiModelError, null);
      clearStatusIfError(aiStatus);
    }
  );

  const asrModelCombobox = bindModelPicker(
    asrModelInput, asrModelDropdownToggle, asrModelDropdown, "转写模型", openAsrModelDropdown, (input) => {
      edits.asr += 1;
      clearAsrRecoveryUi();
      setFieldIssue(input, asrModelError, null);
      clearStatusIfError(asrStatus);
      syncAsrAdvancedSummary();
    }
  );

  const providerTransactions = createProviderTransactions({
    families: {
      ai: {
        list: () => sendRuntimeMessage({ type: "ai-providers-list" }),
        save: (providers) => sendRuntimeMessage({ type: "ai-providers-save", providers }),
        generateId: () => `p_${Date.now()}`,
        optionalHostPermission: true
      },
      asr: {
        list: () => sendRuntimeMessage({ type: "asr-providers-list" }),
        save: (providers) => sendRuntimeMessage({ type: "asr-providers-save", providers }),
        generateId: () => `asr_${Date.now()}`,
        optionalHostPermission: true
      }
    },
    requestOrigins: requestProviderOriginsViaBackground
  });

  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;
    mountAbort.abort();
    win.clearTimeout(permissionHints.ai?.timer);
    win.clearTimeout(permissionHints.asr?.timer);
    doc
      .querySelectorAll<HTMLElement>('[data-biliscript-form-shaking="1"]')
      .forEach((el) => cancelFormShake(el));
    for (const slot of errorSlots) {
      slot.destroy();
    }
    aiModelCombobox?.dispose();
    asrModelCombobox?.dispose();
    topbarScrollState?.destroy();
    keyGuideController?.destroy();
    closeAllCustomSelects();
    unwatch?.();
    if (onColorSchemeChange) {
      colorSchemeMedia?.removeEventListener?.("change", onColorSchemeChange);
    }
  };

  if (aiPresetSelect) {
    aiPresetSelect.innerHTML = PRESETS.map(
      (preset) => `<option value="${preset.id}" data-provider-logo="${preset.id}">${formatAiPresetOptionLabel(preset)}</option>`
    ).join("");
    setCustomSelectValue(aiPresetSelect, DEFAULT_AI_PRESET_ID);
    initCustomSelect(aiPresetSelect, "custom-select-wrapper");
  }

  if (aiProtocolSelect) {
    aiProtocolSelect.innerHTML = PROTOCOL_OPTIONS.map(
      (opt) => `<option value="${opt.value}">${opt.label}</option>`
    ).join("");
    setCustomSelectValue(aiProtocolSelect, resolveAdapter(resolveAiPreset(DEFAULT_AI_PRESET_ID).protocol).protocol);
    initCustomSelect(aiProtocolSelect, "custom-select-wrapper");
  }

  if (asrPresetSelect) {
    asrPresetSelect.innerHTML = ASR_PROVIDER_PRESETS.map(
      (preset) => `<option value="${preset.id}" data-provider-logo="${preset.id}">${formatAsrPresetOptionLabel(preset)}</option>`
    ).join("");
    setCustomSelectValue(asrPresetSelect, DEFAULT_ASR_PRESET_ID);
    initCustomSelect(asrPresetSelect, "custom-select-wrapper");
  }

  if (asrAutoFallbackSelect) {
    setCustomSelectValue(asrAutoFallbackSelect, DEFAULT_SETTINGS.asrAutoFallback);
    initCustomSelect(asrAutoFallbackSelect, "custom-select-wrapper");
  }

  function hasUnsavedDraft(): boolean {
    const aiKey = String(aiApiKeyInput?.value || "").trim();
    const asrKey = String(asrApiKeyInput?.value || "").trim();
    const asrSecretId = String(asrSecretIdInput?.value || "").trim();
    const asrAppIdChanged =
      Boolean(asrAppIdGroup && !asrAppIdGroup.hidden) &&
      String(asrAppIdInput?.value || "").trim() !== editingAsrSavedAppId;
    return Boolean(aiKey || asrKey || asrSecretId || asrAppIdChanged);
  }

  function clearAiRecoveryUi(): void {
    if (aiSaveDirectBtn) aiSaveDirectBtn.hidden = true;
    if (aiRetryPermissionBtn) aiRetryPermissionBtn.hidden = true;
    retryAiAction = null;
  }

  function clearAsrRecoveryUi(): void {
    if (asrSaveDirectBtn) asrSaveDirectBtn.hidden = true;
    if (asrRetryPermissionBtn) asrRetryPermissionBtn.hidden = true;
    retryAsrAction = null;
  }

  function showPermissionDenied(
    kind: "ai" | "asr",
    urls: readonly string[],
    rawError: string | undefined,
    onRetry: () => void
  ): void {
    const host = extractUrlHost(urls[0] || "");
    const statusEl = kind === "ai" ? aiStatus : asrStatus;
    const retryBtn = kind === "ai" ? aiRetryPermissionBtn : asrRetryPermissionBtn;
    const message =
      rawError && rawError !== "域名权限未授予"
        ? rawError
        : host
          ? `已取消 ${host} 权限授权，无法发送请求`
          : "域名权限未授予，无法发送请求";
    setStatusLine(statusEl, message, "error");
    if (kind === "ai") {
      retryAiAction = onRetry;
    } else {
      retryAsrAction = onRetry;
    }
    if (retryBtn) retryBtn.hidden = false;
  }

  function syncPermissionHint(
    kind: "ai" | "asr",
    baseUrl: string,
    asrPreset?: AsrProviderPreset,
    debounce = false
  ): void {
    const hintEl = kind === "ai" ? aiPermissionHint : asrPermissionHint;
    if (!hintEl || refreshSeq === 0) return;
    const normalized = normalizeBaseUrl(baseUrl);
    const host = extractUrlHost(normalized);
    const previous = permissionHints[kind];
    if (!host || !isValidHttpUrl(normalized)) {
      win.clearTimeout(previous?.timer);
      delete permissionHints[kind];
      hintEl.hidden = true;
      hintEl.textContent = "";
      return;
    }
    const origins = collectPermissionMatchPatterns(resolveProviderPermissionOrigins(kind, {
      baseUrl: normalized,
      ...(asrPreset ? { presetId: asrPreset.id, type: asrPreset.type } : {}),
      ...(kind === "asr" ? { includeTencentFlash: Boolean(asrAppIdInput?.value.trim()) } : {})
    }));
    const key = [host, ...origins].join(" ");
    if (debounce && previous?.key === key) return;
    win.clearTimeout(previous?.timer);
    const current: PermissionHint = { key };
    permissionHints[kind] = current;
    if (previous?.key !== key) {
      hintEl.hidden = true;
      hintEl.textContent = "";
    }
    const check = async () => {
      const checks = await Promise.all(origins.map((origin) => hasHostPermissionViaBackground(origin).catch(() => true)));
      if (disposed || permissionHints[kind] !== current) return;
      const granted = checks.every(Boolean);
      hintEl.hidden = granted;
      hintEl.textContent = granted ? "" : isFirefox
        ? `首次连接 ${host} 时将打开授权确认页，点击允许后继续。`
        : `首次连接 ${host} 时浏览器会弹出权限确认，点击「允许」后继续。`;
    };
    if (debounce) current.timer = win.setTimeout(check, 200);
    else void check();
  }

  function syncAiAdvancedSummary(): void {
    const protocol = resolveAdapter(aiProtocolSelect?.value).protocol;
    const host = extractUrlHost(aiBaseUrlInput?.value || "");
    if (aiAdvancedSummaryMeta) {
      const protoLabel = formatProtocolShortLabel(protocol);
      aiAdvancedSummaryMeta.textContent = host ? `${protoLabel} · ${host}` : protoLabel;
    }
  }

  function syncAsrAdvancedSummary(): void {
    const model = String(asrModelInput?.value || "").trim();
    const host = extractUrlHost(asrBaseUrlInput?.value || "");
    if (asrAdvancedSummaryMeta) {
      const parts = [model, host].filter(Boolean);
      asrAdvancedSummaryMeta.textContent = parts.join(" · ");
    }
  }

  function syncAiKeyWarning(): void {
    const presetId = aiPresetSelect?.value || DEFAULT_AI_PRESET_ID;
    const warning = detectKeyMismatchWarning("ai", presetId, aiApiKeyInput?.value || "");
    renderInlineWarning(
      doc,
      aiApiKeyWarning,
      warning?.message ?? null,
      warning?.switchPresetId && warning.switchLabel
        ? {
            label: warning.switchLabel,
            onClick: () => {
              const preservedKey = aiApiKeyInput?.value || "";
              if (aiPresetSelect) {
                setCustomSelectValue(aiPresetSelect, warning.switchPresetId!);
                applyAiPresetSelection(warning.switchPresetId!, preservedKey);
              }
            }
          }
        : undefined
    );
  }

  function syncAsrKeyWarning(): void {
    const presetId = asrPresetSelect?.value || DEFAULT_ASR_PRESET_ID;
    const warning = detectKeyMismatchWarning("asr", presetId, asrApiKeyInput?.value || "");
    const switchPresetId = warning?.switchPresetId;
    const switchLabel = warning?.switchLabel;
    renderInlineWarning(
      doc,
      asrApiKeyWarning,
      warning?.message ?? null,
      switchPresetId && switchLabel
        ? {
            label: switchLabel,
            onClick: () => {
              const preservedKey = asrApiKeyInput?.value || "";
              if (asrPresetSelect) {
                setCustomSelectValue(asrPresetSelect, switchPresetId);
                asrPresetSelect.dispatchEvent(new Event("change", { bubbles: true }));
                if (asrApiKeyInput) {
                  asrApiKeyInput.value = preservedKey;
                  syncAsrKeyWarning();
                }
              }
            }
          }
        : undefined
    );
  }

  function syncAiBaseUrlHint(): void {
    const suggestion = detectBaseUrlSuggestion("ai", aiBaseUrlInput?.value || "");
    renderInlineWarning(
      doc,
      aiBaseUrlHint,
      suggestion?.message ?? null,
      suggestion?.suggestedUrl
        ? {
            label: "自动裁剪",
            onClick: () => {
              if (!aiBaseUrlInput || !suggestion.suggestedUrl) return;
              aiBaseUrlInput.value = suggestion.suggestedUrl;
              aiBaseUrlInput.dispatchEvent(new Event("input", { bubbles: true }));
            }
          }
        : undefined
    );
  }

  function syncAsrBaseUrlHint(): void {
    const suggestion = detectBaseUrlSuggestion("asr", asrBaseUrlInput?.value || "");
    renderInlineWarning(
      doc,
      asrBaseUrlHint,
      suggestion?.message ?? null,
      suggestion?.suggestedUrl
        ? {
            label: "自动裁剪",
            onClick: () => {
              if (!asrBaseUrlInput || !suggestion.suggestedUrl) return;
              asrBaseUrlInput.value = suggestion.suggestedUrl;
              setFieldIssue(asrBaseUrlInput, asrBaseUrlError, null);
              syncAsrAdvancedSummary();
              syncAsrBaseUrlHint();
              syncPermissionHint("asr", asrBaseUrlInput.value);
            }
          }
        : undefined
    );
  }

  function matchAiProvider(
    list: readonly ProviderRowItem[],
    presetId: string,
    protocol: AiProtocol,
    baseUrl: string
  ): ProviderRowItem | undefined {
    const matches = list.filter((provider) =>
      provider.presetId === presetId &&
      resolveAdapter(provider.protocol).protocol === protocol &&
      normalizeBaseUrl(provider.baseUrl) === baseUrl
    );
    return matches.find((provider) => provider.id === currentSettings.defaultModel) ?? matches[0];
  }

  function currentAiProvider(): ProviderRowItem | undefined {
    return matchAiProvider(
      aiProviders,
      aiPresetSelect?.value || DEFAULT_AI_PRESET_ID,
      resolveAdapter(aiProtocolSelect?.value).protocol,
      normalizeBaseUrl(aiBaseUrlInput?.value)
    );
  }

  function buildAiFetchFingerprint(
    presetId: string,
    protocol: AiProtocol,
    baseUrl: string,
    apiKey: string,
    providerId: string | undefined
  ): string {
    return `${presetId}|${protocol}|${baseUrl}|${apiKey ? `k:${apiKey.length}:${apiKey.slice(0, 6)}` : providerId ?? ""}`;
  }

  function populateAiModelSuggestions(presetId: string, extraModels: readonly string[] = []): void {
    const models = [...new Set([...extraModels, ...(SUGGESTED_AI_MODELS[presetId] ?? [])].filter(Boolean))];
    aiModelCombobox?.setOptions(models);
  }

  function setLiveAiModels(models: readonly string[]): void {
    aiModelCombobox?.setOptions(models);
    if (aiModelInput && models[0]) {
      const current = aiModelInput.value.trim();
      if (!current || (!aiModelEdited && !models.includes(current))) {
        aiModelInput.value = models[0];
        setFieldIssue(aiModelInput, aiModelError, null);
      }
    }
  }

  async function maybeAutoFetchLiveAiModels(presetId: string): Promise<void> {
    const seq = ++liveModelFetchSeq;
    const preset = resolveAiPreset(presetId);
    const protocol = resolveAdapter(aiProtocolSelect?.value).protocol;
    const baseUrl = normalizeBaseUrl(aiBaseUrlInput?.value);
    if (!baseUrl) return;
    const provider = currentAiProvider();
    if (preset.requiresKey !== false && !provider?.hasSavedKey) return;
    const target = resolveAiModelListTarget({ baseUrl, protocol, preset });
    if (target.permissionBaseUrls.length === 0) return;
    const permissionChecks = await Promise.all(
      target.permissionBaseUrls.map((url) => hasHostPermissionViaBackground(url).catch(() => false))
    );
    if (disposed || seq !== liveModelFetchSeq || !permissionChecks.every(Boolean)) return;
    const res = await fetchProviderModels({
      baseUrl,
      apiKey: "",
      ...(provider?.id ? { providerId: provider.id } : {}),
      protocol,
      preset
    });
    if (disposed || seq !== liveModelFetchSeq) return;
    if (aiPresetSelect && aiPresetSelect.value !== presetId) return;
    const models = res.ok ? normalizeProviderModels(res) : [];
    if (models.length > 0) {
      fetchedAiModelsKey = buildAiFetchFingerprint(presetId, protocol, baseUrl, "", provider?.id);
      setLiveAiModels(models);
    }
  }

  function openAiModelDropdown(): void {
    if (!aiModelCombobox) return;
    const preset = resolveAiPreset(aiPresetSelect?.value || DEFAULT_AI_PRESET_ID);
    const protocol = resolveAdapter(aiProtocolSelect?.value).protocol;
    const baseUrl = normalizeBaseUrl(aiBaseUrlInput?.value);
    const apiKey = String(aiApiKeyInput?.value || "").trim();
    const provider = currentAiProvider();
    const hasCredential = preset.requiresKey === false || Boolean(apiKey) || provider?.hasSavedKey;

    if (!hasCredential || !isValidHttpUrl(baseUrl)) {
      aiModelCombobox.open();
      return;
    }

    const fingerprint = buildAiFetchFingerprint(preset.id, protocol, baseUrl, apiKey, provider?.id);
    if (fetchedAiModelsKey === fingerprint) {
      aiModelCombobox.open();
      return;
    }

    const target = resolveAiModelListTarget({ baseUrl, protocol, preset });
    const permissionUrls = target.permissionBaseUrls.filter(Boolean);
    const permissionPromise =
      permissionUrls.length > 0 ? requestProviderOriginsViaBackground(permissionUrls) : null;

    const seq = ++liveModelFetchSeq;
    clearAiRecoveryUi();
    aiModelCombobox.renderMessage("正在拉取可用模型…", "loading");

    const task = permissionPromise
      ? permissionPromise.then((perm) => {
          if (disposed || seq !== liveModelFetchSeq) return;
          if (!perm.ok) {
            populateAiModelSuggestions(preset.id);
            aiModelCombobox.close(false);
            showPermissionDenied("ai", permissionUrls, perm.error, () => openAiModelDropdown());
            shakeFormTarget(aiModelDropdownToggle);
            return;
          }
          syncPermissionHint("ai", baseUrl);
          return runLiveFetch();
        })
      : runLiveFetch();

    async function runLiveFetch(): Promise<void> {
      const res = await fetchProviderModels({
        baseUrl,
        apiKey,
        ...(provider?.id ? { providerId: provider.id } : {}),
        protocol,
        preset
      });
      if (disposed || seq !== liveModelFetchSeq) return;
      const models = res.ok ? normalizeProviderModels(res) : [];
      if (!models.length) {
        showFallback();
        return;
      }
      fetchedAiModelsKey = fingerprint;
      setLiveAiModels(models);
      setStatusLine(aiStatus, `已拉取 ${models.length} 个可用模型`, "neutral");
    }

    function showFallback(): void {
      populateAiModelSuggestions(preset.id);
      setStatusLine(aiStatus, SUGGESTED_AI_MODELS[preset.id]?.length
        ? "暂时无法获取模型列表，可选推荐模型或手动填写"
        : "暂时无法获取模型列表，请手动填写模型");
    }

    void task.catch(() => {
      if (disposed || seq !== liveModelFetchSeq) return;
      showFallback();
    });
  }

  function buildAsrFetchFingerprint(presetId: string, baseUrl: string, apiKey: string): string {
    return `${presetId}|${baseUrl}|${apiKey ? `k:${apiKey.length}:${apiKey.slice(0, 6)}` : editingAsrId}`;
  }

  function populateAsrModelSuggestions(presetId: string, extraModels: readonly string[] = []): void {
    const models = [...new Set([...extraModels, ...(SUGGESTED_ASR_MODELS[presetId] ?? [])].filter(Boolean))];
    asrModelCombobox?.setOptions(models);
  }

  function canReuseSavedAsrKey(): boolean {
    const savedBaseUrl = normalizeBaseUrl(asrProviders.find((p) => p.id === editingAsrId)?.baseUrl);
    return Boolean(editingAsrId && editingAsrHasSavedKey && normalizeBaseUrl(asrBaseUrlInput?.value) === savedBaseUrl);
  }

  function openAsrModelDropdown(): void {
    if (!asrModelCombobox) return;
    const preset = resolveAsrPreset(asrPresetSelect?.value || DEFAULT_ASR_PRESET_ID);
    const baseUrl = normalizeBaseUrl(asrBaseUrlInput?.value);
    const apiKey = String(asrApiKeyInput?.value || "").trim();
    const hasCredential = preset.requiresKey === false || Boolean(apiKey) || canReuseSavedAsrKey();

    if (preset.type !== "openai-transcriptions" || !hasCredential || !isValidHttpUrl(baseUrl)) {
      asrModelCombobox.open();
      return;
    }

    const fingerprint = buildAsrFetchFingerprint(preset.id, baseUrl, apiKey);
    if (fetchedAsrModelsKey === fingerprint) {
      asrModelCombobox.open();
      return;
    }

    const permissionUrls = resolveProviderPermissionOrigins("asr", {
      baseUrl,
      presetId: preset.id,
      type: preset.type
    });
    const permissionPromise =
      permissionUrls.length > 0 ? requestProviderOriginsViaBackground(permissionUrls) : null;

    const seq = ++liveAsrModelFetchSeq;
    clearAsrRecoveryUi();
    asrModelCombobox.renderMessage("正在拉取可用转写模型…", "loading");

    const task = permissionPromise
      ? permissionPromise.then((perm) => {
          if (disposed || seq !== liveAsrModelFetchSeq) return;
          if (!perm.ok) {
            populateAsrModelSuggestions(preset.id, asrModelInput?.value ? [asrModelInput.value.trim()] : []);
            asrModelCombobox.close(false);
            showPermissionDenied("asr", permissionUrls, perm.error, () => openAsrModelDropdown());
            shakeFormTarget(asrModelDropdownToggle);
            return;
          }
          syncPermissionHint("asr", baseUrl, preset);
          return runAsrLiveFetch();
        })
      : runAsrLiveFetch();

    async function runAsrLiveFetch(): Promise<void> {
      const res = await listAsrModels({
        baseUrl,
        apiKey,
        ...(editingAsrId ? { providerId: editingAsrId } : {})
      });
      if (disposed || seq !== liveAsrModelFetchSeq) return;
      const models = res.ok ? normalizeProviderModels(res) : [];
      if (!models.length) {
        showFallback();
        return;
      }
      fetchedAsrModelsKey = fingerprint;
      asrModelCombobox?.setOptions(models);
      setStatusLine(asrStatus, `已拉取 ${models.length} 个可用转写模型`, "neutral");
    }

    function showFallback(): void {
      populateAsrModelSuggestions(preset.id, asrModelInput?.value ? [asrModelInput.value.trim()] : []);
      setStatusLine(asrStatus, SUGGESTED_ASR_MODELS[preset.id]?.length
        ? "暂时无法获取模型列表，可选推荐模型或手动填写"
        : "暂时无法获取模型列表，请手动填写模型");
    }

    void task.catch(() => {
      if (disposed || seq !== liveAsrModelFetchSeq) return;
      showFallback();
    });
  }

  function syncAiDeepSeekAsrShortcut(): void {
    if (!aiDeepSeekAsrShortcut) return;
    const presetId = aiPresetSelect?.value || DEFAULT_AI_PRESET_ID;
    const protocol = resolveAdapter(aiProtocolSelect?.value).protocol;
    const baseUrl = normalizeBaseUrl(aiBaseUrlInput?.value);
    const eligible = isOfficialDeepSeekAiDraft({ presetId, baseUrl, protocol }, PRESETS);
    aiDeepSeekAsrShortcut.hidden = !eligible;
    if (!eligible) return;
    const active = isDeepSeekAsrActive(asrProviders, currentSettings.activeAsrProviderId);
    const existing = findDeepSeekAsrProvider(asrProviders);
    if (aiDeepSeekAsrHint) {
      aiDeepSeekAsrHint.textContent = active ? DEEPSEEK_ASR_ACTIVE_TEXT : DEEPSEEK_ASR_PAID_HINT;
    }
    if (aiDeepSeekAsrBtn) {
      aiDeepSeekAsrBtn.disabled = active;
      aiDeepSeekAsrBtn.textContent = active
        ? "已配置并选用 DeepSeek 语音转写"
        : existing
          ? "选用 DeepSeek 语音转写"
          : "一键配置并选用 DeepSeek 语音转写";
    }
  }

  function syncAiKeyPlaceholder(preset: AiProviderPreset): void {
    if (!aiApiKeyInput) return;
    if (currentAiProvider()?.hasSavedKey) {
      aiApiKeyInput.placeholder = "已保存（留空沿用）";
    } else if (preset.requiresKey === false) {
      aiApiKeyInput.placeholder = "API Key（本地服务可留空）";
    } else {
      aiApiKeyInput.placeholder = resolvePresetCredentialMeta("ai", preset.id)?.placeholder || "填写 API Key";
    }
  }

  function syncAiPresetMetadata(
    presetId: string,
    options: { updateBaseUrl?: boolean; updateProtocol?: boolean; updateModel?: boolean; updateAdvancedOpen?: boolean } = {}
  ): void {
    const preset = resolveAiPreset(presetId);
    const protocol: AiProtocol = options.updateProtocol
      ? resolveAdapter(preset.protocol).protocol
      : resolveAdapter(aiProtocolSelect?.value).protocol;
    if (options.updateProtocol && aiProtocolSelect) {
      setCustomSelectValue(aiProtocolSelect, protocol);
    }
    if (options.updateBaseUrl && aiBaseUrlInput) {
      aiBaseUrlInput.value = presetBaseUrlForProtocol(preset, protocol);
      aiBaseUrlEdited = false;
    }
    if (options.updateAdvancedOpen !== false && aiAdvancedDetails) {
      aiAdvancedDetails.open = preset.id === "custom";
    }
    const meta = resolvePresetCredentialMeta("ai", preset.id);
    if (aiCredentialLink) {
      if (meta) {
        aiCredentialLink.href = meta.href;
        aiCredentialLink.textContent = meta.label;
        aiCredentialLink.hidden = false;
      } else {
        aiCredentialLink.hidden = true;
      }
    }
    if (aiKeyGuideBtn) {
      aiKeyGuideBtn.hidden = !keyGuideController || resolveKeyGuideId(preset.id) === null;
    }
    syncAiKeyPlaceholder(preset);
    populateAiModelSuggestions(preset.id);
    if (options.updateModel && aiModelInput && !aiModelEdited) {
      aiModelInput.value = SUGGESTED_AI_MODELS[preset.id]?.[0] ?? "";
    }
    syncAiAdvancedSummary();
    syncAiKeyWarning();
    syncAiBaseUrlHint();
    syncAiDeepSeekAsrShortcut();
    syncPermissionHint("ai", aiBaseUrlInput?.value || "");
  }

  function syncAsrPresetMetadata(
    presetId: string,
    options: { updateFields?: boolean; updateAdvancedOpen?: boolean } = {}
  ): void {
    const preset = resolveAsrPreset(presetId);
    const policy = resolveProviderPresetPolicy("asr", preset);
    const usesLinkedAiKey = policy.credentialMode === "ai-reference";
    const linkedTarget = usesLinkedAiKey
      ? resolveAiCredentialTargetForConsumer("asr", preset.id)
      : null;
    const linkedCredential = linkedTarget
      ? resolveAiCredentialReference(linkedTarget, aiProviders)
      : null;
    const isTencent = policy.credentialMode === "tencent-secret-pair";
    if (options.updateFields) {
      if (asrBaseUrlInput) asrBaseUrlInput.value = preset.baseUrl;
      if (asrModelInput) asrModelInput.value = preset.model;
    }
    if (policy.credentialMode === "none") {
      if (asrAdvancedDetails) asrAdvancedDetails.hidden = true;
      if (asrSecretIdGroup) asrSecretIdGroup.hidden = true;
      if (asrAppIdGroup) asrAppIdGroup.hidden = true;
      const apiKeyGroup = asrApiKeyInput?.closest<HTMLElement>(".field-group");
      if (apiKeyGroup) apiKeyGroup.hidden = true;
      if (asrLinkedHint) {
        asrLinkedHint.hidden = !preset.note;
        asrLinkedHint.textContent = preset.note || "";
      }
      if (asrCredentialLink) asrCredentialLink.hidden = true;
      if (asrKeyGuideBtn) asrKeyGuideBtn.hidden = true;
      syncAsrKeyWarning();
      syncAsrBaseUrlHint();
      syncPermissionHint("asr", preset.baseUrl, preset);
      return;
    }
    if (asrAdvancedDetails) {
      asrAdvancedDetails.hidden = usesLinkedAiKey;
      if (!usesLinkedAiKey && options.updateAdvancedOpen !== false) {
        asrAdvancedDetails.open = preset.id === "custom" || preset.id === "local-whisper";
      }
    }
    if (asrSecretIdGroup) {
      asrSecretIdGroup.hidden = usesLinkedAiKey || !isTencent;
    }
    if (asrAppIdGroup) {
      asrAppIdGroup.hidden = usesLinkedAiKey || !isTencent;
    }
    if (asrSecretIdInput) {
      asrSecretIdInput.placeholder = editingAsrHasSavedKey ? "已保存（留空沿用）" : "填写腾讯云 SecretId";
    }
    const apiKeyGroup = asrApiKeyInput?.closest<HTMLElement>(".field-group");
    if (apiKeyGroup) apiKeyGroup.hidden = usesLinkedAiKey;
    if (asrLinkedHint) {
      if (linkedTarget && linkedCredential) {
        asrLinkedHint.hidden = false;
        if (linkedTarget === "deepseek-asr") {
          asrLinkedHint.textContent =
            linkedCredential.status === "ok"
              ? "已复用左侧 AI 平台官方 DeepSeek Key；按秒计费（$0.116/小时），自动识别语言，时间轴按分段估算。"
              : `${getAiCredentialStatusText(linkedTarget, linkedCredential.status)}，请先在左侧配置并保存官方 DeepSeek，或直接填完左侧 Key 后点下方保存。`;
        } else {
          const gatewayUrl = resolveAiCredentialEndpointBaseUrl(linkedTarget, linkedCredential.record);
          asrLinkedHint.textContent =
            linkedCredential.status === "ok"
              ? `已复用 AI 平台 Magpie 网关（${gatewayUrl}）${linkedCredential.record?.hasSavedKey ? "与已保存 Key" : "，未保存 Key，将免 Key 连接"}；音频经网关交由 WorkBuddy 转写，时间轴按分段估算。`
              : linkedCredential.status === "no-record"
                ? `未配置 AI 平台 Magpie，将使用默认本机网关 ${gatewayUrl}（免 Key）；在左侧选用 Magpie 可统一管理网关地址与密钥。`
                : `${getAiCredentialStatusText(linkedTarget, linkedCredential.status)}；将使用默认本机网关 ${gatewayUrl}。`;
        }
      } else {
        asrLinkedHint.hidden = true;
        asrLinkedHint.textContent = "";
      }
    }
    if (asrApiKeyLabel) {
      asrApiKeyLabel.textContent = formatAsrKeyLabel(preset);
    }
    const meta = resolvePresetCredentialMeta("asr", preset.id);
    if (asrCredentialLink) {
      if (meta) {
        asrCredentialLink.href = meta.href;
        asrCredentialLink.textContent = meta.label;
        asrCredentialLink.hidden = false;
      } else {
        asrCredentialLink.hidden = true;
      }
    }
    if (asrKeyGuideBtn) {
      const hasExternalGuide = preset.id === TENCENT_ASR_PRESET_ID;
      asrKeyGuideBtn.hidden =
        usesLinkedAiKey || (!hasExternalGuide && (!keyGuideController || resolveKeyGuideId(preset.id) === null));
    }
    if (asrApiKeyInput) {
      if (editingAsrHasSavedKey) {
        asrApiKeyInput.placeholder = "已保存（留空沿用）";
      } else if (preset.requiresKey === false) {
        asrApiKeyInput.placeholder = "API Key（本地服务可留空）";
      } else {
        asrApiKeyInput.placeholder = meta?.placeholder || "填写 API Key";
      }
    }
    populateAsrModelSuggestions(preset.id, asrModelInput?.value ? [asrModelInput.value.trim()] : []);
    syncAsrAdvancedSummary();
    syncAsrKeyWarning();
    syncAsrBaseUrlHint();
    const effectiveBaseUrl =
      linkedTarget && linkedCredential
        ? resolveAiCredentialEndpointBaseUrl(linkedTarget, linkedCredential.record)
        : asrBaseUrlInput?.value || "";
    syncPermissionHint("asr", effectiveBaseUrl, preset);
  }

  function renderReadiness(settings: Settings, aiList: ProviderListEntry[], asrList: AsrProviderListEntry[]): void {
    const enabledAi = aiList.filter((p) => p && p.enabled !== false);
    const activeAi =
      enabledAi.find((p) => p.id === settings.defaultModel) ??
      enabledAi[0] ??
      null;
    const aiReady = Boolean(activeAi && (activeAi.requiresKey === false || activeAi.hasSavedKey));
    if (aiReadyBadge) {
      aiReadyBadge.dataset.ready = aiReady ? "true" : "false";
      aiReadyBadge.textContent = aiReady && activeAi
        ? `已就绪 · ${activeAi.name}`
        : activeAi
          ? "待补充 Key"
          : "未配置";
    }
    const syncPrimaryCta = (el: HTMLElement | null, isPrimary: boolean): void => {
      if (!el) return;
      el.classList.toggle("btn-primary", isPrimary);
      el.classList.toggle("btn-secondary", !isPrimary);
    };
    syncPrimaryCta(aiSaveBtn, !aiReady);
    syncPrimaryCta(asrSaveBtn, false);
    syncPrimaryCta(tryBilibiliBtn, aiReady);

    const activeAsrId = resolveActiveAsrProviderId(asrList, settings.activeAsrProviderId);
    const activeAsr = asrList.find((p) => p.id === activeAsrId) ?? asrList[0] ?? null;
    const asrPreset = activeAsr ? resolveAsrPreset(activeAsr.presetId) : null;
    let asrReady = false;
    if (activeAsr) {
      const activePolicy = resolveProviderPresetPolicy("asr", {
        id: activeAsr.presetId,
        type: activeAsr.type
      });
      if (activePolicy.credentialMode === "ai-reference") {
        const target = resolveAiCredentialTargetForConsumer("asr", activeAsr.presetId);
        asrReady = Boolean(
          target &&
            (isAiCredentialKeyOptional(target) ||
              resolveAiCredentialReference(target, aiList).status === "ok")
        );
      } else {
        asrReady = asrPreset?.requiresKey === false || Boolean(activeAsr.hasSavedKey);
      }
    }
    if (asrReadyBadge) {
      asrReadyBadge.dataset.ready = asrReady ? "true" : "false";
      asrReadyBadge.textContent = asrReady && activeAsr
        ? `已就绪 · ${activeAsr.name}`
        : activeAsr
          ? "待补充 Key"
          : "未配置";
    }
  }

  function hydrateAiForm(): void {
    const preferredAi =
      aiProviders.find((p) => p.id === currentSettings.defaultModel) ??
      aiProviders[0] ??
      null;
    if (preferredAi) {
      const presetId = String(preferredAi.presetId || DEFAULT_AI_PRESET_ID);
      if (aiPresetSelect) {
        setCustomSelectValue(aiPresetSelect, PRESETS.some((p) => p.id === presetId) ? presetId : "custom");
      }
      if (aiProtocolSelect) {
        setCustomSelectValue(aiProtocolSelect, resolveAdapter(preferredAi.protocol).protocol);
      }
      if (aiBaseUrlInput) aiBaseUrlInput.value = String(preferredAi.baseUrl || "");
      const models = normalizeProviderModels(preferredAi);
      const activeModel = resolveCatalogModel(preferredAi, currentSettings.defaultAiModel) || models[0] || "";
      if (aiModelInput) aiModelInput.value = activeModel;
      const selectedPreset = aiPresetSelect?.value || presetId;
      const presetUrl = presetBaseUrlForProtocol(resolveAiPreset(selectedPreset), aiProtocolSelect?.value);
      aiBaseUrlEdited = Boolean(preferredAi.baseUrl) && normalizeBaseUrl(preferredAi.baseUrl) !== presetUrl;
      aiModelEdited = Boolean(activeModel);
      fetchedAiModelsKey = "";
      syncAiPresetMetadata(selectedPreset, { updateBaseUrl: false, updateProtocol: false, updateModel: false });
      populateAiModelSuggestions(selectedPreset, models);
      void maybeAutoFetchLiveAiModels(selectedPreset);
    } else {
      fetchedAiModelsKey = "";
      if (aiPresetSelect) setCustomSelectValue(aiPresetSelect, DEFAULT_AI_PRESET_ID);
      syncAiPresetMetadata(DEFAULT_AI_PRESET_ID, { updateBaseUrl: true, updateProtocol: true, updateModel: true });
    }
  }

  function hydrateAsrForm(): void {
    const activeAsrId = resolveActiveAsrProviderId(asrProviders, currentSettings.activeAsrProviderId);
    const preferredAsr =
      asrProviders.find((p) => p.id === activeAsrId) ??
      asrProviders[0] ??
      null;
    if (preferredAsr) {
      editingAsrId = String(preferredAsr.id || "");
      editingAsrHasSavedKey = Boolean(preferredAsr.hasSavedKey);
      editingAsrSavedAppId = String(preferredAsr.tencentAppId || "").trim();
      fetchedAsrModelsKey = "";
      const presetId = String(preferredAsr.presetId || DEFAULT_ASR_PRESET_ID);
      if (asrPresetSelect) {
        setCustomSelectValue(asrPresetSelect, ASR_PROVIDER_PRESETS.some((p) => p.id === presetId) ? presetId : "custom");
      }
      if (asrBaseUrlInput) asrBaseUrlInput.value = String(preferredAsr.baseUrl || "");
      if (asrModelInput) asrModelInput.value = String(preferredAsr.model || resolveAsrPreset(presetId).model);
      if (asrAppIdInput) asrAppIdInput.value = editingAsrSavedAppId;
      syncAsrPresetMetadata(asrPresetSelect?.value || presetId, { updateFields: false });
    } else {
      editingAsrId = "";
      editingAsrHasSavedKey = false;
      editingAsrSavedAppId = "";
      if (asrAppIdInput) asrAppIdInput.value = "";
      if (asrPresetSelect) setCustomSelectValue(asrPresetSelect, DEFAULT_ASR_PRESET_ID);
      syncAsrPresetMetadata(DEFAULT_ASR_PRESET_ID, { updateFields: true });
    }
  }

  function hydrateFallback(): void {
    if (asrAutoFallbackSelect) {
      setCustomSelectValue(
        asrAutoFallbackSelect,
        normalizeAsrAutoFallback(currentSettings.asrAutoFallback)
      );
    }
  }

  async function refresh(): Promise<void> {
    const seq = ++refreshSeq;
    const before = { ...edits };
    const settingsBefore = currentSettings;
    const [settingsResp, aiResp, asrResp] = await Promise.all([
      sendRuntimeMessage({ type: "get-settings" }).catch(() => null),
      sendRuntimeMessage({ type: "ai-providers-list" }).catch(() => null),
      sendRuntimeMessage({ type: "asr-providers-list" }).catch(() => null)
    ]);
    if (disposed || seq !== refreshSeq) return;
    currentSettings = {
      ...DEFAULT_SETTINGS,
      ...(settingsResp?.ok ? settingsResp.settings : {}),
      ...(settingsBefore.readerTheme !== currentSettings.readerTheme || settingsBefore.readerThemeUserSet !== currentSettings.readerThemeUserSet
        ? { readerTheme: currentSettings.readerTheme, readerThemeUserSet: currentSettings.readerThemeUserSet } : {}),
      ...(settingsBefore.readerPalette !== currentSettings.readerPalette ? { readerPalette: currentSettings.readerPalette } : {}),
      ...(settingsBefore.asrAutoFallback !== currentSettings.asrAutoFallback ? { asrAutoFallback: currentSettings.asrAutoFallback } : {})
    };
    aiProviders = aiResp?.ok && Array.isArray(aiResp.providers) ? aiResp.providers : [];
    asrProviders = asrResp?.ok && Array.isArray(asrResp.providers) ? asrResp.providers : [];
    applyRootAppearance(currentSettings, doc);
    if (before.ai === edits.ai) {
      hydrateAiForm();
    } else {
      syncAiPresetMetadata(aiPresetSelect?.value || DEFAULT_AI_PRESET_ID, { updateAdvancedOpen: false });
    }
    if (before.asr === edits.asr) {
      hydrateAsrForm();
    } else {
      syncAsrPresetMetadata(asrPresetSelect?.value || DEFAULT_ASR_PRESET_ID, { updateAdvancedOpen: false });
    }
    hydrateFallback();
    renderReadiness(currentSettings, aiProviders, asrProviders);
  }

  if (aiApiKeyInput) bindPasswordToggle(aiApiKeyInput, aiApiKeyToggle, signal);
  if (asrApiKeyInput) bindPasswordToggle(asrApiKeyInput, asrApiKeyToggle, signal);

  aiKeyGuideBtn?.addEventListener(
    "click",
    () => {
      const guideId = resolveKeyGuideId(aiPresetSelect?.value);
      if (guideId) keyGuideController?.open(guideId, aiKeyGuideBtn);
    },
    { signal }
  );

  asrKeyGuideBtn?.addEventListener(
    "click",
    () => {
      if (asrPresetSelect?.value === TENCENT_ASR_PRESET_ID) {
        window.open(TENCENT_ASR_GUIDE_URL, "_blank", "noopener,noreferrer");
        return;
      }
      const guideId = resolveKeyGuideId(asrPresetSelect?.value);
      if (guideId) keyGuideController?.open(guideId, asrKeyGuideBtn);
    },
    { signal }
  );

  function runGestureFormAction(options: {
    kind: "ai" | "asr";
    button: HTMLButtonElement | null;
    extraDisable?: HTMLButtonElement | null;
    statusEl: HTMLElement | null;
    pendingMessage: string;
    fallbackError: string;
    permissionUrls?: readonly string[];
    onRetryPermission?: () => void;
    run: () => Promise<void>;
    onFinally?: () => void;
  }): void {
    const urls = options.permissionUrls?.filter(Boolean) ?? [];
    const permissionPromise: Promise<{ ok: boolean; error?: string }> | null =
      urls.length > 0 ? requestProviderOriginsViaBackground(urls) : null;
    if (options.button) {
      options.button.disabled = true;
      options.button.setAttribute("aria-busy", "true");
    }
    if (options.extraDisable) options.extraDisable.disabled = true;
    setStatusLine(options.statusEl, options.pendingMessage);
    const task = permissionPromise
      ? permissionPromise.then((perm) => {
          if (!perm.ok) {
            if (options.onRetryPermission) {
              showPermissionDenied(options.kind, urls, perm.error, options.onRetryPermission);
            } else {
              setStatusLine(options.statusEl, perm.error || "域名权限未授予", "error");
            }
            shakeFormTarget(options.button);
            return;
          }
          if (urls[0]) {
            syncPermissionHint(options.kind, urls[0]);
          }
          return options.run();
        })
      : options.run();
    void task
      .catch(() => {
        setStatusLine(options.statusEl, options.fallbackError, "error");
        shakeFormTarget(options.button);
      })
      .finally(() => {
        if (options.button) {
          options.button.disabled = false;
          options.button.removeAttribute("aria-busy");
        }
        if (options.extraDisable) options.extraDisable.disabled = false;
        options.onFinally?.();
      });
  }

  themeBtn?.addEventListener("click", () => {
    const current = doc.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    const next = current === "dark" ? "light" : "dark";
    currentSettings = { ...currentSettings, readerTheme: next, readerThemeUserSet: true };
    applyRootAppearance(currentSettings, doc);
    void sendRuntimeMessage({
      type: "save-settings",
      settings: { readerTheme: next, readerThemeUserSet: true }
    }).catch(() => {});
  }, { signal });

  for (const btn of paletteBtns) {
    btn.addEventListener("click", () => {
      const nextPalette = normalizeReaderPalette(btn.dataset.paletteOption);
      if (nextPalette === normalizeReaderPalette(currentSettings.readerPalette)) return;
      currentSettings = { ...currentSettings, readerPalette: nextPalette };
      applyRootAppearance(currentSettings, doc);
      void sendRuntimeMessage({
        type: "save-settings",
        settings: { readerPalette: nextPalette }
      }).catch(() => {});
    }, { signal });
  }

  colorSchemeMedia = typeof win.matchMedia === "function"
    ? win.matchMedia("(prefers-color-scheme: dark)")
    : null;
  onColorSchemeChange = () => {
    const mode = resolveReaderThemeMode(currentSettings);
    if (mode === "bilibili" || mode === "system") {
      applyRootAppearance(currentSettings, doc);
    }
  };
  colorSchemeMedia?.addEventListener?.("change", onColorSchemeChange);

  win.addEventListener("beforeunload", (event) => {
    if (!hasUnsavedDraft()) return;
    event.preventDefault();
    event.returnValue = "";
  }, { signal });

  for (const link of ctaNavLinks) {
    link.addEventListener("click", (event) => {
      if (!hasUnsavedDraft()) return;
      const leave = typeof win.confirm === "function"
        ? win.confirm("填写的 API Key 尚未保存，直接离开不会生效。确定仍要前往吗？")
        : true;
      if (!leave) {
        event.preventDefault();
        if (aiApiKeyInput?.value.trim()) {
          aiApiKeyInput.focus();
        } else if (asrSecretIdInput?.value.trim()) {
          asrSecretIdInput.focus();
        } else if (asrApiKeyInput?.value.trim()) {
          asrApiKeyInput.focus();
        } else if (
          asrAppIdInput &&
          asrAppIdGroup &&
          !asrAppIdGroup.hidden &&
          String(asrAppIdInput.value || "").trim() !== editingAsrSavedAppId
        ) {
          asrAppIdInput.focus();
        }
      }
    }, { signal });
  }

  function applyAiPresetSelection(presetId: string, preservedKey = ""): void {
    aiModelCombobox?.close(false);
    aiModelEdited = false;
    fetchedAiModelsKey = "";
    clearAiRecoveryUi();
    syncAiPresetMetadata(presetId, { updateBaseUrl: true, updateProtocol: true, updateModel: true });
    if (aiApiKeyInput) {
      aiApiKeyInput.value = preservedKey;
      setFieldIssue(aiApiKeyInput, aiApiKeyError, null);
    }
    syncAiKeyWarning();
    if (aiBaseUrlInput) setFieldIssue(aiBaseUrlInput, aiBaseUrlError, null);
    if (aiModelInput) setFieldIssue(aiModelInput, aiModelError, null);
    setStatusLine(aiStatus, "");
    void maybeAutoFetchLiveAiModels(presetId);
  }

  aiPresetSelect?.addEventListener("change", () => {
    applyAiPresetSelection(aiPresetSelect.value);
  }, { signal });

  aiProtocolSelect?.addEventListener("change", () => {
    const preset = resolveAiPreset(aiPresetSelect?.value || DEFAULT_AI_PRESET_ID);
    if (!aiBaseUrlEdited && aiBaseUrlInput) {
      aiBaseUrlInput.value = presetBaseUrlForProtocol(preset, aiProtocolSelect.value);
    }
    ++liveModelFetchSeq;
    syncAiKeyPlaceholder(preset);
    populateAiModelSuggestions(preset.id, currentAiProvider()?.models);
    fetchedAiModelsKey = "";
    clearAiRecoveryUi();
    syncAiAdvancedSummary();
    syncAiBaseUrlHint();
    syncAiDeepSeekAsrShortcut();
    syncPermissionHint("ai", aiBaseUrlInput?.value || "");
  }, { signal });

  aiBaseUrlInput?.addEventListener("input", () => {
    aiBaseUrlEdited = true;
    ++liveModelFetchSeq;
    syncAiKeyPlaceholder(resolveAiPreset(aiPresetSelect?.value || DEFAULT_AI_PRESET_ID));
    fetchedAiModelsKey = "";
    clearAiRecoveryUi();
    setFieldIssue(aiBaseUrlInput, aiBaseUrlError, null);
    clearStatusIfError(aiStatus);
    syncAiAdvancedSummary();
    syncAiBaseUrlHint();
    syncAiDeepSeekAsrShortcut();
    syncPermissionHint("ai", aiBaseUrlInput.value, undefined, true);
  }, { signal });

  aiApiKeyInput?.addEventListener("input", () => {
    ++liveModelFetchSeq;
    fetchedAiModelsKey = "";
    clearAiRecoveryUi();
    setFieldIssue(aiApiKeyInput, aiApiKeyError, null);
    clearStatusIfError(aiStatus);
    syncAiKeyWarning();
  }, { signal });

  aiRetryPermissionBtn?.addEventListener("click", () => {
    retryAiAction?.();
  }, { signal });

  asrRetryPermissionBtn?.addEventListener("click", () => {
    retryAsrAction?.();
  }, { signal });

  interface AiDraft {
    ok: boolean;
    preset: AiProviderPreset;
    protocol: AiProtocol;
    baseUrl: string;
    apiKey: string;
    model: string;
  }

  function validateAiDraft(requireModel: boolean): AiDraft {
    const preset = resolveAiPreset(aiPresetSelect?.value || DEFAULT_AI_PRESET_ID);
    const protocol = resolveAdapter(aiProtocolSelect?.value).protocol;
    const baseUrl = normalizeBaseUrl(aiBaseUrlInput?.value);
    const apiKey = String(aiApiKeyInput?.value || "").trim();
    const model = String(aiModelInput?.value || "").trim();
    const invalidInputs: HTMLInputElement[] = [];

    if (aiBaseUrlInput) {
      if (!baseUrl) {
        setFieldIssue(aiBaseUrlInput, aiBaseUrlError, "请填写 API 地址");
        if (aiAdvancedDetails) aiAdvancedDetails.open = true;
        invalidInputs.push(aiBaseUrlInput);
      } else if (!isValidHttpUrl(baseUrl)) {
        setFieldIssue(aiBaseUrlInput, aiBaseUrlError, "API 地址需以 http:// 或 https:// 开头");
        if (aiAdvancedDetails) aiAdvancedDetails.open = true;
        invalidInputs.push(aiBaseUrlInput);
      } else {
        setFieldIssue(aiBaseUrlInput, aiBaseUrlError, null);
      }
    }

    const canReuseSavedKey = currentAiProvider()?.hasSavedKey;
    if (aiApiKeyInput) {
      if (preset.requiresKey !== false && !apiKey && !canReuseSavedKey) {
        setFieldIssue(aiApiKeyInput, aiApiKeyError, `平台「${preset.name}」需要填写 API Key`);
        invalidInputs.push(aiApiKeyInput);
      } else {
        setFieldIssue(aiApiKeyInput, aiApiKeyError, null);
      }
    }

    if (aiModelInput) {
      if (requireModel && !model) {
        setFieldIssue(aiModelInput, aiModelError, "请填写或选择至少一个模型");
        invalidInputs.push(aiModelInput);
      } else {
        setFieldIssue(aiModelInput, aiModelError, null);
      }
    }

    const firstInvalid = invalidInputs[0];
    if (firstInvalid) {
      shakeFormTargets(invalidInputs);
      firstInvalid.focus();
      return { ok: false, preset, protocol, baseUrl, apiKey, model };
    }
    return { ok: true, preset, protocol, baseUrl, apiKey, model };
  }

  async function persistAiDraft(
    draft: AiDraft
  ): Promise<{ ok: true; providerId: string; savedName: string } | { ok: false; error: string; permissionDenied?: boolean }> {
    let savedName = draft.preset.name;
    const saveRes = await providerTransactions.upsertProvider(
      "ai",
      { baseUrl: draft.baseUrl },
      {
        matchExisting: (list) =>
          matchAiProvider(list, draft.preset.id, draft.protocol, draft.baseUrl),
        buildUpsert: (existing, providerId) => {
          const existingModels = existing ? normalizeProviderModels(existing) : [];
          const models = [...new Set([draft.model, ...existingModels].filter(Boolean))];
          savedName = String(existing?.name || draft.preset.name);
          const upsert: ProviderRowItem = {
            id: providerId,
            presetId: draft.preset.id,
            name: savedName,
            baseUrl: draft.baseUrl,
            models,
            requiresKey: draft.preset.requiresKey !== false,
            enabled: true,
            protocol: draft.protocol,
            apiKey: draft.apiKey,
            hasSavedKey: Boolean(existing?.hasSavedKey)
          };
          const validation = validateAiProviders([upsert]);
          if (!validation.ok) {
            return { ok: false, error: validation.message || "AI 平台配置不合法" };
          }
          return { ok: true, upsert };
        }
      }
    );
    if (!saveRes.ok || !saveRes.providerId) {
      return {
        ok: false,
        error: saveRes.error || (saveRes.permissionDenied ? "域名权限未授予" : "保存 AI 平台失败"),
        permissionDenied: Boolean(saveRes.permissionDenied)
      };
    }
    const providerId = saveRes.providerId;
    await sendRuntimeMessage({
      type: "save-settings",
      settings: { defaultModel: providerId, defaultAiModel: draft.model }
    });
    aiProviders = (saveRes.providers ?? []) as ProviderListEntry[];
    currentSettings = { ...currentSettings, defaultModel: providerId, defaultAiModel: draft.model };
    if (aiApiKeyInput) aiApiKeyInput.value = "";
    syncAiKeyPlaceholder(draft.preset);
    syncAiKeyWarning();
    renderReadiness(currentSettings, aiProviders, asrProviders);
    syncAsrPresetMetadata(asrPresetSelect?.value || DEFAULT_ASR_PRESET_ID, { updateAdvancedOpen: false });
    syncAiDeepSeekAsrShortcut();
    syncPermissionHint("ai", draft.baseUrl);
    return { ok: true, providerId, savedName };
  }

  function submitAiForm(skipVerify: boolean): void {
    const draft = validateAiDraft(true);
    if (!draft.ok) return;
    const providerId = currentAiProvider()?.id;
    clearAiRecoveryUi();
    runGestureFormAction({
      kind: "ai",
      button: skipVerify ? aiSaveDirectBtn : aiSaveBtn,
      extraDisable: skipVerify ? aiSaveBtn : aiSaveDirectBtn,
      statusEl: aiStatus,
      pendingMessage: skipVerify ? "正在保存 AI 平台配置…" : "正在验证连接并保存…",
      fallbackError: skipVerify ? "保存失败" : "连接验证失败",
      permissionUrls: draft.baseUrl ? [draft.baseUrl] : [],
      onRetryPermission: () => submitAiForm(skipVerify),
      run: async () => {
        if (!skipVerify) {
          const testRes = await testAiProviderConnection({
            ...(providerId ? { providerId } : {}),
            baseUrl: draft.baseUrl,
            apiKey: draft.apiKey,
            model: draft.model,
            protocol: draft.protocol,
            presetId: draft.preset.id
          });
          if (!testRes.ok) {
            setStatusLine(aiStatus, describeProviderFailure(testRes.error, "test"), "error");
            if (aiSaveDirectBtn) aiSaveDirectBtn.hidden = false;
            shakeFormTarget(skipVerify ? aiSaveDirectBtn : aiSaveBtn);
            return;
          }
        }
        const persisted = await persistAiDraft(draft);
        if (!persisted.ok) {
          if (persisted.permissionDenied) {
            showPermissionDenied("ai", [draft.baseUrl], persisted.error, () => submitAiForm(skipVerify));
          } else {
            setStatusLine(aiStatus, persisted.error, "error");
          }
          shakeFormTarget(skipVerify ? aiSaveDirectBtn : aiSaveBtn);
          return;
        }
        setStatusLine(
          aiStatus,
          skipVerify
            ? `已保存 ${persisted.savedName}（${draft.model}），文摘面板可直接使用`
            : `验证通过并已保存 ${persisted.savedName}（${draft.model}），文摘面板可直接使用`,
          "success"
        );
      }
    });
  }

  async function enableDeepSeekAsrProvider(): Promise<
    { ok: true; providerId: string } | { ok: false; error: string; permissionDenied?: boolean }
  > {
    const existing = findDeepSeekAsrProvider(asrProviders);
    let providerId = String(existing?.id || "").trim();
    if (!providerId) {
      const saveRes = await providerTransactions.upsertProvider(
        "asr",
        { id: "", baseUrl: DEEPSEEK_ASR_BASE_URL, model: "" },
        {
          matchExisting: (list) => findDeepSeekAsrProvider(list) ?? undefined,
          buildUpsert: (matched, id) => {
            const normalized = normalizeAsrProvider({
              ...buildDeepSeekAsrQuickUpsert(matched),
              id
            });
            if (!normalized) {
              return { ok: false, error: "转写配置格式不合法" };
            }
            return {
              ok: true,
              upsert: { ...normalized, apiKey: "", hasSavedKey: false }
            };
          }
        }
      );
      if (!saveRes.ok || !saveRes.providerId) {
        return {
          ok: false,
          error: saveRes.error || (saveRes.permissionDenied ? "域名权限未授予" : "配置 DeepSeek 语音转写失败"),
          permissionDenied: Boolean(saveRes.permissionDenied)
        };
      }
      providerId = saveRes.providerId;
      asrProviders = (saveRes.providers ?? []) as AsrProviderListEntry[];
    }
    const asrAutoFallback = normalizeAsrAutoFallback(
      asrAutoFallbackSelect ? asrAutoFallbackSelect.value : currentSettings.asrAutoFallback
    );
    await sendRuntimeMessage({
      type: "save-settings",
      settings: { activeAsrProviderId: providerId, asrAutoFallback }
    });
    currentSettings = { ...currentSettings, activeAsrProviderId: providerId, asrAutoFallback };
    editingAsrId = providerId;
    editingAsrHasSavedKey = Boolean(asrProviders.find((p) => p.id === providerId)?.hasSavedKey);
    editingAsrSavedAppId = "";
    if (asrAppIdInput) asrAppIdInput.value = "";
    if (asrPresetSelect) {
      setCustomSelectValue(asrPresetSelect, DEEPSEEK_ASR_PRESET_ID);
      syncAsrPresetMetadata(DEEPSEEK_ASR_PRESET_ID, { updateFields: true });
    }
    renderReadiness(currentSettings, aiProviders, asrProviders);
    syncAiDeepSeekAsrShortcut();
    return { ok: true, providerId };
  }

  function triggerDeepSeekAsrShortcut(): void {
    const hasSavedOfficialKey = resolveAiCredentialReference("deepseek-asr", aiProviders).status === "ok";
    const typedAiKey = String(aiApiKeyInput?.value || "").trim();
    if (!hasSavedOfficialKey && !typedAiKey) {
      if (aiApiKeyInput) {
        setFieldIssue(aiApiKeyInput, aiApiKeyError, "请先填写 DeepSeek API Key");
        shakeFormTarget(aiApiKeyInput);
        aiApiKeyInput.focus();
      }
      setStatusLine(aiStatus, "请先填写上方 DeepSeek API Key，再一键启用语音转写", "error");
      return;
    }

    let draftToSave: AiDraft | null = null;
    if (!hasSavedOfficialKey || typedAiKey) {
      const aiDraft = validateAiDraft(true);
      if (!aiDraft.ok) return;
      draftToSave = aiDraft;
    }

    clearAiRecoveryUi();
    const permissionUrls = draftToSave?.baseUrl
      ? [...new Set([draftToSave.baseUrl, DEEPSEEK_ASR_BASE_URL])]
      : [DEEPSEEK_ASR_BASE_URL];

    runGestureFormAction({
      kind: "ai",
      button: aiDeepSeekAsrBtn,
      statusEl: aiStatus,
      pendingMessage: draftToSave
        ? "正在保存 DeepSeek AI 配置并启用语音转写…"
        : "正在配置并选用 DeepSeek 语音转写…",
      fallbackError: "配置 DeepSeek 语音转写失败",
      permissionUrls,
      onRetryPermission: () => triggerDeepSeekAsrShortcut(),
      run: async () => {
        if (draftToSave) {
          const persistedAi = await persistAiDraft(draftToSave);
          if (!persistedAi.ok) {
            if (persistedAi.permissionDenied) {
              showPermissionDenied("ai", permissionUrls, persistedAi.error, () => triggerDeepSeekAsrShortcut());
            } else {
              setStatusLine(aiStatus, persistedAi.error, "error");
            }
            shakeFormTarget(aiDeepSeekAsrBtn);
            return;
          }
        }
        const enabled = await enableDeepSeekAsrProvider();
        if (!enabled.ok) {
          if (enabled.permissionDenied) {
            showPermissionDenied("ai", permissionUrls, enabled.error, () => triggerDeepSeekAsrShortcut());
          } else {
            setStatusLine(aiStatus, enabled.error, "error");
          }
          shakeFormTarget(aiDeepSeekAsrBtn);
          return;
        }
        setStatusLine(
          aiStatus,
          draftToSave
            ? "已保存 DeepSeek AI 配置并启用语音转写，两项均已就绪"
            : "已配置并选用 DeepSeek 语音转写",
          "success"
        );
      },
      onFinally: () => {
        syncAiDeepSeekAsrShortcut();
      }
    });
  }

  aiDeepSeekAsrBtn?.addEventListener("click", () => {
    triggerDeepSeekAsrShortcut();
  }, { signal });

  asrPresetSelect?.addEventListener("change", () => {
    asrModelCombobox?.close(false);
    const presetId = asrPresetSelect.value;
    const matched = asrProviders.find((p) => p.presetId === presetId);
    editingAsrId = matched?.id ?? "";
    editingAsrHasSavedKey = Boolean(matched?.hasSavedKey);
    editingAsrSavedAppId = String(matched?.tencentAppId || "").trim();
    if (asrAppIdInput) {
      asrAppIdInput.value = editingAsrSavedAppId;
    }
    fetchedAsrModelsKey = "";
    clearAsrRecoveryUi();
    syncAsrPresetMetadata(presetId, { updateFields: true });
    if (matched) {
      if (asrBaseUrlInput) asrBaseUrlInput.value = matched.baseUrl;
      if (asrModelInput) asrModelInput.value = matched.model || resolveAsrPreset(presetId).model;
      populateAsrModelSuggestions(presetId, asrModelInput?.value ? [asrModelInput.value.trim()] : []);
      syncAsrAdvancedSummary();
      syncAsrBaseUrlHint();
      const matchedPreset = resolveAsrPreset(presetId);
      const matchedPolicy = resolveProviderPresetPolicy("asr", matchedPreset);
      syncPermissionHint(
        "asr",
        matchedPolicy.fixedBaseUrl ?? matched.baseUrl,
        matchedPreset
      );
    }
    if (asrSecretIdInput) {
      asrSecretIdInput.value = "";
      setFieldIssue(asrSecretIdInput, asrSecretIdError, null);
    }
    if (asrApiKeyInput) {
      asrApiKeyInput.value = "";
      setFieldIssue(asrApiKeyInput, asrApiKeyError, null);
    }
    syncAsrKeyWarning();
    if (asrBaseUrlInput) setFieldIssue(asrBaseUrlInput, asrBaseUrlError, null);
    if (asrModelInput) setFieldIssue(asrModelInput, asrModelError, null);
    setStatusLine(asrStatus, "");
  }, { signal });

  asrBaseUrlInput?.addEventListener("input", () => {
    fetchedAsrModelsKey = "";
    clearAsrRecoveryUi();
    setFieldIssue(asrBaseUrlInput, asrBaseUrlError, null);
    clearStatusIfError(asrStatus);
    syncAsrAdvancedSummary();
    syncAsrBaseUrlHint();
    syncPermissionHint("asr", asrBaseUrlInput.value, resolveAsrPreset(asrPresetSelect?.value || DEFAULT_ASR_PRESET_ID), true);
  }, { signal });

  asrSecretIdInput?.addEventListener("input", () => {
    fetchedAsrModelsKey = "";
    clearAsrRecoveryUi();
    setFieldIssue(asrSecretIdInput, asrSecretIdError, null);
    clearStatusIfError(asrStatus);
  }, { signal });

  asrApiKeyInput?.addEventListener("input", () => {
    fetchedAsrModelsKey = "";
    clearAsrRecoveryUi();
    setFieldIssue(asrApiKeyInput, asrApiKeyError, null);
    clearStatusIfError(asrStatus);
    syncAsrKeyWarning();
  }, { signal });

  asrAppIdInput?.addEventListener("input", () => {
    clearAsrRecoveryUi();
    const preset = resolveAsrPreset(asrPresetSelect?.value || DEFAULT_ASR_PRESET_ID);
    syncPermissionHint("asr", asrBaseUrlInput?.value || "", preset, true);
  }, { signal });

  interface AsrDraft {
    ok: boolean;
    preset: AsrProviderPreset;
    baseUrl: string;
    model: string;
    apiKey: string;
    appId?: string;
    needsLinkedAiSave?: AiDraft;
  }

  function validateAsrDraft(): AsrDraft {
    const preset = resolveAsrPreset(asrPresetSelect?.value || DEFAULT_ASR_PRESET_ID);
    const policy = resolveProviderPresetPolicy("asr", preset);
    if (policy.credentialMode === "none") {
      if (asrBaseUrlInput) setFieldIssue(asrBaseUrlInput, asrBaseUrlError, null);
      if (asrModelInput) setFieldIssue(asrModelInput, asrModelError, null);
      if (asrSecretIdInput) setFieldIssue(asrSecretIdInput, asrSecretIdError, null);
      if (asrApiKeyInput) setFieldIssue(asrApiKeyInput, asrApiKeyError, null);
      return { ok: true, preset, baseUrl: preset.baseUrl, model: policy.normalizeModel(preset.model, { trim: true }), apiKey: "" };
    }
    if (policy.credentialMode === "ai-reference") {
      if (asrBaseUrlInput) setFieldIssue(asrBaseUrlInput, asrBaseUrlError, null);
      if (asrModelInput) setFieldIssue(asrModelInput, asrModelError, null);
      if (asrApiKeyInput) setFieldIssue(asrApiKeyInput, asrApiKeyError, null);
      const target = resolveAiCredentialTargetForConsumer("asr", preset.id);
      if (target && isAiCredentialKeyOptional(target)) {
        const linked = resolveAiCredentialReference(target, aiProviders);
        return {
          ok: true,
          preset,
          baseUrl: resolveAiCredentialEndpointBaseUrl(target, linked.record),
          model: policy.normalizeModel(preset.model, { trim: true }),
          apiKey: ""
        };
      }
      const cred = resolveAiCredentialReference("deepseek-asr", aiProviders);
      if (cred.status !== "ok") {
        const aiPresetId = aiPresetSelect?.value || DEFAULT_AI_PRESET_ID;
        const aiProtocol = resolveAdapter(aiProtocolSelect?.value).protocol;
        const aiBaseUrl = normalizeBaseUrl(aiBaseUrlInput?.value);
        const typedAiKey = String(aiApiKeyInput?.value || "").trim();
        if (
          typedAiKey &&
          isOfficialDeepSeekAiDraft({ presetId: aiPresetId, baseUrl: aiBaseUrl, protocol: aiProtocol }, PRESETS)
        ) {
          const aiDraft = validateAiDraft(true);
          if (aiDraft.ok) {
            return {
              ok: true,
              preset,
              baseUrl: DEEPSEEK_ASR_BASE_URL,
              model: "",
              apiKey: "",
              needsLinkedAiSave: aiDraft
            };
          }
        }
        setStatusLine(
          asrStatus,
          `${getAiCredentialStatusText("deepseek-asr", cred.status)}，请先在左侧配置并保存官方 DeepSeek`,
          "error"
        );
        if (aiApiKeyInput && isOfficialDeepSeekAiDraft({ presetId: aiPresetId, baseUrl: aiBaseUrl, protocol: aiProtocol }, PRESETS)) {
          shakeFormTarget(aiApiKeyInput);
          aiApiKeyInput.focus();
        } else {
          shakeFormTarget(asrSaveBtn);
        }
        return { ok: false, preset, baseUrl: DEEPSEEK_ASR_BASE_URL, model: "", apiKey: "" };
      }
      return { ok: true, preset, baseUrl: DEEPSEEK_ASR_BASE_URL, model: "", apiKey: "" };
    }
    const baseUrl = normalizeBaseUrl(asrBaseUrlInput?.value);
    const model = String(asrModelInput?.value || "").trim();
    const rawSecretId = String(asrSecretIdInput?.value || "").trim();
    const rawApiKey = String(asrApiKeyInput?.value || "").trim();
    const rawAppId = String(asrAppIdInput?.value || "").trim();
    const isTencent = policy.credentialMode === "tencent-secret-pair";
    const apiKey = packProviderCredentialDraft(
      policy,
      {
        apiKey: rawApiKey,
        secretId: rawSecretId,
        secretKey: rawApiKey,
        appId: rawAppId
      },
      editingAsrSavedAppId
    );
    const invalidInputs: HTMLInputElement[] = [];

    if (asrBaseUrlInput) {
      if (!baseUrl || !isValidHttpUrl(baseUrl)) {
        setFieldIssue(asrBaseUrlInput, asrBaseUrlError, "请填写合法的 http(s):// 转写 API 地址");
        if (asrAdvancedDetails) asrAdvancedDetails.open = true;
        invalidInputs.push(asrBaseUrlInput);
      } else {
        setFieldIssue(asrBaseUrlInput, asrBaseUrlError, null);
      }
    }
    if (asrModelInput) {
      if (!model) {
        setFieldIssue(asrModelInput, asrModelError, "请填写转写模型名");
        if (asrAdvancedDetails) asrAdvancedDetails.open = true;
        invalidInputs.push(asrModelInput);
      } else {
        setFieldIssue(asrModelInput, asrModelError, null);
      }
    }
    if (isTencent) {
      if (asrSecretIdInput) {
        if (!rawSecretId && !editingAsrHasSavedKey) {
          setFieldIssue(asrSecretIdInput, asrSecretIdError, "请填写腾讯云 SecretId");
          invalidInputs.push(asrSecretIdInput);
        } else {
          setFieldIssue(asrSecretIdInput, asrSecretIdError, null);
        }
      }
      if (asrApiKeyInput) {
        if (!rawApiKey && !editingAsrHasSavedKey) {
          setFieldIssue(asrApiKeyInput, asrApiKeyError, "请填写腾讯云 SecretKey");
          invalidInputs.push(asrApiKeyInput);
        } else {
          setFieldIssue(asrApiKeyInput, asrApiKeyError, null);
        }
      }
    } else {
      if (asrSecretIdInput) {
        setFieldIssue(asrSecretIdInput, asrSecretIdError, null);
      }
      if (asrApiKeyInput) {
        if (preset.requiresKey !== false && !rawApiKey && !editingAsrHasSavedKey) {
          setFieldIssue(asrApiKeyInput, asrApiKeyError, `平台「${preset.name}」需要填写 API Key`);
          invalidInputs.push(asrApiKeyInput);
        } else {
          setFieldIssue(asrApiKeyInput, asrApiKeyError, null);
        }
      }
    }
    const firstInvalid = invalidInputs[0];
    if (firstInvalid) {
      shakeFormTargets(invalidInputs);
      firstInvalid.focus();
      return { ok: false, preset, baseUrl, model, apiKey, ...(isTencent ? { appId: rawAppId } : {}) };
    }
    return { ok: true, preset, baseUrl, model, apiKey, ...(isTencent ? { appId: rawAppId } : {}) };
  }

  function submitAsrForm(skipVerify: boolean): void {
    const draft = validateAsrDraft();
    if (!draft.ok) return;
    clearAsrRecoveryUi();
    let savedName = draft.preset.name;
    let savedModel = draft.model;
    const draftPolicy = resolveProviderPresetPolicy("asr", draft.preset);
    const asrPermissionOrigins = resolveProviderPermissionOrigins("asr", {
      baseUrl: draft.baseUrl,
      presetId: draft.preset.id,
      type: draft.preset.type,
      includeTencentFlash: Boolean(draft.appId)
    });
    const permissionUrls = draft.needsLinkedAiSave?.baseUrl
      ? [...new Set([draft.needsLinkedAiSave.baseUrl, ...asrPermissionOrigins].filter(Boolean))]
      : asrPermissionOrigins;

    runGestureFormAction({
      kind: "asr",
      button: skipVerify ? asrSaveDirectBtn : asrSaveBtn,
      extraDisable: skipVerify ? asrSaveBtn : asrSaveDirectBtn,
      statusEl: asrStatus,
      pendingMessage: skipVerify ? "正在保存转写配置…" : "正在验证转写连接并保存…",
      fallbackError: skipVerify ? "保存失败" : "转写连接验证失败",
      permissionUrls,
      onRetryPermission: () => submitAsrForm(skipVerify),
      run: async () => {
        if (draft.needsLinkedAiSave) {
          const persistedAi = await persistAiDraft(draft.needsLinkedAiSave);
          if (!persistedAi.ok) {
            if (persistedAi.permissionDenied) {
              showPermissionDenied("asr", permissionUrls, persistedAi.error, () => submitAsrForm(skipVerify));
            } else {
              setStatusLine(asrStatus, persistedAi.error, "error");
            }
            shakeFormTarget(skipVerify ? asrSaveDirectBtn : asrSaveBtn);
            return;
          }
        }
        if (!skipVerify && !draftPolicy.isBuiltinOffline) {
          const probeRes = await testAsrConnection({
            id: editingAsrId || undefined,
            presetId: draft.preset.id,
            type: draft.preset.type,
            baseUrl: draft.baseUrl,
            model: draft.model,
            apiKey: draft.apiKey
          });
          if (!probeRes.ok) {
            setStatusLine(
              asrStatus,
              probeRes.error ? formatAsrProbeFailureMessage(probeRes.error) : "转写连接验证失败",
              "error"
            );
            if (asrSaveDirectBtn) asrSaveDirectBtn.hidden = false;
            shakeFormTarget(skipVerify ? asrSaveDirectBtn : asrSaveBtn);
            return;
          }
        }
        const saveRes = await providerTransactions.upsertProvider(
          "asr",
          { id: editingAsrId, baseUrl: draft.baseUrl, model: draft.model },
          {
            matchExisting: (list) =>
              list.find((p) => p.presetId === draft.preset.id && normalizeBaseUrl(p.baseUrl) === draft.baseUrl),
            buildUpsert: (existing, providerId) => {
              const normalized = normalizeAsrProvider({
                id: providerId,
                presetId: draft.preset.id,
                name: String(existing?.name || draft.preset.name),
                type: draft.preset.type,
                baseUrl: draft.baseUrl,
                model: draft.model,
                supportsTimestamps: draft.preset.supportsTimestamps
              });
              if (!normalized) {
                return { ok: false, error: "转写配置格式不合法" };
              }
              savedName = normalized.name;
              savedModel = normalized.model;
              return {
                ok: true,
                upsert: {
                  ...normalized,
                  apiKey: draft.apiKey,
                  hasSavedKey: Boolean(existing?.hasSavedKey)
                }
              };
            }
          }
        );
        if (!saveRes.ok || !saveRes.providerId) {
          if (saveRes.permissionDenied) {
            showPermissionDenied("asr", permissionUrls, saveRes.error, () => submitAsrForm(skipVerify));
          } else {
            setStatusLine(asrStatus, saveRes.error || "保存转写平台失败", "error");
          }
          shakeFormTarget(skipVerify ? asrSaveDirectBtn : asrSaveBtn);
          return;
        }
        const providerId = saveRes.providerId;
        const asrAutoFallback = normalizeAsrAutoFallback(
          asrAutoFallbackSelect ? asrAutoFallbackSelect.value : currentSettings.asrAutoFallback
        );
        await sendRuntimeMessage({
          type: "save-settings",
          settings: { activeAsrProviderId: providerId, asrAutoFallback }
        });
        asrProviders = (saveRes.providers ?? []) as AsrProviderListEntry[];
        currentSettings = { ...currentSettings, activeAsrProviderId: providerId, asrAutoFallback };
        editingAsrId = providerId;
        const savedProvider = asrProviders.find((p) => p.id === providerId);
        editingAsrHasSavedKey = Boolean(savedProvider?.hasSavedKey);
        editingAsrSavedAppId = draftPolicy.credentialMode === "tencent-secret-pair"
          ? String(savedProvider?.tencentAppId ?? draft.appId ?? "").trim()
          : "";
        const currentAsrMeta = resolvePresetCredentialMeta("asr", draft.preset.id);
        if (asrSecretIdInput) {
          asrSecretIdInput.value = "";
          asrSecretIdInput.placeholder = editingAsrHasSavedKey ? "已保存（留空沿用）" : "填写腾讯云 SecretId";
        }
        if (asrAppIdInput) {
          asrAppIdInput.value = editingAsrSavedAppId;
        }
        if (asrApiKeyInput) {
          asrApiKeyInput.value = "";
          asrApiKeyInput.placeholder = editingAsrHasSavedKey
            ? "已保存（留空沿用）"
            : draft.preset.requiresKey === false
              ? "API Key（本地服务可留空）"
              : currentAsrMeta?.placeholder || "填写 API Key";
        }
        syncAsrKeyWarning();
        renderReadiness(currentSettings, aiProviders, asrProviders);
        syncAiDeepSeekAsrShortcut();
        syncPermissionHint("asr", draft.baseUrl, draft.preset);
        const label = savedModel && draftPolicy.modelMode !== "hidden" ? `${savedName}（${savedModel}）` : savedName;
        setStatusLine(
          asrStatus,
          draftPolicy.isBuiltinOffline
            ? `已保存 ${label}（首次转写时按提示下载约 230 MB 模型）`
            : skipVerify
              ? `已保存 ${label}`
              : `验证通过并已保存 ${label}`,
          "success"
        );
      }
    });
  }

  function bindProviderForm(
    kind: "ai" | "asr",
    form: HTMLFormElement | null,
    saveDirect: HTMLButtonElement | null,
    submit: (skipVerify: boolean) => void
  ): void {
    const markEdited = () => { edits[kind] += 1; };
    form?.addEventListener("input", markEdited, { signal });
    form?.addEventListener("change", markEdited, { signal });
    form?.addEventListener("submit", (event) => {
      event.preventDefault();
      submit(false);
    }, { signal });
    saveDirect?.addEventListener("click", () => submit(true), { signal });
  }

  bindProviderForm("ai", aiForm, aiSaveDirectBtn, submitAiForm);
  bindProviderForm("asr", asrForm, asrSaveDirectBtn, submitAsrForm);

  asrAutoFallbackSelect?.addEventListener("change", () => {
    const mode = normalizeAsrAutoFallback(asrAutoFallbackSelect.value);
    currentSettings = { ...currentSettings, asrAutoFallback: mode };
    void sendRuntimeMessage({ type: "save-settings", settings: { asrAutoFallback: mode } });
  }, { signal });

  hydrateAiForm();
  hydrateAsrForm();
  await refresh();
  unwatch = watchStorageKeys(
    () => {
      void refresh();
    },
    {
      sync: [
        "aiProviders",
        "asrProviders",
        "defaultModel",
        "defaultAiModel",
        "activeAsrProviderId",
        "asrAutoFallback",
        "readerTheme",
        "readerThemeUserSet",
        "readerPalette"
      ],
      local: ["aiProviderKeys", "asrProviderKeys"]
    }
  );

  return {
    refresh,
    dispose: cleanup
  };
}
