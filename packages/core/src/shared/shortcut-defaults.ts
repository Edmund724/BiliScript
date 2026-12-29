export const BROWSER_COMMAND_NAMES = [
  "toggle-reader",
  "generate-overview",
  "toggle-player-subtitles",
  "open-general-chat"
] as const;

export type BrowserCommandName = (typeof BROWSER_COMMAND_NAMES)[number];

export const SHORTCUT_ACTION_IDS = [
  "commandPalette",
  "subtitleSearch",
  "toggleSubtitleLoop",
  "openSettings",
  "toggleTheme",
  "toggleDetachedWindow",
  "generateVideoNote",
  "copyNote",
  "downloadNote",
  "exportObsidian"
] as const;

export type ShortcutActionId = (typeof SHORTCUT_ACTION_IDS)[number];

export type ShortcutBindings = Record<ShortcutActionId, string>;

export const DEFAULT_SHORTCUTS: Readonly<ShortcutBindings> = Object.freeze({
  commandPalette: "Mod+K",
  subtitleSearch: "Mod+F",
  toggleSubtitleLoop: "Alt+L",
  openSettings: "",
  toggleTheme: "",
  toggleDetachedWindow: "",
  generateVideoNote: "",
  copyNote: "",
  downloadNote: "",
  exportObsidian: ""
});
