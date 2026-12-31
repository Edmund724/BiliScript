import { describe, expect, it } from "vitest";
import {
  BACKGROUND_MESSAGE_REGISTRY,
  OFFSCREEN_ONLY_MESSAGE_TYPES,
  resolveReplyKeepOpen,
  type BackgroundMessageType,
  type MessageReplyMode
} from "../../apps/extension/src/shared/messaging-protocol.js";

const REPLY_MODE_SPEC: Record<BackgroundMessageType, MessageReplyMode> = {
  "get-settings": "async",
  "save-settings": "async",
  "get-browser-commands": "async",
  "open-browser-shortcuts": "async",
  "reading-font": "async",
  "agent-bridge-status": "async",
  "agent-bridge-connect": "async",
  "agent-bridge-test": "async",
  "agent-bridge-pair": "async",
  "agent-bridge-host-request": "async",
  "agent-bridge-host-cancel": "async",
  "check-provider-origin": "async",
  "check-optional-permission": "async",
  "revoke-provider-origin": "async",
  "ensure-offscreen": "async",
  "ai-providers-list": "async",
  "ai-providers-save": "async",
  "ai-providers-delete": "async",
  "provider-http": "async",
  "provider-http-cancel": "sync",
  "resolve-ai-provider": "async",
  "get-ai-fallback-prefs": "async",
  "ai-fallback-health": "async",
  "resolve-subtitle-translate-provider": "async",
  "subtitle-translate-siliconflow-key-status": "async",
  "subtitle-translate-siliconflow-key-save": "async",
  "asr-providers-list": "async",
  "dictation-source": "async",
  "dictation-runtime": "async",
  "asr-providers-save": "async",
  "asr-providers-delete": "async",
  "get-asr-runtime-config": "async",
  "tencent-asr-flash-quota": "async",
  "offline-asr-model": "async",
  "search-providers-list": "async",
  "search-providers-save": "async",
  "search-providers-delete": "async",
  "resolve-search-provider": "async",
  "search-cache": "async",
  "search-health": "async",
  "segment-cache": "async",
  "subtitle-cache": "async",
  "offscreen-keepalive": "sync",
  "offscreen-request-close": "async",
  "get-debug-log-gate": "async",
  "open-onboarding": "async",
  "open-credential-transfer": "async",
  "open-support-page": "async",
  "feedback-catalog": "async",
  "record-diagnostic": "async",
  "check-update": "async",
  "live-providers-list": "async",
  "live-providers-save": "async",
  "live-providers-delete": "async",
  "live-voice-fallback": "async",
  "live-session-prepare": "async",
  "live-session-cleanup": "async",
  "ai-presets-list": "sync",
  "asr-presets-list": "sync",
  "permission-grant-result": "sync",
  "request-provider-origins": "branch",
  "request-optional-permission": "branch",
  "download-note-artifact": "branch",
  "player-ai-quick-action": "branch",
  "fetch-json": "branch",
  "fetch-danmaku-segment": "async",
  "get-ai-provider-key": "branch",
  "offload-task": "branch",
  "youtube-page-snapshot": "branch",
  "youtube-capture-timedtext-pot": "branch",
  "youtube-ensure-sabr-worker": "branch",
  "content-style-insert": "branch",
  "content-style-remove": "branch",
  "content-style-read": "branch",
  "content-chunk-load": "branch",
  "browser-host": "sync",
  "batch-retry": "sync",
  "browser-task": "async",
  "cross-video-tab": "async",
  "capture-visible-tab": "async",
  "side-panel-open-request": "branch",
  "side-panel-toggle-request": "branch",
  "side-panel-migrate-to-overlay": "branch",
  "side-panel-query-state": "branch",
  "side-panel-tab-event": "sync"
};

const SHAPE_REGISTERED_TYPES = [
  "agent-bridge-host-cancel",
  "agent-bridge-host-request",
  "agent-bridge-pair",
  "agent-bridge-test",
  "ai-fallback-health",
  "ai-providers-delete",
  "ai-providers-save",
  "asr-providers-delete",
  "asr-providers-save",
  "browser-task",
  "capture-visible-tab",
  "check-optional-permission",
  "check-provider-origin",
  "content-chunk-load",
  "content-style-insert",
  "content-style-read",
  "content-style-remove",
  "cross-video-tab",
  "dictation-runtime",
  "dictation-source",
  "download-note-artifact",
  "ensure-offscreen",
  "fetch-danmaku-segment",
  "fetch-json",
  "get-ai-provider-key",
  "live-providers-delete",
  "live-providers-save",
  "live-session-cleanup",
  "live-session-prepare",
  "live-voice-fallback",
  "offline-asr-model",
  "offload-task",
  "offscreen-request-close",
  "open-support-page",
  "permission-grant-result",
  "player-ai-quick-action",
  "provider-http",
  "provider-http-cancel",
  "reading-font",
  "record-diagnostic",
  "request-optional-permission",
  "request-provider-origins",
  "resolve-ai-provider",
  "revoke-provider-origin",
  "save-settings",
  "search-cache",
  "search-health",
  "search-providers-delete",
  "search-providers-save",
  "segment-cache",
  "side-panel-migrate-to-overlay",
  "side-panel-open-request",
  "side-panel-tab-event",
  "side-panel-toggle-request",
  "subtitle-cache",
  "subtitle-translate-siliconflow-key-save",
  "tencent-asr-flash-quota",
  "youtube-capture-timedtext-pot"
];

const registryKeys = Object.keys(BACKGROUND_MESSAGE_REGISTRY) as BackgroundMessageType[];

function shapeOf(type: BackgroundMessageType): (message: unknown) => boolean {
  const shape = BACKGROUND_MESSAGE_REGISTRY[type].shape;
  if (typeof shape !== "function") {
    throw new Error(`${type} 未登记形状判据`);
  }
  return shape;
}

describe("SW 消息注册表：键集与回包口径", () => {
  it("键集 = 已登记的消息全集（漏消息 / 多登记都红）", () => {
    expect([...registryKeys].sort()).toEqual(Object.keys(REPLY_MODE_SPEC).sort());
  });

  it("回包口径逐条对账：登记值与处理器实际口径一致（记反即空等 / 通道提前关闭）", () => {
    for (const [type, mode] of Object.entries(REPLY_MODE_SPEC)) {
      expect(BACKGROUND_MESSAGE_REGISTRY[type as BackgroundMessageType].reply, type).toBe(mode);
    }
  });

  it("回包口径三态语义：async 恒持有 / sync 恒已答 / branch 处理器自持判定", () => {
    expect(resolveReplyKeepOpen("async", "hold")).toBe(true);
    expect(resolveReplyKeepOpen("async", "answered")).toBe(true);
    expect(resolveReplyKeepOpen("sync", "hold")).toBe(false);
    expect(resolveReplyKeepOpen("sync", "answered")).toBe(false);
    expect(resolveReplyKeepOpen("branch", "hold")).toBe(true);
    expect(resolveReplyKeepOpen("branch", "answered")).toBe(false);
    expect(resolveReplyKeepOpen("branch", undefined)).toBe(false);
  });
});

describe("SW 消息注册表：来源登记与 offscreen 名单派生", () => {
  it("offscreen 专属名单由注册表派生：与协议约定一致、顺序稳定", () => {
    expect([...OFFSCREEN_ONLY_MESSAGE_TYPES]).toEqual([
      "dictation-runtime",
      "get-asr-runtime-config",
      "segment-cache",
      "offscreen-keepalive",
      "offscreen-request-close",
      "browser-task"
    ]);
  });

  it("名单 ⇄ sender 标签登记双向一致（无未登记进名单项、无漏登记项）", () => {
    const registered = registryKeys.filter(
      (type) => BACKGROUND_MESSAGE_REGISTRY[type].sender !== undefined
    );
    expect(registered).toEqual([...OFFSCREEN_ONLY_MESSAGE_TYPES]);
  });
});

describe("SW 消息注册表：payload 最小 schema 判据", () => {
  it("形状判据覆盖全部带载荷消息（漏登记即静默缺检）", () => {
    const withShape = registryKeys
      .filter((type) => typeof BACKGROUND_MESSAGE_REGISTRY[type].shape === "function")
      .sort();
    expect(withShape).toEqual(SHAPE_REGISTERED_TYPES);
  });

  it("弹幕分段只接受数字 CID 和从 1 起算的安全整数分段号", () => {
    const shape = shapeOf("fetch-danmaku-segment");
    const request = { type: "fetch-danmaku-segment", cid: "42393338874", segmentIndex: 1 };
    expect(shape(request)).toBe(true);
    expect(shape({ ...request, cid: "0" })).toBe(false);
    expect(shape({ ...request, cid: "42&oid=1" })).toBe(false);
    expect(shape({ ...request, segmentIndex: 0 })).toBe(false);
    expect(shape({ ...request, segmentIndex: 1.5 })).toBe(false);
    expect(shape({ ...request, segmentIndex: "1" })).toBe(false);
    expect(shape({ ...request, segmentIndex: Number.MAX_SAFE_INTEGER + 1 })).toBe(false);
  });

  it("save-settings：settings 缺省 / null / 非数组对象合法，字符串与数组非法", () => {
    const shape = shapeOf("save-settings");
    expect(shape({ type: "save-settings", settings: { enableDebugLogs: true } })).toBe(true);
    expect(shape({ type: "save-settings", settings: null })).toBe(true);
    expect(shape({ type: "save-settings" })).toBe(true);
    expect(shape({ type: "save-settings", settings: "junk" })).toBe(false);
    expect(shape({ type: "save-settings", settings: [1, 2] })).toBe(false);
  });

  it("各家 providers-save：providers 缺省 / 数组合法，字符串与 null 非法", () => {
    for (const type of ["ai-providers-save", "asr-providers-save", "search-providers-save", "live-providers-save"] as const) {
      const shape = shapeOf(type);
      expect(shape({ type, providers: [{ id: "p" }] }), type).toBe(true);
      expect(shape({ type }), type).toBe(true);
      expect(shape({ type, providers: "x" }), type).toBe(false);
      expect(shape({ type, providers: null }), type).toBe(false);
    }
  });

  it("player-ai-quick-action：tabId 缺省 / 有限数合法，字符串非法", () => {
    const shape = shapeOf("player-ai-quick-action");
    expect(shape({ type: "player-ai-quick-action", tabId: 7 })).toBe(true);
    expect(shape({ type: "player-ai-quick-action" })).toBe(true);
    expect(shape({ type: "player-ai-quick-action", tabId: "7" })).toBe(false);
  });

  it("content-style-*：files 须为非空字符串数组", () => {
    for (const type of ["content-style-insert", "content-style-remove", "content-style-read"] as const) {
      const shape = shapeOf(type);
      expect(shape({ type, files: ["entry/styles/reader.css"] }), type).toBe(true);
      expect(shape({ type, files: [] }), type).toBe(false);
      expect(shape({ type, files: [123] }), type).toBe(false);
      expect(shape({ type }), type).toBe(false);
    }
  });

  it("content-chunk-load：chunkId 须为非空字符串", () => {
    const shape = shapeOf("content-chunk-load");
    expect(shape({ type: "content-chunk-load", chunkId: "g-app" })).toBe(true);
    expect(shape({ type: "content-chunk-load", chunkId: "" })).toBe(false);
    expect(shape({ type: "content-chunk-load", chunkId: "   " })).toBe(false);
    expect(shape({ type: "content-chunk-load", chunkId: 123 })).toBe(false);
    expect(shape({ type: "content-chunk-load" })).toBe(false);
  });

  it("高风险载荷消息：provider-http / download-note-artifact / permission-grant-result / search-cache / segment-cache", () => {
    const providerHttp = shapeOf("provider-http");
    expect(providerHttp({ type: "provider-http", url: "https://api.example.com", headers: { Authorization: "x" } })).toBe(true);
    expect(providerHttp({ type: "provider-http", requestId: "phttp-1", url: "https://api.example.com" })).toBe(true);
    expect(providerHttp({ type: "provider-http", requestId: 123, url: "https://api.example.com" })).toBe(false);
    expect(providerHttp({ type: "provider-http", headers: { Authorization: 123 } })).toBe(false);
    expect(providerHttp({ type: "provider-http", url: 123 })).toBe(false);

    const providerHttpCancel = shapeOf("provider-http-cancel");
    expect(providerHttpCancel({ type: "provider-http-cancel", requestId: "phttp-1" })).toBe(true);
    expect(providerHttpCancel({ type: "provider-http-cancel", requestId: "" })).toBe(false);
    expect(providerHttpCancel({ type: "provider-http-cancel", requestId: 123 })).toBe(false);
    expect(providerHttpCancel({ type: "provider-http-cancel" })).toBe(false);

    const download = shapeOf("download-note-artifact");
    expect(download({ type: "download-note-artifact", markdown: "# md", fileName: "note.md" })).toBe(true);
    expect(download({ type: "download-note-artifact", markdown: "# md" })).toBe(false);

    const permResult = shapeOf("permission-grant-result");
    expect(permResult({ type: "permission-grant-result", reqId: "r1", ok: true })).toBe(true);
    expect(permResult({ type: "permission-grant-result", reqId: "", ok: true })).toBe(false);
    expect(permResult({ type: "permission-grant-result", reqId: "r1", ok: "yes" })).toBe(false);

    const searchCache = shapeOf("search-cache");
    expect(searchCache({ type: "search-cache", op: "get", query: "q" })).toBe(true);
    expect(searchCache({ type: "search-cache", op: "put", query: "q", results: [], platform: "tavily" })).toBe(true);
    expect(searchCache({ type: "search-cache", op: "put", query: "q", results: "bad", platform: "tavily" })).toBe(false);

    const segmentCache = shapeOf("segment-cache");
    expect(segmentCache({ type: "segment-cache", op: "load-summary", context: { bvid: "BV1" } })).toBe(true);
    expect(segmentCache({ type: "segment-cache", op: "save-summary", summary: "ok" })).toBe(true);
    expect(segmentCache({ type: "segment-cache", op: "save-summary" })).toBe(false);
    expect(segmentCache({ type: "segment-cache", op: "load-summary", context: [] })).toBe(false);

    const offloadTask = shapeOf("offload-task");
    expect(offloadTask({ type: "offload-task", taskType: "asr-decode-prepare" })).toBe(true);
    expect(offloadTask({ type: "offload-task", taskType: "asr-decode-cleanup" })).toBe(true);
    expect(offloadTask({ type: "offload-task", taskType: "asr-decode-cleanup", ruleId: 32001 })).toBe(true);
    expect(offloadTask({ type: "offload-task", taskType: "asr-decode-cleanup", ruleId: "bad" })).toBe(false);
    expect(offloadTask({ type: "offload-task", taskType: "unknown-task" })).toBe(false);
    expect(offloadTask({ type: "offload-task" })).toBe(false);

    const tencentQuota = shapeOf("tencent-asr-flash-quota");
    expect(tencentQuota({ type: "tencent-asr-flash-quota", op: "set", month: "2026-12" })).toBe(true);
    expect(tencentQuota({ type: "tencent-asr-flash-quota", op: "clear" })).toBe(true);
    expect(tencentQuota({ type: "tencent-asr-flash-quota", op: "set" })).toBe(false);
    expect(tencentQuota({ type: "tencent-asr-flash-quota", op: "set", month: "" })).toBe(false);
    expect(tencentQuota({ type: "tencent-asr-flash-quota" })).toBe(false);

    const sidePanelOpen = shapeOf("side-panel-open-request");
    expect(sidePanelOpen({ type: "side-panel-open-request" })).toBe(true);
    expect(sidePanelOpen({ type: "side-panel-open-request", intent: { action: "overview", manual: true } })).toBe(true);
    expect(sidePanelOpen({ type: "side-panel-open-request", intent: { action: "unknown" } })).toBe(false);
    expect(sidePanelOpen({ type: "side-panel-open-request", intent: "bad" })).toBe(false);
  });
});
