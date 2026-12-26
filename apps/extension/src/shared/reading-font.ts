import { normalizeReadingFontState, READING_FONT_STATE_KEY, type ReadingFontState } from "@biliscript/core/shared/reading-font";
import { watchStorageKeys } from "./watch-storage-keys.js";

export const READING_FONT_PROGRESS_PORT = "reading-font-progress";

export function watchReadingFont(onChange: (state: ReadingFontState) => void): () => void {
  let pending = true;
  const update = (value: unknown) => {
    pending = false;
    onChange(normalizeReadingFontState(value));
  };
  const stop = watchStorageKeys(changes => update(changes[READING_FONT_STATE_KEY]?.newValue), {
    local: [READING_FONT_STATE_KEY]
  });
  void chrome.storage.local.get([READING_FONT_STATE_KEY]).then(values => {
    if (pending) update(values[READING_FONT_STATE_KEY]);
  }, () => {
    if (pending) update("system");
  });
  return () => {
    pending = false;
    stop();
  };
}
