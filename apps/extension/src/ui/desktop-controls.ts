import { state } from "@biliscript/reader/state/page-state";
import { setConfirmDialogHost } from "@biliscript/reader/ui/dialog-host";
import { getFullscreenHost, isPlayerFullscreen } from "../bilibili/fullscreen.js";
import { resolveEffectiveTheme, resolveReaderThemeMode } from "../shared/host-theme.js";
import {
  ensureCustomSelectStyles,
  ensureReaderStyles,
  ensureToggleSwitchStyles
} from "../shared/style-injector.js";

export function installDesktopReaderControls(): void {
  ensureCustomSelectStyles();
  ensureToggleSwitchStyles();
  setConfirmDialogHost({
    ensureReaderStyles,
    getFullscreenHost,
    isFullscreen(doc) {
      return isPlayerFullscreen() ||
        Boolean(doc.querySelector("ytd-watch-flexy[fullscreen], #movie_player.ytp-fullscreen"));
    },
    resolveTheme(doc) {
      return resolveEffectiveTheme(resolveReaderThemeMode(state.settings), doc);
    }
  });
}
