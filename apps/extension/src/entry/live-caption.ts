import { startLiveCaptions } from "../live/live-caption-entry.js";
import { isLiveRoomPage } from "../bilibili/video-id-shared.js";

declare global {
  var __BILISCRIPT_STOP_CAPTIONS__: (() => void) | undefined;
}

if (isLiveRoomPage() && !globalThis.__BILISCRIPT_STOP_CAPTIONS__) {
  globalThis.__BILISCRIPT_STOP_CAPTIONS__ = startLiveCaptions();
}
