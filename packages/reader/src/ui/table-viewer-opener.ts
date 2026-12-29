import type { ReaderTableDisplay } from "@biliscript/core/settings/defaults";

export const MIN_TABLE_VIEWER_INLINE_WIDTH_PX = 720;

export type TableViewerTarget = "page" | "window" | "inline";

export interface TableViewerAppearanceSnapshot {
  readonly theme: "light" | "dark";
  readonly palette: "flyme" | "editorial";
  readonly fontSizeScale: number;
  readonly reduceTransparency: boolean;
}

export interface MarkdownTableWindowOpenerRequest {
  readonly tableHtml: string;
  readonly mode: ReaderTableDisplay;
  readonly appearance?: TableViewerAppearanceSnapshot;
}

export interface SidePanelTableViewerPageMetrics {
  readonly width: number;
  readonly canMount: boolean;
}

export interface SidePanelTableViewerSelectionInput {
  readonly panelWidth: number;
  readonly page: SidePanelTableViewerPageMetrics | null;
}

export interface DetachedTableViewerSelectionInput {
  readonly detachedWidth: number;
  readonly openerWidth: number;
  readonly openerVisible: boolean;
}

export type MarkdownTableWindowOpener = (
  request: MarkdownTableWindowOpenerRequest,
  onViewerModeChange: (mode: ReaderTableDisplay) => void
) => Promise<boolean>;

let nativeTableWindowOpener: MarkdownTableWindowOpener | null = null;

export function selectSidePanelTableViewerPlan(
  input: SidePanelTableViewerSelectionInput
): readonly TableViewerTarget[] {
  const panelWidth = Number.isFinite(input.panelWidth) && input.panelWidth > 0 ? input.panelWidth : 0;
  const page = input.page;
  if (!page || !page.canMount) {
    return ["window", "inline"];
  }
  const pageWidth = Number.isFinite(page.width) && page.width > 0 ? page.width : 0;
  if (pageWidth > panelWidth) {
    return pageWidth >= MIN_TABLE_VIEWER_INLINE_WIDTH_PX
      ? ["page", "window", "inline"]
      : ["window", "page", "inline"];
  }
  return panelWidth >= MIN_TABLE_VIEWER_INLINE_WIDTH_PX
    ? ["inline"]
    : ["window", "inline"];
}

export function shouldOpenDetachedTableInOpener(
  input: DetachedTableViewerSelectionInput
): boolean {
  if (!input.openerVisible) {
    return false;
  }
  const detachedWidth = Number.isFinite(input.detachedWidth) && input.detachedWidth > 0 ? input.detachedWidth : 0;
  const openerWidth = Number.isFinite(input.openerWidth) && input.openerWidth > 0 ? input.openerWidth : 0;
  return openerWidth > detachedWidth;
}

export function setMarkdownTableWindowOpener(opener: MarkdownTableWindowOpener | null): void {
  nativeTableWindowOpener = opener;
}

export function getMarkdownTableWindowOpener(): MarkdownTableWindowOpener | null {
  return nativeTableWindowOpener;
}
