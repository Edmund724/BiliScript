import { countCustomizedShortcuts, normalizeShortcuts, type ShortcutBindings } from "../../shared/shortcuts.js";
import type { AgentBridgeSettingsState } from "../agent-bridge-settings.js";
import type { ProviderRowItem } from "@biliscript/reader/ui/provider-row";
import type { ProviderSummarySnapshot } from "../provider-settings-host.js";
import { resolveSettingsCapabilities, type SettingsCapabilities, type SettingsElements } from "./elements.js";

export interface SettingsSummaryContext {
  providerSnapshot: ProviderSummarySnapshot | null;
  agentBridgeState: AgentBridgeSettingsState | null;
  shortcutsBindings?: ShortcutBindings | null;
  capabilities?: Pick<SettingsCapabilities, "asrAvailable" | "liveAvailable" | "agentAvailable">;
}

export interface SettingsSummaryFormValues {
  enableAgentBridge: boolean;
}

export interface SettingsSummariesInput {
  form: SettingsSummaryFormValues;
  providerSnapshot: ProviderSummarySnapshot | null;
  agentBridgeState: AgentBridgeSettingsState | null;
  shortcutsBindings?: ShortcutBindings | null;
  asrAvailable?: boolean;
  liveAvailable?: boolean;
}

export interface DerivedSettingsSummaries {
  aiProviders: string | null;
  subtitleRecognition: string | null;
  liveSettings: string | null;
  shortcutsSettings: string;
  agentSettings: string;
}

function hasEnabledProvider(providers: readonly ProviderRowItem[] | undefined): boolean {
  return Boolean(providers?.some((item) => item && item.enabled !== false));
}

export function deriveSettingsSummaries(input: SettingsSummariesInput): DerivedSettingsSummaries {
  const { form, providerSnapshot, agentBridgeState } = input;
  const asrAvailable = input.asrAvailable ?? true;
  const liveAvailable = input.liveAvailable ?? true;

  let aiProviders: string | null = null;
  let subtitleRecognition: string | null = null;
  let liveSettings: string | null = null;

  if (providerSnapshot) {
    const aiTotal = providerSnapshot.aiProviders.length;
    const aiEnabled = providerSnapshot.aiProviders.filter((p) => p && p.enabled !== false).length;
    if (aiTotal === 0) {
      aiProviders = "未配置";
    } else if (aiEnabled === 0) {
      aiProviders = "已停用";
    } else {
      aiProviders = "已配置";
    }

    subtitleRecognition =
      asrAvailable && hasEnabledProvider(providerSnapshot.asrProviders) ? "已开启" : "未开启";
    liveSettings =
      liveAvailable && hasEnabledProvider(providerSnapshot.liveProviders) ? "已开启" : "未开启";
  }

  let agentSettings: string;
  if (agentBridgeState?.connected) {
    agentSettings = "已连接";
  } else if (agentBridgeState?.enabled || form.enableAgentBridge) {
    agentSettings = "已启用 · 未连接";
  } else {
    agentSettings = "未启用";
  }

  const customizedShortcutsCount = input.shortcutsBindings
    ? countCustomizedShortcuts(normalizeShortcuts(input.shortcutsBindings))
    : 0;
  const shortcutsSettings = customizedShortcutsCount > 0 ? `已自定义 ${customizedShortcutsCount} 项` : "";

  return {
    aiProviders,
    subtitleRecognition,
    liveSettings,
    shortcutsSettings,
    agentSettings
  };
}

export function syncAllSummaries(elements: SettingsElements, context: SettingsSummaryContext): void {
  const caps = context.capabilities ?? resolveSettingsCapabilities();
  const derived = deriveSettingsSummaries({
    form: {
      enableAgentBridge: elements.enableAgentBridge.checked
    },
    providerSnapshot: context.providerSnapshot,
    agentBridgeState: context.agentBridgeState,
    asrAvailable: caps.asrAvailable,
    liveAvailable: caps.liveAvailable,
    ...(context.shortcutsBindings !== undefined ? { shortcutsBindings: context.shortcutsBindings } : {})
  });

  if (derived.aiProviders !== null) elements.aiProvidersSummary.textContent = derived.aiProviders;
  if (derived.subtitleRecognition !== null) {
    elements.subtitleRecognitionSummary.textContent = derived.subtitleRecognition;
  }
  if (derived.liveSettings !== null) elements.liveSettingsSummary.textContent = derived.liveSettings;

  elements.shortcutsSettingsSummary.textContent = derived.shortcutsSettings;
  elements.agentSettingsSummary.textContent = derived.agentSettings;
}
