import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mountReaderSkeleton } from "../helpers/reader-skeleton.js";
import type { OverviewAnalysis } from "../../extension/ai/analysis.js";
import type { SubtitleBodyItem } from "../../extension/core/state.js";
import type { AiProvider, ChapterItem } from "../../extension/ai/types.js";
import type { OverviewUiActions } from "../../extension/reader/overview-ui.js";
import {
  HOST_IPC_ERROR_HINT,
  HOST_PERMISSION_HINT,
  makeHostPermissionGateError,
  type ProviderOriginsProxyResult
} from "../../extension/core/host-permissions.js";

const BODY: SubtitleBodyItem[] = [
  { from: 0, to: 10, content: "大家好" },
  { from: 10, to: 300, content: "今天讲权限闭环" }
];

const SAMPLE_ANALYSIS: OverviewAnalysis = {
  summary: "全片简介。",
  chapters: [{ from: 0, to: 120, title: "开场", summary: "权限闭环" }],
  quotes: [{ from: 125, content: "就地授权一步到位。" }]
};

const PROVIDER_A = {
  id: "prov-a",
  presetId: "custom",
  name: "平台 A",
  baseUrl: "https://api.alpha.example:8443/v1",
  model: "alpha-1",
  enabled: true,
  hasSavedKey: true
} as unknown as AiProvider;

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

function seedClip() {
  return {
    bvid: "BV1perm000001",
    cid: "1001",
    aid: "",
    title: "测试视频",
    author: "作者",
    description: "视频简介",
    hotComments: [],
    videoDuration: 300,
    selectedSubtitleLang: "中文",
    selectedSubtitleId: "sub-1",
    selectedSubtitleUrl: "https://subtitle.test/1",
    subtitleBody: [...BODY],
    chapters: [] as ChapterItem[]
  };
}

async function createHarness(options: {
  autoGenerate?: boolean;
  overviewTabActive?: boolean;
} = {}) {
  const [readerState, overviewUi, coordinatorMod] = await Promise.all([
    import("../../extension/reader/state.js"),
    import("../../extension/reader/overview-ui.js"),
    import("../../extension/reader/overview-coordinator.js")
  ]);

  const clip = seedClip();
  let readingViewOpen = true;
  let autoGenerate = options.autoGenerate ?? true;
  let overviewTabActive = options.overviewTabActive ?? true;
  const runOverviewAnalysis = vi.fn();
  const resolveProvider = vi.fn(async () => PROVIDER_A);
  const requestHostPermissions = vi.fn<(origins: string[]) => Promise<ProviderOriginsProxyResult>>(async () => ({
    ok: true
  }));

  let actions: OverviewUiActions = {
    retry: () => {},
    cancel: () => {},
    setup: () => {},
    openTranscribeSettings: () => {}
  };

  mountReaderSkeleton(readerState.ids);
  overviewUi.bindReadingOverviewEvents();

  const coordinator = coordinatorMod.createOverviewCoordinator({
    getClip: () => clip,
    getOverviewConfig: () => ({
      autoGenerate,
      sections: { summary: true, chapters: true, quotes: true }
    }),
    isReadingViewOpen: () => readingViewOpen,
    resolveProvider,
    loadAnalysis: async () =>
      ({ runOverviewAnalysis }) as unknown as Promise<typeof import("../../extension/ai/analysis.js")>,
    confirm: vi.fn(async () => true),
    registerUiActions: (registered) => {
      actions = registered;
      overviewUi.registerOverviewUiActions(registered);
    },
    requestHostPermissions,
    now: () => 0,
    setInterval: (() => 1) as unknown as typeof setInterval,
    clearInterval: (() => {}) as unknown as typeof clearInterval
  });

  const bodyEl = () => document.getElementById(readerState.ids.readingOverviewBody) as HTMLElement;

  return {
    clip,
    coordinator,
    get actions() {
      return actions;
    },
    runOverviewAnalysis: runOverviewAnalysis as Mock,
    resolveProvider: resolveProvider as Mock,
    requestHostPermissions: requestHostPermissions as Mock,
    bodyEl,
    setReadingViewOpen: (open: boolean) => {
      readingViewOpen = open;
    },
    setAutoGenerate: (next: boolean) => {
      autoGenerate = next;
    },
    setOverviewTabActive: (next: boolean) => {
      overviewTabActive = next;
    },
    getOverviewTabActive: () => overviewTabActive
  };
}

beforeEach(() => {
  resetModuleState();
  document.body.innerHTML = "";
  setLocationUrl(READER_MODE_URL);
});

describe("概览错误条就地一键授权闭环 (#77)", () => {
  it("域名未授权（denied）仅渲染单个「允许权限并重试」主按钮；IPC 异常仅渲染普通「重试」按钮", async () => {
    const h = await createHarness();
    h.runOverviewAnalysis.mockRejectedValueOnce(makeHostPermissionGateError("denied"));

    await h.coordinator.trigger();

    const snapshot = h.coordinator.getSnapshot();
    expect(snapshot.phase).toBe("error");
    if (snapshot.phase === "error") {
      expect(snapshot.permissionOrigin).toBe("https://api.alpha.example/*");
      expect(snapshot.grantingPermission).toBe(false);
    }

    const buttons = Array.from(h.bodyEl().querySelectorAll<HTMLButtonElement>(".biliscript-reading-ov-strip button"));
    expect(buttons).toHaveLength(1);
    expect(buttons[0].dataset.overviewAction).toBe("grant-permission");
    expect(buttons[0].textContent).toBe("允许权限并重试");
    expect(buttons[0].disabled).toBe(false);
    expect(h.bodyEl().querySelector('[data-overview-action="retry"]')).toBeNull();

    h.runOverviewAnalysis.mockRejectedValueOnce(makeHostPermissionGateError("ipc-error"));
    await h.coordinator.trigger({ forceRefresh: true });

    const ipcSnapshot = h.coordinator.getSnapshot();
    expect(ipcSnapshot.phase).toBe("error");
    if (ipcSnapshot.phase === "error") {
      expect(ipcSnapshot.permissionOrigin).toBeUndefined();
      expect(ipcSnapshot.errorText).toBe(HOST_IPC_ERROR_HINT);
    }
    const ipcButtons = Array.from(h.bodyEl().querySelectorAll<HTMLButtonElement>(".biliscript-reading-ov-strip button"));
    expect(ipcButtons).toHaveLength(1);
    expect(ipcButtons[0].dataset.overviewAction).toBe("retry");
    expect(ipcButtons[0].textContent).toBe("重试");
  });

  it("点击「允许权限并重试」同步发起申请、切入禁用「等待授权…」防重入，允许后以 forceRefresh: true 自动续跑", async () => {
    const h = await createHarness();
    const pendingGrant = createDeferred<ProviderOriginsProxyResult>();
    h.requestHostPermissions.mockReturnValueOnce(pendingGrant.promise);
    h.runOverviewAnalysis
      .mockRejectedValueOnce(makeHostPermissionGateError("denied"))
      .mockResolvedValueOnce(SAMPLE_ANALYSIS);

    await h.coordinator.trigger();

    const grantBtn = h.bodyEl().querySelector<HTMLButtonElement>('[data-overview-action="grant-permission"]')!;
    grantBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    expect(h.requestHostPermissions).toHaveBeenCalledTimes(1);
    expect(h.requestHostPermissions).toHaveBeenCalledWith(["https://api.alpha.example/*"]);

    const pendingBtn = h.bodyEl().querySelector<HTMLButtonElement>('[data-overview-action="grant-permission"]')!;
    expect(pendingBtn.disabled).toBe(true);
    expect(pendingBtn.textContent).toBe("等待授权…");

    h.actions.grantPermission?.();
    expect(h.requestHostPermissions).toHaveBeenCalledTimes(1);

    pendingGrant.resolve({ ok: true });
    await vi.waitFor(() => {
      expect(h.coordinator.getPhase()).toBe("ready");
    });

    expect(h.runOverviewAnalysis).toHaveBeenCalledTimes(2);
    expect(h.runOverviewAnalysis.mock.calls[1][0]).toMatchObject({ forceRefresh: true });
  });

  it("用户拒绝权限或关闭授权小窗：展示含具体域名的中止文案并恢复可点击「允许权限并重试」", async () => {
    const h = await createHarness();
    const deniedHint = "未授权 https://api.alpha.example/*，操作已中止：请在权限弹窗中选择允许后重试";
    h.requestHostPermissions.mockResolvedValueOnce({ ok: false, error: deniedHint });
    h.runOverviewAnalysis.mockRejectedValueOnce(makeHostPermissionGateError("denied"));

    await h.coordinator.trigger();
    const grantBtn = h.bodyEl().querySelector<HTMLButtonElement>('[data-overview-action="grant-permission"]')!;
    grantBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      const snap = h.coordinator.getSnapshot();
      expect(snap.phase).toBe("error");
      if (snap.phase === "error") {
        expect(snap.grantingPermission).toBe(false);
        expect(snap.permissionOrigin).toBe("https://api.alpha.example/*");
        expect(snap.errorText).toBe(deniedHint);
      }
    });

    const recoveredBtn = h.bodyEl().querySelector<HTMLButtonElement>('[data-overview-action="grant-permission"]')!;
    expect(recoveredBtn.disabled).toBe(false);
    expect(recoveredBtn.textContent).toBe("允许权限并重试");
    expect(h.bodyEl().textContent).toContain("https://api.alpha.example/*");
  });

  it("授权申请自身遭遇后台通信中断抛错：清除 permissionOrigin、展示后台连接中断提示并退化为普通「重试」", async () => {
    const h = await createHarness();
    h.requestHostPermissions.mockRejectedValueOnce(new Error("Extension context invalidated."));
    h.runOverviewAnalysis.mockRejectedValueOnce(makeHostPermissionGateError("denied"));

    await h.coordinator.trigger();
    const grantBtn = h.bodyEl().querySelector<HTMLButtonElement>('[data-overview-action="grant-permission"]')!;
    grantBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      const snap = h.coordinator.getSnapshot();
      expect(snap.phase).toBe("error");
      if (snap.phase === "error") {
        expect(snap.permissionOrigin).toBeUndefined();
        expect(snap.errorText).toBe(HOST_IPC_ERROR_HINT);
      }
    });

    expect(h.bodyEl().querySelector('[data-overview-action="grant-permission"]')).toBeNull();
    const retryBtn = h.bodyEl().querySelector<HTMLButtonElement>('[data-overview-action="retry"]')!;
    expect(retryBtn.textContent).toBe("重试");
  });

  it("授权挂起期间切换视频/字幕轨、关闭阅读视图或推进任务代次：迟到回执被静默丢弃", async () => {
    const h1 = await createHarness();
    const d1 = createDeferred<ProviderOriginsProxyResult>();
    h1.requestHostPermissions.mockReturnValueOnce(d1.promise);
    h1.runOverviewAnalysis.mockRejectedValueOnce(makeHostPermissionGateError("denied"));
    await h1.coordinator.trigger();
    h1.actions.grantPermission?.();

    h1.clip.cid = "2002";
    d1.resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(h1.runOverviewAnalysis).toHaveBeenCalledTimes(1);

    const h2 = await createHarness();
    const d2 = createDeferred<ProviderOriginsProxyResult>();
    h2.requestHostPermissions.mockReturnValueOnce(d2.promise);
    h2.runOverviewAnalysis.mockRejectedValueOnce(makeHostPermissionGateError("denied"));
    await h2.coordinator.trigger();
    h2.actions.grantPermission?.();

    h2.setReadingViewOpen(false);
    d2.resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(h2.runOverviewAnalysis).toHaveBeenCalledTimes(1);

    const h3 = await createHarness();
    const d3 = createDeferred<ProviderOriginsProxyResult>();
    h3.requestHostPermissions.mockReturnValueOnce(d3.promise);
    h3.runOverviewAnalysis.mockRejectedValueOnce(makeHostPermissionGateError("denied"));
    await h3.coordinator.trigger();
    h3.actions.grantPermission?.();

    h3.coordinator.reset();
    d3.resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(h3.runOverviewAnalysis).toHaveBeenCalledTimes(1);
    expect(h3.coordinator.getPhase()).toBe("idle");
  });

  it("普通未授权文案经序列化后仍能识别为 denied 并挂出就地授权按钮", async () => {
    const h = await createHarness();
    h.runOverviewAnalysis.mockRejectedValueOnce(new Error(HOST_PERMISSION_HINT));

    await h.coordinator.trigger();

    const snap = h.coordinator.getSnapshot();
    expect(snap.phase).toBe("error");
    if (snap.phase === "error") {
      expect(snap.permissionOrigin).toBe("https://api.alpha.example/*");
    }
  });
});
