import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  adtsFromFmp4,
  createFmp4AdtsStream,
  parseAudioSpecificConfig,
  type Fmp4AdtsStreamOptions
} from "../../extension/asr/adts.js";
import { ASR_DOWNLOAD_LIMIT_MESSAGE } from "../../extension/asr/protocol.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixture = new Uint8Array(
  readFileSync(join(__dirname, "fixtures", "fmp4-audio-sample.bin"))
);
const big = new Uint8Array(readFileSync(join(__dirname, "fixtures", "fmp4-1mb.bin")));

function collectViaStream(bytes: Uint8Array, options?: Fmp4AdtsStreamOptions): Uint8Array[] {
  const stream = createFmp4AdtsStream(options);
  return [...stream.push(bytes), ...stream.flush()];
}

function collectViaChunkedStream(
  bytes: Uint8Array,
  chunkSizes: number[],
  options?: Fmp4AdtsStreamOptions
): Uint8Array[] {
  const stream = createFmp4AdtsStream(options);
  const segments: Uint8Array[] = [];
  let off = 0;
  let i = 0;
  while (off < bytes.length) {
    const len = Math.min(chunkSizes[i % chunkSizes.length], bytes.length - off);
    segments.push(...stream.push(bytes.subarray(off, off + len)));
    off += len;
    i += 1;
  }
  segments.push(...stream.flush());
  return segments;
}

function makeBox(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  new DataView(out.buffer).setUint32(0, out.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function concatArrays(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const part of parts) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}

function sliceInitBoxes(bytes: Uint8Array): Uint8Array {
  let off = 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (off + 8 <= bytes.length) {
    const size = view.getUint32(off);
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    if (size < 8 || off + size > bytes.length) break;
    if (type !== "ftyp" && type !== "moov") break;
    off += size;
  }
  return bytes.subarray(0, off);
}

function makeMoofMdatPair(sampleSizes: number[], withDurationAndOffset: boolean): Uint8Array {
  const flags = withDurationAndOffset ? 0x000301 : 0x000200;
  const entryBytes = withDurationAndOffset ? 8 : 4;
  const trunPayload = new Uint8Array(8 + (withDurationAndOffset ? 4 : 0) + sampleSizes.length * entryBytes);
  const trunView = new DataView(trunPayload.buffer);
  trunView.setUint32(0, flags);
  trunView.setUint32(4, sampleSizes.length);
  let cursor = 8;
  if (withDurationAndOffset) {
    trunView.setUint32(cursor, 0);
    cursor += 4;
  }
  for (const sampleSize of sampleSizes) {
    if (withDurationAndOffset) {
      trunView.setUint32(cursor, 1024);
      cursor += 4;
    }
    trunView.setUint32(cursor, sampleSize);
    cursor += 4;
  }
  const moof = makeBox("moof", makeBox("traf", makeBox("trun", trunPayload)));
  const totalSampleBytes = sampleSizes.reduce((sum, size) => sum + size, 0);
  const payload = new Uint8Array(totalSampleBytes);
  for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31 + 7) & 0xff;
  const mdat = makeBox("mdat", payload);
  return concatArrays([moof, mdat]);
}

function makeTrexInitAndFragment(defaultSampleSize: number, sampleCount: number): {
  init: Uint8Array;
  fragment: Uint8Array;
} {
  const ftyp = makeBox("ftyp", new Uint8Array(12));
  const trexPayload = new Uint8Array(24);
  const trexView = new DataView(trexPayload.buffer);
  trexView.setUint32(4, 1);
  trexView.setUint32(8, 1);
  trexView.setUint32(12, 1024);
  trexView.setUint32(16, defaultSampleSize);
  const moov = makeBox("moov", makeBox("mvex", makeBox("trex", trexPayload)));
  const init = concatArrays([ftyp, moov]);

  const trunPayload = new Uint8Array(8 + sampleCount * 4);
  const trunView = new DataView(trunPayload.buffer);
  trunView.setUint32(0, 0x000100);
  trunView.setUint32(4, sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    trunView.setUint32(8 + i * 4, 1024);
  }
  const moof = makeBox("moof", makeBox("traf", makeBox("trun", trunPayload)));
  const mdat = makeBox("mdat", new Uint8Array(defaultSampleSize * sampleCount).fill(0x2b));
  return { init, fragment: concatArrays([moof, mdat]) };
}

function firstDiffOffset(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.byteLength, b.byteLength);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return i;
  }
  return a.byteLength === b.byteLength ? -1 : len;
}

function expectSegmentsEqual(actual: Uint8Array[], expected: Uint8Array[]): void {
  expect(actual.map((seg) => seg.byteLength)).toEqual(expected.map((seg) => seg.byteLength));
  expect(actual.map((seg, i) => firstDiffOffset(seg, expected[i]))).toEqual(expected.map(() => -1));
}

const compactFixture = concatArrays([
  sliceInitBoxes(fixture),
  makeBox("sidx", new Uint8Array(16)),
  makeMoofMdatPair([19, 37, 61], true),
  makeMoofMdatPair([23, 41], false)
]);

const asc = parseAudioSpecificConfig(fixture) || {};

describe("createFmp4AdtsStream 头部探测与格式校验", () => {
  it("默认 requireFmp4Header=true：非 fMP4 输入在 flush 时报仅支持 fMP4", () => {
    const stream = createFmp4AdtsStream();
    expect(stream.push(new Uint8Array(100))).toEqual([]);
    expect(() => stream.flush()).toThrow("音频解码失败：仅支持 fMP4 音轨");
  });

  it("头部收满 headProbeBytes 即判定：非 fMP4 在 push 立即报错，fMP4 立即进入流式产段", () => {
    const invalidStream = createFmp4AdtsStream({ headProbeBytes: 64 });
    expect(invalidStream.push(new Uint8Array(32))).toEqual([]);
    expect(() => invalidStream.push(new Uint8Array(32))).toThrow("音频解码失败：仅支持 fMP4 音轨");

    const validStream = createFmp4AdtsStream({ headProbeBytes: 64 * 1024 });
    const pushed = validStream.push(big);
    expect(pushed.length).toBe(2);
    const flushed = validStream.flush();
    expect(flushed.length).toBe(1);
    expectSegmentsEqual([...pushed, ...flushed], adtsFromFmp4(big, asc));
  });

  it("requireFmp4Header=false（推流模式）：首包仅含 init 不报错，后续分片按 moofsPerSegment 增量产出", () => {
    const init = sliceInitBoxes(fixture);
    const pair1 = makeMoofMdatPair([19, 37], true);
    const pair2 = makeMoofMdatPair([23, 41], false);
    const stream = createFmp4AdtsStream({
      requireFmp4Header: false,
      headProbeBytes: 0,
      moofsPerSegment: 2
    });

    expect(stream.push(init)).toEqual([]);
    expect(stream.push(pair1)).toEqual([]);
    const emitted = stream.push(pair2);
    expect(emitted).toHaveLength(1);
    expect(emitted[0].byteLength).toBe((19 + 7) + (37 + 7) + (23 + 7) + (41 + 7));
    expect(stream.flush()).toEqual([]);
  });
});

describe("createFmp4AdtsStream 自动提取 ASC 与 trex defaultSampleSize", () => {
  it("无需调用方传 ASC：自动解析 esds 且输出与 adtsFromFmp4 一致", () => {
    expectSegmentsEqual(collectViaStream(fixture), adtsFromFmp4(fixture, asc));
  });

  it("trun 省略逐帧长度时自动回退 moov/mvex/trex defaultSampleSize（拉流与推流一致）", () => {
    const { init, fragment } = makeTrexInitAndFragment(24, 3);
    const full = concatArrays([init, fragment]);
    const expectedBytes = (24 + 7) * 3;

    const pulled = collectViaStream(full, { requireFmp4Header: true });
    expect(pulled).toHaveLength(1);
    expect(pulled[0].byteLength).toBe(expectedBytes);

    const pushedStream = createFmp4AdtsStream({ requireFmp4Header: false, headProbeBytes: 0 });
    expect(pushedStream.push(init)).toEqual([]);
    const pushed = [...pushedStream.push(fragment), ...pushedStream.flush()];
    expectSegmentsEqual(pushed, pulled);
  });
});

describe("createFmp4AdtsStream 字节上限与空帧报错", () => {
  it("探测缓冲期与流式期累计超 maxBytes 立即抛上限错误，恰好等于上限正常产段", () => {
    const probeCapStream = createFmp4AdtsStream({ maxBytes: 100 });
    expect(probeCapStream.push(new Uint8Array(60))).toEqual([]);
    expect(() => probeCapStream.push(new Uint8Array(41))).toThrow(ASR_DOWNLOAD_LIMIT_MESSAGE);

    const streamingCapStream = createFmp4AdtsStream({
      requireFmp4Header: false,
      headProbeBytes: 0,
      maxBytes: compactFixture.byteLength - 1
    });
    expect(streamingCapStream.push(compactFixture.subarray(0, 64))).toEqual([]);
    expect(() => streamingCapStream.push(compactFixture.subarray(64))).toThrow(ASR_DOWNLOAD_LIMIT_MESSAGE);

    const exactStream = createFmp4AdtsStream({ maxBytes: compactFixture.byteLength });
    expect(exactStream.push(new Uint8Array(0))).toEqual([]);
    const exactSegments = [...exactStream.push(compactFixture), ...exactStream.flush()];
    expectSegmentsEqual(exactSegments, adtsFromFmp4(compactFixture, asc));
  });

  it("未收到任何非空字节时 flush 报未收到有效音轨数据", () => {
    const stream = createFmp4AdtsStream({ requireFmp4Header: false, headProbeBytes: 0 });
    expect(stream.push(new Uint8Array(0))).toEqual([]);
    expect(() => stream.flush()).toThrow("音频解码失败：未收到有效的 fMP4 音轨数据");
  });

  it("零音帧时 flush 报无法从 fMP4 提取音帧（覆盖推流与拉流模式）", () => {
    const bareFtyp = makeBox("ftyp", new Uint8Array(24));
    const pushStream = createFmp4AdtsStream({ requireFmp4Header: false, headProbeBytes: 0 });
    expect(pushStream.push(bareFtyp)).toEqual([]);
    expect(() => pushStream.flush()).toThrow("音频解码失败：无法从 fMP4 提取音帧");

    const emptyMdatFmp4 = concatArrays([
      bareFtyp,
      makeBox("moof", makeBox("traf", makeBox("trun", new Uint8Array(8)))),
      makeBox("mdat", new Uint8Array(0))
    ]);
    const pullStream = createFmp4AdtsStream({ requireFmp4Header: true });
    expect(pullStream.push(emptyMdatFmp4)).toEqual([]);
    expect(() => pullStream.flush()).toThrow("音频解码失败：无法从 fMP4 提取音帧");
  });
});

describe("createFmp4AdtsStream 极端切分与分段收尾", () => {
  it("1 字节/次 push 与整块 push 输出一致（紧凑 fMP4 全量逐字节）", () => {
    const expected = collectViaStream(compactFixture);
    expect(expected.length).toBe(1);
    expect(expected[0].byteLength).toBeGreaterThan(0);
    const actual = collectViaChunkedStream(compactFixture, [1]);
    expectSegmentsEqual(actual, expected);
  });

  it("混合奇数块长（7/13/1/4096）与整块 push 输出一致（1MB 样本）", () => {
    const expected = adtsFromFmp4(big, asc);
    const actual = collectViaChunkedStream(big, [7, 13, 1, 4096]);
    expectSegmentsEqual(actual, expected);
  });

  it("headProbeBytes=0 时满 10 moof 在 push 产出，不足 10 moof 由 flush 交出", () => {
    const bigStream = createFmp4AdtsStream({ headProbeBytes: 0 });
    const pushedBig = bigStream.push(big);
    const flushedBig = bigStream.flush();
    expect(pushedBig.length).toBe(2);
    expect(flushedBig.length).toBe(1);
    expectSegmentsEqual([...pushedBig, ...flushedBig], adtsFromFmp4(big, asc));

    const smallStream = createFmp4AdtsStream({ headProbeBytes: 0 });
    expect(smallStream.push(fixture)).toEqual([]);
    const flushedSmall = smallStream.flush();
    expect(flushedSmall.length).toBe(1);
    expectSegmentsEqual(flushedSmall, adtsFromFmp4(fixture, asc));
  });
});
