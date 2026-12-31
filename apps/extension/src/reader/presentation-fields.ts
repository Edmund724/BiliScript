import type { KnownSettingKey } from "@biliscript/core/settings/defaults";
import type { ReaderState } from "@biliscript/reader/state/page-state";

export type ReaderPresentationFieldKind =
  | "presentation"
  | "enter-flag"
  | "view-flag";

export interface ReaderPresentationTargets {
  html: string | null;
  body: string | null;
  readingView: string | null;
}

export interface ReaderPresentationField {
  id: string;
  kind: ReaderPresentationFieldKind;
  targets: ReaderPresentationTargets;
  datasetKeys: ReaderPresentationTargets;
  storageKey: KnownSettingKey | null;
  legacyStorageKey: KnownSettingKey | null;
  watchedByGuard: boolean;
  clearOnGuard: boolean;
  clearOnClose: boolean;
  clearViewOnClose: boolean;
  writtenByApply: boolean;
  readValue: ((reader: ReaderState) => string) | null;
}

const ATTR_PREFIX = "data-biliscript-reader-";
const DATA_PREFIX = "biliscriptReader";

function makeField(
  id: string,
  kind: ReaderPresentationFieldKind,
  targets: [string | null, string | null, string | null],
  datasetKeys: [string | null, string | null, string | null],
  opts: Partial<
    Pick<
      ReaderPresentationField,
      | "storageKey"
      | "watchedByGuard"
      | "clearOnGuard"
      | "clearOnClose"
      | "clearViewOnClose"
      | "writtenByApply"
      | "readValue"
    >
  > = {}
): ReaderPresentationField {
  return {
    id,
    kind,
    targets: { html: targets[0], body: targets[1], readingView: targets[2] },
    datasetKeys: { html: datasetKeys[0], body: datasetKeys[1], readingView: datasetKeys[2] },
    storageKey: opts.storageKey ?? null,
    legacyStorageKey: null,
    watchedByGuard: opts.watchedByGuard ?? false,
    clearOnGuard: opts.clearOnGuard ?? false,
    clearOnClose: opts.clearOnClose ?? false,
    clearViewOnClose: opts.clearViewOnClose ?? false,
    writtenByApply: opts.writtenByApply ?? false,
    readValue: opts.readValue ?? null
  };
}

const guardedAttributes = { watchedByGuard: true, clearOnGuard: true, clearOnClose: true };

export const READER_PRESENTATION_FIELDS: ReaderPresentationField[] = [
  makeField(
    "theme",
    "presentation",
    [ATTR_PREFIX + "theme", ATTR_PREFIX + "theme", "data-theme"],
    [DATA_PREFIX + "Theme", DATA_PREFIX + "Theme", "theme"],
    {
      storageKey: "readerTheme",
      ...guardedAttributes,
      writtenByApply: true,
      readValue: (reader) => reader.readingTheme
    }
  ),
  makeField(
    "palette",
    "presentation",
    [ATTR_PREFIX + "palette", ATTR_PREFIX + "palette", "data-palette"],
    [DATA_PREFIX + "Palette", DATA_PREFIX + "Palette", "palette"],
    {
      storageKey: "readerPalette",
      ...guardedAttributes,
      writtenByApply: true,
      readValue: (reader) => reader.readingPalette
    }
  ),
  makeField(
    "mode",
    "enter-flag",
    [ATTR_PREFIX + "mode", ATTR_PREFIX + "mode", null],
    [DATA_PREFIX + "Mode", DATA_PREFIX + "Mode", null],
    guardedAttributes
  ),
  makeField(
    "readingActive",
    "enter-flag",
    [null, "data-biliscript-reading-active", null],
    [null, "biliscriptReadingActive", null],
    guardedAttributes
  ),
  makeField(
    "follow",
    "view-flag",
    [null, null, ATTR_PREFIX + "follow"],
    [null, null, DATA_PREFIX + "Follow"],
    { clearOnClose: true, clearViewOnClose: true }
  ),
  makeField(
    "ready",
    "view-flag",
    [null, null, ATTR_PREFIX + "ready"],
    [null, null, DATA_PREFIX + "Ready"]
  )
];

export const CHAT_TIMELINE_KEYS = ["showChatTimeline", "chatTimelineCompact", "chatTimelineRight"] as const;

export const READER_SYNCED_SETTING_KEYS: readonly KnownSettingKey[] = Object.freeze([
  "asrAutoFallback",
  "ocrEnabled",
  "enablePlayerAiQuickAction",
  "enablePlayerLiveQuickAction",
  "enableWatchLaterRemoveButton",
  "playerAiQuickPrompt",
  "playerAiActionMode",
  "playerAiAutoExportNote",
  "notePromptPreset",
  "noteCustomPrompt",
  "noteExportTarget",
  "noteDownloadSubdir",
  "noteIncludeKeyframes",
  "noteIncludeDateInFilename",
  "bilingualSubtitles",
  "secondarySubtitleLang",
  "readerBilingualTargetLang",
  "bilingualDisplayOrder",
  "subtitleSegmentationStrategy",
  "liveInterpretTargetLang",
  "readerFontSizeScale",
  "readerContentWidth",
  "readerTableDisplay",
  "chatLineHeight",
  "chatParagraphSpacing",
  "speechVoiceVolume",
  "chatInputGlow",
  "reduceTransparency",
  "readerThemeUserSet",
  "customPanelWidthEnabled",
  "customPanelWidth",
  "readerSplitLayout",
  "generalChatMode",
  "showReaderThemeButton",
  "showReaderDetachButton",
  "detachedWindowMode",
  "showVideoPageReaderButton",
  "timestampSeekAutoPlay",
  "overviewDanmakuHotspots",
  "autoGenerateQuestions",
  ...CHAT_TIMELINE_KEYS,
  "summaryIncludeComments",
  "summaryIncludeDanmaku",
  "chatSendOnEnter",
  "enableCostGuard",
  "shortcuts"
]);

export type AttrFlag = "clearOnClose" | "clearOnGuard" | "watchedByGuard";
export type AttrTarget = "html" | "body" | "readingView";

const ATTR_TARGETS: readonly AttrTarget[] = ["html", "body", "readingView"];

export function collectAttrsByTarget(flag?: AttrFlag): Record<AttrTarget, string[]> {
  const result: Record<AttrTarget, string[]> = { html: [], body: [], readingView: [] };
  for (const field of READER_PRESENTATION_FIELDS) {
    for (const target of ATTR_TARGETS) {
      const attr = field.targets[target];
      if (!attr) {
        continue;
      }
      if (flag) {
        if (!field[flag]) {
          continue;
        }
        if (target === "readingView" && !field.clearViewOnClose) {
          continue;
        }
      }
      result[target].push(attr);
    }
  }
  return result;
}

export const READER_CLOSE_ATTRS = collectAttrsByTarget("clearOnClose");

export const READER_GUARD_CLEAR_ATTRS = collectAttrsByTarget("clearOnGuard");

export const READER_GUARD_FILTER = collectAttrsByTarget("watchedByGuard");

export const READER_READY_ATTR: string =
  READER_PRESENTATION_FIELDS.find((field) => field.id === "ready")?.targets.readingView ??
  "data-biliscript-reader-ready";

export const READER_APPLY_FIELDS = READER_PRESENTATION_FIELDS.filter(
  (field) => field.writtenByApply
);

export const READER_SETTINGS_WATCH_KEYS: string[] = [
  ...new Set([
    ...READER_PRESENTATION_FIELDS.flatMap(
      (field): (string | null)[] => [field.storageKey, field.legacyStorageKey]
    ).filter((key): key is string => Boolean(key)),
    ...READER_SYNCED_SETTING_KEYS
  ])
];

export const LOCAL_FLAG_ATTRIBUTES = new Set([
  "data-biliscript-reader-hide-sending-bar",
  "data-biliscript-reader-restore"
]);
