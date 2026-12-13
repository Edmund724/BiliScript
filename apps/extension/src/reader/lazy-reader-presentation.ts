import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";
import type { Settings } from "@biliscript/core/settings/defaults";

interface PresentationDomain {
  hydrateReaderStateFromSettings(settings?: Partial<Settings>): void;
  applyReadingViewPresentation(): void;
  applyPrePaintReaderTheme(settings?: Partial<Settings> | null): unknown;
}

const loader = createLazyLoader<PresentationDomain>(() => import("./presentation.js"));

export async function hydrateReaderStateFromSettings(settings?: Partial<Settings>): Promise<void> {
  const mod = await loader.load();
  mod.hydrateReaderStateFromSettings(settings);
}

export async function applyReadingViewPresentation(): Promise<void> {
  const mod = await loader.load();
  mod.applyReadingViewPresentation();
}

export async function applyPrePaintReaderTheme(settings?: Partial<Settings> | null): Promise<void> {
  const mod = await loader.load();
  mod.applyPrePaintReaderTheme(settings);
}
