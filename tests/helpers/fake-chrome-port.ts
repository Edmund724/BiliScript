import { vi, type Mock } from "vitest";

export interface FakeChromePort extends chrome.runtime.Port {
  readonly posted: unknown[];
  readonly postMessage: Mock<(message: unknown) => void>;
  readonly disconnect: Mock<() => void>;
  disconnected: boolean;
  emitMessage(message: unknown): void;
  emitDisconnect(): void;
}

export interface FakeChromePortOptions {
  name: string;
  sender?: chrome.runtime.MessageSender;
  onPostMessage?: (message: unknown, port: FakeChromePort) => void;
}

export function createFakeChromePort(options: FakeChromePortOptions): FakeChromePort {
  const messageListeners = new Set<(message: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  const posted: unknown[] = [];

  const port: FakeChromePort = {
    name: options.name,
    ...(options.sender ? { sender: options.sender } : {}),
    posted,
    disconnected: false,
    postMessage: vi.fn((message: unknown) => {
      posted.push(message);
      options.onPostMessage?.(message, port);
    }),
    disconnect: vi.fn(() => {
      port.disconnected = true;
    }),
    onMessage: {
      addListener(listener) {
        messageListeners.add(listener);
      },
      removeListener(listener) {
        messageListeners.delete(listener);
      }
    },
    onDisconnect: {
      addListener(listener) {
        disconnectListeners.add(listener);
      },
      removeListener(listener) {
        disconnectListeners.delete(listener);
      }
    },
    emitMessage(message: unknown) {
      for (const listener of [...messageListeners]) {
        listener(message);
      }
    },
    emitDisconnect() {
      port.disconnected = true;
      for (const listener of [...disconnectListeners]) {
        listener();
      }
    }
  };

  return port;
}

export interface ConnectPortHost {
  connect: Mock<(connectInfo: { name: string }) => chrome.runtime.Port>;
  ports: FakeChromePort[];
}

export function installConnectPortHost(
  onConnect?: (port: FakeChromePort, connectInfo: { name: string }) => void
): ConnectPortHost {
  const ports: FakeChromePort[] = [];
  const connect = vi.fn((connectInfo: { name: string }): chrome.runtime.Port => {
    const port = createFakeChromePort({ name: connectInfo.name });
    ports.push(port);
    onConnect?.(port, connectInfo);
    return port;
  });
  Object.assign(chrome.runtime, { connect });
  return { connect, ports };
}
