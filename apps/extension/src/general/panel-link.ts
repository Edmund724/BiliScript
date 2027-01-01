import type { GeneralSegmentCard } from "@biliscript/core/ai/general-stream";
import type { CollectionIntent } from "../shared/collection-actions.js";
import type { GeneralPage } from "./pages.js";

export type PageReaderAction = "subtitle" | "overview" | "new";
export type SelectPageReaderView = (action: PageReaderAction) => Promise<void>;

export interface PageReaderLink {
  readonly tabId: number;
  open(action: PageReaderAction): void;
  back(): boolean;
  stayInChat(): void;
  connect(source: Window, select: SelectPageReaderView): void;
}

export function pageReader(): PageReaderLink | undefined {
  if (typeof window === "undefined" || window.parent === window) return;
  if (location.protocol !== "chrome-extension:" && location.protocol !== "moz-extension:") return;
  return window.parent.biliscriptPageReader;
}

export interface GeneralChatView {
  newSegment(): void;
  followLatest(): void;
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
  readonly followActiveTab?: boolean;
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
  openSidebar?(): void;
  isNarrow?(): boolean;
  openWindow?(): Promise<void>;
  open(id?: string): void;
}

export interface WorkbenchVideoView {
  openConversation(id: string): Promise<boolean>;
  cancelDictation(): void;
}

export interface WorkbenchVideoLink {
  conversationId: string;
  newChat(): void;
  openSidebar?(): void;
  isNarrow?(): boolean;
  connect(view: WorkbenchVideoView): void;
  onConversationChanged(info: { id: string; title: string; url: string }): void;
}

declare global {
  interface Window {
    biliscriptPageReader?: PageReaderLink;
    biliscriptGeneralPanel?: GeneralPanelLink;
    biliscriptWorkbenchVideo?: WorkbenchVideoLink;
  }
}

export function isWorkbenchVideoReader(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined
): boolean {
  return doc?.documentElement?.dataset?.workbenchVideo === "1";
}

export function generalPanel(): GeneralPanelLink | undefined {
  if (typeof document === "undefined" || !document.documentElement.hasAttribute("data-general-chat")) return;
  if (location.protocol !== "chrome-extension:" && location.protocol !== "moz-extension:") return;
  const panel = window.parent.biliscriptGeneralPanel;
  return panel?.id === new URLSearchParams(location.search).get("sid") ? panel : undefined;
}

export function workbenchVideoPanel(): WorkbenchVideoLink | undefined {
  if (!isWorkbenchVideoReader()) return;
  if (location.protocol !== "chrome-extension:" && location.protocol !== "moz-extension:") return;
  return window.parent.biliscriptWorkbenchVideo;
}
