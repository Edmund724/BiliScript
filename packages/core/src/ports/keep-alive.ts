export type KeepAliveTaskKind = "overview" | "asr" | "translation" | "download" | "live";

export interface KeepAliveRequest {
  readonly taskId: string;
  readonly clipKey: string;
  readonly kind: KeepAliveTaskKind;
  readonly title?: string;
  readonly detail?: string;
}

export interface KeepAliveProgressUpdate {
  readonly progress?: number;
  readonly title?: string;
  readonly detail?: string;
}

export interface KeepAliveLease {
  readonly taskId: string;
  readonly clipKey: string;
  readonly kind: KeepAliveTaskKind;
  update(progress: KeepAliveProgressUpdate): void | Promise<void>;
  release(): void | Promise<void>;
}

export interface KeepAlivePort {
  acquire(request: KeepAliveRequest): Promise<KeepAliveLease>;
  isActive?(taskId: string): boolean;
}
