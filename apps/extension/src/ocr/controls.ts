import { formatClock } from "@biliscript/core/shared/clock-text";
import { BUILTIN_OFFLINE_ASR_MODEL_ID } from "@biliscript/core/settings/offline-asr-model";
import type { ReviewMode } from "@biliscript/core/subtitle/speech-review";
import { validateSubtitleByDuration } from "@biliscript/core/subtitle/duration-validation";
import { activeById } from "@biliscript/reader/shared/active-host";
import { state } from "@biliscript/reader/state/page-state";
import { isReadingSubtitleBodyVisible } from "@biliscript/reader/state/tab-state";
import { isReaderTranscribing } from "@biliscript/reader/state/transcribing";
import { confirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import { closeAllCustomSelects } from "@biliscript/reader/ui/custom-select";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { getOfflineModelSpec, OCR_MODEL_ID } from "../asr/offline-model-registry.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { jumpReadingTarget } from "../reader/sync.js";
import { showSubtitleNotice } from "../reader/subtitle/notice.js";
import { parseSrt } from "../subtitle/srt.js";
import { mountOcrModelPanel } from "./model-panel.js";
import { editLocalSubtitle } from "./subtitle-editor.js";
import { answerOcr, clearOcrNotice, canUseLocalTracks, canImportLocalSubtitle, canReviewSpeech, cancelOcr, ocrState, startOcr, watchOcr } from "./task.js";
import type { OcrChoice, OcrRegion, OcrTarget } from "./protocol.js";

let modelPanel: ReturnType<typeof mountOcrModelPanel> | undefined;
let modelHost: HTMLElement | undefined;
const localNotice = "字幕存于本机。概览和翻译可能按设置向 AI 服务发送文字。";

function button(host: HTMLElement, text: string, click: () => void) {
  const node = host.ownerDocument.createElement("button");
  node.type = "button";
  node.className = "biliscript-reading-mini-btn";
  node.textContent = text;
  node.onclick = click;
  host.append(node);
  return node;
}

function dismissButton(host: HTMLElement) {
  const node = host.ownerDocument.createElement("button");
  node.type = "button";
  node.className = "biliscript-ocr-dismiss";
  node.title = "关闭";
  node.setAttribute("aria-label", "关闭");
  node.innerHTML = renderUiIcon("close", { size: 15 });
  node.onclick = clearOcrNotice;
  host.append(node);
  return node;
}

function formatModelEstimate(modelId: string): string {
  const spec = getOfflineModelSpec(modelId);
  if (!spec) return "";
  return modelId === OCR_MODEL_ID
    ? `约 ${(spec.totalBytes / 1_000_000).toFixed(1)} MB`
    : `约 ${Math.round(spec.totalBytes / (1024 * 1024))} MB`;
}

async function requestScan(target: OcrTarget) {
  if (!canUseLocalTracks()) return;
  const { bvid, cid } = state.clip;
  if (typeof target === "string" && !state.settings.ocrEnabled) {
    const consent = await confirmDialog({
      title: "优先识别画面字幕",
      message: "将「画面字幕优先级」设为优先识别画面字幕：无字幕视频会按需在本机识别。首次需下载约 6.3 MB 模型，扫描可能额外读取整个分 P 的视频流（最高 720p）。画面留在本机，文字沿用自动概览等 AI 设置。设置会同步，每台设备单独下载。",
      confirmText: "开启识别"
    });
    if (!consent) return;
    const saved = await sendRuntimeMessage({ type: "save-settings", settings: { ocrEnabled: true } });
    if (!saved.ok) throw new Error("未能保存画面字幕设置");
    state.patchSettings({ ocrEnabled: true });
  }
  if (state.clip.bvid === bvid && state.clip.cid === cid && canUseLocalTracks()) await startOcr(true, target);
}

function launch(target: OcrTarget = "detect") {
  closeAllCustomSelects();
  void requestScan(target).catch(() => showSubtitleNotice("画面识别未能启动，请刷新视频页后重试。"));
}

export function reviewLocalLine(marker: HTMLElement) {
  if (ocrState().active || isReaderTranscribing()) {
    showSubtitleNotice("字幕识别中，请等待完成或取消后再编辑。");
    return;
  }
  editLocalSubtitle(marker, launch);
}

function pickSrt(doc: Document) {
  const { bvid, cid, fetchRunId, selectedSubtitleId } = state.clip;
  const current = () => state.clip.bvid === bvid && state.clip.cid === cid && state.clip.fetchRunId === fetchRunId &&
    state.clip.selectedSubtitleId === selectedSubtitleId && canImportLocalSubtitle() && !ocrState().active && !isReaderTranscribing();
  const input = doc.createElement("input");
  input.type = "file";
  input.accept = ".srt";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file || !current()) return;
    if (!/\.srt$/i.test(file.name) || file.size > 5 * 1024 * 1024) {
      showSubtitleNotice("请选择不超过 5 MB 的 .srt 字幕文件。");
      return;
    }
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (!current()) return;
      const body = parseSrt(text);
      const check = validateSubtitleByDuration(body, state.clip.videoDuration);
      if (check.reason === "too-long") {
        showSubtitleNotice("SRT 时间轴超出当前视频时长，请核对分 P 和字幕文件。");
        return;
      }
      const replace = state.clip.subtitles.some(track => track.origin === "srt");
      const confirmed = await confirmDialog({
        title: replace ? "替换本地 SRT 字幕？" : "导入本地 SRT 字幕？",
        message: "共 " + body.length + " 条字幕。" + (replace ? "当前分 P 的旧 SRT 和校对内容将被覆盖。" : "") +
          localNotice,
        confirmText: replace ? "替换" : "导入"
      });
      if (!confirmed) return;
      const { saveLocalTrack } = await import("./tracks.js");
      if (!current()) return;
      await saveLocalTrack({ origin: "srt", bvid, cid, body, select: true, remember: true });
      clearOcrNotice();
    } catch (error) {
      if (current()) showSubtitleNotice(error instanceof Error && error.message.startsWith("SRT ")
        ? error.message : "SRT 导入失败，请检查文件是否为 UTF-8 编码及本机存储空间。");
    }
  };
  closeAllCustomSelects();
  input.click();
}

const actions = { gaps: "语音补缺", proofread: "全文校对" };

async function requestReview(mode: ReviewMode) {
  closeAllCustomSelects();
  if (!canReviewSpeech()) return;
  const { rawSubtitleBody, selectedSubtitleId, subtitles } = state.clip;
  const replace = subtitles.some(track => track.origin === "fusion");
  const scope = mode === "gaps" ? "核对空缺和存疑句。" : "核对整条音轨。";
  const consent = await confirmDialog({
    title: actions[mode],
    message: scope + "本机转写，保留画面原轨，改字需确认。" +
      (replace ? "将替换“画面＋语音”及其修改。" : "") + localNotice,
    confirmText: replace ? "重新生成" : "开始"
  });
  if (consent && rawSubtitleBody === state.clip.rawSubtitleBody && selectedSubtitleId === state.clip.selectedSubtitleId) {
    try {
      await startOcr(true, mode);
    } catch {
      showSubtitleNotice(actions[mode] + "未能启动，请刷新视频页后重试。");
    }
  }
}

export function renderLocalTrackControls(container: HTMLElement) {
  container.replaceChildren();
  const { phase, active } = ocrState();
  const empty = container.id === "biliscript-reading-ocr-empty";
  const canImport = canImportLocalSubtitle();
  container.hidden = !canImport || (empty && active);
  if (container.hidden) return;
  const localOps = canUseLocalTracks();
  if (!empty && localOps && canReviewSpeech()) {
    for (const mode of ["gaps", "proofread"] as const) {
      button(container, actions[mode], () => { void requestReview(mode); }).disabled = active || isReaderTranscribing();
    }
  }
  if (localOps && (!empty || phase.kind === "idle")) {
    const exists = state.clip.subtitles.some(track => track.origin === "ocr");
    const control = button(container, exists ? "重新识别画面字幕" : "识别画面字幕", () => launch());
    control.disabled = active;
  }
  button(container, "导入 SRT", () => pickSrt(container.ownerDocument)).disabled = active || isReaderTranscribing();
}

function showChoice(host: HTMLElement, choice: OcrChoice) {
  const doc = host.ownerDocument;
  let index = 0;
  let region: OcrRegion | undefined;
  const area = doc.createElement("div");
  area.className = "biliscript-ocr-frame";
  const image = doc.createElement("img");
  image.draggable = false;
  image.alt = "请在预览画面上拖动，框选中文字幕";
  image.src = choice.images[0] ?? "";
  const outline = doc.createElement("span");
  outline.hidden = true;
  area.append(image, outline);
  const tools = doc.createElement("div");
  tools.className = "biliscript-ocr-row";
  host.append(area, tools);
  button(tools, "换一帧", () => {
    index = (index + 1) % choice.images.length;
    image.src = choice.images[index] ?? "";
  });
  button(tools, "这段没有对白字幕", () => answerOcr(null));
  const accept = button(tools, "按选区识别", () => {
    if (region) answerOcr(region);
  });
  accept.classList.add("is-primary");
  accept.disabled = true;
  let anchor: {x: number; y: number} | undefined;
  const point = (event: PointerEvent) => {
    const rect = area.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
    };
  };
  area.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    area.setPointerCapture(event.pointerId);
    anchor = point(event);
    region = undefined;
    outline.hidden = true;
    accept.disabled = true;
  };
  area.onpointermove = event => {
    if (!anchor || !area.hasPointerCapture(event.pointerId)) return;
    const p = point(event);
    const x = Math.min(anchor.x, p.x), y = Math.min(anchor.y, p.y);
    const width = Math.abs(anchor.x - p.x), height = Math.abs(anchor.y - p.y);
    region = { x, y, width, height };
    Object.assign(outline.style, {
      left: x * 100 + "%", top: y * 100 + "%", width: width * 100 + "%", height: height * 100 + "%"
    });
    outline.hidden = false;
    accept.disabled = width * area.clientWidth < 5 || height * area.clientHeight < 3;
  };
  area.onlostpointercapture = () => { anchor = undefined; };
}

export function renderOcrTask(container: HTMLElement) {
  const { phase, active, preview, mode } = ocrState();
  const doc = container.ownerDocument;
  container.classList.toggle("biliscript-ocr-pending", active && !state.clip.subtitleBody.length);
  const missingKey = phase.kind === "missing"
    ? "ocr"
    : phase.kind === "speech" && phase.status === "missing"
      ? `speech:${phase.mode}`
      : null;
  if (missingKey && modelHost?.parentElement === container && modelHost.dataset.missingKey === missingKey) return;
  if (phase.kind === "progress" && updateProgress(container, phase)) {
    if (preview) appendPreview(container, preview);
    return;
  }
  modelPanel?.dispose();
  modelPanel = undefined;
  modelHost = undefined;
  container.replaceChildren();
  container.hidden = phase.kind === "idle";
  if (container.hidden) return;
  const row = doc.createElement("div");
  row.className = "biliscript-ocr-row";
  const title = doc.createElement("span");
  title.setAttribute("role", "status");
  row.append(title);
  container.append(row);
  if (active && phase.kind !== "saving") button(row, "取消", cancelOcr).className = "biliscript-ocr-cancel";
  switch (phase.kind) {
    case "speech": {
      const action = actions[phase.mode];
      if (phase.status === "missing") {
        const reviewMode = phase.mode;
        const { bvid, cid, selectedSubtitleId, rawSubtitleBody } = state.clip;
        const startReviewAfterReady = () => {
          if (
            state.clip.bvid === bvid &&
            state.clip.cid === cid &&
            state.clip.selectedSubtitleId === selectedSubtitleId &&
            state.clip.rawSubtitleBody === rawSubtitleBody &&
            canReviewSpeech()
          ) {
            void startOcr(true, reviewMode).catch(() => showSubtitleNotice(action + "未能启动，请刷新视频页后重试。"));
          }
        };
        row.classList.add("biliscript-ocr-missing-head");
        const titleGroup = doc.createElement("div");
        titleGroup.className = "biliscript-ocr-title-group";
        title.className = "biliscript-ocr-title";
        title.textContent = "下载本机语音模型";
        titleGroup.append(title);
        const estimate = formatModelEstimate(BUILTIN_OFFLINE_ASR_MODEL_ID);
        if (estimate) {
          const size = doc.createElement("span");
          size.className = "biliscript-ocr-size";
          size.textContent = estimate;
          titleGroup.append(size);
        }
        row.replaceChildren(titleGroup);
        dismissButton(row);
        modelHost = doc.createElement("div");
        modelHost.dataset.missingKey = `speech:${reviewMode}`;
        container.append(modelHost);
        modelPanel = mountOcrModelPanel(modelHost, BUILTIN_OFFLINE_ASR_MODEL_ID, {
          layout: "compact",
          primaryActionLabel: "下载并" + action,
          readyActionLabel: "开始" + action,
          onReadyAction: startReviewAfterReady,
          onDownloadReady: startReviewAfterReady
        });
        return;
      } else if (phase.status === "saved") {
        title.textContent = "已生成“画面＋语音”，点标记查看原文。";
      } else if (phase.status === "unchanged") {
        title.textContent = "没有可补充或校对的内容。";
      } else {
        title.textContent = phase.status === "cancelled" ? action + "已取消" :
          phase.status === "failed" && phase.error ? action + "失败：" + phase.error :
          action + "失败，请检查音轨和本机存储空间后重试。";
        button(row, "重试", () => { void requestReview(phase.mode); });
      }
      button(row, "关闭", clearOcrNotice);
      return;
    }
    case "starting": title.textContent = mode ? "正在准备" + actions[mode] + "…" : "正在定位画面字幕…"; break;
    case "saving": title.textContent = mode ? "正在保存画面＋语音…" : "正在保存画面字幕…"; break;
    case "progress": {
      title.className = "biliscript-reading-asr-title";
      title.textContent = mode ? actions[mode] : "识别画面字幕";
      const track = doc.createElement("div");
      track.className = "biliscript-reading-asr-track";
      track.setAttribute("role", "progressbar");
      track.setAttribute("aria-valuemin", "0");
      track.setAttribute("aria-valuemax", "100");
      track.setAttribute("aria-label", title.textContent + "进度");
      const fill = doc.createElement("div");
      fill.className = "biliscript-reading-asr-fill is-determinate";
      fill.dataset.determinate = "true";
      track.append(fill);
      const foot = doc.createElement("div");
      foot.className = "biliscript-reading-asr-foot";
      foot.append(doc.createElement("span"), doc.createElement("span"));
      container.append(track, foot);
      updateProgress(container, phase);
      break;
    }
    case "choose": {
      const range = Math.floor(phase.from) === Math.floor(phase.to)
        ? formatClock(phase.from)
        : formatClock(phase.from) + " – " + formatClock(phase.to);
      title.textContent = range + (phase.emptySelection ? "  选区内未识别到中文字幕，请重新框选或确认无对白" : "  请框选中文字幕");
      showChoice(container, phase);
      return;
    }
    case "missing": {
      const target = phase.target;
      const { bvid, cid, fetchRunId } = state.clip;
      const startAfterReady = () => {
        if (state.clip.bvid === bvid && state.clip.cid === cid && state.clip.fetchRunId === fetchRunId) {
          launch(target);
        }
      };
      row.classList.add("biliscript-ocr-missing-head");
      const titleGroup = doc.createElement("div");
      titleGroup.className = "biliscript-ocr-title-group";
      title.className = "biliscript-ocr-title";
      title.textContent = "下载画面字幕模型";
      titleGroup.append(title);
      const estimate = formatModelEstimate(OCR_MODEL_ID);
      if (estimate) {
        const size = doc.createElement("span");
        size.className = "biliscript-ocr-size";
        size.textContent = estimate;
        titleGroup.append(size);
      }
      row.replaceChildren(titleGroup);
      dismissButton(row);
      modelHost = doc.createElement("div");
      modelHost.dataset.missingKey = "ocr";
      container.append(modelHost);
      modelPanel = mountOcrModelPanel(modelHost, OCR_MODEL_ID, {
        layout: "compact",
        primaryActionLabel: "下载并识别",
        readyActionLabel: "开始识别",
        onReadyAction: startAfterReady,
        onDownloadReady: startAfterReady
      });
      return;
    }
    case "miss":
      title.textContent = "未检测到固定的中文字幕";
      button(row, "手动框选", () => launch("choose"));
      button(row, "关闭", clearOcrNotice);
      return;
    case "cancelled": title.textContent = "画面字幕识别已取消"; break;
    case "failed":
      title.textContent = phase.error
        ? "画面字幕识别失败：" + phase.error
        : "未能完整读取或识别画面，请检查视频能否播放后重试。";
      break;
    case "idle": return;
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
  if (!active) {
    button(row, "重新识别", () => launch(phase.kind === "failed" ? phase.target : "detect"));
    button(row, "关闭", clearOcrNotice);
  }
  if (preview) appendPreview(container, preview);
}

function updateProgress(container: HTMLElement, {seconds, duration}: {seconds: number; duration: number}) {
  const track = container.querySelector(".biliscript-reading-asr-track");
  const fill = track?.querySelector<HTMLElement>(".biliscript-reading-asr-fill");
  const foot = container.querySelector(".biliscript-reading-asr-foot");
  if (!track || !fill || !foot?.firstElementChild || !foot.lastElementChild) return false;
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const ratio = safeDuration > 0 ? Math.min(1, safeSeconds / safeDuration) : 0;
  const percent = String(Math.floor(ratio * 100));
  track.setAttribute("aria-valuenow", percent);
  fill.style.width = ratio * 100 + "%";
  foot.firstElementChild.textContent = formatClock(safeSeconds) + " / " + formatClock(safeDuration);
  foot.lastElementChild.textContent = percent + "%";
  return true;
}

function appendPreview(container: HTMLElement, preview: readonly { from: number; content: string }[]) {
  if (!preview.length) return;
  let list = container.querySelector<HTMLElement>(".biliscript-ocr-preview");
  if (!list) {
    list = container.ownerDocument.createElement("div");
    list.className = "biliscript-ocr-preview";
    container.append(list);
  }
  if (preview.length === list.childElementCount) return;
  const follow = list.scrollHeight - list.clientHeight - list.scrollTop < 5;
  for (const line of preview.slice(list.childElementCount)) {
    const item = button(list, "", () => { void jumpReadingTarget(line.from); });
    item.className = "biliscript-ocr-line";
    const stamp = list.ownerDocument.createElement("span");
    stamp.className = "biliscript-reading-time";
    stamp.textContent = formatClock(line.from);
    const text = list.ownerDocument.createElement("span");
    text.className = "biliscript-reading-text";
    text.textContent = line.content;
    item.append(stamp, text);
  }
  if (follow) list.scrollTop = list.scrollHeight;
}

watchOcr(() => {
  const task = activeById("biliscript-reading-ocr-task");
  if (task) renderOcrTask(task);
  for (const id of ["biliscript-reading-ocr-menu", "biliscript-reading-ocr-empty"]) {
    const host = activeById(id);
    if (host) renderLocalTrackControls(host);
  }
  if (!isReadingSubtitleBodyVisible() && state.reader.readingViewOpen) {
    const kind = ocrState().phase.kind;
    if (kind === "choose") showSubtitleNotice("请到字幕页框选对白区域，继续识别。");
    if (kind === "missing") showSubtitleNotice("请到字幕页下载画面识别模型。");
  }
});
