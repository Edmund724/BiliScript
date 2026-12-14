import type { ImagePart } from "@biliscript/core/ai/types";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { IMAGE_STREAMING_REJECT_MESSAGE } from "@biliscript/reader/chat/chat-input-images";
import { IMAGE_MAX_COUNT } from "@biliscript/reader/chat/image-compress";
import { getSiteRuntimeVideoElement } from "../core/site-video-probe.js";
import { focusDetachedWindowHost } from "../reader/detached-window.js";
import { getOpenerDocument, getOpenerWindow, isReaderDetached } from "@biliscript/reader/shared/active-host";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { sendRuntimeMessage } from "../shared/messaging.js";
import type { CaptureVisibleTabResponse } from "../shared/messaging-protocol.js";
import {
  getSidePanelBridgeRuntime,
  type SidePanelBridgeRuntime
} from "../shared/side-panel-runtime-hooks.js";
import { ensureScreenshotOverlayStyles } from "../shared/style-injector.js";
import { openScreenshotOverlay } from "./overlay.js";
import type {
  ScreenshotOverlayHandle,
  ScreenshotOverlayOptions,
  ScreenshotOverlayResult,
  ScreenshotPalette,
  ScreenshotTheme
} from "./types.js";

export const SCREENSHOT_HIDDEN_ATTR = "data-biliscript-screenshot-hidden";
export const SCREENSHOT_MAX_IMAGES_REJECT_MESSAGE = `一条消息最多 ${IMAGE_MAX_COUNT} 张图片`;

export interface ScreenshotCaptureSessionDeps {
  isStreaming: () => boolean;
  getImageCount: () => number;
  onCaptured: (file: File) => void;
  onCapturedImagePart?: (part: ImagePart) => void;
  onNotice: (message: string, autoHideMs?: number) => void;
  focusInput: () => void;
  getTheme: () => ScreenshotTheme;
  getPalette: () => ScreenshotPalette;
  isDetached?: () => boolean;
  getSidePanelBridge?: () => Pick<SidePanelBridgeRuntime, "captureScreenshot" | "cancelScreenshot"> | null;
  getOpenerDocument?: () => Document;
  getOpenerWindow?: () => Window;
  getVideo?: (doc: Document) => HTMLVideoElement | null;
  focusDetachedWindow?: () => boolean;
  ensureStyles?: () => Promise<void>;
  captureVisibleTab?: (options: { activateTab: boolean }) => Promise<CaptureVisibleTabResponse>;
  loadImage?: (dataUrl: string, doc: Document) => Promise<HTMLImageElement>;
  openOverlay?: (options: ScreenshotOverlayOptions) => Promise<ScreenshotOverlayResult>;
  waitTwoFrames?: (win: Window) => Promise<void>;
  now?: () => number;
}

export interface ScreenshotCaptureSession {
  start: () => Promise<void>;
  cancel: () => void;
  isActive: () => boolean;
}

export interface PageScreenshotOverlayCaptureOptions {
  readonly doc: Document;
  readonly win: Window;
  readonly theme: ScreenshotTheme;
  readonly palette: ScreenshotPalette;
  readonly activateTab?: boolean;
  readonly signal?: AbortSignal;
  readonly getVideo?: (doc: Document) => HTMLVideoElement | null;
  readonly ensureStyles?: () => Promise<void>;
  readonly captureVisibleTab?: (options: { activateTab: boolean }) => Promise<CaptureVisibleTabResponse>;
  readonly loadImage?: (dataUrl: string, doc: Document) => Promise<HTMLImageElement>;
  readonly openOverlay?: (options: ScreenshotOverlayOptions) => Promise<ScreenshotOverlayResult>;
  readonly beforeCapture?: () => Promise<void> | void;
  readonly afterCapture?: () => void;
}

export type PageScreenshotOverlayCaptureOutcome =
  | {
      readonly ok: true;
      readonly cancelled: true;
      readonly result: { readonly kind: "cancel"; readonly reason: "user" };
    }
  | { readonly ok: true; readonly cancelled: false; readonly result: ScreenshotOverlayResult }
  | { readonly ok: false; readonly error: string };

export interface ScreenshotConfirmPayload {
  readonly kind: "confirm";
  readonly dataUrl: string;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
}

function defaultWaitTwoFrames(win: Window): Promise<void> {
  return new Promise((resolve) => {
    const raf = typeof win.requestAnimationFrame === "function"
      ? (cb: FrameRequestCallback) => win.requestAnimationFrame(cb)
      : (cb: FrameRequestCallback) => win.setTimeout(() => cb(Date.now()), 16);
    raf(() => {
      raf(() => {
        resolve();
      });
    });
  });
}

function defaultLoadImage(dataUrl: string, doc: Document): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = doc.createElement("img");
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("截图画面加载失败，请重试"));
    img.src = dataUrl;
  });
}

async function defaultCaptureVisibleTab(options: { activateTab: boolean }): Promise<CaptureVisibleTabResponse> {
  const response = await sendRuntimeMessage({
    type: "capture-visible-tab",
    activateTab: options.activateTab
  });
  if (!response) {
    return { ok: false, error: "截图请求未收到响应，请重试" };
  }
  return response;
}

export function formatScreenshotSessionError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error ?? "");
  const trimmed = detail.trim();
  return trimmed || "截图失败，请稍后重试";
}

export async function screenshotOverlayConfirmToPayload(
  result: Extract<ScreenshotOverlayResult, { kind: "confirm" }>
): Promise<ScreenshotConfirmPayload> {
  const bytes = new Uint8Array(await result.blob.arrayBuffer());
  const mimeType = String(result.blob.type || "image/png").trim() || "image/png";
  const width = Math.max(1, Math.round(result.width ?? result.rect.width));
  const height = Math.max(1, Math.round(result.height ?? result.rect.height));
  return {
    kind: "confirm",
    dataUrl: `data:${mimeType};base64,${bytesToBase64(bytes)}`,
    mimeType,
    width,
    height
  };
}

export async function runPageScreenshotOverlayCapture(
  options: PageScreenshotOverlayCaptureOptions
): Promise<PageScreenshotOverlayCaptureOutcome> {
  const { signal } = options;
  if (signal?.aborted) {
    return { ok: true, cancelled: true, result: { kind: "cancel", reason: "user" } };
  }

  const getVideoFn = options.getVideo ?? getSiteRuntimeVideoElement;
  const ensureStylesFn = options.ensureStyles ?? ensureScreenshotOverlayStyles;
  const captureVisibleTabFn = options.captureVisibleTab ?? defaultCaptureVisibleTab;
  const loadImageFn = options.loadImage ?? defaultLoadImage;
  const openOverlayFn = options.openOverlay ?? openScreenshotOverlay;

  const video = getVideoFn(options.doc);
  const wasPlaying = Boolean(video && !video.paused);
  let activeOverlayHandle: ScreenshotOverlayHandle | null = null;
  const onAbort = () => {
    activeOverlayHandle?.cancel("user");
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  if (wasPlaying && video) {
    try {
      video.pause();
    } catch {
    }
  }

  try {
    await ensureStylesFn();
    if (signal?.aborted) {
      return { ok: true, cancelled: true, result: { kind: "cancel", reason: "user" } };
    }

    if (options.beforeCapture) {
      await options.beforeCapture();
      if (signal?.aborted) {
        return { ok: true, cancelled: true, result: { kind: "cancel", reason: "user" } };
      }
    }

    const captureResp = await captureVisibleTabFn({ activateTab: Boolean(options.activateTab) });
    if (signal?.aborted) {
      return { ok: true, cancelled: true, result: { kind: "cancel", reason: "user" } };
    }
    if (!captureResp.ok) {
      return { ok: false, error: captureResp.error || "截图失败，请稍后重试" };
    }

    const image = await loadImageFn(captureResp.dataUrl, options.doc);
    if (signal?.aborted) {
      return { ok: true, cancelled: true, result: { kind: "cancel", reason: "user" } };
    }

    const result = await openOverlayFn({
      doc: options.doc,
      win: options.win,
      image,
      theme: options.theme,
      palette: options.palette,
      onMount: (handle) => {
        activeOverlayHandle = handle;
        if (signal?.aborted) {
          handle.cancel("user");
        }
      }
    });
    if (signal?.aborted) {
      return { ok: true, cancelled: true, result: { kind: "cancel", reason: "user" } };
    }

    return { ok: true, cancelled: false, result };
  } catch (error) {
    if (signal?.aborted) {
      return { ok: true, cancelled: true, result: { kind: "cancel", reason: "user" } };
    }
    return { ok: false, error: formatScreenshotSessionError(error) };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    activeOverlayHandle = null;
    options.afterCapture?.();
    if (wasPlaying && video) {
      try {
        await Promise.resolve(video.play?.()).catch(() => {});
      } catch {
      }
    }
  }
}

export function screenshotPayloadToImagePart(payload: {
  dataUrl: string;
  mimeType?: string;
}): ImagePart | null {
  const rawUrl = String(payload.dataUrl || "").trim();
  if (!rawUrl) {
    return null;
  }
  const match = /^data:([^;,]+);base64,(.*)$/i.exec(rawUrl);
  if (!match || !match[2]) {
    return null;
  }
  const mime = String(payload.mimeType || match[1] || "image/png").trim() || "image/png";
  return { mime, data: match[2] };
}

export function imagePartToScreenshotFile(part: ImagePart, filename: string): File | null {
  try {
    const binary = atob(part.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], filename, { type: part.mime || "image/png" });
  } catch {
    return null;
  }
}

export function createScreenshotCaptureSession(
  deps: ScreenshotCaptureSessionDeps
): ScreenshotCaptureSession {
  const isDetachedFn = deps.isDetached ?? isReaderDetached;
  const getSidePanelBridgeFn = deps.getSidePanelBridge ?? getSidePanelBridgeRuntime;
  const getOpenerDocFn = deps.getOpenerDocument ?? getOpenerDocument;
  const getOpenerWinFn = deps.getOpenerWindow ?? getOpenerWindow;
  const getVideoFn = deps.getVideo ?? getSiteRuntimeVideoElement;
  const focusDetachedFn = deps.focusDetachedWindow ?? focusDetachedWindowHost;
  const ensureStylesFn = deps.ensureStyles ?? ensureScreenshotOverlayStyles;
  const captureVisibleTabFn = deps.captureVisibleTab ?? defaultCaptureVisibleTab;
  const loadImageFn = deps.loadImage ?? defaultLoadImage;
  const openOverlayFn = deps.openOverlay ?? openScreenshotOverlay;
  const waitTwoFramesFn = deps.waitTwoFrames ?? defaultWaitTwoFrames;
  const nowFn = deps.now ?? Date.now;

  let active = false;
  let cancelled = false;
  let activeAbortController: AbortController | null = null;
  let activeRemoteBridge: Pick<SidePanelBridgeRuntime, "captureScreenshot" | "cancelScreenshot"> | null = null;

  function cancel(): void {
    cancelled = true;
    activeAbortController?.abort();
    if (activeRemoteBridge) {
      const targetBridge = activeRemoteBridge;
      activeRemoteBridge = null;
      void targetBridge.cancelScreenshot().catch(() => {});
    }
  }

  async function start(): Promise<void> {
    if (active) {
      return;
    }
    if (deps.isStreaming()) {
      deps.onNotice(IMAGE_STREAMING_REJECT_MESSAGE, 4000);
      return;
    }
    if (deps.getImageCount() >= IMAGE_MAX_COUNT) {
      deps.onNotice(SCREENSHOT_MAX_IMAGES_REJECT_MESSAGE, 4000);
      return;
    }

    const remoteBridge = getSidePanelBridgeFn();
    if (remoteBridge) {
      active = true;
      cancelled = false;
      activeRemoteBridge = remoteBridge;
      try {
        const response = await remoteBridge.captureScreenshot({
          theme: deps.getTheme(),
          palette: deps.getPalette()
        });
        if (cancelled) {
          return;
        }
        if (!response.ok) {
          deps.onNotice(response.error || "截图失败，请稍后重试", 4000);
          return;
        }
        if (response.result.kind === "confirm") {
          const part = screenshotPayloadToImagePart(response.result);
          if (!part) {
            deps.onNotice("截图导出失败，请重试", 4000);
            return;
          }
          if (deps.onCapturedImagePart) {
            deps.onCapturedImagePart(part);
          } else {
            const file = imagePartToScreenshotFile(part, `screenshot-${nowFn()}.png`);
            if (!file) {
              deps.onNotice("截图导出失败，请重试", 4000);
              return;
            }
            deps.onCaptured(file);
          }
        } else if (response.result.reason === "error") {
          deps.onNotice("截图导出失败，请重试", 4000);
        }
      } catch (error) {
        if (!cancelled) {
          deps.onNotice(formatScreenshotSessionError(error), 4000);
        }
      } finally {
        activeRemoteBridge = null;
        if (!cancelled) {
          try {
            deps.focusInput();
          } catch {
          }
        }
        active = false;
      }
      return;
    }

    active = true;
    cancelled = false;
    const detached = isDetachedFn();
    const openerDoc = getOpenerDocFn();
    const openerWin = getOpenerWinFn();
    const readingView = detached ? null : openerDoc.getElementById(ids.readingView);
    let hidReadingView = false;
    const abortController = new AbortController();
    activeAbortController = abortController;

    try {
      const outcome = await runPageScreenshotOverlayCapture({
        doc: openerDoc,
        win: openerWin,
        theme: deps.getTheme(),
        palette: deps.getPalette(),
        activateTab: detached,
        signal: abortController.signal,
        getVideo: getVideoFn,
        ensureStyles: ensureStylesFn,
        captureVisibleTab: captureVisibleTabFn,
        loadImage: loadImageFn,
        openOverlay: openOverlayFn,
        beforeCapture: async () => {
          if (!detached && readingView) {
            readingView.setAttribute(SCREENSHOT_HIDDEN_ATTR, "1");
            hidReadingView = true;
            await waitTwoFramesFn(openerWin);
          }
        },
        afterCapture: () => {
          if (hidReadingView && readingView) {
            readingView.removeAttribute(SCREENSHOT_HIDDEN_ATTR);
            hidReadingView = false;
          }
        }
      });
      if (cancelled || (outcome.ok && outcome.cancelled)) {
        return;
      }
      if (!outcome.ok) {
        deps.onNotice(outcome.error, 4000);
        return;
      }

      switch (outcome.result.kind) {
        case "confirm": {
          const file = new File([outcome.result.blob], `screenshot-${nowFn()}.png`, {
            type: "image/png"
          });
          deps.onCaptured(file);
          break;
        }
        case "cancel":
          if (outcome.result.reason === "error") {
            deps.onNotice("截图导出失败，请重试", 4000);
          }
          break;
        default: {
          const exhaustive: never = outcome.result;
          return exhaustive;
        }
      }
    } finally {
      activeAbortController = null;
      if (!cancelled) {
        if (detached) {
          focusDetachedFn();
        }
        try {
          deps.focusInput();
        } catch {
        }
      }
      active = false;
    }
  }

  return {
    start,
    cancel,
    isActive: () => active
  };
}
