import type { ThinkingView } from "@biliscript/core/ai/thinking-picker";
import type { ResolveThinkingInput } from "@biliscript/core/ai/thinking-profiles";
import type { KnownSettings } from "@biliscript/core/settings/defaults";
import type { ReaderHost, ReaderProvider, ReaderProviderKind } from "./core-worker/host-contracts";

export type AndroidThemeMode = "system" | "light" | "dark";
export type AndroidReaderPalette = "flyme" | "editorial";
export type AndroidSubtitleExportFormat = "srt" | "vtt" | "txt";

export interface AndroidSlashSkill {
  id: string;
  command: string;
  name: string;
  description: string;
  template: string;
  enabled: boolean;
}

export interface AndroidExtraSettings {
  chatThinkingLevel?: KnownSettings["aiThinkingLevel"];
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
  getThinkingView(input: Omit<ResolveThinkingInput, "stream">): Promise<ThinkingView>;
  saveSettings(changes: AndroidSettingsPatch): Promise<void>;
  listPresets(kind: ReaderProviderKind): Promise<ReaderProvider[]>;
  importSettings(jsonText: string): Promise<void>;
  previewTransfer(token: string, text: string, expiresAtMillis: number): Promise<TransferEntry[]>;
  confirmTransfer(token: string, selected: number[], replacements: number[]): Promise<void>;
  cancelTransfer(token: string): Promise<void>;
  exportSettings(): Promise<string>;
};
