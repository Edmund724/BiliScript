import { describe, expect, it } from "vitest";
import {
  DamagedIndex, encodeLocations, encodePostings, encodeReverse, loadReverse, locations, postings,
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
    expect(locations(encodeLocations([first, last]), 1562)).toEqual([first, last]);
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
    expect(() => locations(encodeLocations([first]), 1561)).toThrow(DamagedIndex);
    expect(() => locations(encodeLocations([first, { ...last, seq: first.seq }]), 1562)).toThrow(DamagedIndex);
    expect(() => locations(encodeLocations([first, { ...last, msgId: first.msgId }]), 1562)).toThrow(DamagedIndex);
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
