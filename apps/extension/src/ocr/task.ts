import { isRecord } from "@biliscript/core/shared/record";
import { prioritizeBiliMediaUrls } from "@biliscript/core/bilibili/media-cdn";
import { canTriggerOnDemandAsrReason } from "@biliscript/core/settings/asr-failure-notice";
import { shouldAutoTranscribeOnVideoOpen } from "@biliscript/core/settings/validators";
import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import { state } from "@biliscript/reader/state/page-state";
import { isReadingSubtitleBodyVisible } from "@biliscript/reader/state/tab-state";
import { isReaderTranscribing } from "@biliscript/reader/state/transcribing";
import { buildPlayurlUrlForTarget } from "../asr/audio-source.js";
import { OCR_MODEL_ID } from "../asr/offline-model-registry.js";
import { isOfflineModelStatusSnapshot } from "../asr/offline-model-protocol.js";
import { ASR_TASK_CLEANUP, ASR_TASK_PREPARE } from "../asr/protocol.js";
import { contentFetchJson } from "../bilibili/content-transport.js";
import { contentEventBus } from "../shared/content-event-bus.js";
import { consumeRuntimeLastError, sendOffloadMessage, sendRuntimeMessage } from "../shared/messaging.js";
import { OCR_PORT, isOcrEvent, isOcrUrl, supportsLocalTracks, supportsOcr, type OcrChoice, type OcrRegion, type OcrStart, type OcrTarget } from "./protocol.js";

type OcrOutcome = "done" | "skip" | "pass";
type Phase =
  | { kind: "idle" | "cancelled" | "miss" | "starting" | "saving" }
  | { kind: "failed" | "missing"; target: OcrTarget }
  | { kind: "progress"; seconds: number; duration: number }
  | OcrChoice;

interface Job {
  controller: AbortController;
  promise: Promise<OcrOutcome>;
  port?: chrome.runtime.Port;
  preview: SubtitleBodyItem[];
}

let active: Job | undefined;
let phase: Phase = { kind: "idle" };
let refresh: (() => void) | undefined;

export function watchOcr(update: () => void) {
  refresh = update;
}

function update(next: Phase) {
  phase = next;
  refresh?.();
}

export function ocrState() {
  return { phase, active: Boolean(active), preview: active?.preview };
}

export function clearOcrNotice() {
  if (!active && phase.kind !== "idle") update({ kind: "idle" });
}

export function canUseLocalTracks() {
  const clip = state.clip;
  return supportsLocalTracks(clip) && Boolean(clip.bvid && clip.cid) &&
    (clip.subtitleFetchState === "ready" ||
      (clip.subtitleFetchState === "empty" && canTriggerOnDemandAsrReason(clip.noSubtitleReason)));
}

export function canReadOcr() {
  return supportsOcr(state.clip.site) && canUseLocalTracks();
}

export function cancelOcr() {
  if (!active || phase.kind === "saving") return;
  active.controller.abort();
  active = undefined;
  update({ kind: "cancelled" });
}

contentEventBus.on("clip:switch-start", () => {
  active?.controller.abort();
  active = undefined;
  update({ kind: "idle" });
});

contentEventBus.on("offline-asr:status-changed", ({ modelId }) => {
  if (modelId === OCR_MODEL_ID && phase.kind === "missing" && !active) refresh?.();
});

export function answerOcr(region: OcrRegion | null) {
  if (!active?.port || phase.kind !== "choose") return;
  active.port.postMessage({ kind: "region", region });
  update({ kind: "starting" });
}

async function sources(bvid: string, cid: string, signal: AbortSignal): Promise<string[]> {
  async function request(fnval: number) {
    signal.throwIfAborted();
    const raw = await contentFetchJson(buildPlayurlUrlForTarget({ bvid, cid }, { fnval, qn: 64 }), { signal });
    if (!isRecord(raw) || raw.code !== 0 || !isRecord(raw.data) || Number(raw.data.is_preview) === 1) return null;
    return raw.data;
  }
  const data = await request(16);
  const tracks = isRecord(data?.dash) && Array.isArray(data.dash.video) ? data.dash.video : [];
  const candidates: { quality: number; avc: boolean; urls: string[] }[] = [];
  for (const item of tracks) {
    if (!isRecord(item) || typeof item.id !== "number" || item.id > 64 || item.id <= 0) continue;
    if (typeof item.width === "number" && typeof item.height === "number" && Math.min(item.width, item.height) > 720) continue;
    const backup = item.backupUrl ?? item.backup_url;
    const urls = [item.baseUrl ?? item.base_url, ...(Array.isArray(backup) ? backup : [])].filter(isOcrUrl);
    if (urls.length) candidates.push({ quality: item.id, avc: item.codecid === 7, urls: prioritizeBiliMediaUrls(urls) });
  }
  if (!candidates.some(candidate => candidate.quality === 64)) {
    const mp4 = await request(1).catch(() => null);
    if (mp4 && typeof mp4.quality === "number" && mp4.quality <= 64 &&
      Array.isArray(mp4.durl) && mp4.durl.length === 1 && isRecord(mp4.durl[0])) {
      const file = mp4.durl[0];
      const urls = [file.url, ...(Array.isArray(file.backup_url) ? file.backup_url : [])].filter(isOcrUrl);
      if (urls.length) candidates.push({ quality: mp4.quality, avc: true, urls: prioritizeBiliMediaUrls(urls) });
    }
  }
  candidates.sort((a, b) => b.quality - a.quality || Number(b.avc) - Number(a.avc));
  return candidates.flatMap(item => item.urls.slice(0, 2));
}

type ScanResult = { kind: "done"; lines: SubtitleBodyItem[] } | { kind: "missing" | "miss" | "failed" };
async function scan(job: Job, start: OcrStart): Promise<ScanResult> {
  const { signal } = job.controller;
  const prepared = await sendOffloadMessage({ type: "offload-task", taskType: ASR_TASK_PREPARE });
  if (!prepared.ok || !prepared.ruleId) return { kind: "failed" };
  try {
    signal.throwIfAborted();
    const port = chrome.runtime.connect({ name: OCR_PORT });
    job.port = port;
    return await new Promise<ScanResult>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      port.onDisconnect.addListener(() => {
        consumeRuntimeLastError();
        resolve({ kind: "failed" });
      });
      port.onMessage.addListener(message => {
        if (active !== job) return;
        if (!isOcrEvent(message)) return resolve({ kind: "failed" });
        switch (message.kind) {
          case "ready": port.postMessage(start); break;
          case "progress":
          case "choose": update(message); break;
          case "preview":
            job.preview.push(...message.lines);
            refresh?.();
            break;
          case "done": resolve({ kind: "done", lines: message.lines }); break;
          case "failed":
          case "missing":
          case "miss": resolve({ kind: message.kind }); break;
          default: {
            const _exhaustive: never = message;
            return _exhaustive;
          }
        }
      });
    });
  } finally {
    job.port?.disconnect();
    await sendOffloadMessage({ type: "offload-task", taskType: ASR_TASK_CLEANUP, ruleId: prepared.ruleId });
  }
}

async function run(job: Job, manual: boolean, target: OcrTarget): Promise<OcrOutcome> {
  const { bvid, cid, selectedSubtitleId, videoDuration } = state.clip;
  const raw = state.clip.rawSubtitleBody;
  const { signal } = job.controller;
  let end: Phase = { kind: "failed", target };
  try {
    const reviewIndex = typeof target === "object"
      ? raw.findIndex(line => line.ocrUncertain && line.from === target.from && line.to === target.to)
      : -1;
    if (typeof target === "object" && reviewIndex < 0) return "skip";
    const status = await sendRuntimeMessage({ type: "offline-asr-model", op: "status", modelId: OCR_MODEL_ID });
    signal.throwIfAborted();
    if (!status?.ok || !isOfflineModelStatusSnapshot(status.status)) return "skip";
    if (status.status.phase !== "ready") {
      end = { kind: "missing", target };
      return "skip";
    }
    const urls = await sources(bvid, cid, signal);
    signal.throwIfAborted();
    if (!urls.length) return "skip";
    const result = await scan(job, { kind: "start", urls, duration: videoDuration, target });
    if (signal.aborted || state.clip.bvid !== bvid || state.clip.cid !== cid) return "skip";
    if (result.kind !== "done") {
      end = result.kind === "miss" ? { kind: "miss" } : { kind: result.kind, target };
      return result.kind === "miss" && !manual ? "pass" : "skip";
    }
    const body = reviewIndex >= 0 ? [...raw.slice(0, reviewIndex), ...result.lines, ...raw.slice(reviewIndex + 1)] : result.lines;
    if (!body.length) {
      end = { kind: "cancelled" };
      return "skip";
    }
    update({ kind: "saving" });
    const { saveLocalTrack } = await import("./tracks.js");
    signal.throwIfAborted();
    const select = selectedSubtitleId === state.clip.selectedSubtitleId;
    await saveLocalTrack({ origin: "ocr", bvid, cid, body, select, remember: manual && select });
    end = { kind: "idle" };
    return "done";
  } catch {
    return "skip";
  } finally {
    if (active === job) {
      active = undefined;
      update(end);
    }
  }
}

export function startOcr(manual: boolean, target: OcrTarget): Promise<OcrOutcome> {
  if (active) return active.promise;
  if (isReaderTranscribing()) return Promise.resolve("skip");
  const job: Job = { controller: new AbortController(), promise: Promise.resolve("skip"), preview: [] };
  active = job;
  job.promise = run(job, manual, target);
  update({ kind: "starting" });
  return job.promise;
}

export async function beforeSpeech(trigger: "auto" | "on-demand"): Promise<OcrOutcome> {
  const { clip, settings } = state;
  if (!supportsOcr(clip.site) || clip.contentKind !== "ugc") return "pass";
  if (active) return active.promise;
  if (!settings.ocrEnabled) return "pass";
  if (clip.isPreview || !clip.bvid || !clip.cid || clip.subtitles.length || clip.subtitleBody.length) return "skip";
  if (trigger === "on-demand" && !canReadOcr()) return "skip";
  if (phase.kind === "miss") return "pass";
  if (phase.kind !== "idle") return "skip";
  if (trigger === "auto" && !shouldAutoTranscribeOnVideoOpen(settings.asrAutoFallback) && !isReadingSubtitleBodyVisible()) return "skip";
  return startOcr(false, "detect");
}

export function onSubtitlePanelOpen() {
  if (isReadingSubtitleBodyVisible() && canReadOcr() && state.settings.ocrEnabled &&
    phase.kind === "idle" && !active && state.clip.subtitleFetchState === "empty" && !state.clip.subtitles.length) {
    void beforeSpeech("on-demand");
  }
}
