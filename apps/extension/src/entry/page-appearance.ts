import type { Settings } from "@biliscript/core/settings/defaults";
import {
  normalizeReaderPalette,
  normalizeReaderTheme,
  resolveEffectiveTheme,
  resolveReaderThemeMode,
  writeThemeSnapshot
} from "../shared/host-theme.js";

function applyAppearance(settings: Partial<Settings>, doc: Document = document): void {
  const root = doc.documentElement;
  root.setAttribute("data-biliscript-onboarding", "1");
  const mode = resolveReaderThemeMode(settings);
  const theme = resolveEffectiveTheme(mode, doc);
  const palette = normalizeReaderPalette(settings.readerPalette);
  root.setAttribute("data-theme", theme);
  root.setAttribute("data-palette", palette);
  const schemeMeta = doc.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (schemeMeta) {
    schemeMeta.setAttribute("content", mode === "dark" || mode === "light" ? mode : "light dark");
  }
  writeThemeSnapshot({ mode, palette, resolved: theme });
}

async function readStoredAppearance(): Promise<Partial<Settings>> {
  const syncStorage = globalThis.chrome?.storage?.sync;
  if (typeof syncStorage?.get === "function") {
    try {
      const stored = await syncStorage.get(["readerTheme", "readerThemeUserSet", "readerPalette"]);
      if (stored && typeof stored === "object") {
        return {
          ...(stored.readerTheme !== undefined ? { readerTheme: normalizeReaderTheme(stored.readerTheme) } : {}),
          ...(typeof stored.readerThemeUserSet === "boolean"
            ? { readerThemeUserSet: stored.readerThemeUserSet }
            : {}),
          ...(stored.readerPalette !== undefined
            ? { readerPalette: normalizeReaderPalette(stored.readerPalette) }
            : {})
        };
      }
    } catch {
    }
  }
  return {};
}

export function syncPageAppearance(doc: Document = document): void {
  let latestSettings: Partial<Settings> = {};
  let loaded = false;

  const media = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;
  media?.addEventListener?.("change", () => {
    if (!loaded) {
      return;
    }
    const mode = resolveReaderThemeMode(latestSettings);
    if (mode === "bilibili" || mode === "system") {
      applyAppearance(latestSettings, doc);
    }
  });

  const update = async () => {
    const stored = await readStoredAppearance();
    loaded = true;
    latestSettings = stored;
    applyAppearance(latestSettings, doc);
  };
  void update();
  globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
    if (area === "sync" && ("readerTheme" in changes || "readerThemeUserSet" in changes || "readerPalette" in changes)) {
      void update();
    }
  });
}
