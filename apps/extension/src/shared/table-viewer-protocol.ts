import type { ReaderTableDisplay } from "@biliscript/core/settings/defaults";

function normalizeMode(value: string): ReaderTableDisplay {
  return value === "wrap" || value === "scroll" || value === "auto" ? value : "auto";
}

export const TABLE_VIEWER_CHANNEL_NAME = "biliscript-table-viewer-v1";
export const TABLE_VIEWER_HTML_PATH = "table-viewer.html";

export type TableViewerChannelMessage =
  | {
      readonly type: "ready";
      readonly owner: string;
    }
  | {
      readonly type: "render";
      readonly owner: string;
      readonly html: string;
      readonly mode: ReaderTableDisplay;
      readonly fontSizeScale: number;
      readonly reduceTransparency: boolean;
    }
  | {
      readonly type: "mode";
      readonly owner: string;
      readonly mode: ReaderTableDisplay;
    };

export function parseTableViewerMessage(value: unknown): TableViewerChannelMessage | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const type: unknown = Reflect.get(value, "type");
  const owner: unknown = Reflect.get(value, "owner");
  if (typeof owner !== "string" || !owner) {
    return null;
  }
  if (type === "ready") {
    return { type, owner };
  }
  const modeRaw: unknown = Reflect.get(value, "mode");
  if (type === "mode") {
    if (typeof modeRaw !== "string") {
      return null;
    }
    return { type, owner, mode: normalizeMode(modeRaw) };
  }
  if (type === "render") {
    const html: unknown = Reflect.get(value, "html");
    const fontSizeScale: unknown = Reflect.get(value, "fontSizeScale");
    const reduceTransparency: unknown = Reflect.get(value, "reduceTransparency");
    if (
      typeof html !== "string" ||
      typeof modeRaw !== "string" ||
      typeof fontSizeScale !== "number" ||
      typeof reduceTransparency !== "boolean"
    ) {
      return null;
    }
    return {
      type,
      owner,
      html,
      mode: normalizeMode(modeRaw),
      fontSizeScale,
      reduceTransparency
    };
  }
  return null;
}
