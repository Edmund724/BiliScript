export const SHORTCUT_ACTION_IDS = [
  "toggleReader",
  "generateOverview",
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
  toggleReader: typeof __BILISCRIPT_READER_SHORTCUT__ === "string" ? __BILISCRIPT_READER_SHORTCUT__ : "Alt+B",
  generateOverview: "Alt+G",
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
