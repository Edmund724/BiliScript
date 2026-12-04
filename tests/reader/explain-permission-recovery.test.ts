import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mountPlayerChain } from "../helpers/reader-skeleton.js";
import type { TestState } from "./reader-test-env.js";
import {
  HOST_INVALID_ORIGIN_HINT,
  HOST_IPC_ERROR_HINT,
  HOST_PERMISSION_HINT,
  makeHostPermissionGateError,
  permissionDeniedErrorMessage,
  type HostPermissionResult,
  type ProviderOriginsProxyResult
} from "../../extension/core/host-permissions.js";
import { NO_ACTIVE_PROVIDER_MESSAGE } from "../../extension/core/overview-setup-error.js";

const PROVIDER_A = {
  baseUrl: "https://api.alpha.example:8443/v1",
  apiKey: "sk-alpha",
  model: "alpha-1"
};

const PROVIDER_B = {
  baseUrl: "https://api.beta.example/v1",
  apiKey: "sk-beta",
  model: "beta-1"
};

const aiMock = vi.hoisted(() => ({
  resolveActiveProvider: vi.fn<() => Promise<{ baseUrl: string; apiKey: string; model: string }>>(),
  explainSelection: vi.fn(async (_input: Record<string, unknown>) => "这是模型给出的解释。")
}));

const hostPermMock = vi.hoisted(() => ({
  requestProviderOriginsViaBackground: vi.fn<(origins: string[]) => Promise<ProviderOriginsProxyResult>>(
    async () => ({ ok: true })
  ),
  checkHostPermissionViaBackground: vi.fn<(target: unknown) => Promise<HostPermissionResult>>(
    async () => ({ granted: false, status: "denied" })
  )
}));

vi.mock("../../extension/ai/active-provider.js", () => ({
  resolveActiveProvider: aiMock.resolveActiveProvider
}));

vi.mock("../../extension/ai/explain.js", () => ({
  explainSelection: aiMock.explainSelection,
  buildExplainMessages: vi.fn(() => []),
  buildExplainContext: vi.fn(() => "")
}));

vi.mock("../../extension/core/host-permissions.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../extension/core/host-permissions.js")>();
  return {
    ...actual,
    requestProviderOriginsViaBackground: hostPermMock.requestProviderOriginsViaBackground,
    checkHostPermissionViaBackground: hostPermMock.checkHostPermissionViaBackground
  };
});

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setDocVisibility(doc: Document, visibilityState: "visible" | "hidden"): void {
  Object.defineProperty(doc, "visibilityState", {
    configurable: true,
    get: () => visibilityState
  });
  Object.defineProperty(doc, "hidden", {
    configurable: true,
    get: () => visibilityState === "hidden"
  });
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

function readSource(relativePath: string): string {
  const jsUrl = new URL(relativePath, import.meta.url);
  const url = existsSync(fileURLToPath(jsUrl))
    ? jsUrl
    : new URL(relativePath.replace(/\.js$/, ".ts"), import.meta.url);
  return stripComments(readFileSync(fileURLToPath(url), "utf8"));
}

let state: TestState;
let reader: typeof import("../../extension/reader/index.js");
let ids: typeof import("../../extension/reader/state.js").ids;
let uiRenderer: typeof import("../../extension/ui/ui-renderer.js");
let settingsMode: typeof import("../../extension/reader/settings-mode.js");
let activeHost: typeof import("../../extension/shared/active-host.js");

let rafPending: Map<number, (time: number) => void>;
let rafNextId: number;
let originalRaf: typeof window.requestAnimationFrame;
let originalCancelRaf: typeof window.cancelAnimationFrame;

function installFakeRaf() {
  rafPending = new Map();
  rafNextId = 0;
  originalRaf = window.requestAnimationFrame;
  originalCancelRaf = window.cancelAnimationFrame;
  window.requestAnimationFrame = (cb: (time: number) => void) => {
    rafNextId += 1;
    rafPending.set(rafNextId, cb);
    return rafNextId;
  };
  window.cancelAnimationFrame = (id: number) => {
    rafPending.delete(id);
  };
}

function flushAnimationFrames(maxRounds = 30) {
  let rounds = 0;
  while (rafPending.size > 0 && rounds < maxRounds) {
    const entries = [...rafPending.entries()];
    entries.forEach(([id, cb]) => {
      rafPending.delete(id);
      cb(0);
    });
    rounds += 1;
  }
}

async function loadModules() {
  setLocationUrl(READER_MODE_URL);
  const stateModule = await import("../../extension/core/state.js");
  state = stateModule.state as TestState;
  reader = await import("../../extension/reader/index.js");
  ids = (await import("../../extension/reader/state.js")).ids;
  uiRenderer = await import("../../extension/ui/ui-renderer.js");
  settingsMode = await import("../../extension/reader/settings-mode.js");
  activeHost = await import("../../extension/shared/active-host.js");
}

function explainCard(): HTMLElement {
  return document.getElementById(ids.readingExplainCard) as HTMLElement;
}

function cardAction(action: string): HTMLButtonElement | null {
  return explainCard().querySelector<HTMLButtonElement>(`[data-explain-card-action="${action}"]`);
}

function cardErrorEl(): HTMLElement | null {
  return explainCard().querySelector<HTMLElement>(".biliscript-reading-explain-card-state.is-error");
}

function dispatchActionClick(action: string): void {
  cardAction(action)?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function seedSubtitleBody() {
  state.clip.bvid = "BV1explainPerm01";
  state.clip.cid = "3001";
  state.clip.title = "权限闭环测试视频";
  state.clip.subtitleBody = [
    { from: 0, to: 10, content: "第一句话" },
    { from: 10, to: 30, content: "我们习惯将其视为传递信息的工具" }
  ];
}

const DEFAULT_PAYLOAD = {
  selection: "传递信息的工具",
  line: "我们习惯将其视为传递信息的工具",
  from: 10,
  index: 1
};

async function openCardInPermissionDenied(): Promise<void> {
  aiMock.explainSelection.mockRejectedValueOnce(makeHostPermissionGateError("denied"));
  reader.openReaderExplainCard(DEFAULT_PAYLOAD);
  await vi.waitFor(() => {
    expect(cardAction("grant-permission")).not.toBeNull();
  });
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-biliscript-reader-mode");
  document.body.removeAttribute("data-biliscript-reader-mode");
  aiMock.resolveActiveProvider.mockReset();
  aiMock.resolveActiveProvider.mockResolvedValue(PROVIDER_A);
  aiMock.explainSelection.mockReset();
  aiMock.explainSelection.mockResolvedValue("这是模型给出的解释。");
  hostPermMock.requestProviderOriginsViaBackground.mockReset();
  hostPermMock.requestProviderOriginsViaBackground.mockResolvedValue({ ok: true });
  hostPermMock.checkHostPermissionViaBackground.mockReset();
  hostPermMock.checkHostPermissionViaBackground.mockResolvedValue({ granted: false, status: "denied" });
  await loadModules();
  installFakeRaf();
  uiRenderer.ensureUiReady({ forceRecreate: true });
  mountPlayerChain();
  seedSubtitleBody();
  reader.renderReadingView();
  Element.prototype.scrollIntoView = () => {};
  setDocVisibility(document, "visible");
});

afterEach(async () => {
  try {
    activeHost.resetActiveReaderHost();
    reader.closeReaderExplainCard({ restoreFocus: false });
    reader.stopReadingViewSync();
    reader.closeReadingView();
  } catch {
  }
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCancelRaf;
  flushAnimationFrames();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("选区解释未授权就地「允许权限并重试」闭环 (#86)", () => {
  it("denied 失败渲染单一主动作「允许权限并重试」，同步触发授权弹窗、挂起禁用「等待授权…」，允许后以原选区上下文自动重跑", async () => {
    const pendingGrant = createDeferred<ProviderOriginsProxyResult>();
    hostPermMock.requestProviderOriginsViaBackground.mockReturnValueOnce(pendingGrant.promise);

    await openCardInPermissionDenied();

    expect(cardErrorEl()?.textContent).toBe(HOST_PERMISSION_HINT);
    const grantBtn = cardAction("grant-permission");
    expect(grantBtn).not.toBeNull();
    expect(grantBtn?.classList.contains("is-primary")).toBe(true);
    expect(grantBtn?.textContent).toBe("允许权限并重试");
    expect(grantBtn?.disabled).toBe(false);
    expect(cardAction("retry")).toBeNull();
    expect(cardAction("setup")).toBeNull();
    expect(cardAction("ask-chat")).toBeNull();

    dispatchActionClick("grant-permission");
    expect(hostPermMock.requestProviderOriginsViaBackground).toHaveBeenCalledTimes(1);
    expect(hostPermMock.requestProviderOriginsViaBackground).toHaveBeenCalledWith([
      "https://api.alpha.example/*"
    ]);

    const waitingBtn = cardAction("grant-permission");
    expect(waitingBtn?.disabled).toBe(true);
    expect(waitingBtn?.textContent).toBe("等待授权…");

    dispatchActionClick("grant-permission");
    expect(hostPermMock.requestProviderOriginsViaBackground).toHaveBeenCalledTimes(1);

    aiMock.explainSelection.mockResolvedValueOnce("授权后的精准解释。");
    pendingGrant.resolve({ ok: true });

    await vi.waitFor(() => {
      expect(explainCard().querySelector(".biliscript-reading-explain-card-answer")?.textContent).toContain(
        "授权后的精准解释。"
      );
    });
    expect(aiMock.explainSelection).toHaveBeenCalledTimes(2);
    expect(aiMock.explainSelection).toHaveBeenLastCalledWith(
      expect.objectContaining({
        selection: DEFAULT_PAYLOAD.selection,
        line: DEFAULT_PAYLOAD.line,
        from: DEFAULT_PAYLOAD.from,
        index: DEFAULT_PAYLOAD.index,
        body: state.clip.subtitleBody
      })
    );
    expect(cardAction("grant-permission")).toBeNull();
    expect(cardAction("ask-chat")).not.toBeNull();
  });

  it("非 denied 的 invalid-origin 与 ipc-error 不误入未授权分支，展示清晰报错与普通「重试」", async () => {
    const addSpy = vi.spyOn(document, "addEventListener");

    aiMock.explainSelection.mockRejectedValueOnce(makeHostPermissionGateError("invalid-origin"));
    reader.openReaderExplainCard(DEFAULT_PAYLOAD);
    await vi.waitFor(() => {
      expect(cardErrorEl()?.textContent).toBe(HOST_INVALID_ORIGIN_HINT);
    });
    expect(cardAction("grant-permission")).toBeNull();
    expect(cardAction("setup")).toBeNull();
    expect(cardAction("retry")?.textContent).toBe("重试");
    expect(addSpy.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(0);

    aiMock.explainSelection.mockRejectedValueOnce(makeHostPermissionGateError("ipc-error"));
    dispatchActionClick("retry");
    await vi.waitFor(() => {
      expect(cardErrorEl()?.textContent).toBe(HOST_IPC_ERROR_HINT);
    });
    expect(cardAction("grant-permission")).toBeNull();
    expect(cardAction("setup")).toBeNull();
    expect(cardAction("retry")?.textContent).toBe("重试");
    expect(addSpy.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(0);
    addSpy.mockRestore();
  });

  it("用户拒权后展示含被拒域名提示并恢复可再次点击；IPC 断连退化为普通「重试」", async () => {
    await openCardInPermissionDenied();

    hostPermMock.requestProviderOriginsViaBackground.mockResolvedValueOnce({ ok: false });
    dispatchActionClick("grant-permission");

    await vi.waitFor(() => {
      expect(cardErrorEl()?.textContent).toBe(
        permissionDeniedErrorMessage(["https://api.alpha.example/*"])
      );
    });
    const retryGrantBtn = cardAction("grant-permission");
    expect(retryGrantBtn?.disabled).toBe(false);
    expect(retryGrantBtn?.textContent).toBe("允许权限并重试");

    const removeSpy = vi.spyOn(document, "removeEventListener");
    hostPermMock.requestProviderOriginsViaBackground.mockRejectedValueOnce(new Error("Extension context invalidated"));
    dispatchActionClick("grant-permission");

    await vi.waitFor(() => {
      expect(cardErrorEl()?.textContent).toBe(HOST_IPC_ERROR_HINT);
    });
    expect(cardAction("grant-permission")).toBeNull();
    expect(cardAction("retry")?.textContent).toBe("重试");
    expect(removeSpy.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(1);
    removeSpy.mockRestore();
  });

  it("授权挂起期间关闭卡片、切换视频或划选新句：旧回执静默丢弃", async () => {
    const grantForClose = createDeferred<ProviderOriginsProxyResult>();
    hostPermMock.requestProviderOriginsViaBackground.mockReturnValueOnce(grantForClose.promise);
    await openCardInPermissionDenied();
    dispatchActionClick("grant-permission");

    reader.closeReaderExplainCard({ restoreFocus: false });
    grantForClose.resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(reader.isReaderExplainCardOpen()).toBe(false);
    expect(aiMock.explainSelection).toHaveBeenCalledTimes(1);

    const grantForSwitchVideo = createDeferred<ProviderOriginsProxyResult>();
    hostPermMock.requestProviderOriginsViaBackground.mockReturnValueOnce(grantForSwitchVideo.promise);
    await openCardInPermissionDenied();
    dispatchActionClick("grant-permission");

    state.clip.bvid = "BV1otherVideo02";
    state.clip.cid = "9999";
    grantForSwitchVideo.resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(aiMock.explainSelection).toHaveBeenCalledTimes(2);

    seedSubtitleBody();
    const grantForNewSelection = createDeferred<ProviderOriginsProxyResult>();
    hostPermMock.requestProviderOriginsViaBackground.mockReturnValueOnce(grantForNewSelection.promise);
    await openCardInPermissionDenied();
    dispatchActionClick("grant-permission");

    aiMock.explainSelection.mockResolvedValueOnce("新选区的解释结果。");
    reader.openReaderExplainCard({
      selection: "第一句话",
      line: "第一句话",
      from: 0,
      index: 0
    });
    await vi.waitFor(() => {
      expect(explainCard().querySelector(".biliscript-reading-explain-card-answer")?.textContent).toContain(
        "新选区的解释结果。"
      );
    });

    grantForNewSelection.resolve({ ok: false });
    await Promise.resolve();
    await Promise.resolve();
    expect(explainCard().querySelector(".biliscript-reading-explain-card-quote")?.textContent).toBe("第一句话");
    expect(explainCard().querySelector(".biliscript-reading-explain-card-answer")?.textContent).toContain(
      "新选区的解释结果。"
    );
    expect(aiMock.explainSelection).toHaveBeenCalledTimes(4);
  });
});

describe("选区解释跨界面自动复核续跑与跨文档零泄漏 (#86)", () => {
  it("关闭内嵌设置面板时复核已获权：立即以原选区上下文自动重跑成功", async () => {
    await openCardInPermissionDenied();

    hostPermMock.checkHostPermissionViaBackground.mockResolvedValueOnce({
      granted: true,
      status: "granted"
    });
    aiMock.explainSelection.mockResolvedValueOnce("设置关闭后续跑成功。");

    settingsMode.openReaderSettingsMode();
    settingsMode.closeReaderSettingsMode({ restoreFocus: false });

    await vi.waitFor(() => {
      expect(explainCard().querySelector(".biliscript-reading-explain-card-answer")?.textContent).toContain(
        "设置关闭后续跑成功。"
      );
    });
    expect(hostPermMock.checkHostPermissionViaBackground).toHaveBeenCalledWith(
      "https://api.alpha.example/*"
    );
    expect(aiMock.explainSelection).toHaveBeenLastCalledWith(
      expect.objectContaining({
        selection: DEFAULT_PAYLOAD.selection,
        line: DEFAULT_PAYLOAD.line,
        from: DEFAULT_PAYLOAD.from,
        index: DEFAULT_PAYLOAD.index
      })
    );
  });

  it("设置面板切换至另一未授权平台：同步更新 permissionOrigin 与提示，再点击申请新域名；同一域名未变化时不重绘不闪烁", async () => {
    await openCardInPermissionDenied();

    hostPermMock.requestProviderOriginsViaBackground.mockResolvedValueOnce({ ok: false });
    dispatchActionClick("grant-permission");
    await vi.waitFor(() => {
      expect(cardErrorEl()?.textContent).toContain("https://api.alpha.example/*");
    });

    const btnBeforeSameCheck = cardAction("grant-permission");
    hostPermMock.checkHostPermissionViaBackground.mockResolvedValueOnce({
      granted: false,
      status: "denied"
    });
    settingsMode.openReaderSettingsMode();
    settingsMode.closeReaderSettingsMode({ restoreFocus: false });
    await Promise.resolve();
    await Promise.resolve();

    hostPermMock.checkHostPermissionViaBackground.mockResolvedValueOnce({
      granted: false,
      status: "denied"
    });
    setDocVisibility(document, "visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    await Promise.resolve();

    expect(cardAction("grant-permission")).toBe(btnBeforeSameCheck);
    expect(aiMock.explainSelection).toHaveBeenCalledTimes(1);

    aiMock.resolveActiveProvider.mockResolvedValue(PROVIDER_B);
    hostPermMock.checkHostPermissionViaBackground.mockResolvedValueOnce({
      granted: false,
      status: "denied"
    });
    settingsMode.openReaderSettingsMode();
    settingsMode.closeReaderSettingsMode({ restoreFocus: false });

    await vi.waitFor(() => {
      expect(cardErrorEl()?.textContent).toBe(HOST_PERMISSION_HINT);
    });

    hostPermMock.requestProviderOriginsViaBackground.mockResolvedValueOnce({ ok: true });
    aiMock.explainSelection.mockResolvedValueOnce("新平台授权后的解释。");
    dispatchActionClick("grant-permission");
    expect(hostPermMock.requestProviderOriginsViaBackground).toHaveBeenLastCalledWith([
      "https://api.beta.example/*"
    ]);
    await vi.waitFor(() => {
      expect(explainCard().querySelector(".biliscript-reading-explain-card-answer")?.textContent).toContain(
        "新平台授权后的解释。"
      );
    });
  });

  it("复核遇 ipc-error / invalid-origin 退化为普通「重试」；平台配置被删空时退化为「去设置」；授权挂起期间跳过复核防抢跑", async () => {
    const pendingGrant = createDeferred<ProviderOriginsProxyResult>();
    hostPermMock.requestProviderOriginsViaBackground.mockReturnValueOnce(pendingGrant.promise);
    await openCardInPermissionDenied();

    dispatchActionClick("grant-permission");
    setDocVisibility(document, "visible");
    document.dispatchEvent(new Event("visibilitychange"));
    settingsMode.openReaderSettingsMode();
    settingsMode.closeReaderSettingsMode({ restoreFocus: false });
    await Promise.resolve();
    await Promise.resolve();
    expect(hostPermMock.checkHostPermissionViaBackground).not.toHaveBeenCalled();

    pendingGrant.resolve({ ok: false });
    await vi.waitFor(() => {
      expect(cardAction("grant-permission")?.disabled).toBe(false);
    });

    hostPermMock.checkHostPermissionViaBackground.mockResolvedValueOnce({
      granted: false,
      status: "ipc-error"
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => {
      expect(cardErrorEl()?.textContent).toBe(HOST_IPC_ERROR_HINT);
    });
    expect(cardAction("grant-permission")).toBeNull();
    expect(cardAction("retry")?.textContent).toBe("重试");

    await openCardInPermissionDenied();
    aiMock.resolveActiveProvider.mockRejectedValueOnce(new Error(NO_ACTIVE_PROVIDER_MESSAGE));
    settingsMode.openReaderSettingsMode();
    settingsMode.closeReaderSettingsMode({ restoreFocus: false });
    await vi.waitFor(() => {
      expect(cardAction("setup")?.textContent).toBe("去设置");
    });
    expect(cardAction("grant-permission")).toBeNull();
  });

  it("visibilitychange 按需挂载、独立窗口切换宿主文档迁移卸载旧监听、成功或关闭卡片后彻底清理零泄漏", async () => {
    const openerDoc = document;
    const detachedDoc = document.implementation.createHTMLDocument("detached");
    const detachedWin = { closed: false } as unknown as Window;

    const openerAdd = vi.spyOn(openerDoc, "addEventListener");
    const openerRemove = vi.spyOn(openerDoc, "removeEventListener");
    const detachedAdd = vi.spyOn(detachedDoc, "addEventListener");
    const detachedRemove = vi.spyOn(detachedDoc, "removeEventListener");

    expect(openerAdd.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(0);

    await openCardInPermissionDenied();
    expect(openerAdd.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(1);

    activeHost.setActiveReaderHost(detachedDoc, detachedWin);
    expect(openerRemove.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(1);
    expect(detachedAdd.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(1);

    hostPermMock.checkHostPermissionViaBackground.mockResolvedValueOnce({
      granted: true,
      status: "granted"
    });
    aiMock.explainSelection.mockResolvedValueOnce("独立窗口切回后自动续跑成功。");
    setDocVisibility(detachedDoc, "visible");
    detachedDoc.dispatchEvent(new Event("visibilitychange"));

    await vi.waitFor(() => {
      expect(aiMock.explainSelection).toHaveBeenCalledTimes(2);
    });
    expect(detachedRemove.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(1);

    activeHost.resetActiveReaderHost();
    await openCardInPermissionDenied();
    expect(openerAdd.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(2);

    reader.closeReaderExplainCard({ restoreFocus: false });
    expect(openerRemove.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(2);

    hostPermMock.checkHostPermissionViaBackground.mockClear();
    settingsMode.openReaderSettingsMode();
    settingsMode.closeReaderSettingsMode({ restoreFocus: false });
    openerDoc.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    await Promise.resolve();
    expect(hostPermMock.checkHostPermissionViaBackground).not.toHaveBeenCalled();

    openerAdd.mockRestore();
    openerRemove.mockRestore();
    detachedAdd.mockRestore();
    detachedRemove.mockRestore();
  });
});

describe("选区解释手势同步链（点击到权限申请零先行 await）", () => {
  it("explain-pop-ui click 快路径 → onReaderExplainCardClick → grantExplainPermission → requestProviderOriginsViaBackground 之间零先行 await", () => {
    const popUiSource = readSource("../../extension/reader/explain-pop-ui.js");
    const bindStart = popUiSource.indexOf("export function bindReadingExplainEvents(");
    const clickListenerStart = popUiSource.indexOf('readingExplainCard.addEventListener("click"', bindStart);
    const fastPathCall = popUiSource.indexOf("registeredExplainCardClickHandler(event", clickListenerStart);
    expect(bindStart).toBeGreaterThan(-1);
    expect(clickListenerStart).toBeGreaterThan(bindStart);
    expect(fastPathCall).toBeGreaterThan(clickListenerStart);
    expect(
      popUiSource.slice(clickListenerStart, fastPathCall).match(/\basync\b|\bawait\b/g) || [],
      "explain-card click 监听快路径不得引入 async/await"
    ).toEqual([]);

    const cardSource = readSource("../../extension/reader/explain-card.js");
    const onClickStart = cardSource.indexOf("export function onReaderExplainCardClick(");
    const grantBranch = cardSource.indexOf('action === "grant-permission"', onClickStart);
    const grantCall = cardSource.indexOf("grantExplainPermission()", grantBranch);
    expect(onClickStart).toBeGreaterThan(-1);
    expect(grantBranch).toBeGreaterThan(onClickStart);
    expect(grantCall).toBeGreaterThan(grantBranch);
    expect(
      cardSource.slice(Math.max(0, onClickStart - 12), onClickStart),
      "onReaderExplainCardClick 必须为同步函数（非 async）"
    ).not.toMatch(/\basync\b/);
    expect(
      cardSource.slice(onClickStart, grantCall).match(/\bawait\b/g) || [],
      "onReaderExplainCardClick 入口到 grantExplainPermission 调用之间不得有 await"
    ).toEqual([]);

    const fnStart = cardSource.indexOf("function grantExplainPermission(");
    const reqCall = cardSource.indexOf("requestProviderOriginsViaBackground(", fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(reqCall).toBeGreaterThan(fnStart);
    expect(
      cardSource.slice(Math.max(0, fnStart - 12), fnStart),
      "grantExplainPermission 必须为同步函数（非 async）"
    ).not.toMatch(/\basync\b/);
    expect(
      cardSource.slice(fnStart, reqCall).match(/\bawait\b/g) || [],
      "grantExplainPermission 调用权限申请入口之前不得有 await"
    ).toEqual([]);
  });
});
