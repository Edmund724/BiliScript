import { bindOverlayScrollbars } from "../ui/overlay-scrollbar.js";

const COMPACT =
  ".biliscript-bilingual-col,.custom-select-dropdown,.ai-provider-model-dropdown,.provider-editor-fetch-list," +
  ".chat-model-panel,.chat-model-list,.chat-slash-menu,.chat-mcp-server-list,.biliscript-cmd-list," +
  ".chat-search-sources,.chat-turn-list,.chat-batch-summary-list,.biliscript-reading-chat-batch-popover,.chat-batch-parts,.collection-videos,.collection-parts,.collection-failures";

export const SCROLL_AREAS = COMPACT +
  ",.biliscript-reading-subtitle,.biliscript-reading-overview,.biliscript-reading-settings-panel,.chat-messages," +
  ".biliscript-reading-explain-card-quote,.biliscript-reading-explain-card-content," +
  "textarea,.markdown-body pre,.markdown-body table,.biliscript-md-table-scroll,.biliscript-md-table-dialog-body,.biliscript-md-math," +
  ".biliscript-md-mermaid-svg,.biliscript-md-svg-stage,.biliscript-md-svg-dialog-body," +
  ".chat-thinking-text,.chat-live-tool-records,.chat-history-list,.chat-text-viewer-body," +
  ".chat-note-draft-preview,.chat-tool-approval-args,.provider-editor-body," +
  ".biliscript-quote-share-dialog,.confirm-dialog,.biliscript-collection-picker,.biliscript-collection-review";

export function bindReaderScrollbars(root: HTMLElement): () => void {
  return bindOverlayScrollbars(root, SCROLL_AREAS, COMPACT);
}
