import { getSiteRuntimeVideoElement } from "../../core/site-video-probe.js";
import { getRuntimeCapabilities } from "../../shared/runtime-capabilities.js";
import { computeCurrentClipSignature } from "../../bilibili/video-id-shared.js";
import { getCurrentClipScope } from "../../shared/content-event-bus.js";
import { createDisposableContext } from "../../shared/disposable-context.js";

export type CaptureUpdate =
  | { kind: "sample"; elapsed: number; level: number }
  | { kind: "clip"; audio: Blob }
  | { kind: "error"; message: string };

export const LIVE_BUSY = "正在实时伴看，请先结束伴看再使用语音输入";
export const MIC_LOST = "麦克风连接已中断，请检查设备后重新录音";

let capturing = false;

export function isDictationRecording(): boolean {
  return capturing;
}

function pausePlayingVideo(): () => void {
  const video = getSiteRuntimeVideoElement();
  if (!video || video.paused || video.ended) return () => {};
  const clip = computeCurrentClipSignature();
  let resume = true;
  const relinquish = () => { resume = false; };
  video.pause();
  video.addEventListener("play", relinquish);
  video.addEventListener("seeking", relinquish);
  video.addEventListener("emptied", relinquish);
  return () => {
    video.removeEventListener("play", relinquish);
    video.removeEventListener("seeking", relinquish);
    video.removeEventListener("emptied", relinquish);
    if (resume && video.isConnected && video.paused && !video.ended &&
        video === getSiteRuntimeVideoElement() && clip === computeCurrentClipSignature()) {
      void video.play().catch(() => {});
    }
  };
}

function captureError(error: unknown): string {
  switch (error instanceof DOMException ? error.name : "") {
    case "NotAllowedError":
    case "SecurityError":
      if (!getRuntimeCapabilities().hasEmbeddedPlayer) return "无法使用麦克风，请检查 BiliScript 的麦克风权限和系统录音设置后重试";
      return "未获得麦克风权限，请在浏览器地址栏的网站设置中允许后重试";
    case "NotFoundError":
      return "没有可用麦克风，请连接设备后重试";
    case "NotReadableError":
      return "无法读取麦克风，请关闭占用设备的应用后重试";
    default:
      return "无法启动录音，请检查麦克风和浏览器权限后重试";
  }
}

export function recordOnVideoPage(
  maxSeconds: number,
  signal: AbortSignal,
  isLiveCompanionActive: () => boolean,
  notify: (update: CaptureUpdate) => void
): () => void {
  if (capturing) throw new Error("当前视频正在录音，请先结束语音输入");
  if (isLiveCompanionActive()) throw new Error(LIVE_BUSY);
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    throw new Error("当前浏览器无法录音，请更新浏览器后重试");
  }
  signal.throwIfAborted();
  const scope = createDisposableContext(signal);
  const parts: Blob[] = [];
  let recorder: MediaRecorder | undefined;
  let finishing = false;
  capturing = true;
  scope.track(() => { capturing = false; });
  const fail = (message: string) => {
    if (scope.disposed) return;
    scope.dispose();
    notify({ kind: "error", message });
  };
  const finish = () => {
    if (!recorder || scope.disposed || finishing) return;
    finishing = true;
    if (recorder.state !== "recording") {
      fail(MIC_LOST);
      return;
    }
    recorder.stop();
    for (const track of recorder.stream.getTracks()) track.stop();
  };
  scope.addListener(window, "pagehide", () => fail("视频页已关闭，录音已取消"));
  scope.addListener(getCurrentClipScope().signal, "abort", () => fail("视频已切换，录音已取消"));
  async function begin(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    const stopMic = () => {
      for (const track of stream.getTracks()) track.stop();
    };
    if (scope.disposed) {
      stopMic();
      return;
    }
    scope.track(stopMic);
    if (isLiveCompanionActive()) {
      fail(LIVE_BUSY);
      return;
    }
    const track = stream.getAudioTracks()[0];
    if (!track || track.readyState !== "live") {
      fail(MIC_LOST);
      return;
    }
    scope.addListener(track, "ended", () => fail(MIC_LOST));
    const context = new AudioContext();
    scope.track(() => { void context.close().catch(() => {}); });
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    context.createMediaStreamSource(stream).connect(analyser);
    if (context.state === "suspended") await context.resume();
    if (scope.disposed) return;
    const samples = new Float32Array(analyser.fftSize);
    recorder = new MediaRecorder(stream, { audioBitsPerSecond: 64000 });
    scope.track(() => {
      if (recorder?.state === "recording") recorder.stop();
    });
    scope.addListener(recorder, "error", () => fail(MIC_LOST));
    scope.addListener<BlobEvent>(recorder, "dataavailable", event => {
      if (event.data.size) parts.push(event.data);
    });
    scope.addListener(recorder, "stop", () => {
      if (!finishing || !parts.length) {
        fail(finishing ? "未录到声音，请重新录音" : MIC_LOST);
        return;
      }
      const audio = new Blob(parts, { type: recorder?.mimeType ?? "" });
      scope.dispose();
      notify({ kind: "clip", audio });
    });
    scope.track(pausePlayingVideo());
    recorder.start();
    const started = performance.now();
    const sample = () => {
      if (finishing) return;
      analyser.getFloatTimeDomainData(samples);
      let power = 0;
      for (const s of samples) power += s * s;
      const elapsed = (performance.now() - started) / 1000;
      notify({ kind: "sample", elapsed, level: Math.min(1, Math.sqrt(power / samples.length) * 6) });
      if (elapsed >= maxSeconds) finish();
    };
    scope.setInterval(sample, 75);
    scope.setTimeout(finish, maxSeconds * 1000);
    sample();
  }
  void begin().catch(error => fail(captureError(error)));
  return finish;
}
