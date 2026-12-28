import { formatClock } from "@biliscript/core/shared/clock-text";
import { resolveSubtitleTrackOrigin } from "@biliscript/core/subtitle/selection";
import { isLocalSubtitleOrigin, subtitleSourceKey, trackIdentity } from "@biliscript/core/subtitle/source-key";
import { clipState } from "@biliscript/reader/state/page-state";
import { mountPanelModalShell } from "@biliscript/reader/ui/focus-scope";
import { jumpReadingTarget } from "../reader/sync.js";
import { contentEventBus } from "../shared/content-event-bus.js";
import { clearOcrNotice, ocrState } from "./task.js";

export function editLocalSubtitle(trigger: HTMLElement, rescan: (range: { from: number; to: number }) => void) {
  const { bvid, cid, fetchRunId, rawSubtitleBody: raw, selectedSubtitleId, selectedSubtitleUrl, selectedSubtitleLang } = clipState;
  const selectedTrack = clipState.subtitles.find(track => track.id === selectedSubtitleId);
  const origin = selectedTrack?.origin ??
    resolveSubtitleTrackOrigin({ id: selectedSubtitleId, subtitleUrl: selectedSubtitleUrl, lan: selectedSubtitleLang });
  const local = isLocalSubtitleOrigin(origin);
  const index = Number(trigger.closest<HTMLElement>("[data-subtitle-index]")?.dataset.subtitleIndex);
  const item = clipState.subtitleBody[index];
  if (!item || (!local && !selectedSubtitleId)) return;
  const displayBody = clipState.subtitleBody;
  const baseBody = local ? raw : displayBody;
  const lines = local
    ? origin === "ocr"
      ? raw.filter(line => line.to > item.from && line.from < item.to)
      : raw.slice(index, index + 1)
    : [item];
  const focus = lines.find(line => line.ocrUncertain) ?? lines[0];
  if (!focus) return;
  const current = () => clipState.fetchRunId === fetchRunId && clipState.rawSubtitleBody === raw &&
    clipState.selectedSubtitleId === selectedSubtitleId && !ocrState().active;
  let saving = false;
  const close = () => {
    unsubscribe();
    shell.dispose();
  };
  const cancel = () => { if (!saving) close(); };
  const shell = mountPanelModalShell({
    hostClassName: "confirm-dialog-host",
    dialogSelector: ".confirm-dialog",
    trigger,
    returnFocus: trigger,
    closeOnSettingsHidden: false,
    onRequestDismiss: cancel,
    onForceDismiss: close,
    html: `
      <div class="confirm-dialog-mask"></div>
      <section class="confirm-dialog biliscript-subtitle-editor" role="dialog" aria-modal="true" aria-label="编辑字幕" tabindex="-1">
        <h2 class="confirm-dialog-title">编辑字幕</h2>
        <div class="confirm-dialog-message"></div>
        <footer class="confirm-dialog-foot">
          <button type="button" class="confirm-dialog-cancel">取消</button>
          <button type="button" class="confirm-dialog-confirm">保存</button>
        </footer>
      </section>`
  });
  const unsubscribe = contentEventBus.on("clip:switch-start", close);
  const { host } = shell;
  const doc = host.ownerDocument;
  const fields = host.querySelector<HTMLElement>(".confirm-dialog-message");
  const save = host.querySelector<HTMLButtonElement>(".confirm-dialog-confirm");
  const mask = host.querySelector<HTMLElement>(".confirm-dialog-mask");
  const dismiss = host.querySelector<HTMLButtonElement>(".confirm-dialog-cancel");
  if (!fields || !save || !mask || !dismiss) return close();
  mask.onclick = cancel;
  dismiss.onclick = cancel;
  const inputs = new Map<typeof focus, HTMLTextAreaElement>();
  for (const line of lines) {
    const row = doc.createElement("div");
    row.className = "biliscript-ocr-row";
    const time = doc.createElement("button");
    time.type = "button";
    time.textContent = formatClock(line.from) + " – " + formatClock(line.to);
    time.title = "跳转到这句字幕";
    time.onclick = () => { if (current()) void jumpReadingTarget(line.from); };
    row.append(time);
    const input = doc.createElement("textarea");
    input.rows = 3;
    input.value = line.content;
    input.setAttribute("aria-label", time.textContent + " 字幕");
    inputs.set(line, input);
    if (line.ocrUncertain && origin === "ocr") {
      const review = doc.createElement("button");
      review.type = "button";
      review.textContent = "框选识别";
      review.onclick = () => {
        if (saving || !current()) return;
        close();
        rescan({ from: line.from, to: line.to });
      };
      row.append(review);
    }
    if (baseBody.length > 1) {
      const remove = doc.createElement("button");
      remove.type = "button";
      remove.textContent = "删除";
      remove.onclick = () => {
        input.disabled = !input.disabled;
        remove.textContent = input.disabled ? "恢复" : "删除";
      };
      row.append(remove);
    }
    fields.append(row, input);
    if (line.speechReview) {
      const { picture, speech } = line.speechReview;
      const showSource = (label: string, content: string) => {
        const source = doc.createElement("div");
        source.className = "biliscript-ocr-row";
        const original = doc.createElement("span");
        original.textContent = label + "　" + content;
        const use = doc.createElement("button");
        use.type = "button";
        use.textContent = "采用" + label;
        use.onclick = () => {
          if (input.disabled) return;
          input.value = content;
          input.focus();
        };
        source.append(original, use);
        fields.append(source);
      };
      if (picture) showSource("画面", picture);
      showSource("语音", speech);
    }
  }
  const error = doc.createElement("div");
  error.setAttribute("role", "alert");
  fields.append(error);
  save.onclick = async () => {
    if (saving) return;
    if (!current()) {
      error.textContent = "字幕轨已变化，请关闭后重新编辑。";
      return;
    }
    const body = baseBody.flatMap(line => {
      const input = inputs.get(line);
      if (!input) return [line];
      if (input.disabled) return [];
      const content = input.value.trim();
      const review = line.speechReview;
      if (content === line.content && !(line === focus && line.ocrUncertain) && (!review || review.confirmed)) return [line];
      return [{ from: line.from, to: line.to, content, ...(review ? { speechReview: { ...review, confirmed: true } } : {}) }];
    });
    if (!body.length || body.some(line => !line.content)) {
      error.textContent = "请至少保留一条字幕，正文不能为空。";
      return;
    }
    if (body.length === baseBody.length && body.every((line, i) => line === baseBody[i])) return close();
    saving = true;
    save.disabled = true;
    dismiss.disabled = true;
    save.setAttribute("aria-busy", "true");
    fields.inert = true;
    const trackChangedError = new Error("字幕轨已变化");
    try {
      const { saveLocalTrack } = await import("./tracks.js");
      if (!current()) throw trackChangedError;
      const saveOrigin = local ? origin : "manual";
      await saveLocalTrack({
        bvid,
        cid,
        origin: saveOrigin,
        edited: true,
        body,
        select: true,
        remember: true,
        ...(saveOrigin === "manual"
          ? {
              lang: selectedTrack?.lan || selectedSubtitleLang || "",
              ...(local
                ? {}
                : { sourceKey: subtitleSourceKey(trackIdentity(selectedSubtitleId, selectedSubtitleUrl, selectedSubtitleLang)) })
            }
          : {})
      });
      clearOcrNotice();
      close();
    } catch (err) {
      saving = false;
      fields.inert = false;
      save.disabled = false;
      dismiss.disabled = false;
      save.removeAttribute("aria-busy");
      error.textContent = err === trackChangedError
        ? "字幕轨已变化，请关闭后重新编辑。"
        : "字幕保存失败，请检查本机存储空间后重试。";
    }
  };
  host.onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      save.click();
    }
    event.stopPropagation();
  };
  void jumpReadingTarget(focus.from);
  inputs.get(focus)?.focus();
}
