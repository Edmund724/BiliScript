import type { GeneralSegmentCard } from "@biliscript/core/ai/general-stream";
import type { CollectionIntent } from "../shared/collection-actions.js";
import type { GeneralPage } from "./pages.js";

export interface GeneralChatView {
  newSegment(): void;
  selectSegment(id: string): void;
  deleteSegment(id: string): void;
  cancelDictation(): void;
  openCollection(intent: CollectionIntent): void;
  setPages(pages: GeneralPage[]): void;
  onActiveTabChanged(tabId: number): void;
  quote(text: string): void;
  attachMaterial(file: File): boolean;
  openSettings(): void;
}

export interface GeneralPanelLink {
  readonly workbench?: boolean;
  readonly collection?: boolean;
  id: string;
  windowId: number;
  activeSegmentId: string;
  isParallelWindow: boolean;
  currentTab(): number;
  connect(view: GeneralChatView): void;
  pagesChanged(pages: GeneralPage[]): void;
  segmentChanged(segmentId: string, isParallelWindow?: boolean): void;
  historyChanged(cards: readonly GeneralSegmentCard[], currentId: string | null): void;
  openWindow?(): Promise<void>;
  close?(): void;
  open(id?: string): void;
}

declare global {
  interface Window {
    biliscriptGeneralPanel?: GeneralPanelLink;
  }
}

export function generalPanel(): GeneralPanelLink | undefined {
  if (typeof document === "undefined" || !document.documentElement.hasAttribute("data-general-chat")) return;
  if (location.protocol !== "chrome-extension:" && location.protocol !== "moz-extension:") return;
  const panel = window.parent.biliscriptGeneralPanel;
  return panel?.id === new URLSearchParams(location.search).get("sid") ? panel : undefined;
}
