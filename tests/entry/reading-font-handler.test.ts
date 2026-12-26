import { afterEach, describe, expect, it, vi } from "vitest";
import { READING_FONT, READING_FONT_STATE_KEY } from "@biliscript/core/shared/reading-font";
import { createHostPermissionHandlers } from "../../apps/extension/src/core/host-permission-handlers.js";
import { createReadingFontHandler } from "../../apps/extension/src/core/reading-font-handler.js";
import type { ReadingFontMessage, ReadingFontResponse } from "../../apps/extension/src/shared/messaging-protocol.js";
import { setupEnvironment } from "../setup.js";

const bytes = Uint8Array.of(0x4b, 0x4c, 0x4a, 0x06, 0x00);
const spec = {
  ...READING_FONT,
  offset: 2,
  archiveBytes: 9,
  compressedBytes: bytes.length,
  bytes: 3,
  sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
};

function partial(body: BodyInit = bytes, range = "bytes 2-6/9"): Response {
  return new Response(body, { status: 206, headers: { "Content-Range": range } });
}

function setup(font = spec) {
  setupEnvironment();
  let file: Blob | undefined;
  const root = {
    async getFileHandle(_name: string, options?: FileSystemGetFileOptions) {
      if (!file && !options?.create) throw new DOMException("missing", "NotFoundError");
      return {
        async getFile() { return file; },
        async createWritable() {
          let pending: ArrayBuffer;
          return {
            async write(data: ArrayBuffer) { pending = data; },
            async close() { file = new Blob([pending]); }
          };
        }
      };
    },
    async removeEntry() {
      if (!file) throw new DOMException("missing", "NotFoundError");
      file = undefined;
    }
  };
  vi.stubGlobal("navigator", { storage: { getDirectory: async () => root } });
  const request = vi.fn<typeof fetch>(async () => partial());
  vi.stubGlobal("fetch", request);
  const contains = vi.fn(async () => true);
  const permissions = createHostPermissionHandlers({ permissions: { contains }, getRuntimeUrl: chrome.runtime.getURL });
  const progress: number[] = [];
  const handler = createReadingFontHandler(permissions, percent => progress.push(percent), font);
  const send = (action: ReadingFontMessage["action"]) =>
    new Promise<ReadingFontResponse>((reply) => handler({ type: "reading-font", action }, {}, reply));
  return {
    send, request, contains, progress,
    get file() { return file; },
    set file(value: Blob | undefined) { file = value; }
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MiSans 本地字体", () => {
  it("按已收到的压缩字节计算下载百分比，收齐后进入校验", async () => {
    const env = setup();
    env.request.mockResolvedValueOnce(partial(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, 2));
        controller.enqueue(bytes.slice(2));
        controller.close();
      }
    })));
    expect(await env.send("download")).toEqual({ ok: true, state: "misans" });
    expect(env.progress).toEqual([40, 100]);
  });

  it("并发下载只取一次官方压缩段，切换系统字体后仍可离线重新启用，删除后清除文件与启用状态", async () => {
    const env = setup();
    const installed = { ok: true, state: "misans" };
    expect(await Promise.all([env.send("download"), env.send("download")])).toEqual([installed, installed]);
    expect(env.contains).toHaveBeenCalledWith({ origins: ["https://hyperos.mi.com/*"] });
    expect(env.request).toHaveBeenCalledWith(READING_FONT.url, expect.objectContaining({
      credentials: "omit",
      redirect: "error",
      headers: { Range: "bytes=2-6" }
    }));
    expect(await env.file?.text()).toBe("abc");
    expect(await env.send("disable")).toEqual({ ok: true, state: "disabled" });
    expect(await env.send("read")).toEqual({ ok: true, state: "disabled" });
    expect(await env.send("enable")).toEqual(installed);
    expect(await env.send("read")).toEqual({ ...installed, data: "YWJj" });
    expect(await env.send("delete")).toEqual({ ok: true, state: "system" });
    expect(env.file).toBeUndefined();
    expect(await chrome.storage.local.get(READING_FONT_STATE_KEY)).toEqual({ [READING_FONT_STATE_KEY]: "system" });
    expect(env.request).toHaveBeenCalledTimes(1);
  });

  it("未授权时不下载，授权后可重试，下载中排队的删除操作最终生效", async () => {
    const env = setup();
    env.contains.mockResolvedValueOnce(false);
    expect(await env.send("download")).toMatchObject({ ok: false, error: expect.stringContaining("授权") });
    expect(env.request).not.toHaveBeenCalled();
    expect(env.progress).toEqual([]);
    await Promise.all([env.send("download"), env.send("delete")]);
    expect(await env.send("read")).toEqual({ ok: true, state: "system" });
    expect(env.file).toBeUndefined();
    expect(env.request).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["整包响应", () => new Response(bytes), spec],
    ["分段偏移错误", () => partial(bytes, "bytes 1-5/9"), spec],
    ["压缩数据短缺", () => partial(bytes.slice(0, 4)), spec],
    ["压缩数据过长", () => partial(Uint8Array.of(...bytes, 0)), spec],
    ["解压超限", () => partial(), { ...spec, bytes: 2 }],
    ["解压长度不足", () => partial(), { ...spec, bytes: 4 }],
    ["摘要不符", () => partial(), { ...spec, sha256: "0".repeat(64) }]
  ] as const)("拒绝%s，不写入文件或改变字体", async (_label, response, font) => {
    const env = setup(font);
    env.request.mockResolvedValueOnce(response());
    expect(await env.send("download")).toMatchObject({ ok: false });
    expect(await env.send("read")).toEqual({ ok: true, state: "system" });
    expect(env.file).toBeUndefined();
  });

  it.each([
    ["被清除", undefined],
    ["同等大小但内容损坏", new Blob(["xyz"])]
  ] as const)("缓存%s后恢复系统字体，不自动联网", async (_label, replacement) => {
    const env = setup();
    await env.send("download");
    env.file = replacement;
    expect(await env.send("read")).toEqual({ ok: true, state: "system" });
    expect(await chrome.storage.local.get(READING_FONT_STATE_KEY)).toEqual({ [READING_FONT_STATE_KEY]: "system" });
    expect(env.file).toBeUndefined();
    expect(env.request).toHaveBeenCalledTimes(1);
  });
});
