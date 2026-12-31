import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { consumeRuntimeLastError } from "../shared/messaging.js";
import {
  OFFSCREEN_PORT_ACK_FRAME,
  type OffscreenPortContext,
  type OffscreenPortDescriptor,
  type OffscreenPortLifecycleHook,
  type OffscreenPortRegistration
} from "./offscreen-port-protocol.js";

export type OffscreenPortErrorPhase = "gate" | "ack" | "lifecycle" | "post" | "handle" | "cleanup";

export interface OffscreenPortRegistryError {
  readonly name: string;
  readonly phase: OffscreenPortErrorPhase;
  readonly error: unknown;
  readonly port: chrome.runtime.Port;
}

export interface OffscreenPortRegistryOptions {
  readonly descriptors: readonly OffscreenPortDescriptor<unknown>[];
  readonly lifecycle?: OffscreenPortLifecycleHook;
  readonly onError?: (info: OffscreenPortRegistryError) => void;
}

export interface OffscreenPortRegistry {
  readonly portNames: readonly string[];
  hasPort(name: string): boolean;
  handleConnect(port: chrome.runtime.Port): void;
}

function disconnectQuietly(port: chrome.runtime.Port): void {
  try {
    port.disconnect();
  } catch {
  }
}

export function createOffscreenPortRegistry(options: OffscreenPortRegistryOptions): OffscreenPortRegistry {
  const descriptors = new Map<string, OffscreenPortDescriptor<unknown>>();
  for (const descriptor of options.descriptors) {
    if (descriptors.has(descriptor.name)) {
      throw new Error(`离屏端口重复注册: ${descriptor.name}`);
    }
    descriptors.set(descriptor.name, descriptor);
  }

  function report(
    name: string,
    phase: OffscreenPortErrorPhase,
    port: chrome.runtime.Port,
    error: unknown
  ): void {
    if (options.onError) {
      try {
        options.onError({ name, phase, error, port });
      } catch {
      }
    }
    logWarn("[BILISCRIPT] offscreen port error", {
      name,
      phase,
      error: getErrorMessage(error)
    });
  }

  function handleConnect(port: chrome.runtime.Port): void {
    const descriptor = descriptors.get(port.name);
    if (!descriptor) {
      disconnectQuietly(port);
      return;
    }
    const sender = port.sender;
    const runtimeId = chrome.runtime.id;
    if (!sender || !runtimeId || sender.id !== runtimeId) {
      disconnectQuietly(port);
      return;
    }
    if (sender.tab && descriptor.acceptsTabs !== true) {
      disconnectQuietly(port);
      return;
    }

    let gateResult: unknown;
    if (descriptor.gate) {
      try {
        gateResult = descriptor.gate(sender, port);
      } catch (error) {
        report(descriptor.name, "gate", port, error);
        disconnectQuietly(port);
        return;
      }
      if (gateResult === null || gateResult === undefined || gateResult === false) {
        disconnectQuietly(port);
        return;
      }
    }

    const controller = new AbortController();
    const cleanups: Array<() => void> = [];
    let finalized = false;

    const post = (message: unknown, phase: OffscreenPortErrorPhase): boolean => {
      if (finalized || controller.signal.aborted) {
        return false;
      }
      try {
        port.postMessage(message);
        return true;
      } catch (error) {
        report(descriptor.name, phase, port, error);
        return false;
      }
    };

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
          report(descriptor.name, "cleanup", port, error);
        }
      }
    };

    const onDisconnectListener = (): void => {
      consumeRuntimeLastError();
      cleanup();
    };

    const close = (): void => {
      cleanup();
      disconnectQuietly(port);
    };

    const fail = (error: unknown): void => {
      if (finalized) {
        report(descriptor.name, "handle", port, error);
        return;
      }
      report(descriptor.name, "handle", port, error);
      close();
    };

    const onCleanup = (cleanupCallback: () => void): (() => void) => {
      if (finalized) {
        try {
          cleanupCallback();
        } catch (error) {
          report(descriptor.name, "cleanup", port, error);
        }
        return () => {};
      }
      cleanups.push(cleanupCallback);
      return () => {
        const index = cleanups.indexOf(cleanupCallback);
        if (index >= 0) {
          cleanups.splice(index, 1);
        }
      };
    };

    const context: OffscreenPortContext<unknown> = {
      port,
      sender,
      gate: gateResult,
      signal: controller.signal,
      isConnected: () => !finalized && !controller.signal.aborted,
      post: (message) => post(message, "post"),
      lazyLoad: async <T>(load: () => Promise<T>): Promise<T | undefined> => {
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
      onCleanup,
      close,
      onError: fail
    };

    const registration: OffscreenPortRegistration = {
      name: descriptor.name,
      policy: descriptor.policy,
      lifecycle: descriptor.lifecycle,
      keepalive: descriptor.keepalive === true,
      acceptsTabs: descriptor.acceptsTabs === true,
      features: descriptor.features ? [...descriptor.features] : [],
      port,
      sender,
      signal: controller.signal
    };

    try {
      port.onDisconnect.addListener(onDisconnectListener);
    } catch (error) {
      report(descriptor.name, "handle", port, error);
      disconnectQuietly(port);
      return;
    }

    if (descriptor.ack !== false) {
      if (!post(OFFSCREEN_PORT_ACK_FRAME, "ack")) {
        close();
        return;
      }
    }

    const hooks: OffscreenPortLifecycleHook[] = [];
    if (options.lifecycle) {
      hooks.push(options.lifecycle);
    }
    if (descriptor.onRegistered) {
      hooks.push(descriptor.onRegistered);
    }
    for (const hook of hooks) {
      try {
        const dispose = hook(registration);
        if (typeof dispose === "function") {
          onCleanup(dispose);
        }
      } catch (error) {
        report(descriptor.name, "lifecycle", port, error);
      }
    }

    try {
      const result = descriptor.handle(context);
      void Promise.resolve(result).catch((error) => {
        fail(error);
      });
    } catch (error) {
      fail(error);
    }
  }

  return {
    portNames: [...descriptors.keys()],
    hasPort: (name) => descriptors.has(name),
    handleConnect
  };
}
