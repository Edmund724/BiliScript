export type OffscreenPortPolicy = "idempotent" | "stateful";

export type OffscreenPortLifecycleClass =
  | "light"
  | "asr"
  | "heavy-media"
  | "offline-model-progress";

export interface OffscreenPortAckFrame {
  readonly __offscreenAck: true;
}

const ACK_FRAME: OffscreenPortAckFrame = { __offscreenAck: true };

export const OFFSCREEN_PORT_ACK_FRAME: OffscreenPortAckFrame = Object.freeze(ACK_FRAME);

export function isOffscreenPortAckFrame(raw: unknown): raw is OffscreenPortAckFrame {
  return (
    typeof raw === "object" &&
    raw !== null &&
    !Array.isArray(raw) &&
    Reflect.get(raw, "__offscreenAck") === true
  );
}

export interface OffscreenPortContext<TGate = undefined> {
  readonly port: chrome.runtime.Port;
  readonly sender: chrome.runtime.MessageSender;
  readonly gate: TGate;
  readonly signal: AbortSignal;
  isConnected(): boolean;
  post(message: unknown): boolean;
  lazyLoad<T>(load: () => Promise<T>): Promise<T | undefined>;
  onCleanup(cleanup: () => void): () => void;
  close(): void;
  onError(error: unknown): void;
}

export interface OffscreenPortRegistration {
  readonly name: string;
  readonly policy: OffscreenPortPolicy;
  readonly lifecycle: OffscreenPortLifecycleClass;
  readonly keepalive: boolean;
  readonly acceptsTabs: boolean;
  readonly features: readonly string[];
  readonly port: chrome.runtime.Port;
  readonly sender: chrome.runtime.MessageSender;
  readonly signal: AbortSignal;
}

export type OffscreenPortLifecycleCleanup = () => void;

export type OffscreenPortLifecycleHook = (
  registration: OffscreenPortRegistration
) => void | OffscreenPortLifecycleCleanup;

export interface OffscreenPortDescriptor<TGate = undefined> {
  readonly name: string;
  readonly policy: OffscreenPortPolicy;
  readonly lifecycle: OffscreenPortLifecycleClass;
  readonly keepalive?: boolean;
  readonly acceptsTabs?: boolean;
  readonly ack?: boolean;
  readonly features?: readonly string[];
  gate?(sender: chrome.runtime.MessageSender, port: chrome.runtime.Port): TGate | null;
  onRegistered?: OffscreenPortLifecycleHook;
  handle(ctx: OffscreenPortContext<TGate>): void | Promise<void>;
}
