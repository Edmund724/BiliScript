import {
  INDEX_TRANSLATE_PROVIDER_ID,
  normalizeIndexTranslateModel
} from "../ai/subtitle-translate-config.js";

export function applyPlayerAiQuickActionDefaultOnMigration(
  syncCurrent: Record<string, unknown>
): Record<string, unknown> {
  if (!syncCurrent.aiBtnDefaultOnMigrated) {
    if (syncCurrent.enablePlayerAiQuickAction === false) {
      syncCurrent.enablePlayerAiQuickAction = true;
    }
    syncCurrent.aiBtnDefaultOnMigrated = true;
  }
  return syncCurrent;
}

export function applySubtitleTranslateDefaultMigration(
  syncCurrent: Record<string, unknown>
): Record<string, unknown> {
  const rawProviderId = typeof syncCurrent.subtitleTranslateProviderId === "string"
    ? syncCurrent.subtitleTranslateProviderId.trim()
    : "";
  if (!rawProviderId || rawProviderId === INDEX_TRANSLATE_PROVIDER_ID) {
    syncCurrent.subtitleTranslateProviderId = INDEX_TRANSLATE_PROVIDER_ID;
    syncCurrent.subtitleTranslateModel = normalizeIndexTranslateModel(syncCurrent.subtitleTranslateModel);
  }
  return syncCurrent;
}

export function applyNoteIncludeDateMigration(
  syncCurrent: Record<string, unknown>
): Record<string, unknown> {
  if (
    (syncCurrent.noteIncludeDateInFilename === undefined ||
      syncCurrent.noteIncludeDateInFilename === null) &&
    typeof syncCurrent.includeDateInFilename === "boolean"
  ) {
    syncCurrent.noteIncludeDateInFilename = syncCurrent.includeDateInFilename;
  }
  return syncCurrent;
}
