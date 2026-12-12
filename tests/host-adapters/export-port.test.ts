import { describe, expect, it, vi } from "vitest";
import {
  buildSafeExportDownloadPath,
  createExtensionExportPort,
  sanitizeExportFileName,
  type ExportAnchorElementLike,
  type ExportDocumentLike
} from "../../apps/extension/src/host-adapters/export-port.js";

describe("host-adapters/export-port", () => {
  it("清洗导出文件名与子目录路径，过滤非法字符、目录穿越与 Windows 保留名", () => {
    expect(sanitizeExportFileName("视频:笔记/测试?.md", "markdown")).toBe("视频_笔记_测试_.md");
    expect(sanitizeExportFileName("CON.md", "markdown")).toBe("biliscript-export.md");
    expect(sanitizeExportFileName("subtitle-track", "srt")).toBe("subtitle-track.srt");
    expect(buildSafeExportDownloadPath("note.md", "markdown", "../../BiliScript/Notes")).toBe(
      "BiliScript/Notes/note.md"
    );
  });

  it("在授予 downloads 权限时通过 chrome.downloads 导出带子目录的 Markdown 产物", async () => {
    const downloadSpy = vi.fn(
      async (_opts: {
        url: string;
        filename?: string;
        saveAs?: boolean;
        conflictAction?: "uniquify" | "overwrite" | "prompt";
      }) => 42
    );
    const permissionsSpy = vi.fn(async () => true);

    const port = createExtensionExportPort({
      downloads: { download: downloadSpy },
      permissions: { contains: permissionsSpy }
    });

    expect(port.supportedModes).toContain("download");
    expect(port.supportedModes).toContain("clipboard");

    const result = await port.exportArtifact({
      fileName: "测试笔记.md",
      mimeType: "text/markdown;charset=utf-8",
      format: "markdown",
      content: "# 标题\n内容",
      subdir: "BiliScript/2026"
    });

    expect(result).toEqual({
      ok: true,
      mode: "download",
      location: "BiliScript/2026/测试笔记.md",
      downloadId: 42
    });
    expect(permissionsSpy).toHaveBeenCalledWith({ permissions: ["downloads"] });
    expect(downloadSpy).toHaveBeenCalledTimes(1);
    const callArg = downloadSpy.mock.calls[0]?.[0];
    expect(callArg?.filename).toBe("BiliScript/2026/测试笔记.md");
    expect(callArg?.url.startsWith("data:text/markdown;charset=utf-8;base64,")).toBe(true);
  });

  it("downloads 权限未授予时回落到浏览器 DOM Blob 下载并正确回收 ObjectURL", async () => {
    const clickSpy = vi.fn();
    const removeSpy = vi.fn();
    const appendSpy = vi.fn();
    const revokeSpy = vi.fn();
    const createdAnchor: ExportAnchorElementLike = {
      href: "",
      download: "",
      style: { display: "" },
      click: clickSpy,
      remove: removeSpy
    };
    const fakeDoc: ExportDocumentLike = {
      createElement: () => createdAnchor,
      body: { appendChild: appendSpy }
    };

    const port = createExtensionExportPort({
      downloads: { download: vi.fn(async () => 1) },
      permissions: { contains: vi.fn(async () => false) },
      getDocument: () => fakeDoc,
      urlApi: {
        createObjectURL: vi.fn(() => "blob:biliscript-test-png"),
        revokeObjectURL: revokeSpy
      },
      revokeDelayMs: 0
    });

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const result = await port.exportArtifact({
      fileName: "quote-card",
      mimeType: "image/png",
      format: "png",
      content: pngBytes
    });

    expect(result).toEqual({
      ok: true,
      mode: "download",
      location: "quote-card.png"
    });
    expect(createdAnchor.href).toBe("blob:biliscript-test-png");
    expect(createdAnchor.download).toBe("quote-card.png");
    expect(appendSpy).toHaveBeenCalledWith(createdAnchor);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith("blob:biliscript-test-png");
  });

  it("支持文本剪贴板、PNG 图片剪贴板写入并拒绝二进制剪贴板与空内容", async () => {
    const copiedTexts: string[] = [];
    const copiedBlobs: Array<{ size: number; mimeType: string }> = [];

    const port = createExtensionExportPort({
      writeClipboardText: async (text) => {
        copiedTexts.push(text);
      },
      writeClipboardBlob: async (blob, mimeType) => {
        copiedBlobs.push({ size: blob.size, mimeType });
        return true;
      }
    });

    expect(await port.copyText?.("hello world")).toBe(true);
    expect(await port.copyText?.("")).toBe(false);

    expect(
      await port.exportArtifact({
        fileName: "sub.srt",
        mimeType: "application/x-subrip",
        format: "srt",
        content: new TextEncoder().encode("1\n00:00:00,000 --> 00:00:01,000\nhi\n"),
        mode: "clipboard"
      })
    ).toEqual({ ok: true, mode: "clipboard" });

    expect(
      await port.exportArtifact({
        fileName: "card.png",
        mimeType: "image/png",
        format: "png",
        content: new Uint8Array([1, 2, 3, 4]),
        mode: "clipboard"
      })
    ).toEqual({ ok: true, mode: "clipboard" });

    const binaryClipboardResult = await port.exportArtifact({
      fileName: "raw.bin",
      mimeType: "application/octet-stream",
      format: "binary",
      content: new Uint8Array([9, 8, 7]),
      mode: "clipboard"
    });
    expect(binaryClipboardResult).toMatchObject({ ok: false, fallbackRequired: true });

    const emptyResult = await port.exportArtifact({
      fileName: "empty.md",
      mimeType: "text/markdown",
      format: "markdown",
      content: ""
    });
    expect(emptyResult).toEqual({ ok: false, error: "导出内容为空" });

    expect(copiedTexts).toEqual(["hello world", "1\n00:00:00,000 --> 00:00:01,000\nhi\n"]);
    expect(copiedBlobs).toEqual([{ size: 4, mimeType: "image/png" }]);
  });

  it("支持 share 模式并在用户取消时标记 cancelled", async () => {
    const shareOk = createExtensionExportPort({
      share: vi.fn(async () => {})
    });
    expect(shareOk.supportedModes).toContain("share");
    expect(
      await shareOk.exportArtifact({
        fileName: "note.md",
        mimeType: "text/markdown",
        format: "markdown",
        content: "content",
        mode: "share"
      })
    ).toEqual({ ok: true, mode: "share", location: "note.md" });

    const shareCancelled = createExtensionExportPort({
      share: vi.fn(async () => {
        const err = new Error("Share canceled");
        err.name = "AbortError";
        throw err;
      })
    });
    expect(
      await shareCancelled.exportArtifact({
        fileName: "note.md",
        mimeType: "text/markdown",
        format: "markdown",
        content: "content",
        mode: "share"
      })
    ).toEqual({ ok: false, error: "用户已取消分享", cancelled: true });
  });
});
