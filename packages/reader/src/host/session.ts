import { createDisposableContext, type DisposableContext } from "@biliscript/core/shared/typed-event-bus";
import type { PlayerBridge, ReaderEvent, ReaderHost, RuntimeCapabilities } from "./contracts.js";

export interface ReaderClient {
  readonly host: ReaderHost;
  readonly player: PlayerBridge;
  readonly capabilities: RuntimeCapabilities;
  subscribe(clipKey: string, listener: (event: ReaderEvent) => void): () => void;
}

let activeSession: DisposableContext | undefined;

export function unbindReaderSession(): void {
  const previous = activeSession;
  activeSession = undefined;
  previous?.dispose();
}

export function bindReaderSession(
  client: ReaderClient,
  clipKey: string,
  onEvent: (event: ReaderEvent, session: DisposableContext) => void
): DisposableContext {
  const previous = activeSession;
  const session = createDisposableContext();
  activeSession = session;
  session.track(() => {
    if (activeSession === session) activeSession = undefined;
  });
  previous?.dispose();
  if (session.disposed) return session;
  try {
    const unsubscribe = client.subscribe(clipKey, (event) => {
      if (session.disposed || event.clipKey !== clipKey) return;
      onEvent(event, session);
    });
    session.track(unsubscribe);
    return session;
  } catch (error) {
    session.dispose();
    throw error;
  }
}
