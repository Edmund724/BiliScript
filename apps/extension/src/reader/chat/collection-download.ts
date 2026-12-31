import type { CollectionExportResult } from "../../chat/background-batch-protocol.js";

type Files = CollectionExportResult["files"];

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let n = i;
  for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ Number(crcTable[(crc ^ byte) & 255]);
  return (crc ^ 0xffffffff) >>> 0;
}

export function packSubtitles(files: Files): Blob {
  const encoder = new TextEncoder();
  const entries: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0;
  let directorySize = 0;
  const now = new Date();
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  for (const [i, file] of files.entries()) {
    const name = encoder.encode(String(i + 1).padStart(3, "0") + " " + file.name.replace(/[\\/]/g, "_"));
    const body = encoder.encode(file.content);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x800, true);
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc32(body), true);
    local.setUint32(18, body.length, true);
    local.setUint32(22, body.length, true);
    local.setUint16(26, name.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    new Uint8Array(central.buffer).set(new Uint8Array(local.buffer, 4), 6);
    central.setUint32(42, offset, true);
    entries.push(local.buffer, name, body);
    directory.push(central.buffer, name);
    offset += local.byteLength + name.length + body.length;
    directorySize += central.byteLength + name.length;
    if (name.length > 65535 || files.length > 65535 || offset + directorySize > 0xffffffff) {
      throw new Error("字幕超过 ZIP 容量，请分批导出。");
    }
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...entries, ...directory, end.buffer], { type: "application/zip" });
}

export function downloadCollection(doc: Document, files: Files): void {
  const first = files[0];
  if (!first) throw new Error("没有可导出的内容。");
  const single = files.length === 1;
  const file = single ? new Blob([first.content], { type: "text/plain;charset=utf-8" }) : packSubtitles(files);
  const anchor = doc.createElement("a");
  anchor.download = single ? first.name : "BiliScript 字幕.zip";
  const url = URL.createObjectURL(file);
  anchor.href = url;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
