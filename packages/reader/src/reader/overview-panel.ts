import { resolveOverviewConfigFromSettings } from "@biliscript/core/shared/overview-sections";
import { isElementNode } from "../shared/cross-doc.js";
import { state } from "../core/state.js";
import type { ReaderEvent } from "../host/contracts.js";
import type { ReadingPanelContext } from "./mount.js";
import { overviewResultPhase } from "./overview-coordinator.js";
import { buildChapterSkeletonSectionHtml, buildGeneratingStrip, buildPartialStrip, buildResultSectionsHtml, resolveZeroTokenChapterSkeleton, onReadingOverviewKeyDown } from "./overview-ui.js";
import { openReaderQuote } from "./quote-share-modal.js";

export function mountOverview(root: HTMLElement, context: ReadingPanelContext) {
  const { client, snapshot, clipKey, session, report } = context;
  const active = snapshot.activeTasks.find(task => task.kind === "overview");
  let requestId = active?.requestId;
  let progress = active?.progress ?? "";
  let text = active?.partialText ?? "";
  const body = root.ownerDocument.createElement("div");
  body.className = "biliscript-reading-overview";
  root.append(body);

  function render(): void {
    const analysis = snapshot.overview;
    const skeleton = resolveZeroTokenChapterSkeleton();
    const { sections } = resolveOverviewConfigFromSettings(state.settings);
    const strip = requestId ? buildGeneratingStrip({ stripText: progress }) : "";
    const phase = requestId ? "generating" : analysis ? overviewResultPhase(analysis) : "idle";
    body.innerHTML = strip + (analysis && phase !== "idle"
      ? (phase === "partial" ? buildPartialStrip({ analysis }) : "") +
        buildResultSectionsHtml({ analysis, phase, sections, aiChapters: !skeleton })
      : (skeleton ? buildChapterSkeletonSectionHtml(skeleton) : "") +
        (requestId ? "" : '<button type="button" data-overview-action="generate">生成概览</button>'));
    if (text && requestId) {
      const partial = body.ownerDocument.createElement("p");
      partial.textContent = text;
      body.append(partial);
    }
    if (!client.capabilities.hasEmbeddedPlayer) {
      for (const chapter of body.querySelectorAll(".biliscript-reading-ov-chapter-copy")) {
        const label = body.ownerDocument.createElement("span");
        label.className = "biliscript-reader-jump";
        label.textContent = context.jumpLabel;
        chapter.append(label);
      }
    }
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
    } else if (action === "copy-quote") {
      void client.host.exportArtifact({
        kind: "note", clipKey, fileName: "金句.md", markdown: target.dataset.quote ?? "", mode: "clipboard"
      }).then(result => {
        if (!result.ok && !result.cancelled) report(result.error);
      }).catch(report);
    } else if (action === "cancel" && requestId) {
      void client.host.cancelTask({ clipKey, requestId }).catch(report);
    } else if (!action) {
      void context.seek(Number(target.dataset.seconds));
    } else if (context.options.openAiSetup) {
      context.options.openAiSetup();
    } else if (!requestId) {
      const id = crypto.randomUUID();
      requestId = id;
      text = progress = "";
      render();
      void client.host.startTask({
        kind: "overview", clipKey, requestId: id, forceRefresh: action !== "generate",
        sections: resolveOverviewConfigFromSettings(state.settings).sections
      }).catch(error => {
        if (session.disposed || id !== requestId) return;
        requestId = undefined;
        report(error);
        render();
      });
    }
  }, { signal: session.signal });
  return {
    applySettings: render,
    handle(event: ReaderEvent) {
      if (!("requestId" in event) || event.requestId !== requestId) return;
      if (event.type === "progress") progress = event.message;
      else if (event.type === "overview-delta") text += event.text;
      else {
        if (event.type === "overview-ready") snapshot.overview = event.analysis;
        if (event.type === "failed") report(event.error);
        requestId = undefined;
      }
      render();
    }
  };
}
