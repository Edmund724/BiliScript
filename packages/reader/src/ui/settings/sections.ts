import { SETTINGS_PANEL_DOM_IDS, type SettingsPanelDomId } from "./dom-ids.js";

export const SETTINGS_SUBPAGE_IDS = [
  "ai-providers",
  "voice-search-live",
  "ai-prompt",
  "subtitle",
  "notes",
  "appearance",
  "system",
  "shortcuts",
  "agent",
  "about"
] as const;

export type SettingsSubpageId = (typeof SETTINGS_SUBPAGE_IDS)[number];

export const VOICE_SEARCH_LIVE_SEGMENTS = ["asr", "ocr", "tts", "search", "live"] as const;

export type VoiceSearchLiveSegment = (typeof VOICE_SEARCH_LIVE_SEGMENTS)[number];

export type SettingsViewId = "root" | SettingsSubpageId | "agent-address";

export type SettingsUiTarget =
  | "live"
  | "gemini-key"
  | "appearance"
  | "note-export"
  | "shortcuts"
  | "asr"
  | "asr-settings"
  | "tts"
  | "agent"
  | "agent-address"
  | "about";

export type SettingsOpenTarget = SettingsUiTarget | "search";

export const SETTINGS_VIEW_DOM_IDS = {
  root: SETTINGS_PANEL_DOM_IDS.settingsRootView,
  "ai-providers": SETTINGS_PANEL_DOM_IDS.subpageAiProviders,
  "voice-search-live": SETTINGS_PANEL_DOM_IDS.subpageVoiceSearchLive,
  "ai-prompt": SETTINGS_PANEL_DOM_IDS.subpageAiPrompt,
  subtitle: SETTINGS_PANEL_DOM_IDS.subpageSubtitle,
  notes: SETTINGS_PANEL_DOM_IDS.subpageNotes,
  appearance: SETTINGS_PANEL_DOM_IDS.subpageAppearance,
  system: SETTINGS_PANEL_DOM_IDS.subpageSystemHub,
  shortcuts: SETTINGS_PANEL_DOM_IDS.subpageShortcuts,
  agent: SETTINGS_PANEL_DOM_IDS.subpageAgent,
  about: SETTINGS_PANEL_DOM_IDS.subpageAbout,
  "agent-address": SETTINGS_PANEL_DOM_IDS.agentBridgeAddressView
} as const satisfies Record<SettingsViewId, SettingsPanelDomId>;

const SETTINGS_VIEW_IDS: readonly SettingsViewId[] = [
  "root",
  ...SETTINGS_SUBPAGE_IDS,
  "agent-address"
];

const DOM_ID_TO_SETTINGS_VIEW: ReadonlyMap<string, SettingsViewId> = new Map(
  SETTINGS_VIEW_IDS.map((view) => [SETTINGS_VIEW_DOM_IDS[view], view] as const)
);

const SETTINGS_UI_TARGET_ALIASES: Readonly<Record<string, SettingsUiTarget>> = {
  appearance: "appearance",
  theme: "appearance",
  display: "appearance",
  shortcuts: "shortcuts",
  asr: "asr",
  "asr-settings": "asr-settings",
  tts: "tts",
  voice: "asr",
  live: "live",
  "gemini-key": "gemini-key",
  "note-export": "note-export",
  export: "note-export",
  agent: "agent",
  "agent-address": "agent-address",
  about: "about"
};

export function resolveSettingsViewFromDomId(domId: string): SettingsViewId | undefined {
  return DOM_ID_TO_SETTINGS_VIEW.get(domId);
}

export function resolveSettingsSubpageId(section?: string): SettingsSubpageId | null {
  const normalized = String(section || "").trim().toLowerCase();
  for (const id of SETTINGS_SUBPAGE_IDS) {
    if (id === normalized) {
      return id;
    }
  }
  return null;
}

export function resolveVoiceSearchLiveSegment(section?: string): VoiceSearchLiveSegment | null {
  const normalized = String(section || "").trim().toLowerCase();
  for (const segment of VOICE_SEARCH_LIVE_SEGMENTS) {
    if (segment === normalized) {
      return segment;
    }
  }
  return null;
}

export function resolveSettingsUiTarget(section?: string): SettingsUiTarget | undefined {
  const normalized = String(section || "").trim().toLowerCase();
  return SETTINGS_UI_TARGET_ALIASES[normalized];
}
