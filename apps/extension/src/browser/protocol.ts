import { isRecord } from "@biliscript/core/shared/record";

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

export const scrollActions = ["scroll_down", "scroll_up", "scroll_top", "scroll_bottom"] as const;
export const clickActions = ["expand", "more", "next", "click"] as const;
export type BrowserInteraction =
  | { action: typeof scrollActions[number] }
  | { action: typeof clickActions[number]; ref: string }
  | { action: "fill"; fields: { ref: string; value: string }[] };

export function parseInteraction(args: Record<string, unknown>): BrowserInteraction | null {
  const scroll = scrollActions.find(item => item === args.action);
  if (scroll) return { action: scroll };
  const isRef = (ref: unknown): ref is string => typeof ref === "string" && /^e\d+$/.test(ref);
  if (args.action === "fill") {
    const fields = args.fields;
    if (!Array.isArray(fields) || !fields.length || fields.length > 12) return null;
    const entries: { ref: string; value: string }[] = [];
    for (const field of fields) {
      if (!isRecord(field) || !isRef(field.ref) || typeof field.value !== "string" ||
          field.value.length > 4000 || entries.some(entry => entry.ref === field.ref)) return null;
      entries.push({ ref: field.ref, value: field.value });
    }
    return { action: "fill", fields: entries };
  }
  const action = clickActions.find(item => item === args.action);
  return action && isRef(args.ref) ? { action, ref: args.ref } : null;
}

export interface BrowserApproval {
  id: string;
  summary: string;
  preview: string;
}

export type BrowserAction =
  | { op: "snapshot"; page: string; find?: string }
  | { op: "navigate"; page: string; ref: string }
  | ({ op: "interact"; page: string } & BrowserInteraction)
  | { op: "search"; page: string; query: string };

export type BrowserTaskOperation =
  | { op: "start"; targets: BrowserTarget[]; links: BrowserLink[] }
  | { op: "run"; action: BrowserAction }
  | { op: "confirm"; page: string; id: string }
  | { op: "active" }
  | { op: "stop" };

interface PageResult {
  url: string;
  title: string;
  text: string;
  approval?: BrowserApproval;
  notice?: string;
}

export interface BrowserSnapshot extends PageResult {
  page: string;
}

export type BrowserTaskReply = { ok: true; snapshot?: BrowserSnapshot } | { ok: false; error: string };

export type BrowserPageCommand = { type: "browser-page"; taskId: string; url: string; sequence: number } & (
  | { op: "snapshot"; find?: string }
  | { op: "resolve"; ref: string; action: "navigate" | "next" }
  | ({ op: "interact" } & BrowserInteraction)
  | { op: "confirm"; id: string }
  | { op: "search"; query: string }
  | { op: "release" }
);

export type BrowserPageReply =
  | ({ ok: true; href?: string; sequence?: number } & PageResult)
  | { ok: false; error: string };
