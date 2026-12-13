export type * from "./host/contracts.js";
export { bindReaderSession, unbindReaderSession, type ReaderClient } from "./host/session.js";
import type { ReaderClient } from "./host/session.js";
import { mountReader as mount } from "./reader/mount.js";
import { mountSettingsPanel } from "./ui/settings-panel.js";

export function mountReader(root: HTMLElement, client: ReaderClient, clipKey: string) {
  return mount(root, client, clipKey, { mountSettings: mountSettingsPanel });
}
