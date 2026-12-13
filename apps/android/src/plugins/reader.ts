import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type { ConversationId } from "@biliscript/core/shared/brand";
import type { ReaderEvent, ReaderHost } from "@biliscript/reader";

export interface Preferences {
  onboarded?: boolean;
  mode?: "system" | "light" | "dark";
  palette?: "flyme" | "editorial";
}

type Snapshot = Extract<ReaderEvent, { type: "snapshot" }>;
type OpenResult = (Snapshot & {
  snapshot: { pages?: { title: string; input: string }[] };
}) | Extract<ReaderEvent, { type: "load-error" }>;

export interface Commands extends Omit<ReaderHost, "requestHostPermission"> {
  open(input: string): Promise<OpenResult>;
  getPreferences(): Promise<Preferences>;
  savePreferences(preferences: Preferences): Promise<void>;
  cacheBytes(): Promise<number>;
  clearCache(): Promise<void>;
}

export type LibraryPage = "watchlater" | "space";

export interface ReaderTarget {
  input: string;
  clipKey: string;
  kind?: "asr" | "overview" | "chat";
  conversationId?: ConversationId;
  restored?: boolean;
}

export type ReaderLaunch = { input?: string } | ReaderTarget;

interface ReaderPlugin {
  dispatch(options: { method: keyof Commands; args: unknown[] }): Promise<{ value: unknown }>;
  bind(options: { clipKey: string }): Promise<void>;
  addListener(event: "readerEvent", listener: (value: ReaderEvent) => void): Promise<PluginListenerHandle>;
  addListener(event: "back", listener: () => void): Promise<PluginListenerHandle>;
  addListener(event: "launch", listener: (value: ReaderLaunch) => void): Promise<PluginListenerHandle>;
  play(options: { clipKey: string; seconds?: number }): Promise<void>;
  pickVideo(options: { page: LibraryPage }): Promise<{ video?: string }>;
  finish(): Promise<void>;
}

export const native = registerPlugin<ReaderPlugin>("BiliReader");

export async function dispatch<M extends keyof Commands>(
  method: M,
  ...args: Parameters<Commands[M]>
): Promise<Awaited<ReturnType<Commands[M]>>> {
  const result = await native.dispatch({ method, args });
  return result.value as Awaited<ReturnType<Commands[M]>>;
}
