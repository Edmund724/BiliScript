import { formatClock } from "@biliscript/core/shared/clock-text";
import { activeById } from "@biliscript/reader/shared/active-host";
import { state } from "@biliscript/reader/state/page-state";
import { isReadingSubtitleBodyVisible } from "@biliscript/reader/state/tab-state";
import { confirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import { closeAllCustomSelects } from "@biliscript/reader/ui/custom-select";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { jumpReadingTarget } from "../reader/sync.js";
import { showSubtitleNotice } from "../reader/subtitle/notice.js";
import { mountOcrModelPanel } from "./model-panel.js";
import { answerOcr, canReadOcr, cancelOcr, ocrState, startOcr, watchOcr } from "./task.js";
import type { OcrChoice, OcrRegion, OcrTarget } from "./protocol.js";

let modelPanel: ReturnType<typeof mountOcrModelPanel> | undefined;
let modelHost: HTMLElement | undefined;

function button(host: HTMLElement, text: string, click: () => void) {
  const node = host.ownerDocument.createElement("button");
  node.type = "button";
  node.className = "biliscript-reading-mini-btn";
  node.textContent = text;
  node.onclick = click;
  host.append(node);
  return node;
}

async function requestScan(target: OcrTarget) {
  if (!canReadOcr()) return;
  const { bvid, cid } = state.clip;
  if (!state.settings.ocrEnabled) {
    const consent = await confirmDialog({
      title: "优先识别画面字幕",
      message: "开启后，无字幕视频会按需在本机识别。首次需下载约 6.3 MB 模型，扫描可能额外读取整个分 P 的视频流（最高 720p）。画面留在本机，文字沿用自动概览等 AI 设置。开关随设置同步，每台设备单独下载。",
      confirmText: "开启识别"
    });
    if (!consent) return;
    const saved = await sendRuntimeMessage({ type: "save-settings", settings: { ocrEnabled: true } });
    if (!saved.ok) throw new Error("未能保存画面字幕设置");
    state.patchSettings({ ocrEnabled: true });
  }
  if (state.clip.bvid === bvid && state.clip.cid === cid && canReadOcr()) await startOcr(true, target);
}

function launch(target: OcrTarget = "detect") {
  closeAllCustomSelects();
  void requestScan(target).catch(() => showSubtitleNotice("画面识别未能启动，请刷新视频页后重试。"));
}

export function reviewOcrLine(marker: Element) {
  const at = Number(marker.getAttribute("data-ocr-at"));
  const end = Number(marker.getAttribute("data-ocr-end"));
  const line = state.clip.rawSubtitleBody.find(item => item.ocrUncertain && item.to > at && item.from < end);
  if (line && !ocrState().active) launch({ from: line.from, to: line.to });
}

export function renderOcrControls(container: HTMLElement) {
  container.replaceChildren();
  const { phase, active } = ocrState();
  container.hidden = !canReadOcr() || (container.id === "biliscript-reading-ocr-empty" && phase.kind !== "idle");
  if (container.hidden) return;
  const exists = state.clip.subtitles.some(track => track.origin === "ocr");
  const control = button(container, exists ? "重新识别画面字幕" : "识别画面字幕", () => launch());
  control.disabled = active;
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
  const { phase, active, preview } = ocrState();
  const doc = container.ownerDocument;
  container.classList.toggle("biliscript-ocr-pending", active && !state.clip.subtitleBody.length);
  if (phase.kind === "missing" && modelHost?.parentElement === container) return;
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
    case "starting": title.textContent = "正在定位画面字幕…"; break;
    case "saving": title.textContent = "正在保存画面字幕…"; break;
    case "progress": {
      title.className = "biliscript-reading-asr-title";
      title.textContent = "识别画面字幕";
      const track = doc.createElement("div");
      track.className = "biliscript-reading-asr-track";
      track.setAttribute("role", "progressbar");
      track.setAttribute("aria-label", "画面字幕识别进度");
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
    case "missing":
      title.textContent = "本机画面字幕模型";
      button(row, "开始识别", () => launch(phase.target)).classList.add("biliscript-ocr-start");
      modelHost = doc.createElement("div");
      container.append(modelHost);
      modelPanel = mountOcrModelPanel(modelHost);
      return;
    case "miss":
      title.textContent = "未检测到固定的中文字幕";
      button(row, "手动框选", () => launch("choose"));
      return;
    case "cancelled": title.textContent = "画面字幕识别已取消"; break;
    case "failed": title.textContent = "未能完整读取或识别画面，请检查视频能否播放后重试。"; break;
    case "idle": return;
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
  if (!active) button(row, "重新识别", () => launch(phase.kind === "failed" ? phase.target : "detect"));
  if (preview) appendPreview(container, preview);
}

function updateProgress(container: HTMLElement, {seconds, duration}: {seconds: number; duration: number}) {
  const track = container.querySelector(".biliscript-reading-asr-track");
  const fill = track?.querySelector<HTMLElement>(".biliscript-reading-asr-fill");
  const foot = container.querySelector(".biliscript-reading-asr-foot");
  if (!track || !fill || !foot?.firstElementChild || !foot.lastElementChild) return false;
  const ratio = Math.min(1, seconds / duration);
  const percent = String(Math.floor(ratio * 100));
  track.setAttribute("aria-valuenow", percent);
  fill.style.width = ratio * 100 + "%";
  foot.firstElementChild.textContent = formatClock(seconds) + " / " + formatClock(duration);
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
    if (host) renderOcrControls(host);
  }
  if (!isReadingSubtitleBodyVisible() && state.reader.readingViewOpen) {
    const kind = ocrState().phase.kind;
    if (kind === "choose") showSubtitleNotice("请到字幕页框选对白区域，继续识别。");
    if (kind === "missing") showSubtitleNotice("请到字幕页下载画面识别模型。");
  }
});
