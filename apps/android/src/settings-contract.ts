import type { chatThinkingViewOf, ThinkingView } from "@biliscript/core/ai/thinking-picker";
import type { ResolveThinkingInput } from "@biliscript/core/ai/thinking-profiles";
import type { SETTINGS_OPTIONS } from "@biliscript/core/settings/options";
import type { translationLanguageView } from "@biliscript/core/subtitle/selection";
import type { KnownSettings } from "@biliscript/core/settings/defaults";
import type { ReaderHost, ReaderProvider, ReaderProviderKind } from "./core-worker/host-contracts";

export type AndroidThemeMode = "system" | "light" | "dark";
export type AndroidReaderPalette = "flyme" | "editorial";
export type AndroidSubtitleExportFormat = (typeof SETTINGS_OPTIONS.subtitleExportFormats)[number]["value"];

export interface AndroidSlashSkill {
  id: string;
  command: string;
  name: string;
  description: string;
  template: string;
  enabled: boolean;
}

export interface AndroidExtraSettings {
  onboarded: boolean;
  defaultSubtitleExportFormat: AndroidSubtitleExportFormat;
}

type AndroidKnownSettings = Omit<KnownSettings, "bilingualDisplayOrder" | "bilingualSubtitles">;

export type AndroidSettings = AndroidKnownSettings & AndroidExtraSettings & {
  readerTheme: AndroidThemeMode;
  readerPalette: AndroidReaderPalette;
};

export type AndroidSettingsPatch = Partial<AndroidKnownSettings & AndroidExtraSettings>;

export interface TransferEntry {
  index: number;
  kind: "ai" | "asr" | "search" | "translation";
  name: string;
  baseUrl: string;
  previousBaseUrl: string;
  status: "add" | "keep" | "conflict";
}

export type AndroidSettingsCommands = Omit<
  Pick<
    ReaderHost,
    "getSettings" | "saveSettings" | "listProviders" | "saveProviders" | "deleteProvider" | "listModels" | "testProvider"
  >,
  "getSettings" | "saveSettings"
> & {
  getSettings(): Promise<AndroidSettings>;
  getSettingsOptions(): Promise<typeof SETTINGS_OPTIONS>;
  getTranslationLanguageView(source: string | null, preferred: string): Promise<ReturnType<typeof translationLanguageView>>;
  getThinkingView(input: Omit<ResolveThinkingInput, "stream"> & {
    chatThinkingLevel?: KnownSettings["chatThinkingLevel"];
  }): Promise<ThinkingView | ReturnType<typeof chatThinkingViewOf>>;
  saveSettings(changes: AndroidSettingsPatch): Promise<void>;
  listPresets(kind: ReaderProviderKind): Promise<ReaderProvider[]>;
  importSettings(jsonText: string): Promise<void>;
  previewTransfer(token: string, text: string, expiresAtMillis: number): Promise<TransferEntry[]>;
  confirmTransfer(token: string, selected: number[], replacements: number[]): Promise<void>;
  cancelTransfer(token: string): Promise<void>;
  exportSettings(): Promise<string>;
};
