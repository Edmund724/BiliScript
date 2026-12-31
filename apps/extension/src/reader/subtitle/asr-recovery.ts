import { buildCanonicalVideoUrl, buildReaderModeUrl } from "@biliscript/core/bilibili/video-id-shared";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { activeById } from "@biliscript/reader/shared/active-host";
import { state } from "@biliscript/reader/state/page-state";
import { isReaderTranscribing } from "@biliscript/reader/state/transcribing";
import { confirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import { requestReaderManualAsr } from "../../asr/asr-trigger.js";
import {
  discardAsrRecovery, listAsrRecoveries, watchAsrRecoveries, type AsrRecoveryTask
} from "../../asr/recovery.js";
import { rememberSelectedTrack } from "../../ocr/tracks.js";
import { contentEventBus } from "../../shared/content-event-bus.js";
import { showSubtitleNotice } from "./notice.js";

export const ASR_RECOVERY_ID = "biliscript-reading-asr-recovery";

function matchesClip(task: AsrRecoveryTask) {
  const { site, bvid, cid } = state.clip;
  return task.site === site && task.bvid === bvid && task.cid === cid;
}

function title(task: AsrRecoveryTask) {
  return (task.title || "未命名视频") + (task.pageIndex > 1 ? ` · P${task.pageIndex}` : "");
}

function progress(task: AsrRecoveryTask) {
  return task.completedChunks ? `已保存 ${task.completedChunks} 片` : "尚未保存片段";
}

export function bindAsrRecoveries(partial: HTMLElement | null, refreshToolbar: () => void) {
  const panel = activeById(ASR_RECOVERY_ID);
  const partialDelete = partial?.querySelector<HTMLButtonElement>("[data-discard-asr]");
  if (!panel || !partialDelete) return null;
  let tasks: AsrRecoveryTask[] = [];
  let version = 0;
  let disposed = false;
  let pending = false;
  let switching = false;
  let rendered = "";
  let recheck: number | undefined;
  const current = () => tasks.find(matchesClip);
  const unavailable = () => switching || isReaderTranscribing() || state.clip.subtitleFetchState === "loading";

  async function runAction(task: AsrRecoveryTask, discard: boolean) {
    if (pending || disposed || !tasks.some(item => item.id === task.id)) return;
    const runId = state.clip.fetchRunId;
    const stillOnClip = () => !disposed && runId === state.clip.fetchRunId && matchesClip(task);
    if (!discard && (!stillOnClip() || unavailable())) return;
    pending = true;
    try {
      const approved = await confirmDialog(discard ? {
        title: "删除转写进度？",
        message: `删除《${title(task)}》的进度后，再次转写需要从头开始。`,
        confirmText: "删除", danger: true
      } : {
        title: "继续转写？",
        message: `${progress(task)}。将重新读取音频并复用匹配的片段。上次中断时未收到结果的请求可能再次计费。`,
        confirmText: "继续转写"
      });
      if (!approved || disposed || !tasks.some(item => item.id === task.id)) return;
      if (discard) {
        const previous = state.clip.asrPartial;
        await discardAsrRecovery(task.id);
        if (stillOnClip() && previous?.retryId && previous === state.clip.asrPartial) {
          state.clip.setAsrPartial({ message: previous.message, failedChunks: previous.failedChunks });
          refreshToolbar();
        }
      } else if (stillOnClip() && !unavailable()) {
        const outcome = await requestReaderManualAsr({
          runId, resumeId: task.id, isStillActive: stillOnClip, onError: showSubtitleNotice
        });
        if (outcome === "started") await rememberSelectedTrack(runId);
      }
    } catch (error) {
      if (!disposed) showSubtitleNotice(getErrorMessage(error, "无法更新转写进度，请重试。"));
    } finally {
      pending = false;
      if (!disposed) void refresh();
    }
  }

  const row = (task: AsrRecoveryTask, isCurrent: boolean) => {
    const doc = panel.ownerDocument;
    const node = doc.createElement("div");
    node.className = "biliscript-reading-asr-partial";
    const label = doc.createElement("span");
    node.append(label);
    const button = (text: string, discard: boolean) => {
      const action = doc.createElement("button");
      action.type = "button";
      action.className = "biliscript-reading-mini-btn" + (discard ? "" : " is-primary");
      action.textContent = text;
      action.setAttribute("aria-label", `${text}《${title(task)}》的转写`);
      action.disabled = isCurrent && unavailable();
      action.onclick = () => void runAction(task, discard);
      node.append(action);
    };
    if (isCurrent) {
      node.dataset.current = "true";
      label.textContent = `转写未完成 · ${progress(task)}`;
      button("继续", false);
    } else {
      const link = doc.createElement("a");
      link.href = buildReaderModeUrl(buildCanonicalVideoUrl(task.bvid, task.pageIndex, task.site));
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = title(task);
      label.append(link, " · " + progress(task));
    }
    button("删除", true);
    return node;
  };

  const render = (switchInFlight = switching) => {
    switching = switchInFlight;
    const here = current();
    const retryVisible = !partial?.hidden && Boolean(state.clip.asrPartial?.retryId);
    const signature = JSON.stringify([here?.id, retryVisible, unavailable(), tasks]);
    if (rendered === signature) return;
    rendered = signature;
    partialDelete.hidden = !here || !retryVisible;
    partialDelete.disabled = unavailable();
    const others = tasks.filter(item => item !== here);
    const expanded = panel.querySelector("details")?.open;
    panel.replaceChildren();
    if (here && !retryVisible) panel.append(row(here, true));
    if (others.length) {
      const details = panel.ownerDocument.createElement("details");
      const summary = panel.ownerDocument.createElement("summary");
      summary.textContent = `${here ? "其他" : ""}未完成转写（${others.length}）`;
      const list = panel.ownerDocument.createElement("section");
      details.append(summary, list);
      details.ontoggle = () => {
        list.replaceChildren(...(details.open ? others.map(task => row(task, false)) : []));
      };
      if (expanded) details.open = true;
      panel.append(details);
    }
    panel.hidden = !panel.childElementCount;
  };

  async function refresh() {
    const ticket = ++version;
    const latest = await listAsrRecoveries().catch(() => []);
    if (disposed || version !== ticket) return;
    tasks = latest.filter(item => !item.busy);
    window.clearTimeout(recheck);
    if (tasks.length !== latest.length) recheck = window.setTimeout(refresh, 90_000);
    render();
  }

  partialDelete.onclick = () => {
    const task = current();
    if (task) void runAction(task, true);
  };
  const stopWatching = watchAsrRecoveries(refresh);
  const stopSwitch = contentEventBus.on("clip:switch-settled", () => render());
  const stopClose = contentEventBus.on("reader:closed", () => {
    const details = panel.querySelector("details");
    if (details) details.open = false;
  });
  void refresh();
  return {
    render,
    dispose() {
      disposed = true;
      window.clearTimeout(recheck);
      stopWatching();
      stopSwitch();
      stopClose();
      partialDelete.onclick = null;
      partialDelete.hidden = panel.hidden = true;
      panel.replaceChildren();
    }
  };
}
