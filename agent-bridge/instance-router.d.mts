export interface ExtensionRouterStatus {
  extensionOnline: boolean;
  asr?: Record<string, unknown>;
  biliAccount?: Record<string, unknown>;
}

export interface ExtensionRouter<TSession = unknown> {
  addSession(session: TSession): void;
  removeSession(session: TSession): boolean;
  hasSession(session: TSession): boolean;
  sessionCount(): number;
  resolveStatus(): Promise<ExtensionRouterStatus>;
  executeCommand(
    command: string,
    options?: Record<string, unknown>
  ): Promise<Record<string, unknown>>;
}

export function extractTargetBvid(value: unknown): string;

export function detectTargetSite(value: unknown): "" | "bilibili" | "youtube";

export function createExtensionRouter<TSession = unknown>(options: {
  sendRequest: (
    session: TSession,
    command: string,
    options?: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
}): ExtensionRouter<TSession>;
