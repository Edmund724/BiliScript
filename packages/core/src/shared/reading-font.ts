import source from "./reading-font.json";

export const READING_FONT = source;
export const READING_FONT_STATE_KEY = "readingFontState";
export type ReadingFontState = "system" | "misans" | "disabled";

export function normalizeReadingFontState(value: unknown): ReadingFontState {
  return value === "misans" || value === "disabled" ? value : "system";
}
