import { describe, expect, it } from "vitest";
import {
  parseAsrPortMessage,
  projectAsrFailureSummary,
  readAsrFailureSummary
} from "../../apps/extension/src/asr/protocol.js";

describe("readAsrFailureSummary：类别是唯一存在判据", () => {
  it("类别缺失 / 非字符串 / 空串 → 整条摘要缺席", () => {
    expect(readAsrFailureSummary({})).toBeNull();
    expect(readAsrFailureSummary({ failedKind: undefined })).toBeNull();
    expect(readAsrFailureSummary({ failedKind: null })).toBeNull();
    expect(readAsrFailureSummary({ failedKind: 401 })).toBeNull();
    expect(readAsrFailureSummary({ failedKind: "" })).toBeNull();
    expect(readAsrFailureSummary({ failedKind: "", failedStatus: 401, failedDetail: "x" })).toBeNull();
  });

  it("域形态原文（kind/status/detail）同样认得", () => {
    expect(readAsrFailureSummary({ kind: "asr-quota", status: 402, detail: "余额不足" })).toEqual({
      kind: "asr-quota",
      status: 402,
      detail: "余额不足"
    });
  });
});

describe("projectAsrFailureSummary：缺席字段的键不出现", () => {
  it("null / undefined 摘要 → 空片段", () => {
    expect(projectAsrFailureSummary(null)).toEqual({});
    expect(projectAsrFailureSummary(undefined)).toEqual({});
  });
});

describe("对拍：offscreen 侧与页面侧产出同一 wire 形状", () => {
  it("状态码 0 与报文空串在对拍中不丢键（键在且不是 undefined）", () => {
    const offscreen = projectAsrFailureSummary({ kind: "asr-server", status: 0, detail: "" });
    const page = projectAsrFailureSummary(readAsrFailureSummary(offscreen));

    expect(offscreen).toEqual({ failedKind: "asr-server", failedStatus: 0, failedDetail: "" });
    expect(page).toEqual(offscreen);
  });
});

describe("parseAsrPortMessage：跨通道 wire 消息解析单源", () => {
  it("非法原文或未知消息类型 → null", () => {
    expect(parseAsrPortMessage(null)).toBeNull();
    expect(parseAsrPortMessage("done")).toBeNull();
    expect(parseAsrPortMessage({})).toBeNull();
    expect(parseAsrPortMessage({ type: "unknown-msg" })).toBeNull();
  });

  it("流控与进度消息按协议规范化字段类型", () => {
    expect(parseAsrPortMessage({ type: "stream-ready" })).toEqual({ type: "stream-ready" });
    expect(parseAsrPortMessage({ type: "stream-ack", seq: "3" })).toEqual({ type: "stream-ack", seq: 3 });
    expect(parseAsrPortMessage({ type: "progress", text: "识别中" })).toEqual({
      type: "progress",
      text: "识别中"
    });
  });

  it("chunk-result：overlapLeadSec 缺席时不写键，负数钳位到 0", () => {
    const plain = parseAsrPortMessage({
      type: "chunk-result",
      index: 0,
      startSec: 0,
      durationSec: 60,
      result: { text: "第一片" }
    });
    expect(plain).toEqual({
      type: "chunk-result",
      index: 0,
      startSec: 0,
      durationSec: 60,
      result: { text: "第一片" }
    });
    expect("overlapLeadSec" in (plain as object)).toBe(false);

    expect(
      parseAsrPortMessage({
        type: "chunk-result",
        index: 1,
        startSec: 58.5,
        durationSec: 60,
        overlapLeadSec: -2,
        result: { text: "第二片" }
      })
    ).toMatchObject({ overlapLeadSec: 0 });
  });

  it("done 与 error：保留有效失败字段，缺席或未知 kind 不泄漏多余键", () => {
    expect(
      parseAsrPortMessage({
        type: "done",
        totalChunks: 2,
        skippedSegments: 1,
        failedChunks: 1,
        failedKind: "asr-quota",
        failedStatus: 402,
        failedDetail: "余额不足"
      })
    ).toEqual({
      type: "done",
      totalChunks: 2,
      skippedSegments: 1,
      failedChunks: 1,
      failedKind: "asr-quota",
      failedStatus: 402,
      failedDetail: "余额不足"
    });

    const fallbackErr = parseAsrPortMessage({ type: "error", error: "", kind: "invalid-kind" });
    expect(fallbackErr).toEqual({ type: "error", error: "音频转写失败" });
    expect("code" in (fallbackErr as object)).toBe(false);
    expect("reason" in (fallbackErr as object)).toBe(false);
    expect("kind" in (fallbackErr as object)).toBe(false);
  });
});
