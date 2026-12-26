export interface BrowserTarget {
  page: string;
  tabId: number;
  url: string;
  title: string;
}

export interface BrowserLink {
  id: string;
  title: string;
  url: string;
}

export interface BrowserScope {
  targets: BrowserTarget[];
  links: BrowserLink[];
  sourceOffset: number;
}

export type BrowserInteraction = "expand" | "more" | "next" | "scroll_down" | "scroll_up";

export type BrowserAction =
  | { op: "snapshot"; page: string }
  | { op: "navigate"; page: string; ref: string }
  | { op: "interact"; page: string; action: BrowserInteraction; ref?: string }
  | { op: "search"; page: string; query: string };

export type BrowserTaskOperation =
  | { op: "start"; targets: BrowserTarget[]; links: BrowserLink[] }
  | { op: "run"; action: BrowserAction }
  | { op: "active" }
  | { op: "stop" };

export interface BrowserSnapshot {
  page: string;
  url: string;
  title: string;
  text: string;
}

export type BrowserTaskReply = { ok: true; snapshot?: BrowserSnapshot } | { ok: false; error: string };

export type BrowserPageCommand = { type: "browser-page"; taskId: string; url: string } & (
  | { op: "snapshot" }
  | { op: "resolve"; ref: string; action: "navigate" | "next" }
  | { op: "interact"; action: BrowserInteraction; ref?: string }
  | { op: "search"; query: string }
  | { op: "release" }
);

export type BrowserPageReply =
  | { ok: true; text: string; title: string; url: string; href?: string }
  | { ok: false; error: string };
