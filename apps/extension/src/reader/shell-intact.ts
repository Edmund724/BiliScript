import { READING_VIEW_ID } from "@biliscript/reader/shared/reader-root";
import { getActiveReaderDocument } from "@biliscript/reader/shared/active-host";
import { READER_READY_ATTR } from "./presentation-fields.js";

export function isReaderShellIntact(): boolean {
  const activeDoc = getActiveReaderDocument();
  const shell = activeDoc.getElementById(READING_VIEW_ID);
  return Boolean(
    shell?.isConnected &&
      !shell.hidden &&
      shell.classList.contains("open") &&
      shell.getAttribute(READER_READY_ATTR) !== "0" &&
      activeDoc.body?.getAttribute("data-biliscript-reader-mode") === "1" &&
      activeDoc.documentElement?.getAttribute("data-biliscript-reader-mode") === "1"
  );
}
