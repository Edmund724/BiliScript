import { consumeRuntimeLastError, safePostMessage } from "../shared/messaging.js";
import { PAGE_TASK_PORT, TASK_FEED_PORT } from "./tasks-protocol.js";

export function connectTaskPort(
  name: typeof PAGE_TASK_PORT | typeof TASK_FEED_PORT,
  receive: (message: unknown) => void,
  reset?: () => void
) {
  let current: chrome.runtime.Port | undefined;
  let ready = false;
  function connect() {
    const runtime = globalThis.chrome?.runtime;
    if (!runtime?.id || !runtime.connect || chrome.extension?.inIncognitoContext) return;
    const port = runtime.connect({ name });
    current = port;
    port.onMessage.addListener(message => {
      if (port !== current) return;
      if (message === "ready") ready = true;
      receive(message);
    });
    port.onDisconnect.addListener(() => {
      consumeRuntimeLastError();
      if (port !== current) return;
      current = undefined;
      // 后台休眠后重建已获准的订阅，拒绝的连接不重试。
      if (!ready) return;
      ready = false;
      reset?.();
      connect();
    });
  }
  connect();
  return {
    send(message: unknown) {
      if (ready && current) safePostMessage(current, message);
    },
    dispose() {
      const port = current;
      current = undefined;
      port?.disconnect();
    }
  };
}
