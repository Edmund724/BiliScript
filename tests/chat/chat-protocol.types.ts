import { describe, expect, it } from "vitest";
import type { ChatPortMessage } from "../../packages/reader/src/chat/protocol.js";

describe("chat 出向协议联合（编译期守卫）", () => {
  it("事件名 typo 编译被拒", () => {
    // @ts-expect-error "toke" 不在 ChatPortMessage 联合内（正确名是 "token"）
    const typo: ChatPortMessage = { type: "toke", data: "x" };
    void typo;
  });

  it("形状漂移编译被拒：token 缺必填 data 不满足任何联合成员", () => {
    // @ts-expect-error token 分支 data: string 必填，缺 data 无成员可匹配
    const missing: ChatPortMessage = { type: "token" };
    void missing;
  });

  it("流式事件成员可赋值（satisfies 保留字面量类型以读取分支字段）", () => {
    const token = { type: "token", data: "增量", cachedContextKey: "k1" } satisfies ChatPortMessage;
    const stopped = { type: "stopped", reason: "已停止生成" } satisfies ChatPortMessage;
    void token;
    void stopped;
  });

  it("非引擎成员可赋值：cost-guard 载荷与 error 的类型化 code", () => {
    const guard = { type: "cost-guard", data: { message: "预计 3 次调用" } } satisfies ChatPortMessage;
    const error = { type: "error", error: "字幕体缺失", code: "subtitle-body-missing" } satisfies ChatPortMessage;
    void guard;
    void error;
  });

  it("token-batch 合帧成员可赋值（07 票）：data 为 string[]，缺 data 编译被拒", () => {
    const batch = { type: "token-batch", data: ["增", "量"] } satisfies ChatPortMessage;
    void batch;
    // @ts-expect-error token-batch 分支 data: string[] 必填，缺 data 无成员可匹配
    const missing: ChatPortMessage = { type: "token-batch" };
    void missing;
  });
});

describe("联网搜索 port 事件（spec §2.2/§2.5）", () => {
  it("tool-status 成员可赋值：status 三态 + query + 可选 resultCount/platform", () => {
    const searching = { type: "tool-status", status: "searching", query: "x" } satisfies ChatPortMessage;
    const done = { type: "tool-status", status: "done", query: "x", resultCount: 5, platform: "Tavily" } satisfies ChatPortMessage;
    const failed = { type: "tool-status", status: "failed", query: "x" } satisfies ChatPortMessage;
    void searching;
    void done;
    void failed;
    // @ts-expect-error status 词表外的取值无成员可匹配
    const bad: ChatPortMessage = { type: "tool-status", status: "unknown", query: "x" };
    void bad;
  });

  it("历史截帧 tool-status 携带类别、调用身份、目标时间与实际帧", () => {
    const searching = {
      type: "tool-status",
      status: "searching",
      tool: "capture_video_frame_at_time",
      query: "0:12",
      callId: "frame-1",
      targetTime: 12
    } satisfies ChatPortMessage;
    const done = {
      type: "tool-status",
      status: "done",
      tool: "capture_video_frame_at_time",
      query: "0:12",
      callId: "frame-1",
      targetTime: 12,
      resultCount: 1,
      expectedCount: 3,
      frames: [{ image: { mime: "image/jpeg", data: "/9j/" }, currentTime: 12 }]
    } satisfies ChatPortMessage;
    void searching;
    void done;

    const badFrameSearching: ChatPortMessage = {
      type: "tool-status",
      status: "searching",
      tool: "capture_video_frame_at_time",
      query: "0:12",
      // @ts-expect-error capture_video_frame_at_time searching 不可携带 done 专有 frames 字段
      frames: []
    };
    const badCrossTool: ChatPortMessage = {
      type: "tool-status",
      status: "done",
      tool: "read_subtitles",
      query: "检索字幕",
      // @ts-expect-error read_subtitles 不可携带 web_search 专有 sources 字段
      sources: []
    };
    void badFrameSearching;
    void badCrossTool;
  });

  it("compact-history-result 按 ok 判别联合：成功带 updated，失败不带 updated/summaryAnchor", () => {
    const okResult = {
      type: "compact-history-result",
      conversationId: "conv-1",
      ok: true,
      updated: true
    } satisfies ChatPortMessage;
    const errResult = {
      type: "compact-history-result",
      conversationId: "conv-1",
      ok: false
    } satisfies ChatPortMessage;
    const errWithMsg = {
      type: "compact-history-result",
      conversationId: "conv-1",
      ok: false,
      error: "network"
    } satisfies ChatPortMessage;
    void okResult;
    void errResult;
    void errWithMsg;

    // @ts-expect-error ok: true 必须提供 updated: boolean
    const missingUpdated: ChatPortMessage = {
      type: "compact-history-result",
      conversationId: "conv-1",
      ok: true
    };
    const badErrWithUpdated: ChatPortMessage = {
      type: "compact-history-result",
      conversationId: "conv-1",
      ok: false,
      // @ts-expect-error ok: false 不可携带 updated 字段
      updated: true
    };
    void missingUpdated;
    void badErrWithUpdated;
  });

  it("tool-turn 成员可赋值：messages 为 ChatMessage[]（assistant/tool 轮持久化副本）", () => {
    const turn = {
      type: "tool-turn",
      messages: [
        { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "web_search", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "call_1", content: "[]" }
      ]
    } satisfies ChatPortMessage;
    expect(turnPayload(turn)).toBe(2);
  });
});

function turnPayload(msg: unknown): number {
  return (msg as { messages: unknown[] }).messages.length;
}
