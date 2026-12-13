import { confirmDialog, dismissConfirmDialog } from "../ui/confirm-dialog.js";
import { resolveOverviewConfigFromSettings } from "@biliscript/core/shared/overview-sections";
import { isElementNode } from "../shared/cross-doc.js";
import { clipState, state } from "../core/state.js";
import type { ReaderEvent } from "../host/contracts.js";
import type { ReadingPanelContext } from "./mount.js";
import { overviewResultPhase } from "./overview-coordinator.js";
import { buildChapterSkeletonSectionHtml, buildGeneratingStrip, buildPartialStrip, buildResultSectionsHtml, resolveZeroTokenChapterSkeleton, onReadingOverviewKeyDown } from "./overview-ui.js";
import { openReaderQuote } from "./quote-share-modal.js";

export function mountOverview(root: HTMLElement, context: ReadingPanelContext) {
  const { client, snapshot, clipKey, session, report } = context;
  const active = snapshot.activeTasks.find(task => task.kind === "overview");
  let requestId = active?.requestId;
  let preparingAsr = false;
  let prepareSeq = 0;
  let forceRefresh = Boolean(snapshot.overview);
  let confirming = false;
  session.track(() => {
    if (confirming) dismissConfirmDialog();
  });
  let progress = active?.progress ?? "";
  let text = active?.partialText ?? "";
  const body = root.ownerDocument.createElement("div");
  body.className = "biliscript-reading-overview";
  root.append(body);

  const preview = body.ownerDocument.createElement("p");
  function updatePreview() {
    if (!requestId || !text || text === preview.textContent) return;
    preview.textContent = text;
    if (!preview.parentNode) body.append(preview);
  }

  function render(): void {
    const analysis = snapshot.overview;
    const skeleton = resolveZeroTokenChapterSkeleton("milliseconds");
    const { sections } = resolveOverviewConfigFromSettings(state.settings);
    const busy = Boolean(requestId || preparingAsr);
    const strip = busy ? buildGeneratingStrip({ stripText: progress }) : "";
    const phase = busy ? "generating" : analysis ? overviewResultPhase(analysis) : "idle";
    body.innerHTML = strip + (analysis && phase !== "idle"
      ? (phase === "partial" ? buildPartialStrip({ analysis }) : "") +
        buildResultSectionsHtml({ analysis, phase, sections, aiChapters: !skeleton })
      : (skeleton ? buildChapterSkeletonSectionHtml(skeleton) : "") +
        (busy ? "" : '<button type="button" data-overview-action="generate">生成概览</button>'));
    if (requestId && preview.textContent) body.append(preview);
    updatePreview();
    if (context.options.supportsExport === false) {
      body.querySelectorAll('[data-overview-action="share-quote"]').forEach(button => button.remove());
    }
    if (!client.capabilities.hasEmbeddedPlayer) {
      for (const chapter of body.querySelectorAll<HTMLElement>(".biliscript-reading-ov-chapter")) {
        const label = body.ownerDocument.createElement("span");
        label.className = "biliscript-reader-jump";
        label.textContent = context.jumpLabel;
        chapter.querySelector(".biliscript-reading-ov-chapter-copy")?.append(label);
        if (!context.options.copyTimestamp) continue;
        const seconds = Number(chapter.dataset.seconds);
        const reveal = context.options.supportsSeek === false ? "" :
          `<button type="button" data-overview-action="reveal" data-seconds="${seconds}">定位字幕</button>`;
        chapter.insertAdjacentHTML("afterend", `
          <div class="biliscript-reader-actions">
            ${reveal}
            <button type="button" data-overview-action="copy-timestamp" data-seconds="${seconds}">复制时间链接</button>
          </div>`);
      }
    }
  }
  function startOverviewTask(costConfirmed: boolean) {
    const id = crypto.randomUUID();
    requestId = id;
    text = progress = preview.textContent = "";
    render();
    void client.host.startTask({
      kind: "overview", clipKey, requestId: id, forceRefresh, costConfirmed,
      sections: resolveOverviewConfigFromSettings(state.settings).sections
    }).catch(error => {
      if (session.disposed || id !== requestId) return;
      requestId = undefined;
      report(error);
      render();
    });
  }

  function generate(costConfirmed: boolean) {
    if (
      clipState.subtitleBody.length > 0 ||
      snapshot.asrEligible !== true ||
      context.options.supportsAsr === false
    ) {
      startOverviewTask(costConfirmed);
      return;
    }
    const seq = ++prepareSeq;
    preparingAsr = true;
    text = preview.textContent = "";
    progress = "正在准备语音转写…";
    render();
    void context.ensureSubtitlesForAiAction({
      onProgress: (message) => {
        if (session.disposed || seq !== prepareSeq) return;
        progress = message;
        render();
      },
      isCancelled: () => seq !== prepareSeq
    }).then(result => {
      if (session.disposed || seq !== prepareSeq) return;
      preparingAsr = false;
      if (!result.ok) {
        progress = "";
        if (result.error && !result.reported) report(result.error, "asr");
        render();
        return;
      }
      startOverviewTask(costConfirmed);
    });
  }

  render();
  if (client.capabilities.supportsShortcuts) {
    body.addEventListener("keydown", onReadingOverviewKeyDown, { signal: session.signal });
  }
  body.addEventListener("click", (event) => {
    if (!isElementNode(event.target)) return;
    const target = event.target.closest<HTMLElement>("[data-overview-action], [data-seconds]");
    if (!target) return;
    const action = target.dataset.overviewAction;
    if (action === "share-quote") {
      openReaderQuote(target.dataset.quote ?? "", client, clipKey, target);
    } else if (action === "copy-timestamp") {
      void context.options.copyTimestamp?.(Number(target.dataset.seconds)).catch(report);
    } else if (action === "reveal") {
      if (!context.reveal(Number(target.dataset.seconds))) report("此处没有对应字幕，请选择其他章节。");
    } else if (action === "copy-quote") {
      void client.host.exportArtifact({
        kind: "note", clipKey, fileName: "金句.md", markdown: target.dataset.quote ?? "", mode: "clipboard"
      }).then(result => {
        if (!result.ok && !result.cancelled) report(result.error);
      }).catch(report);
    } else if (action === "cancel" && (requestId || preparingAsr)) {
      if (preparingAsr) {
        prepareSeq += 1;
        preparingAsr = false;
        progress = "";
        render();
        void context.cancelActiveAsr().catch(report);
      } else if (requestId) {
        void client.host.cancelTask({ clipKey, requestId }).catch(report);
      }
    } else if (!action) {
      void context.seek(Number(target.dataset.seconds));
    } else if (context.options.openAiSetup) {
      context.options.openAiSetup();
    } else if (!requestId && !preparingAsr) {
      forceRefresh = action !== "generate";
      generate(false);
    }
  }, { signal: session.signal });
  return {
    applySettings: render,
    handle(event: ReaderEvent) {
      if (!("requestId" in event) || event.requestId !== requestId) return;
      if (event.type === "progress") progress = event.message;
      else if (event.type === "overview-delta") {
        text += event.text;
        updatePreview();
        return;
      } else if (event.type === "failed" && event.error.startsWith("费用确认：")) {
        confirming = true;
        void confirmDialog({ message: event.error, confirmText: "确认本次生成" }).then(ok => {
          confirming = false;
          if (session.disposed || event.requestId !== requestId) return;
          requestId = undefined;
          if (ok) generate(true);
          else render();
        });
        return;
      } else {
        if (event.type === "overview-ready") snapshot.overview = event.analysis;
        if (event.type === "failed") report(event.error);
        requestId = undefined;
      }
      render();
    }
  };
}
