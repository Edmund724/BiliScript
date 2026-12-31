import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AsrRecoveryRequest, AsrRecoveryTask } from "../../apps/extension/src/asr/recovery-protocol.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import { resetModuleState } from "../setup.js";

const first: AsrRecoveryTask = {
  id: "first", site: "bilibili", bvid: "BV1mAam6tEL8", cid: "11", title: "第一讲",
  pageIndex: 1, completedChunks: 3, updatedAt: 100, busy: false
};
const second: AsrRecoveryTask = {
  ...first, id: "second", cid: "12", title: "第二讲", pageIndex: 2, completedChunks: 8
};
let dispose: (() => void) | undefined;

async function mount(tasks: AsrRecoveryTask[]) {
  const saved = new Map(tasks.map(task => [task.id, task]));
  const host = installMinimalChromeHost({
    preserveExisting: true,
    replyStyle: "both",
    fallback: { ok: false },
    replies: {
      "subtitle-cache": ({ op, request }: { op: string; request: AsrRecoveryRequest }) => {
        if (op !== "asr-recovery") return { ok: false };
        if (request.action === "discard") saved.delete(request.id);
        return { ok: true, handled: true, recovery: { tasks: Array.from(saved.values()) } };
      }
    }
  });
  const { clipState } = await import("@biliscript/reader/state/page-state");
  const tab = await import("../../apps/extension/src/reader/subtitle/tab-ui.js");
  const { ASR_RECOVERY_ID } = await import("../../apps/extension/src/reader/subtitle/asr-recovery.js");
  clipState.setSite(first.site);
  clipState.setBvid(first.bvid);
  clipState.setCid(first.cid);
  clipState.setSubtitleFetchState("empty");
  document.body.innerHTML = `<div id="biliscript-reading-view" class="open">${tab.buildSubtitleTabBodyHtml()}</div>`;
  tab.bindSubtitleTabEvents();
  dispose = tab.unbindSubtitleTabEvents;
  const panel = document.getElementById(ASR_RECOVERY_ID);
  if (!panel) throw new Error("未找到转写恢复入口");
  await vi.waitFor(() => expect(panel.hidden).toBe(false));
  return { panel, clipState, saved, tab, host };
}

function click(selector: string) {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`未找到控件 ${selector}`);
  el.click();
}

beforeEach(() => resetModuleState());

afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("字幕页恢复未完成转写", () => {
  it("任务不再忙碌且未收到通知时，重新核对后提供继续入口", async () => {
    vi.useFakeTimers();
    const { panel, saved } = await mount([{ ...first, busy: true }, second]);
    expect(panel.querySelector("[data-current]")).toBeNull();
    saved.set(first.id, first);
    await vi.runOnlyPendingTimersAsync();
    expect(panel.querySelector("[data-current]")?.textContent).toContain("已保存 3 片");
  });

  it("只展开当前分 P 的可用进度，其他分 P 按需打开，正在处理的任务不显示", async () => {
    const { panel, saved } = await mount([first, second, { ...first, id: "busy", cid: "13", busy: true }]);
    expect(panel.textContent).toContain("已保存 3 片");
    expect(panel.textContent).toContain("其他未完成转写（1）");
    expect(panel.querySelector("a")).toBeNull();
    click("summary");
    await vi.waitFor(() => expect(panel.querySelector("a")?.href).toBe(
      "https://www.bilibili.com/video/BV1mAam6tEL8/?p=2&biliscript_reader=1"
    ));
    expect(panel.querySelector("a")?.target).toBe("_blank");
    click("details button");
    click(".confirm-dialog-confirm");
    await vi.waitFor(() => expect(panel.querySelector("summary")).toBeNull());
    expect(Array.from(saved.keys())).toEqual(["first", "busy"]);
  });

  it("侧栏重开后等手动确认再向视频页发送原任务的继续请求", async () => {
    const yt = { ...first, site: "youtube" as const, bvid: "AbCdEfGhI12" };
    const { clipState, tab } = await mount([yt]);
    clipState.setSite(yt.site);
    clipState.setBvid(yt.bvid);
    const sent: string[] = [];
    vi.stubGlobal("__BILISCRIPT_SIDE_PANEL_BRIDGE__", {
      getVideoUrl: () => "https://www.youtube.com/watch?v=AbCdEfGhI12",
      async fetchSubtitles(request: { resumeAsrId: string }) {
        sent.push(request.resumeAsrId);
        return { subtitleFetchState: "ready" };
      }
    });
    tab.renderReadingSubtitleTrackPicker();
    click('[data-current] .is-primary');
    expect(sent).toEqual([]);
    click(".confirm-dialog-confirm");
    await vi.waitFor(() => expect(sent).toEqual([yt.id]));
  });

  it("继续前告知重复计费风险，确认时已切换分 P 则不再发起原任务", async () => {
    const { clipState, tab, host, panel } = await mount([first, second]);
    click('[data-current] .is-primary');
    expect(document.querySelector(".confirm-dialog-message")?.textContent).toContain("再次计费");
    clipState.setCid(second.cid);
    tab.renderReadingSubtitleTrackPicker();
    click(".confirm-dialog-confirm");
    await vi.waitFor(() => expect(document.querySelector(".confirm-dialog-message")).toBeNull());
    expect(panel.textContent).toContain("已保存 8 片");
    expect(host.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "get-settings" }), expect.anything());
  });

  it("当前会话已有失败片段重试时保留单个入口，删除后仍提示字幕不完整", async () => {
    const { clipState, tab, panel, saved } = await mount([first]);
    clipState.setAsrPartial({ message: "转写不完整。", failedChunks: 2, retryId: "partial" });
    tab.renderReadingSubtitleTrackPicker();
    expect(panel.hidden).toBe(true);
    expect(document.querySelector('[data-subtitle-action="retry-asr"]')?.closest("[hidden]")).toBeNull();
    click("[data-discard-asr]");
    click(".confirm-dialog-confirm");
    await vi.waitFor(() => expect(clipState.asrPartial).toEqual({ message: "转写不完整。", failedChunks: 2 }));
    expect(saved.size).toBe(0);
    expect(document.querySelector('[data-subtitle-action="retry-asr"]')?.closest("[hidden]")).not.toBeNull();
  });
});
