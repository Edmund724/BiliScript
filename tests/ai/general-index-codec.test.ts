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

  it.each([undefined, "[]", "[0]", "[1,0]", "[null]", "[-1]", "[0.45]", '["1"]', JSON.stringify(Array(65).fill(1))])(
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
    "[]", '[["字幕",1]]', '[["字幕",0,1]]', '[["字幕",1.5,1]]', '[["字幕",64,1,1,1]]',
    '[["字幕",1,0]]', '[["字幕",1,1],["字幕",2,1]]'
  ])("拒绝损坏的倒排块 %s", raw => {
    expect(() => postings(raw, 0)).toThrow(DamagedIndex);
  });
});
