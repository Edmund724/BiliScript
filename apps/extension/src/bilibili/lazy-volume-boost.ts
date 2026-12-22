import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";

interface VolumeBoostDomain {
  startVolumeBoost(): void;
  stopVolumeBoost(): void;
}

const loader = createLazyLoader<VolumeBoostDomain>(() => import("./volume-boost.js"));

export function loadVolumeBoost(): Promise<VolumeBoostDomain> {
  return loader.load();
}
