import { binary, WorkerBlob } from "./winter-binary";
import { fields } from "./winter-fields";
import { WorkerReadableStream } from "./winter-stream";
import { cancellation, clock } from "./winter-timers";

function clone(value: unknown, seen: Map<object, unknown>): unknown {
  if (typeof value === "function" || typeof value === "symbol") throw new TypeError("无法克隆此值");
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return seen.get(value);
  if (value instanceof ArrayBuffer) {
    const copy = value.slice(0);
    seen.set(value, copy);
    return copy;
  }
  if (ArrayBuffer.isView(value)) {
    const buffer = clone(value.buffer, seen);
    const size = value instanceof DataView ? value.byteLength : Reflect.get(value, "length");
    return Reflect.construct(value.constructor, [buffer, value.byteOffset, size]);
  }
  if (value instanceof WorkerBlob) return value.slice(0, value.size, value.type);
  if (value instanceof Date) return new Date(value);
  if (value instanceof RegExp) return new RegExp(value);
  if (value instanceof Map) {
    const copy = new Map();
    seen.set(value, copy);
    for (const [key, item] of value) copy.set(clone(key, seen), clone(item, seen));
    return copy;
  }
  if (value instanceof Set) {
    const copy = new Set();
    seen.set(value, copy);
    for (const item of value) copy.add(clone(item, seen));
    return copy;
  }
  const copy = Array.isArray(value) ? new Array(value.length) : {};
  seen.set(value, copy);
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(copy, key, { value: clone(item, seen), writable: true, configurable: true, enumerable: true });
  }
  return copy;
}

const discard = () => {};

Object.assign(globalThis, binary, fields, cancellation, clock, {
  ReadableStream: WorkerReadableStream,
  structuredClone: (value: unknown) => clone(value, new Map()),
  console: { debug: discard, info: discard, log: discard, warn: discard, error: discard }
});
