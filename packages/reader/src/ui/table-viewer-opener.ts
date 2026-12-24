import type { ReaderTableDisplay } from "@biliscript/core/settings/defaults";

export interface MarkdownTableWindowOpenerRequest {
  readonly tableHtml: string;
  readonly mode: ReaderTableDisplay;
}

export type MarkdownTableWindowOpener = (
  request: MarkdownTableWindowOpenerRequest,
  onViewerModeChange: (mode: ReaderTableDisplay) => void
) => Promise<boolean>;

let nativeTableWindowOpener: MarkdownTableWindowOpener | null = null;

export function setMarkdownTableWindowOpener(opener: MarkdownTableWindowOpener | null): void {
  nativeTableWindowOpener = opener;
}

export function getMarkdownTableWindowOpener(): MarkdownTableWindowOpener | null {
  return nativeTableWindowOpener;
}
