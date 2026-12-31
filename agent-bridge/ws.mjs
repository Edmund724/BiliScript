import { createHash, randomBytes } from "node:crypto";
import net from "node:net";
import { configuredPort, tokensEqual } from "./auth.mjs";
import { attachBridgeErrorMeta, BRIDGE_ERROR_CODES } from "./error-envelope.mjs";
import {
  CLI_PROTOCOL_PREFIX,
  EXTENSION_ORIGIN_PATTERN,
  EXTENSION_PROTOCOL,
  HOST,
  MAX_FRAME_BYTES
} from "./constants.mjs";

export function encodeFrame(opcode, payload = Buffer.alloc(0), masked = false) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const extended = body.length < 126 ? 0 : body.length <= 65535 ? 2 : 8;
  const header = Buffer.alloc(2 + extended + (masked ? 4 : 0));
  header[0] = 0x80 | opcode;
  header[1] = (masked ? 0x80 : 0) | (body.length < 126 ? body.length : extended === 2 ? 126 : 127);
  if (extended === 2) header.writeUInt16BE(body.length, 2);
  if (extended === 8) header.writeBigUInt64BE(BigInt(body.length), 2);
  if (!masked) return Buffer.concat([header, body]);
  const maskOffset = 2 + extended;
  const mask = randomBytes(4);
  mask.copy(header, maskOffset);
  const encoded = Buffer.allocUnsafe(body.length);
  for (let index = 0; index < body.length; index += 1) encoded[index] = body[index] ^ mask[index % 4];
  return Buffer.concat([header, encoded]);
}

export class WebSocketPeer {
  constructor(socket, { masked = false, initialData = Buffer.alloc(0) } = {}) {
    this.socket = socket;
    this.masked = masked;
    this.buffer = initialData;
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.fragmentBytes = 0;
    this.onMessage = null;
    this.onClose = null;
    socket.on("data", (chunk) => this.consume(chunk));
    socket.on("close", () => this.onClose?.());
    socket.on("error", () => socket.destroy());
  }

  sendFrame(opcode, payload) {
    if (!this.socket.destroyed && !this.socket.writableEnded) {
      this.socket.write(encodeFrame(opcode, payload, this.masked));
    }
  }

  sendJSON(value) {
    this.sendFrame(0x1, Buffer.from(JSON.stringify(value)));
  }

  ping() {
    this.sendFrame(0x9);
  }

  close() {
    if (this.socket.destroyed || this.socket.writableEnded) return;
    this.socket.end(encodeFrame(0x8, Buffer.alloc(0), this.masked));
  }

  fail() {
    this.socket.destroy();
  }

  consume(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    while (this.readFrame()) {}
  }

  readFrame() {
    const buffer = this.buffer;
    if (buffer.length < 2) return false;
    const first = buffer[0];
    const second = buffer[1];
    if ((first & 0x70) !== 0) {
      this.fail();
      return false;
    }
    const fin = (first & 0x80) !== 0;
    const opcode = first & 0x0f;
    const hasMask = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buffer.length < 4) return false;
      length = buffer.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buffer.length < 10) return false;
      const wide = buffer.readBigUInt64BE(2);
      if (wide > BigInt(MAX_FRAME_BYTES)) {
        this.fail();
        return false;
      }
      length = Number(wide);
      offset = 10;
    }
    if (length > MAX_FRAME_BYTES || (opcode >= 0x8 && (!fin || length > 125))) {
      this.fail();
      return false;
    }
    const maskOffset = offset;
    if (hasMask) offset += 4;
    if (buffer.length < offset + length) return false;
    const payload = Buffer.from(buffer.subarray(offset, offset + length));
    if (hasMask) {
      const mask = buffer.subarray(maskOffset, maskOffset + 4);
      for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % 4];
    }
    this.buffer = buffer.subarray(offset + length);

    if (opcode === 0x8) {
      this.close();
      return false;
    }
    if (opcode === 0x9) {
      this.sendFrame(0xa, payload);
      return true;
    }
    if (opcode === 0xa) return true;
    if (opcode === 0) {
      if (!this.fragmentOpcode) {
        this.fail();
        return false;
      }
      this.fragments.push(payload);
      this.fragmentBytes += payload.length;
      if (this.fragmentBytes > MAX_FRAME_BYTES) {
        this.fail();
        return false;
      }
      if (fin) {
        const complete = Buffer.concat(this.fragments);
        const completeOpcode = this.fragmentOpcode;
        this.fragments = [];
        this.fragmentOpcode = 0;
        this.fragmentBytes = 0;
        if (completeOpcode === 0x1) this.emitText(complete);
      }
      return true;
    }
    if (opcode !== 0x1 && opcode !== 0x2) {
      this.fail();
      return false;
    }
    if (this.fragmentOpcode) {
      this.fail();
      return false;
    }
    if (!fin) {
      this.fragmentOpcode = opcode;
      this.fragments = [payload];
      this.fragmentBytes = payload.length;
      return true;
    }
    if (opcode === 0x1) this.emitText(payload);
    return true;
  }

  emitText(payload) {
    let message;
    try {
      message = JSON.parse(payload.toString("utf8"));
    } catch {
      return;
    }
    this.onMessage?.(message);
  }
}

export function connectWebSocket({ port = configuredPort(), protocol, origin, timeoutMs = 2000, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error("连接已取消"));
      return;
    }
    const key = randomBytes(16).toString("base64");
    const socket = net.connect(port, HOST);
    let buffer = Buffer.alloc(0);
    let settled = false;
    const onAbort = () => {
      socket.destroy();
      finish(signal.reason instanceof Error ? signal.reason : new Error("连接已取消"));
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    const timer = setTimeout(() => {
      socket.destroy();
      finish(attachBridgeErrorMeta(new Error("连接本地 Bridge 超时"), {
        error_code: BRIDGE_ERROR_CODES.TIMEOUT,
        retryable: true
      }));
    }, timeoutMs);
    const finish = (error, peer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      socket.off("data", readHandshake);
      socket.off("error", onError);
      if (error) {
        socket.destroy();
        reject(error);
      } else {
        resolve(peer);
      }
    };
    const onError = (error) => finish(error);
    const readHandshake = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf("\r\n\r\n");
      if (end < 0) {
        if (buffer.length > 16384) finish(new Error("Bridge 握手响应过大"));
        return;
      }
      const head = buffer.subarray(0, end).toString("latin1");
      const lines = head.split("\r\n");
      if (!lines[0].includes(" 101 ")) {
        finish(new Error("本地 Bridge 拒绝连接，请关闭占用端口的其他程序后重试"));
        return;
      }
      const accept = lines.find((line) => line.toLowerCase().startsWith("sec-websocket-accept:"));
      const expected = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
      if (accept?.split(":", 2)[1].trim() !== expected) {
        finish(new Error("本地 Bridge 握手校验失败"));
        return;
      }
      const peer = new WebSocketPeer(socket, {
        masked: true,
        initialData: buffer.subarray(end + 4)
      });
      peer.asrGuard = lines.some(line => /^x-biliscript-asr-guard:\s*1\s*$/i.test(line));
      peer.readOnlySubtitles = lines.some(line => /^x-biliscript-read-only-subtitles:\s*1\s*$/i.test(line));
      peer.asrTasks = lines.some(line => /^x-biliscript-asr-tasks:\s*1\s*$/i.test(line));
      peer.remoteBinding = lines.some(line => /^x-biliscript-remote-binding:\s*1\s*$/i.test(line));
      finish(null, peer);
      if (peer.buffer.length) queueMicrotask(() => peer.consume(Buffer.alloc(0)));
    };
    socket.on("error", onError);
    socket.on("data", readHandshake);
    socket.once("connect", () => {
      const headers = [
        "GET / HTTP/1.1",
        `Host: ${HOST}:${port}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${key}`,
        "Sec-WebSocket-Version: 13",
        `Sec-WebSocket-Protocol: ${protocol}`
      ];
      if (origin) headers.push(`Origin: ${origin}`);
      socket.write(`${headers.join("\r\n")}\r\n\r\n`);
    });
  });
}

export function isLoopback(socket) {
  return socket.remoteAddress === HOST || socket.remoteAddress === "::1" || socket.remoteAddress === "::ffff:127.0.0.1";
}

export function selectRole(request, socket, token) {
  if (!isLoopback(socket) || request.headers.upgrade?.toLowerCase() !== "websocket") return null;
  const protocols = String(request.headers["sec-websocket-protocol"] || "").split(",").map((item) => item.trim());
  if (protocols.includes(EXTENSION_PROTOCOL) && EXTENSION_ORIGIN_PATTERN.test(String(request.headers.origin || ""))) {
    return { role: "extension", protocol: EXTENSION_PROTOCOL };
  }
  const cliProtocol = protocols.find((item) => item.startsWith(CLI_PROTOCOL_PREFIX));
  const suppliedToken = cliProtocol?.slice(CLI_PROTOCOL_PREFIX.length) || "";
  if (cliProtocol && tokensEqual(suppliedToken, token) && !request.headers.origin) {
    return { role: "cli", protocol: cliProtocol };
  }
  return null;
}
