import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";

interface WatchLaterRemoveDomain {
  startWatchLaterRemoveButton(): void;
  stopWatchLaterRemoveButton(): void;
  syncWatchLaterRemoveButton(delayMs?: number): void;
}

const loader = createLazyLoader<WatchLaterRemoveDomain>(() => import("./watchlater-remove.js"));

export function loadWatchLaterRemove(): Promise<WatchLaterRemoveDomain> {
  return loader.load();
}

export function isWatchLaterRemoveLoaded(): boolean {
  return loader.isLoaded();
}
