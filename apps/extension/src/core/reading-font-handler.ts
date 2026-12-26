import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { normalizeReadingFontState, READING_FONT, READING_FONT_STATE_KEY, type ReadingFontState } from "@biliscript/core/shared/reading-font";
import type { BackgroundMessageHandler, ReadingFontMessage, ReadingFontResponse } from "../shared/messaging-protocol.js";
import { createSerialQueue } from "../shared/serial-queue.js";
import type { HostPermissionHandlers } from "./host-permission-handlers.js";
import { withOkResponse } from "./provider-handlers.js";

const FILE_NAME = "biliscript-misans.ttf";
type ReportProgress = (percent: number) => void;

function exactBytes(total: number, onProgress?: ReportProgress) {
  let received = 0;
  let lastPercent = 0;
  return new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > total) throw new RangeError();
      if (onProgress && received < total) {
        const percent = Math.floor(received * 100 / total);
        if (percent > lastPercent) {
          lastPercent = percent;
          onProgress(percent);
        }
      }
      controller.enqueue(chunk);
    },
    flush() {
      if (received !== total) throw new RangeError();
      onProgress?.(100);
    }
  });
}

async function verified(bytes: ArrayBuffer, font: typeof READING_FONT): Promise<ArrayBuffer | null> {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const digest = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
  return digest === font.sha256 ? bytes : null;
}

async function download(font: typeof READING_FONT, onProgress: ReportProgress): Promise<ArrayBuffer | null> {
  const range = `${font.offset}-${font.offset + font.compressedBytes - 1}`;
  const response = await fetch(font.url, {
    headers: { Range: `bytes=${range}` },
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(90_000)
  });
  if (response.status !== 206 || response.headers.get("Content-Range") !== `bytes ${range}/${font.archiveBytes}` || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const stream = response.body
    .pipeThrough(exactBytes(font.compressedBytes, onProgress))
    .pipeThrough(new DecompressionStream("deflate-raw"))
    .pipeThrough(exactBytes(font.bytes));
  return verified(await new Response(stream).arrayBuffer(), font);
}

function ignoreMissing(error: unknown): null {
  if (error instanceof DOMException && error.name === "NotFoundError") return null;
  throw error;
}

async function readFile(font: typeof READING_FONT): Promise<ArrayBuffer | null> {
  const root = await navigator.storage.getDirectory();
  const file = await root.getFileHandle(FILE_NAME).then((handle) => handle.getFile()).catch(ignoreMissing);
  if (file?.size !== font.bytes) return null;
  return verified(await file.arrayBuffer(), font);
}

function setState(state: ReadingFontState): Promise<void> {
  return chrome.storage.local.set({ [READING_FONT_STATE_KEY]: state });
}

async function removeFile(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry(FILE_NAME).catch(ignoreMissing);
  await setState("system");
}

async function install(bytes: ArrayBuffer): Promise<void> {
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(FILE_NAME, { create: true });
  try {
    const writer = await handle.createWritable();
    await writer.write(bytes);
    await writer.close();
    await setState("misans");
  } catch (error) {
    await root.removeEntry(FILE_NAME).catch(ignoreMissing);
    throw error;
  }
}

async function sample(size: 15 | 20): Promise<string> {
  const response = await fetch(chrome.runtime.getURL(`assets/reading-font/sample-${size}.webp`));
  if (!response.ok) throw new Error();
  return bytesToBase64(new Uint8Array(await response.arrayBuffer()));
}

export function createReadingFontHandler(
  permissions: Pick<HostPermissionHandlers, "checkOrigin">,
  onProgress: ReportProgress,
  font = READING_FONT
): BackgroundMessageHandler<"reading-font"> {
  const queue = createSerialQueue();

  async function run(action: ReadingFontMessage["action"]): Promise<ReadingFontResponse> {
    const raw = (await chrome.storage.local.get(READING_FONT_STATE_KEY))[READING_FONT_STATE_KEY];
    let state = normalizeReadingFontState(raw);
    if (action === "preview") {
      const [sample15, sample20] = await Promise.all([sample(15), sample(20)]);
      return { ok: true, state, sample15, sample20 };
    }
    if (action === "license") {
      await chrome.tabs.create({ url: chrome.runtime.getURL("assets/reading-font/MiSans-LICENSE.pdf") });
      return { ok: true, state };
    }
    if (action === "delete") {
      await removeFile();
      return { ok: true, state: "system" };
    }
    if (action === "disable") {
      if (state === "misans") {
        state = "disabled";
        await setState(state);
      }
      return { ok: true, state };
    }
    if (action === "read" && state !== "misans") return { ok: true, state };
    const stored = state === "system" ? null : await readFile(font);
    if (!stored && state !== "system") {
      await removeFile();
      state = "system";
    }
    if (action === "read") {
      return stored
        ? { ok: true, state, data: bytesToBase64(new Uint8Array(stored)) }
        : { ok: true, state };
    }
    if (action === "download" && !stored) {
      if (!(await permissions.checkOrigin(font.url)).granted) {
        return { ok: false, error: "未获小米官网访问权限，请授权后重新下载 MiSans。" };
      }
      const bytes = await download(font, onProgress).catch(() => null);
      if (!bytes) {
        return { ok: false, error: "MiSans 下载或校验失败，请检查网络或更新扩展后重试。" };
      }
      await install(bytes);
      return { ok: true, state: "misans" };
    }
    if (!stored) return { ok: false, error: "本机的 MiSans 字体缺失或损坏，请重新下载。" };
    if (state !== "misans") await setState("misans");
    return { ok: true, state: "misans" };
  }

  return ({ action }, _sender, reply) => {
    const task = action === "preview" || action === "license" ? run(action) : queue.enqueue(() => run(action));
    withOkResponse<ReadingFontResponse>(task, reply, () => {
      if (action === "preview") return "无法加载 MiSans 预览，请重新打开字体设置。";
      if (action === "license") return "无法打开 MiSans 许可协议，请重新打开字体设置后重试。";
      return "无法读写本机 MiSans 字体，请检查可用存储空间后重试。";
    });
  };
}
