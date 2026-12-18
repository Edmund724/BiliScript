import {
  createSubtitleSlotController,
  type ClearAllOptions,
  type InstallSubtitleOptions,
  type SecondarySubtitleTrackIdentity,
  type SubtitleSlotController,
  type SubtitleSlotStateAdapter,
  type SubtitleTrackIdentity
} from "@biliscript/core/subtitle/slot";
import { clipState } from "@biliscript/reader/state/page-state";
import type { NoSubtitleReason, SubtitleBodyItem } from "@biliscript/reader/state/page-state";

export {
  createSubtitleSlotController,
  type ClearAllOptions,
  type InstallSubtitleOptions,
  type SecondarySubtitleTrackIdentity,
  type SubtitleSlotController,
  type SubtitleSlotStateAdapter,
  type SubtitleTrackIdentity
};

const defaultSlotController = createSubtitleSlotController(clipState);

export function install(
  identity: SubtitleTrackIdentity,
  body: SubtitleBodyItem[],
  options?: InstallSubtitleOptions
): void {
  defaultSlotController.install(identity, body, options);
}

export function updateReadingTrack(body: SubtitleBodyItem[]): void {
  defaultSlotController.updateReadingTrack(body);
}

export function onSlotClear(hook: () => void): () => void {
  return defaultSlotController.onClear(hook);
}

export function clearToEmpty(reason?: NoSubtitleReason): void {
  defaultSlotController.clearToEmpty(reason);
}

export function installSecondary(
  identity: SecondarySubtitleTrackIdentity,
  body: SubtitleBodyItem[]
): void {
  defaultSlotController.installSecondary(identity, body);
}

export function markSecondaryLoading(target: SecondarySubtitleTrackIdentity): void {
  defaultSlotController.markSecondaryLoading(target);
}

export function markSecondaryError(target?: SecondarySubtitleTrackIdentity): void {
  defaultSlotController.markSecondaryError(target);
}

export function clearSecondary(): void {
  defaultSlotController.clearSecondary();
}

export function clearAllForVideoSwitch(options?: ClearAllOptions): void {
  clipState.setAsrPartial(null);
  defaultSlotController.clearAllForVideoSwitch(options);
}

export const slot = {
  install,
  updateReadingTrack,
  clearToEmpty,
  installSecondary,
  markSecondaryLoading,
  markSecondaryError,
  clearSecondary,
  clearAllForVideoSwitch,
  onClear: onSlotClear
};
