import type { AiContext } from "@biliscript/core/ai/types";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import { OCR_MODEL_FILES, OCR_MODEL_ID, OCR_MODEL_NAME } from "@biliscript/core/settings/ocr-model";
import { getMediaUrls } from "./media-source";
import { createOcrScanSession, OcrNotice, type OcrScanChunk } from "./ocr-scan-session";

export { OcrNotice };

declare function __ocrPrepare(files: string): Promise<void>;
declare function __ocrOpen(urls: string): Promise<void>;
declare function __ocrRead(): Promise<void>;
declare function __ocrTake(): string;
declare function __subtitleProgress(json: string): void;

export async function runAndroidOcr(clip: AiContext, http: HttpStreamPort) {
  const duration = clip.videoDuration ?? 0;
  if (!Number.isFinite(duration) || duration <= 0) throw new OcrNotice("视频时长无效，请重新打开视频。");
  const signal = new AbortController().signal;
  __subtitleProgress(JSON.stringify({ message: "正在获取 B 站视频轨", fraction: 0 }));
  const urls = await getMediaUrls(clip, http, signal, "video");
  __subtitleProgress(JSON.stringify({ message: "正在准备画面字幕模型", fraction: 0 }));
  try {
    await __ocrPrepare(JSON.stringify({ id: OCR_MODEL_ID, name: OCR_MODEL_NAME, files: OCR_MODEL_FILES }));
  } catch {
    throw new OcrNotice("画面字幕模型下载、校验或加载失败，请检查网络和存储空间后重试。");
  }
  try {
    await __ocrOpen(JSON.stringify(urls));
  } catch {
    throw new OcrNotice("无法分段读取或解码视频，请检查网络和播放权限，或尝试语音转写。");
  }

  const session = createOcrScanSession({ duration });
  for (;;) {
    await __ocrRead();
    const chunk = JSON.parse(__ocrTake()) as OcrScanChunk;
    const step = session.push(chunk);
    __subtitleProgress(JSON.stringify(step.progress));
    if (step.done) break;
  }
  return session.finish();
}
