import { exitPlayerFullscreenIfNeeded } from "../bilibili/fullscreen.js";
import { requestUiCommand } from "../reader/event-bus.js";
import { ensureReaderShell } from "../reader/lazy-shell.js";
import { consumeRuntimeLastError } from "../shared/messaging.js";
import { isNativeSidePanelHost } from "../shared/runtime-capabilities.js";
import { isBrowserSidePanelModeEnabled } from "../shared/side-panel-page-state.js";
import type { LiveSettingsTarget } from "./live-failure-actions.js";

export async function openLiveCompanionSettings(target: LiveSettingsTarget): Promise<void> {
  if (isNativeSidePanelHost()) {
    requestUiCommand("open-settings", { target });
    return;
  }
  if (isBrowserSidePanelModeEnabled()) {
    try {
      chrome.runtime.sendMessage(
        {
          type: "side-panel-open-request",
          intent: { action: "open-settings", section: target }
        },
        () => {
          consumeRuntimeLastError();
        }
      );
    } catch {
    }
    await exitPlayerFullscreenIfNeeded();
    return;
  }
  await exitPlayerFullscreenIfNeeded();
  const shell = await ensureReaderShell();
  await shell.enterReaderShell({ readerUrl: "", intent: "open", settingsTarget: target });
}
