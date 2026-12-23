import {
  errorText,
  withOkResponse,
  type MessageErrorEnvelope
} from "@biliscript/core/settings/provider-http-shared";
export { withOkResponse, type MessageErrorEnvelope };
import { resolveAiCredentialKey } from "@biliscript/core/settings/ai-credential-reference";
import type { AsrAutoFallbackMode } from "@biliscript/core/settings/defaults";
import { normalizeAsrAutoFallback } from "@biliscript/core/settings/validators";
import { resolveAsrPermissionOrigins } from "../asr/asr-origins.js";
import {
  isDeepSeekAsrProvider,
  isTencentAsrProvider,
  resolveActiveAsrProviderId,
  type AsrProvider
} from "@biliscript/core/asr/asr-provider-normalize";
import { decodeTencentCredentials } from "@biliscript/core/asr/tencent-credentials";
import {
  buildModelChoices,
  isEnabledAiProvider,
  parseModelOptionValue,
  resolveModelChoice
} from "@biliscript/core/shared/selected-provider";
import type {
  AsrProviderListEntry,
  GetAsrRuntimeConfigResponse,
  MessageReplyDecision,
  ProviderListEntry,
  ResolveAiProviderResponse,
  ResolveSubtitleTranslateProviderResponse,
  SubtitleTranslateSiliconFlowKeyResponse,
  SubtitleTranslateSiliconFlowKeySaveMessage
} from "../shared/messaging-protocol.js";
import {
  resolveSiliconFlowAsrApiKey,
  resolveSubtitleTranslateProviderConfig,
  type SiliconFlowAsrProviderLike
} from "../ai/subtitle-translate-config.js";

export interface ProviderHandlersMessage {
  providerId?: string | number;
  providers?: unknown[];
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  provider?: unknown;
}

export type ProviderProvidersResponse<E> =
  | { ok: true; providers: E[] }
  | { ok: false; error?: string };
export type ProviderKeyResponse =
  | { ok: true; apiKey: string }
  | { ok: false; error?: string };

export interface ProviderMessageHandlersDeps<E> {
  loadProviders: () => Promise<E[]>;
  saveProviders: (items: unknown[]) => Promise<E[]>;
  deleteProvider: (providerId: string) => Promise<E[]>;
  loadKeys: () => Promise<Record<string, string>>;
}

export interface ProviderMessageHandlers<E> {
  list: (message: unknown, sender: unknown, sendResponse: (response: ProviderProvidersResponse<E>) => void) => void;
  get: (message: unknown, sender: unknown, sendResponse: (response: ProviderKeyResponse) => void) => MessageReplyDecision;
  save: (message: unknown, sender: unknown, sendResponse: (response: ProviderProvidersResponse<E>) => void) => void;
  remove: (message: unknown, sender: unknown, sendResponse: (response: ProviderProvidersResponse<E>) => void) => void;
}

export function createProviderMessageHandlers<E>({
  loadProviders,
  saveProviders,
  deleteProvider,
  loadKeys
}: ProviderMessageHandlersDeps<E>): ProviderMessageHandlers<E> {
  function list(_message: unknown, _sender: unknown, sendResponse: (response: ProviderProvidersResponse<E>) => void): void {
    withOkResponse(
      (async () => ({ ok: true, providers: await loadProviders() }))(),
      sendResponse
    );
  }

  function get(message: unknown, _sender: unknown, sendResponse: (response: ProviderKeyResponse) => void): MessageReplyDecision {
    const rawProviderId =
      message && typeof message === "object" && "providerId" in message ? message.providerId : undefined;
    const providerId = String(rawProviderId || "").trim();
    if (!providerId) {
      sendResponse({ ok: false, error: "缺少 providerId" });
      return "answered";
    }
    withOkResponse(
      (async () => {
        const keys = await loadKeys();
        const apiKey = String(keys[providerId] || "").trim();
        return { ok: true, apiKey };
      })(),
      sendResponse
    );
    return "hold";
  }

  function save(message: unknown, _sender: unknown, sendResponse: (response: ProviderProvidersResponse<E>) => void): void {
    const providers =
      message && typeof message === "object" && "providers" in message && Array.isArray(message.providers)
        ? message.providers
        : [];
    withOkResponse(
      (async () => ({ ok: true, providers: await saveProviders(providers) }))(),
      sendResponse
    );
  }

  function remove(message: unknown, _sender: unknown, sendResponse: (response: ProviderProvidersResponse<E>) => void): void {
    const rawProviderId =
      message && typeof message === "object" && "providerId" in message ? message.providerId : undefined;
    withOkResponse(
      (async () => ({
        ok: true,
        providers: await deleteProvider(String(rawProviderId || ""))
      }))(),
      sendResponse
    );
  }

  return { list, get, save, remove };
}

export interface AsrRuntimeConfigSettings {
  activeAsrProviderId?: string;
  asrLanguage?: string;
  asrAutoFallback?: AsrAutoFallbackMode | boolean;
  asrSiliconFlowPreBillingDismissed?: boolean;
  asrSiliconFlowPaidConfirmed?: boolean;
  liveCaptionPlatformId?: string;
  liveCaptionCloudConfirmedProviderId?: string;
}

export interface AsrAiCredentialStoreSnapshot {
  providers: readonly ProviderListEntry[];
  keys: Record<string, string>;
}

export interface AsrRuntimeSnapshotDeps {
  getMergedSettings: () => Promise<AsrRuntimeConfigSettings>;
  loadProviders: () => Promise<AsrProviderListEntry[]>;
  getAsrProviderKey: (providerId: string) => Promise<string>;
  getAiStore?: () => Promise<AsrAiCredentialStoreSnapshot>;
  getTencentFlashExhaustedMonth?: () => Promise<string>;
}

export interface ResolvedAsrRuntimeSnapshot {
  providers: AsrProviderListEntry[];
  activeAsrProviderId: string;
  activeProvider: AsrProviderListEntry | null;
  activeKey: string;
  permissionOrigins: string[];
  asrLanguage?: string;
  asrAutoFallback: AsrAutoFallbackMode;
  asrSiliconFlowPreBillingDismissed: boolean;
  asrSiliconFlowPaidConfirmed: boolean;
  liveCaptionPlatformId?: string;
  liveCaptionCloudConfirmedProviderId?: string;
  tencentFlashExhaustedMonth?: string;
}

export type AsrRuntimeConfigHandlerDeps = AsrRuntimeSnapshotDeps;

function resolveDeepSeekAsrCredential(aiStore: AsrAiCredentialStoreSnapshot | null | undefined) {
  return aiStore ? resolveAiCredentialKey("deepseek-asr", aiStore.providers, aiStore.keys) : null;
}

export function enrichAsrProvidersWithAiCredential(
  providers: readonly AsrProviderListEntry[],
  aiStore: AsrAiCredentialStoreSnapshot | null | undefined
): AsrProviderListEntry[] {
  if (!aiStore || providers.length === 0 || !providers.some(isDeepSeekAsrProvider)) {
    return providers.slice();
  }
  const hasOfficialKey = resolveDeepSeekAsrCredential(aiStore)?.status === "ok";
  return providers.map((item) =>
    isDeepSeekAsrProvider(item) ? { ...item, hasSavedKey: hasOfficialKey } : item
  );
}

export function resolveAsrProviderPermissionOrigins(
  provider: Pick<AsrProvider, "baseUrl" | "streamingUrl" | "presetId" | "type" | "apiKey"> | null | undefined,
  apiKey?: string
): string[] {
  if (!provider) {
    return [];
  }
  return resolveAsrPermissionOrigins({
    baseUrl: provider.baseUrl,
    ...(provider.streamingUrl ? { streamingUrl: provider.streamingUrl } : {}),
    presetId: provider.presetId,
    type: provider.type,
    includeTencentFlash:
      !isTencentAsrProvider(provider) ||
      Boolean(decodeTencentCredentials(apiKey ?? provider.apiKey).appId)
  });
}

export async function resolveAsrRuntimeSnapshot(
  deps: AsrRuntimeSnapshotDeps
): Promise<ResolvedAsrRuntimeSnapshot> {
  const [settings, rawProviders] = await Promise.all([
    deps.getMergedSettings(),
    deps.loadProviders()
  ]);
  const aiStore = rawProviders.some(isDeepSeekAsrProvider)
    ? ((await deps.getAiStore?.()) ?? null)
    : null;
  const providers = enrichAsrProvidersWithAiCredential(rawProviders, aiStore);
  const activeAsrProviderId = resolveActiveAsrProviderId(providers, settings.activeAsrProviderId);
  const activeProvider =
    providers.find((item) => String(item.id || "").trim() === activeAsrProviderId) ?? null;
  const activeKey = isDeepSeekAsrProvider(activeProvider)
    ? resolveDeepSeekAsrCredential(aiStore)?.key || ""
    : activeAsrProviderId && activeProvider?.type !== "bcut-asr"
      ? String((await deps.getAsrProviderKey(activeAsrProviderId)) || "").trim()
      : "";
  const tencentFlashExhaustedMonth =
    activeProvider?.type === "tencent-asr"
      ? ((await deps.getTencentFlashExhaustedMonth?.()) ?? "")
      : "";
  return {
    providers,
    activeAsrProviderId,
    activeProvider,
    activeKey,
    permissionOrigins: resolveAsrProviderPermissionOrigins(activeProvider, activeKey),
    ...(settings.asrLanguage !== undefined ? { asrLanguage: settings.asrLanguage } : {}),
    asrAutoFallback: normalizeAsrAutoFallback(settings.asrAutoFallback),
    asrSiliconFlowPreBillingDismissed: settings.asrSiliconFlowPreBillingDismissed === true,
    asrSiliconFlowPaidConfirmed: settings.asrSiliconFlowPaidConfirmed === true,
    ...(settings.liveCaptionPlatformId !== undefined
      ? { liveCaptionPlatformId: settings.liveCaptionPlatformId }
      : {}),
    ...(settings.liveCaptionCloudConfirmedProviderId !== undefined
      ? { liveCaptionCloudConfirmedProviderId: settings.liveCaptionCloudConfirmedProviderId }
      : {}),
    ...(tencentFlashExhaustedMonth ? { tencentFlashExhaustedMonth } : {})
  };
}

export function createAsrRuntimeConfigHandler(deps: AsrRuntimeConfigHandlerDeps) {
  return function handleGetAsrRuntimeConfig(
    _message: unknown,
    _sender: unknown,
    sendResponse: (response: GetAsrRuntimeConfigResponse) => void
  ): void {
    withOkResponse(
      resolveAsrRuntimeSnapshot(deps).then(
        ({ activeProvider: _activeProvider, permissionOrigins: _permissionOrigins, ...config }) => ({
          ok: true,
          ...config
        })
      ),
      sendResponse
    );
  };
}

export {
  MISSING_PROVIDER_KEY_MESSAGE,
  NO_ACTIVE_PROVIDER_MESSAGE,
  SELECTED_PROVIDER_NOT_FOUND_MESSAGE
} from "@biliscript/core/settings/overview-setup-error";
import {
  MISSING_PROVIDER_KEY_MESSAGE,
  NO_ACTIVE_PROVIDER_MESSAGE,
  SELECTED_PROVIDER_NOT_FOUND_MESSAGE
} from "@biliscript/core/settings/overview-setup-error";

export interface AiResolvedProviderHandlerDeps {
  getMergedSettings: () => Promise<{ defaultModel?: unknown; defaultAiModel?: unknown }>;
  loadProviders: () => Promise<ProviderListEntry[]>;
  loadKeys: () => Promise<Record<string, string>>;
  loadSelectedModel?: () => Promise<unknown>;
}

export function createAiResolvedProviderHandler({
  getMergedSettings,
  loadProviders,
  loadKeys,
  loadSelectedModel
}: AiResolvedProviderHandlerDeps) {
  return function handleResolveAiProvider(
    message: unknown,
    _sender: unknown,
    sendResponse: (response: ResolveAiProviderResponse) => void
  ): void {
    withOkResponse(
      (async () => {
        const rawRequestedId =
          message && typeof message === "object" && "providerId" in message ? message.providerId : undefined;
        const requestedId = String(rawRequestedId || "").trim();
        const providers = (await loadProviders()) || [];
        let provider: ProviderListEntry | null = null;
        let isFallback = false;
        let model = "";
        if (requestedId) {
          provider = providers.find(item => isEnabledAiProvider(item) && item.id === requestedId) ?? null;
          if (!provider) {
            throw new Error(SELECTED_PROVIDER_NOT_FOUND_MESSAGE);
          }
        } else {
          const [settings, selectedModelRaw] = await Promise.all([
            getMergedSettings(),
            Promise.resolve(loadSelectedModel ? loadSelectedModel() : undefined)
          ]);
          const groups = buildModelChoices(providers, "settings");
          const selectedModel = parseModelOptionValue(selectedModelRaw);
          const hasSelectedProvider =
            selectedModel.providerId !== "" &&
            groups.some((group) => group.providerId === selectedModel.providerId);
          const preferredId = hasSelectedProvider
            ? selectedModel.providerId
            : String(settings?.defaultModel || "").trim();
          const selected = resolveModelChoice(groups, {
            providerId: preferredId,
            model: hasSelectedProvider ? selectedModel.model : settings?.defaultAiModel
          });
          provider = selected?.provider ?? providers.find(isEnabledAiProvider) ?? null;
          if (!provider) {
            throw new Error(NO_ACTIVE_PROVIDER_MESSAGE);
          }
          isFallback = preferredId !== "" && String(provider.id) !== preferredId;
          model = selected?.model ?? "";
        }
        const providerId = String(provider.id);
        const keys = (await loadKeys()) || {};
        const apiKey = String(keys[providerId] || "").trim();
        if (provider.requiresKey !== false && !apiKey) {
          throw new Error(MISSING_PROVIDER_KEY_MESSAGE);
        }
        return {
          ok: true,
          provider,
          apiKey,
          ...(!requestedId && model ? { model } : {}),
          ...(isFallback ? { isFallback: true } : {})
        };
      })(),
      sendResponse
    );
  };
}

export interface SubtitleTranslateProviderHandlerDeps {
  getMergedSettings: () => Promise<{
    subtitleTranslateProviderId?: unknown;
    subtitleTranslateModel?: unknown;
    activeAsrProviderId?: unknown;
  }>;
  loadProviders: () => Promise<ProviderListEntry[]>;
  loadKeys: () => Promise<Record<string, string>>;
  loadAsrProviders?: () => Promise<readonly SiliconFlowAsrProviderLike[]>;
  loadAsrKeys?: () => Promise<Record<string, string>>;
  loadSiliconFlowTranslateKey?: () => Promise<string>;
}

export function createSubtitleTranslateProviderHandler({
  getMergedSettings,
  loadProviders,
  loadKeys,
  loadAsrProviders,
  loadAsrKeys,
  loadSiliconFlowTranslateKey
}: SubtitleTranslateProviderHandlerDeps) {
  return function handleResolveSubtitleTranslateProvider(
    _message: unknown,
    _sender: unknown,
    sendResponse: (response: ResolveSubtitleTranslateProviderResponse) => void
  ): void {
    withOkResponse(
      (async () => {
        const [settings, providers, keys, asrProviders, asrKeys, siliconFlowApiKey] = await Promise.all([
          getMergedSettings(),
          loadProviders(),
          loadKeys(),
          loadAsrProviders ? loadAsrProviders() : Promise.resolve(undefined),
          loadAsrKeys ? loadAsrKeys() : Promise.resolve(undefined),
          loadSiliconFlowTranslateKey ? loadSiliconFlowTranslateKey() : Promise.resolve("")
        ]);
        const resolved = resolveSubtitleTranslateProviderConfig(providers, keys, settings, {
          ...(asrProviders !== undefined ? { asrProviders } : {}),
          ...(asrKeys !== undefined ? { asrKeys } : {}),
          siliconFlowApiKey,
          activeAsrProviderId: settings?.activeAsrProviderId
        });
        const preferredProviderId = String(settings?.subtitleTranslateProviderId || "").trim();
        const isFallback = preferredProviderId !== "" && resolved.isFallback;
        return {
          ok: true,
          provider: resolved.provider,
          apiKey: resolved.apiKey,
          model: resolved.model,
          ...(isFallback ? { isFallback: true } : {})
        };
      })(),
      sendResponse
    );
  };
}

export interface SubtitleTranslateSiliconFlowKeyHandlersDeps {
  getMergedSettings: () => Promise<{ activeAsrProviderId?: unknown }>;
  loadAsrProviders: () => Promise<readonly SiliconFlowAsrProviderLike[]>;
  loadAsrKeys: () => Promise<Record<string, string>>;
  loadOwnKey: () => Promise<string>;
  saveOwnKey: (apiKey: string) => Promise<void>;
}

export function createSubtitleTranslateSiliconFlowKeyHandlers({
  getMergedSettings,
  loadAsrProviders,
  loadAsrKeys,
  loadOwnKey,
  saveOwnKey
}: SubtitleTranslateSiliconFlowKeyHandlersDeps) {
  async function readStatus(): Promise<SubtitleTranslateSiliconFlowKeyResponse> {
    const [settings, asrProviders, asrKeys, ownKey] = await Promise.all([
      getMergedSettings(),
      loadAsrProviders(),
      loadAsrKeys(),
      loadOwnKey()
    ]);
    const hasOwnKey = String(ownKey || "").trim() !== "";
    const hasAsrKey =
      resolveSiliconFlowAsrApiKey(asrProviders, asrKeys, settings?.activeAsrProviderId) !== "";
    return { ok: true, hasOwnKey, hasAsrKey };
  }

  return {
    status(
      _message: unknown,
      _sender: unknown,
      sendResponse: (response: SubtitleTranslateSiliconFlowKeyResponse) => void
    ): void {
      withOkResponse(readStatus(), sendResponse);
    },
    save(
      message: SubtitleTranslateSiliconFlowKeySaveMessage,
      _sender: unknown,
      sendResponse: (response: SubtitleTranslateSiliconFlowKeyResponse) => void
    ): void {
      withOkResponse(
        (async () => {
          const normalized = String(message?.apiKey || "").trim();
          await saveOwnKey(normalized);
          return readStatus();
        })(),
        sendResponse
      );
    }
  };
}
