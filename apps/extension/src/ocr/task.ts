import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { isRecord } from "@biliscript/core/shared/record";
import { prioritizeBiliMediaUrls } from "@biliscript/core/bilibili/media-cdn";
import { canTriggerOnDemandAsrReason } from "@biliscript/core/settings/asr-failure-notice";
import { shouldAutoTranscribeOnVideoOpen } from "@biliscript/core/settings/validators";
import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import type { ReviewMode } from "@biliscript/core/subtitle/speech-review";
import { state } from "@biliscript/reader/state/page-state";
import { isReadingSubtitleBodyVisible } from "@biliscript/reader/state/tab-state";
import { isReaderTranscribing } from "@biliscript/reader/state/transcribing";
import { buildPlayurlUrlForTarget } from "../asr/audio-source.js";
import { OCR_MODEL_ID } from "../asr/offline-model-registry.js";
import { compareSpeech, modelReady, type ScanResult } from "./compare-speech.js";
import { ASR_TASK_CLEANUP, ASR_TASK_PREPARE } from "../asr/protocol.js";
import { contentFetchJson } from "../bilibili/content-transport.js";
import { contentEventBus } from "../shared/content-event-bus.js";
import { openOffscreenPort, type OffscreenPortConnection } from "../core/offscreen-port-client.js";
import { sendOffloadMessage } from "../shared/messaging.js";
import { OCR_PORT, isOcrEvent, isOcrUrl, supportsLocalSubtitleStorage, supportsLocalTracks, supportsLocalTrackSite, type OcrChoice, type OcrRegion, type OcrStart, type OcrTarget, type SpeechStart } from "./protocol.js";

type OcrOutcome = "done" | "skip" | "pass";
type Phase =
  | { kind: "idle" | "cancelled" | "miss" | "starting" | "saving" }
  | { kind: "failed"; target: OcrTarget; error?: string }
  | { kind: "missing"; target: OcrTarget }
  | { kind: "progress"; seconds: number; duration: number }
  | { kind: "speech"; status: "missing" | "failed" | "cancelled" | "unchanged" | "saved"; mode: ReviewMode; error?: string }
  | OcrChoice;

interface Job {
  controller: AbortController;
  promise: Promise<OcrOutcome>;
  connection?: OffscreenPortConnection;
  preview: SubtitleBodyItem[];
  mode?: ReviewMode;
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
  return { phase, active: Boolean(active), preview: active?.preview, mode: active?.mode };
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

export function canImportLocalSubtitle() {
  const clip = state.clip;
  return supportsLocalSubtitleStorage(clip) &&
    (clip.subtitleFetchState === "ready" || clip.subtitleFetchState === "empty");
}

export function cancelOcr() {
  if (!active || phase.kind === "saving") return;
  const { mode } = active;
  active.controller.abort();
  active = undefined;
  update(mode ? { kind: "speech", mode, status: "cancelled" } : { kind: "cancelled" });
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
  if (!active?.connection || phase.kind !== "choose") return;
  active.connection.postMessage({ kind: "region", region });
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

async function scan(job: Job, start: OcrStart | SpeechStart): Promise<ScanResult> {
  const { signal } = job.controller;
  const prepared = await sendOffloadMessage({ type: "offload-task", taskType: ASR_TASK_PREPARE });
  if (!prepared.ok || !prepared.ruleId) return { kind: "failed" };
  let connection: OffscreenPortConnection | undefined;
  let onAbort: (() => void) | undefined;
  try {
    signal.throwIfAborted();
    try {
      connection = await openOffscreenPort({
        name: OCR_PORT,
        policy: "idempotent",
        signal
      });
    } catch (error) {
      if (signal.aborted) throw error;
      return { kind: "failed", error: getErrorMessage(error) };
    }
    if (signal.aborted) throw signal.reason;
    const port = connection;
    job.connection = port;
    return await new Promise<ScanResult>((resolve, reject) => {
      let settled = false;
      const finish = (result: ScanResult) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      onAbort = () => fail(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      port.onDisconnect((reason) => {
        if (signal.aborted || reason === "aborted") return fail(signal.reason);
        finish({ kind: "failed", error: "离屏识别连接已断开，请重试" });
      });
      port.onMessage(message => {
        if (active !== job || job.connection !== port) return;
        if (!isOcrEvent(message)) return finish({ kind: "failed", error: "离屏识别返回异常数据" });
        switch (message.kind) {
          case "ready": port.postMessage(start); break;
          case "progress":
          case "choose": update(message); break;
          case "preview":
            job.preview.push(...message.lines);
            refresh?.();
            break;
          case "done": finish({ kind: "done", lines: message.lines }); break;
          case "failed":
          case "missing":
          case "miss": finish({ kind: message.kind }); break;
          default: {
            const _exhaustive: never = message;
            return _exhaustive;
          }
        }
      });
    });
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
    if (job.connection === connection) delete job.connection;
    connection?.close();
    await sendOffloadMessage({ type: "offload-task", taskType: ASR_TASK_CLEANUP, ruleId: prepared.ruleId });
  }
}

async function scanPicture(job: Job, target: OcrTarget): Promise<ScanResult> {
  const { bvid, cid, videoDuration } = state.clip;
  const { signal } = job.controller;
  if (!await modelReady(OCR_MODEL_ID, signal)) return { kind: "missing" };
  const urls = await sources(bvid, cid, signal);
  signal.throwIfAborted();
  return urls.length ? scan(job, { kind: "start", urls, duration: videoDuration, target }) : { kind: "failed" };
}

async function run(job: Job, manual: boolean, target: OcrTarget): Promise<OcrOutcome> {
  const { bvid, cid, selectedSubtitleId, fetchRunId, videoDuration, rawSubtitleBody: raw } = state.clip;
  const { mode, controller: { signal } } = job;
  const current = () => !signal.aborted && state.clip.fetchRunId === fetchRunId && state.clip.bvid === bvid &&
    state.clip.cid === cid && (!mode || (state.clip.selectedSubtitleId === selectedSubtitleId &&
      state.clip.rawSubtitleBody === raw && canReviewSpeech()));
  let end: Phase = mode ? { kind: "speech", mode, status: "failed" } : { kind: "failed", target };
  try {
    const reviewIndex = typeof target === "object"
      ? raw.findIndex(line => line.ocrUncertain && line.from === target.from && line.to === target.to)
      : -1;
    if (typeof target === "object" && reviewIndex < 0) return "skip";
    const result = mode
      ? await compareSpeech({ bvid, cid, lines: raw, duration: videoDuration, mode }, signal, start => scan(job, start))
      : await scanPicture(job, target);
    if (!current()) return "skip";
    if (result.kind !== "done") {
      const error = result.kind === "failed" ? result.error : undefined;
      end = mode
        ? {
            kind: "speech",
            mode,
            status: result.kind === "miss" ? "unchanged" : result.kind,
            ...(error ? { error } : {})
          }
        : result.kind === "miss"
          ? { kind: "miss" }
          : result.kind === "failed"
            ? { kind: "failed", target, ...(error ? { error } : {}) }
            : { kind: "missing", target };
      return result.kind === "miss" && !manual ? "pass" : "skip";
    }
    const body = reviewIndex >= 0 ? [...raw.slice(0, reviewIndex), ...result.lines, ...raw.slice(reviewIndex + 1)] : result.lines;
    if (!body.length) {
      end = { kind: "cancelled" };
      return "skip";
    }
    update({ kind: "saving" });
    const { saveLocalTrack } = await import("./tracks.js");
    if (!current()) return "skip";
    const select = selectedSubtitleId === state.clip.selectedSubtitleId;
    await saveLocalTrack({ origin: mode ? "fusion" : "ocr", bvid, cid, body, select, edited: reviewIndex >= 0, remember: manual && select });
    end = mode ? { kind: "speech", mode, status: "saved" } : { kind: "idle" };
    return "done";
  } catch {
    return "skip";
  } finally {
    if (active === job) {
      active = undefined;
      update(end.kind === "speech" && end.status !== "saved" && !current() ? { kind: "idle" } : end);
    }
  }
}

export function startOcr(manual: boolean, target: OcrTarget | ReviewMode): Promise<OcrOutcome> {
  if (active) return active.promise;
  if (isReaderTranscribing()) return Promise.resolve("skip");
  const speech = target === "gaps" || target === "proofread";
  if (speech && !canReviewSpeech()) return Promise.resolve("skip");
  const job: Job = { controller: new AbortController(), promise: Promise.resolve("skip"), preview: [] };
  active = job;
  if (speech) {
    job.mode = target;
    job.promise = run(job, true, "detect");
  } else job.promise = run(job, manual, target);
  update({ kind: "starting" });
  return job.promise;
}

export function canReviewSpeech() {
  const clip = state.clip;
  return canUseLocalTracks() && clip.subtitleFetchState === "ready" && clip.videoDuration > 0 &&
    clip.rawSubtitleBody.length > 0 && clip.subtitles.some(t => t.id === clip.selectedSubtitleId && t.origin === "ocr");
}

export async function beforeSpeech(trigger: "auto" | "on-demand"): Promise<OcrOutcome> {
  const { clip, settings } = state;
  if (!supportsLocalTrackSite(clip.site) || clip.contentKind !== "ugc") return "pass";
  if (active) return active.promise;
  if (!settings.ocrEnabled) return "pass";
  if (clip.isPreview || !clip.bvid || !clip.cid || clip.subtitles.length || clip.subtitleBody.length) return "skip";
  if (trigger === "on-demand" && !canUseLocalTracks()) return "skip";
  if (phase.kind === "miss") return "pass";
  if (phase.kind !== "idle") return "skip";
  if (trigger === "auto" && !shouldAutoTranscribeOnVideoOpen(settings.asrAutoFallback) && !isReadingSubtitleBodyVisible()) return "skip";
  return startOcr(false, "detect");
}

export function onSubtitlePanelOpen() {
  if (isReadingSubtitleBodyVisible() && canUseLocalTracks() && state.settings.ocrEnabled &&
    phase.kind === "idle" && !active && state.clip.subtitleFetchState === "empty" && !state.clip.subtitles.length) {
    void beforeSpeech("on-demand");
  }
}
