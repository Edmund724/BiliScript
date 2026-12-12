export type ReaderThemeMode = "bilibili" | "system" | "light" | "dark";

export function normalizeReaderTheme(value: unknown): ReaderThemeMode {
  if (value === "dark" || value === "light" || value === "system" || value === "bilibili") {
    return value;
  }
  return "bilibili";
}

export function normalizeReaderPalette(value: unknown): string {
  return value === "editorial" ? value : "flyme";
}
