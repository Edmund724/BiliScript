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
  slashSkills: AndroidSlashSkill[];
}

export type AndroidSettings = KnownSettings & AndroidExtraSettings & {
  readerTheme: AndroidThemeMode;
  readerPalette: AndroidReaderPalette;
};

export type AndroidSettingsPatch = Partial<KnownSettings & AndroidExtraSettings>;

export type AndroidSettingsCommands = Omit<
  Pick<
    ReaderHost,
    "getSettings" | "saveSettings" | "listProviders" | "saveProviders" | "deleteProvider" | "listModels" | "testProvider"
  >,
  "getSettings" | "saveSettings"
> & {
  getSettings(): Promise<AndroidSettings>;
  saveSettings(changes: AndroidSettingsPatch): Promise<void>;
  listPresets(kind: ReaderProviderKind): Promise<ReaderProvider[]>;
  importSettings(jsonText: string): Promise<void>;
  exportSettings(): Promise<string>;
};
