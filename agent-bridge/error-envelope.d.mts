export type BridgeErrorCode =
  | "AUTH_REQUIRED"
  | "BILI_412"
  | "BILI_RISK_352"
  | "NO_SUBTITLE"
  | "INVALID_URL"
  | "TIMEOUT"
  | "INTERNAL_ERROR";

export const BRIDGE_ERROR_CODES: Readonly<{
  AUTH_REQUIRED: "AUTH_REQUIRED";
  BILI_412: "BILI_412";
  BILI_RISK_352: "BILI_RISK_352";
  NO_SUBTITLE: "NO_SUBTITLE";
  INVALID_URL: "INVALID_URL";
  TIMEOUT: "TIMEOUT";
  INTERNAL_ERROR: "INTERNAL_ERROR";
}>;

export interface BridgeErrorClassification {
  error_code: BridgeErrorCode;
  retryable: boolean;
  error: string;
  repair_hint: string;
}

export interface BridgeErrorEnvelope extends BridgeErrorClassification {
  ok: false;
  [key: string]: unknown;
}

export function isValidBridgeErrorCode(value: unknown): value is BridgeErrorCode;

export function sanitizeErrorText(text: unknown, redact?: (text: string) => string): string;

export function defaultRetryableForCode(errorCode: BridgeErrorCode): boolean;

export function defaultRepairHintForCode(errorCode: BridgeErrorCode, message?: string): string;

export function classifyBridgeError(
  error: unknown,
  options?: {
    fallbackMessage?: string;
    defaultCode?: BridgeErrorCode;
    extensionOnline?: boolean;
  }
): BridgeErrorClassification;

export function attachBridgeErrorMeta<T extends object>(
  error: T,
  meta?: {
    error_code?: BridgeErrorCode;
    retryable?: boolean;
    repair_hint?: string;
    remote?: boolean;
    extensionOnline?: boolean;
  }
): T;

export function buildBridgeErrorEnvelope(
  error: unknown,
  options?: {
    fallbackMessage?: string;
    defaultCode?: BridgeErrorCode;
    extensionOnline?: boolean;
    repairHint?: string;
    extra?: Record<string, unknown>;
    redact?: (text: string) => string;
  }
): BridgeErrorEnvelope;
