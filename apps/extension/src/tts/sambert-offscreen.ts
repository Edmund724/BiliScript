import { bytesToBase64, concatByteArrays } from "@biliscript/core/shared/bytes";
import { isRecord } from "@biliscript/core/shared/record";
import {
  resolveOffscreenPortContext,
  type OffscreenPortContextInput
} from "../core/offscreen-port-context.js";

export function runSambertPort(input: OffscreenPortContextInput): Promise<void> {
  const ctx = resolveOffscreenPortContext(input);
  const { port } = ctx;
  return new Promise(resolve => {
    let socket: WebSocket | undefined;
    let finished = false;
    let size = 0;
    const parts: Uint8Array[] = [];
    function finish(success: boolean) {
      if (finished) return;
      finished = true;
      socket?.close();
      if (!ctx.signal.aborted) {
        ctx.post(success && size ? { audio: bytesToBase64(concatByteArrays(parts)) } : { error: true });
      }
      resolve();
    }
    function receive(event: MessageEvent) {
      if (finished) return;
      if (event.data instanceof ArrayBuffer) {
        size += event.data.byteLength;
        if (size > 8 * 1024 * 1024) return finish(false);
        parts.push(new Uint8Array(event.data));
        return;
      }
      try {
        const packet: unknown = JSON.parse(event.data);
        if (!isRecord(packet) || !isRecord(packet.header)) return finish(false);
        if (packet.header.event === "task-finished") finish(true);
        if (packet.header.event === "task-failed") finish(false);
      } catch {
        finish(false);
      }
    }
    const onMessage = (message: unknown) => {
      if (finished || ctx.signal.aborted || !isRecord(message)) return;
      try {
        if (!socket && typeof message.url === "string") {
          socket = new WebSocket(message.url);
          socket.binaryType = "arraybuffer";
          socket.onopen = () => {
            if (!finished && !ctx.signal.aborted) ctx.post({ open: true });
          };
          socket.onmessage = receive;
          socket.onerror = socket.onclose = () => finish(false);
        } else if (socket && typeof message.body === "string") {
          socket.send(message.body);
        } else {
          finish(false);
        }
      } catch {
        finish(false);
      }
    };
    ctx.onCleanup(() => {
      try {
        port.onMessage.removeListener(onMessage);
      } catch {
      }
      finish(false);
    });
    port.onMessage.addListener(onMessage);
  });
}
