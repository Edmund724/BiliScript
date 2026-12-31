import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { consumeRuntimeLastError } from "../shared/messaging.js";
import type { OffscreenPortContext } from "./offscreen-port-protocol.js";

export type OffscreenPortContextInput = chrome.runtime.Port | OffscreenPortContext<unknown>;

function isOffscreenPortContext(
  value: OffscreenPortContextInput
): value is OffscreenPortContext<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "port" in value &&
    "signal" in value &&
    "post" in value &&
    "onCleanup" in value
  );
}

function disconnectQuietly(port: chrome.runtime.Port): void {
  try {
    port.disconnect();
  } catch {
  }
}

export function resolveOffscreenPortContext(
  input: OffscreenPortContextInput
): OffscreenPortContext<unknown> {
  if (isOffscreenPortContext(input)) {
    return input;
  }
  const port = input;
  const controller = new AbortController();
  const cleanups: Array<() => void> = [];
  let finalized = false;

  const cleanup = (): void => {
    if (finalized) {
      return;
    }
    finalized = true;
    controller.abort();
    if (onDisconnectListener) {
      try {
        port.onDisconnect.removeListener(onDisconnectListener);
      } catch {
      }
    }
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (!fn) {
        continue;
      }
      try {
        fn();
      } catch (error) {
        logWarn("[BILISCRIPT] offscreen port cleanup failed", {
          port: port.name,
          error: getErrorMessage(error)
        });
      }
    }
  };

  const onDisconnectListener = (): void => {
    consumeRuntimeLastError();
    cleanup();
  };
  try {
    port.onDisconnect.addListener(onDisconnectListener);
  } catch {
  }

  const close = (): void => {
    cleanup();
    disconnectQuietly(port);
  };

  const context: OffscreenPortContext<unknown> = {
    port,
    sender: port.sender ?? {},
    gate: undefined,
    signal: controller.signal,
    isConnected: () => !finalized && !controller.signal.aborted,
    post(message: unknown): boolean {
      if (finalized || controller.signal.aborted) {
        return false;
      }
      try {
        port.postMessage(message);
        return true;
      } catch (error) {
        logWarn("[BILISCRIPT] offscreen port post failed", {
          port: port.name,
          error: getErrorMessage(error)
        });
        return false;
      }
    },
    async lazyLoad<T>(load: () => Promise<T>): Promise<T | undefined> {
      if (finalized || controller.signal.aborted) {
        return undefined;
      }
      try {
        const loaded = await load();
        if (finalized || controller.signal.aborted) {
          return undefined;
        }
        return loaded;
      } catch (error) {
        if (finalized || controller.signal.aborted) {
          return undefined;
        }
        throw error;
      }
    },
    onCleanup(callback: () => void): () => void {
      if (finalized) {
        try {
          callback();
        } catch (error) {
          logWarn("[BILISCRIPT] offscreen port cleanup failed", {
            port: port.name,
            error: getErrorMessage(error)
          });
        }
        return () => {};
      }
      cleanups.push(callback);
      return () => {
        const index = cleanups.indexOf(callback);
        if (index >= 0) {
          cleanups.splice(index, 1);
        }
      };
    },
    close,
    onError(error: unknown): void {
      logWarn("[BILISCRIPT] offscreen port error", {
        port: port.name,
        error: getErrorMessage(error)
      });
      close();
    }
  };

  return context;
}
