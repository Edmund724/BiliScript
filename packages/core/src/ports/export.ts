export type ExportArtifactFormat = "markdown" | "srt" | "txt" | "json" | "png" | "binary";

export type ExportDeliveryMode = "download" | "share" | "clipboard";

export interface ExportArtifactPayload {
  readonly fileName: string;
  readonly mimeType: string;
  readonly format: ExportArtifactFormat;
  readonly content: string | Uint8Array;
  readonly subdir?: string;
  readonly title?: string;
  readonly mode?: ExportDeliveryMode;
}

export type ExportArtifactResult =
  | {
      readonly ok: true;
      readonly mode: ExportDeliveryMode;
      readonly location?: string;
      readonly downloadId?: number;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly fallbackRequired?: boolean;
      readonly cancelled?: boolean;
    };

export interface ExportPort {
  readonly supportedModes: readonly ExportDeliveryMode[];
  exportArtifact(payload: ExportArtifactPayload): Promise<ExportArtifactResult>;
  copyText?(text: string): Promise<boolean>;
}
