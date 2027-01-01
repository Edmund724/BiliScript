import { describe, expect, it } from "vitest";
import {
  DamagedIndex, encodeLengths, encodeLocations, encodePostings, encodeReverse, lengths, loadReverse, locations, postings,
  type Location, type Posting, type Reverse
} from "@biliscript/core/ai/general-index-codec";

const first: Location = {
  seq: 99969, msgId: "m/早期", role: "user", segmentId: "资料", segmentPosition: 0,
  createdAt: 1700000000000, pageTitle: "字幕\n查询", pageOrigin: "https://example.org", docLen: 4.45
};
const last: Location = {
  ...first, seq: 100032, msgId: "m尾", role: "assistant", segmentPosition: 63, pageTitle: "", pageOrigin: ""
};

function encodedBytes(...bytes: number[]) {
  return btoa(String.fromCharCode(...bytes));
}

function doubles(...values: number[]) {
  const data = new DataView(new ArrayBuffer(values.length * 8));
  values.forEach((value, i) => data.setFloat64(i * 8, value, true));
  return new Uint8Array(data.buffer);
}

describe("通用对话索引持久化", () => {
  it("恢复十万条附近的段位置、词频、特殊词项和无词消息", () => {
    const record: Reverse = {
      ...first, terms: [["__proto__", 1], ["123", 1], ["bg:字幕", 0.45], ["\t|\n", 3], ["constructor", 1]]
    };
    expect(loadReverse(encodeReverse(record))).toEqual(record);
    expect(loadReverse(encodeReverse({ ...last, terms: [] }))).toEqual({ ...last, terms: [] });
    const sizes = lengths(encodeLengths([first, last], 1562));
    expect(locations(encodeLocations([first, last]), 1562, sizes)).toEqual([first, last]);
  });

  it("按序号关联乱序补建的长度，保留空洞和小数精度，省略块尾空位", () => {
    const third = { ...last, seq: first.seq + 2, docLen: 1.4500000000000002 };
    const rows = [third, first];
    const sizes = lengths(encodeLengths(rows, 1562));
    const encoded = encodeLocations(rows);
    expect(sizes).toEqual([first.docLen, 0, third.docLen]);
    expect(JSON.parse(encoded)[0]).toHaveLength(8);
    expect(locations(encoded, 1562, sizes)).toEqual(rows);
  });

  it("长度和倒排与宿主共用小端字节序、无符号变长整数和标准 Base64 填充", () => {
    const rows: Posting[] = [["A", 1, 128], ["A", 64, 0.5]];
    expect(encodePostings(rows, 0)).toBe("AUEAAgGAAT8AAAAAAAAA4D8=");
    expect(postings("AUEAAgGAAT8AAAAAAAAA4D8=", 0)).toEqual(rows);
    expect(encodeLengths([{ ...first, docLen: 1 }], 1562)).toBe("AAAAAAAA8D8=");
    expect(lengths("AAAAAAAA8D8=")).toEqual([1]);
  });

  it("序号差达到 64 时仍能区分单字节词频和完整浮点词频", () => {
    const rows: Posting[] = [
      ["a", 64, 1], ["b", 64, 0.45], ["c", 63, 0.9], ["d", 64, 0.9], ["e", 64, 0.9000000000000001]
    ];
    expect(postings(encodePostings(rows, 0), 0)).toEqual(rows);
  });

  it("长词名、未配对代理码元和多字节词频精确往返", () => {
    const rows: Posting[] = [
      ["字".repeat(128), 1, 16384], ["\ud800a\udc00", 32, Number.MAX_SAFE_INTEGER],
      ["😀", 64, 0.45000000000000007]
    ];
    expect(postings(encodePostings(rows, 0), 0)).toEqual(rows);
  });

  it.each([
    undefined, "", "[1,0]", "AAAAAAAA8D9=", "AAAAAAAA8D8", "AAAAAA A8D8=", "AAAAA中AA8D8=", "AAAA=AAA8D8=",
    encodedBytes(1), encodedBytes(...doubles(0)), encodedBytes(...doubles(1, 0)), encodedBytes(...doubles(-1)),
    encodedBytes(...doubles(0.45)), encodedBytes(...doubles(NaN)), encodedBytes(...doubles(Infinity)),
    encodedBytes(...doubles(...Array(65).fill(1)))
  ])(
    "拒绝缺失或损坏的长度块 %s", raw => {
      expect(() => lengths(raw)).toThrow(DamagedIndex);
    }
  );

  it("拒绝错位或缺少对应消息的长度块", () => {
    const encoded = encodeLocations([first]);
    expect(() => locations(encoded, 1562, [0, 2])).toThrow(DamagedIndex);
    expect(() => locations(encoded, 1562, [1, 2])).toThrow(DamagedIndex);
    expect(() => locations(encodeLocations([last]), 1562, [1])).toThrow(DamagedIndex);
  });

  it("乱序补建保留输入，重载后每个词项单独恢复块首、块尾和中间空隙", () => {
    const input: Posting[] = [
      ["bg:字幕", 100032, 0.45], ["字幕", 100032, 2], ["bg:字幕", 99969, 0.9],
      ["字幕", 100001, 1], ["bg:字幕", 99973, 1.35]
    ];
    const original = structuredClone(input);
    const encoded = encodePostings(input, 1562);
    expect(input).toEqual(original);
    expect(postings(encoded, 1562)).toEqual([
      ["bg:字幕", 99969, 0.9], ["bg:字幕", 99973, 1.35], ["bg:字幕", 100032, 0.45],
      ["字幕", 100001, 1], ["字幕", 100032, 2]
    ]);
  });

  it("拒绝跨块位置、重复编号及重复消息", () => {
    const sizes = lengths(encodeLengths([first, last], 1562));
    expect(() => locations(encodeLocations([first]), 1561, [1])).toThrow(DamagedIndex);
    expect(() => locations(encodeLocations([first, { ...last, seq: first.seq }]), 1562, sizes)).toThrow(DamagedIndex);
    expect(() => locations(encodeLocations([first, { ...last, msgId: first.msgId }]), 1562, sizes)).toThrow(DamagedIndex);
    expect(() => encodePostings([["字幕", 64, 1], ["字幕", 64, 2]], 0)).toThrow(DamagedIndex);
  });

  it("缺失、截断、旧对象和畸形词频都触发可重建错误", () => {
    expect(() => loadReverse(undefined)).toThrow(DamagedIndex);
    expect(() => loadReverse("[")).toThrow(DamagedIndex);
    expect(() => loadReverse(JSON.stringify({ ...first, terms: [] }))).toThrow(DamagedIndex);
    expect(() => loadReverse(encodeReverse({ ...first, terms: [["foo", 0]] }))).toThrow(DamagedIndex);
    expect(() => loadReverse(encodeReverse({ ...first, terms: [["foo", 1], ["foo", 1]] }))).toThrow(DamagedIndex);
  });

  it.each([
    undefined, '[["字幕",1,1]]', encodedBytes(0), encodedBytes(2, 65, 0), encodedBytes(1, 65, 0, 0),
    encodedBytes(1, 65, 0, 1, 0, 1), encodedBytes(1, 65, 0, 2, 64, 1, 1, 1),
    encodedBytes(1, 65, 0, 1, 1, 1, 1, 65, 0, 1, 2, 1), encodedBytes(1, 65, 0, 1, 1, 128),
    encodedBytes(1, 65, 0, 1, 1, 129, 0), encodedBytes(1, 65, 0, 1, 1, 128, 128, 128, 128, 128, 128, 128, 16),
    encodedBytes(1, 65, 0, 1, 1, 0, 1), encodedBytes(1, 65, 0, 1, 1, 0, ...doubles(1)),
    encodedBytes(1, 65, 0, 1, 1, 0, ...doubles(-0.5)), encodedBytes(1, 65, 0, 1, 1, 0, ...doubles(NaN))
  ])("拒绝损坏的倒排块 %s", raw => {
    expect(() => postings(raw, 0)).toThrow(DamagedIndex);
  });
});
