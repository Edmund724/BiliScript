import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMessages } from "@biliscript/core/ai/context";
import { planConversationCompaction } from "@biliscript/core/ai/compaction";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import chatCases from "../fixtures/cross-platform/chat.json";
import {
  TEXT_ATTACHMENT_MAX_BYTES,
  TEXT_ATTACHMENT_MAX_COUNT,
  computeChatTextAttachmentId,
  formatAttachmentByteSize,
  type TextAttachmentPart
} from "@biliscript/core/shared/text-attachments";
import {
  decodeUtf8TextAttachment,
  readTextAttachmentFile
} from "@biliscript/reader/chat/text-attachment-reader";
import {
  CHAT_IMAGES_IDB_STORE,
  SUBTITLE_IDB_VERSION,
  createSubtitleIdbStore,
  type SubtitleIdbStore
} from "../../apps/extension/src/subtitle/idb-store.js";
import { configureSubtitleCacheStoreForTests } from "../../apps/extension/src/subtitle/store-client.js";
import { createSubtitleCacheHandler } from "../../apps/extension/src/subtitle/subtitle-cache-handler.js";
import {
  clearConversationHistory,
  deleteConversationEntry,
  readConversationById,
  saveConversationEntry,
  type StoredConversation
} from "../../apps/extension/src/chat/conversation-storage.js";
import { createConversationStore } from "../../apps/extension/src/chat/conversation-store.js";
import { resetChatSessionStateForTests } from "@biliscript/reader/chat/chat-state";
import type { StorageArea } from "@biliscript/core/shared/storage-area";
import type { SubtitleCacheMessage, SubtitleCacheResponse } from "../../apps/extension/src/shared/messaging-protocol.js";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";
import { resetModuleState } from "../setup.js";

it.each(Object.entries(chatCases.attachmentSizes))("两端附件大小显示一致，%s 字节", (bytes, label) => {
  expect(formatAttachmentByteSize(Number(bytes))).toBe(label);
});

const SAMPLE_IMAGE = { mime: "image/webp", data: "QUJDREVGR0hJSktMTU5PUA==" };

const SAMPLE_TS_ATTACHMENT: TextAttachmentPart = {
  name: "app.ts",
  mime: "text/typescript",
  content: "export const answer = 42;\nconsole.log(answer);",
  byteLength: new TextEncoder().encode("export const answer = 42;\nconsole.log(answer);").byteLength
};

const SAMPLE_LOG_ATTACHMENT: TextAttachmentPart = {
  name: "error.log",
  mime: "text/plain",
  content: "TypeError: Cannot read properties of undefined\n  at main (index.ts:12:5)",
  byteLength: new TextEncoder().encode("TypeError: Cannot read properties of undefined\n  at main (index.ts:12:5)").byteLength
};

function makeMemoryStorage(): StorageArea {
  const data = new Map<string, unknown>();
  return {
    get: vi.fn(async (keys: string[]) =>
      Object.fromEntries(keys.filter((k) => data.has(k)).map((k) => [k, data.get(k)]))
    ),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.entries(items).forEach(([k, v]) => {
        data.set(k, structuredClone(v));
      });
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys];
      list.forEach((k) => data.delete(k));
    })
  };
}

function makeConversation(
  id: string,
  messages: Array<{
    role: "user" | "assistant";
    content: string;
    images?: Array<{ mime: string; data: string }>;
    attachments?: TextAttachmentPart[];
  }>,
  updatedAt = 20_000
): StoredConversation {
  const bvid = "BV1txtatt01";
  const url = `https://www.bilibili.com/video/${bvid}/`;
  return {
    id,
    kind: "chat",
    title: `视频 ${id}`,
    contextKey: `video:${bvid}|101`,
    contextTitle: `视频 ${id}`,
    contextUrl: url,
    isVideoContext: true,
    createdAt: updatedAt - 100,
    updatedAt,
    contextRef: {
      title: `视频 ${id}`,
      url,
      author: "",
      uploadDate: "",
      bvid,
      cid: "101",
      aid: "",
      pageIndex: 1,
      pageCount: 0,
      pageTitle: "",
      subtitleLang: "",
      selectedSubtitleId: "",
      selectedSubtitleUrl: "",
      isVideoContext: true
    },
    messages
  } as StoredConversation;
}

beforeEach(() => {
  resetModuleState();
  resetChatSessionStateForTests();
  configureSubtitleCacheStoreForTests(null);
});

afterEach(() => {
  configureSubtitleCacheStoreForTests(null);
  vi.restoreAllMocks();
});

describe("纯文本附件解析与校验护栏", () => {
  it("读取常见 UTF-8 代码/日志/配置并去除 BOM、规范化 MIME", async () => {
    const bomBytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("const x = '你好';\n")]);
    const tsFile = new File([bomBytes], "demo.ts", { type: "" });
    const parsed = await readTextAttachmentFile(tsFile);

    expect(parsed.name).toBe("demo.ts");
    expect(parsed.mime).toBe("text/typescript");
    expect(parsed.content).toBe("const x = '你好';\n");
    expect(parsed.byteLength).toBe(bomBytes.byteLength);

    const kotlin = await readTextAttachmentFile(new File(["abc\r\n"], "demo.kts"));
    expect(kotlin).toMatchObject({ mime: "text/x-kotlin", content: "abc\n", byteLength: 5 });

    const makefile = new File(["build:\n\tpnpm build\n"], "Makefile", { type: "" });
    const parsedMakefile = await readTextAttachmentFile(makefile);
    expect(parsedMakefile.mime).toBe("text/plain");
    expect(parsedMakefile.content).toContain("pnpm build");
  });

  it("拒绝超 200 KB、空文件、PDF/Office 与二进制或非法 UTF-8 文件并给出清晰中文提示", async () => {
    const oversize = new File([new Uint8Array(TEXT_ATTACHMENT_MAX_BYTES + 1).fill(0x61)], "huge.log", {
      type: "text/plain"
    });
    await expect(readTextAttachmentFile(oversize)).rejects.toThrow(/200 KB/);

    const emptyFile = new File([""], "empty.txt", { type: "text/plain" });
    await expect(readTextAttachmentFile(emptyFile)).rejects.toThrow(/为空文件/);

    const bomOnlyFile = new File([new Uint8Array([0xef, 0xbb, 0xbf])], "bom-only.txt", { type: "text/plain" });
    await expect(readTextAttachmentFile(bomOnlyFile)).rejects.toThrow(/为空文件/);

    const pdfFile = new File(["%PDF-1.7\n1 0 obj"], "slides.pdf", { type: "application/pdf" });
    await expect(readTextAttachmentFile(pdfFile)).rejects.toThrow(/暂不支持 PDF 或 Office 文档/);

    const disguisedPdf = new File(["%PDF-1.7\nbinary"], "fake.txt", { type: "text/plain" });
    await expect(readTextAttachmentFile(disguisedPdf)).rejects.toThrow(/暂不支持 PDF 或 Office 文档/);

    const docxFile = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14])], "notes.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    });
    await expect(readTextAttachmentFile(docxFile)).rejects.toThrow(/暂不支持 PDF 或 Office 文档/);

    const binaryWithNul = new Uint8Array([0x41, 0x42, 0x00, 0x43, 0x44]);
    expect(() => decodeUtf8TextAttachment("dump.dat", "", binaryWithNul)).toThrow(/不支持二进制文件/);

    const invalidUtf8 = new Uint8Array([0x80, 0xff, 0xfe]);
    expect(() => decodeUtf8TextAttachment("gbk.txt", "text/plain", invalidUtf8)).toThrow(/不是有效的 UTF-8/);

    expect(TEXT_ATTACHMENT_MAX_COUNT).toBe(4);
  });
});

describe("前缀缓存安全的上下文组装与滚动摘要", () => {
  const baseContext = {
    site: "bilibili" as const,
    title: "TypeScript 实战排障",
    author: "测试UP",
    uploadDate: "2026-01-01",
    subtitleBody: [{ from: 0, to: 10, content: "这一节讲泛型推断报错排查" }]
  };

  it("文本附件仅拼入当轮 user 消息前端且与图片并存，顶层静态 system 逐字符不变", () => {
    const withoutFiles = buildMessages({
      context: baseContext,
      userPrompt: "这个报错怎么修？"
    });
    const withFilesAndImage = buildMessages({
      context: baseContext,
      userPrompt: "这个报错怎么修？",
      images: [SAMPLE_IMAGE],
      attachments: [
        { ...SAMPLE_TS_ATTACHMENT, name: 'a"b<c>.ts' },
        SAMPLE_LOG_ATTACHMENT
      ]
    });

    expect(withFilesAndImage[0]).toEqual(withoutFiles[0]);
    const userMsg = withFilesAndImage[1];
    expect(userMsg?.role).toBe("user");
    expect(userMsg?.content).toBe(
      `<attached_file name="a&quot;b&lt;c&gt;.ts">\n${SAMPLE_TS_ATTACHMENT.content}\n</attached_file>\n\n` +
        `<attached_file name="error.log">\n${SAMPLE_LOG_ATTACHMENT.content}\n</attached_file>\n\n` +
        "这个报错怎么修？"
    );
    expect(userMsg && "images" in userMsg ? userMsg.images : undefined).toEqual([SAMPLE_IMAGE]);
    expect(userMsg && "attachments" in userMsg).toBe(false);
  });

  it("后续轮次历史投影保持与首轮一致的前缀文本并参与滚动摘要", () => {
    const turn1 = buildMessages({
      context: baseContext,
      userPrompt: "看下日志",
      attachments: [SAMPLE_LOG_ATTACHMENT]
    });
    const turn2 = buildMessages({
      context: baseContext,
      history: [
        { role: "user", content: "看下日志", attachments: [SAMPLE_LOG_ATTACHMENT] },
        { role: "assistant", content: "第 12 行存在空引用" }
      ],
      userPrompt: "应该怎么加空值保护？"
    });

    expect(turn2[0]).toEqual(turn1[0]);
    expect(turn2[1]).toEqual(turn1[1]);
    expect(turn2[2]).toEqual({ role: "assistant", content: "第 12 行存在空引用" });
    expect(turn2[3]).toEqual({ role: "user", content: "应该怎么加空值保护？" });

    const longHistory = Array.from({ length: 12 }, (_, idx) => [
      {
        id: `u-${idx}`,
        role: "user" as const,
        content: `第 ${idx + 1} 轮提问`,
        ...(idx === 0 ? { attachments: [SAMPLE_LOG_ATTACHMENT] } : {})
      },
      { id: `a-${idx}`, role: "assistant" as const, content: `第 ${idx + 1} 轮回答` }
    ]).flat();
    const plan = planConversationCompaction(longHistory);
    expect(plan).not.toBeNull();
    expect(plan?.batchMessages[0]?.content).toContain('<attached_file name="error.log">');
    expect(plan?.batchMessages[0]?.content).toContain("TypeError: Cannot read properties of undefined");
  });
});

describe("IDB v4 零升库 Blob 持久化、级联回收与字节账本", () => {
  it("以原生 Blob 复用 chat_images 表持久化、支持与图片并存水合，并在截断/删除/undo/清空中精确维护字节账本", async () => {
    expect(SUBTITLE_IDB_VERSION).toBe(5);
    const fakeIdb = createFakeIdbEnvironment();
    const store = createSubtitleIdbStore({ indexedDB: fakeIdb.factory, dbName: "test-text-att-idb" });
    configureSubtitleCacheStoreForTests(store);
    const storage = makeMemoryStorage();

    const conv = makeConversation("conv-att-1", [
      {
        role: "user",
        content: "第 1 轮带代码和图",
        images: [SAMPLE_IMAGE],
        attachments: [SAMPLE_TS_ATTACHMENT]
      },
      { role: "assistant", content: "第 1 轮回复" },
      {
        role: "user",
        content: "第 2 轮带报错日志",
        attachments: [SAMPLE_LOG_ATTACHMENT]
      },
      { role: "assistant", content: "第 2 轮回复" }
    ]);

    await saveConversationEntry(conv, { storage, maxCount: 0 });

    const rawConv = (await store.getConversation("conv-att-1")) as unknown as {
      messages: Array<{ attachments?: Array<Record<string, unknown>> }>;
    };
    const expectedTsRef = computeChatTextAttachmentId(
      "conv-att-1",
      SAMPLE_TS_ATTACHMENT.name,
      SAMPLE_TS_ATTACHMENT.mime,
      SAMPLE_TS_ATTACHMENT.content
    );
    const expectedLogRef = computeChatTextAttachmentId(
      "conv-att-1",
      SAMPLE_LOG_ATTACHMENT.name,
      SAMPLE_LOG_ATTACHMENT.mime,
      SAMPLE_LOG_ATTACHMENT.content
    );

    expect(rawConv.messages[0]?.attachments).toEqual([
      {
        name: SAMPLE_TS_ATTACHMENT.name,
        mime: SAMPLE_TS_ATTACHMENT.mime,
        byteLength: SAMPLE_TS_ATTACHMENT.byteLength,
        idbRef: expectedTsRef
      }
    ]);
    expect("content" in (rawConv.messages[0]?.attachments?.[0] ?? {})).toBe(false);

    const rawStoredTs = fakeIdb.databases
      .get("test-text-att-idb")!
      .stores.get(CHAT_IMAGES_IDB_STORE)!
      .records.get(expectedTsRef) as { blob?: unknown; name?: string; kind?: string; mime?: string };
    expect(rawStoredTs.blob).toBeInstanceOf(Blob);
    expect(rawStoredTs.name).toBe("app.ts");
    expect(rawStoredTs.kind).toBe("text");
    expect(rawStoredTs.mime).toBe("text/typescript");

    const imgBytes = (await store.listAllChatImages()).find((r) => r.kind !== "text")!.byteLength;
    const usageAfterSave = await store.getChatAttachmentsUsage();
    expect(usageAfterSave).toEqual({
      imageCount: 1,
      textCount: 2,
      totalCount: 3,
      imageBytes: imgBytes,
      textBytes: SAMPLE_TS_ATTACHMENT.byteLength + SAMPLE_LOG_ATTACHMENT.byteLength,
      totalBytes: imgBytes + SAMPLE_TS_ATTACHMENT.byteLength + SAMPLE_LOG_ATTACHMENT.byteLength
    });

    const hydrated = await readConversationById("conv-att-1", storage);
    const hydratedMsgs = (hydrated as { messages: Array<{ images?: unknown; attachments?: unknown }> }).messages;
    expect(hydratedMsgs[0]?.images).toEqual([SAMPLE_IMAGE]);
    expect(hydratedMsgs[0]?.attachments).toEqual([SAMPLE_TS_ATTACHMENT]);
    expect(hydratedMsgs[2]?.attachments).toEqual([SAMPLE_LOG_ATTACHMENT]);

    const truncatedConv = makeConversation(
      "conv-att-1",
      [
        {
          role: "user",
          content: "第 1 轮带代码和图",
          images: [SAMPLE_IMAGE],
          attachments: [SAMPLE_TS_ATTACHMENT]
        },
        { role: "assistant", content: "第 1 轮重新生成回复" }
      ],
      30_000
    );
    await saveConversationEntry(truncatedConv, { storage, maxCount: 0 });
    expect(await store.getChatImage(expectedLogRef)).toBeNull();
    expect(await store.getChatImage(expectedTsRef)).not.toBeNull();
    expect(await store.getChatAttachmentsUsage()).toEqual({
      imageCount: 1,
      textCount: 1,
      totalCount: 2,
      imageBytes: imgBytes,
      textBytes: SAMPLE_TS_ATTACHMENT.byteLength,
      totalBytes: imgBytes + SAMPLE_TS_ATTACHMENT.byteLength
    });

    const convStore = createConversationStore({
      loadContextState: vi.fn(async () => true),
      resolveAiConversationRef: vi.fn(async () => ({})),
      onConversationChanged: vi.fn(),
      onStreamInterrupted: vi.fn(),
      onContextNotice: vi.fn(),
      storage,
      getMaxCount: () => 0
    });
    await convStore.loadAll();

    const deletion = await convStore.deleteById("conv-att-1");
    expect(deletion).not.toBeNull();
    expect(await store.listAllChatImages()).toEqual([]);
    expect(await store.getChatAttachmentsUsage()).toEqual({
      imageCount: 0,
      textCount: 0,
      totalCount: 0,
      imageBytes: 0,
      textBytes: 0,
      totalBytes: 0
    });

    await deletion!.undo();
    expect(await store.getChatAttachmentsUsage()).toEqual({
      imageCount: 1,
      textCount: 1,
      totalCount: 2,
      imageBytes: imgBytes,
      textBytes: SAMPLE_TS_ATTACHMENT.byteLength,
      totalBytes: imgBytes + SAMPLE_TS_ATTACHMENT.byteLength
    });

    await deleteConversationEntry("conv-att-1", { storage });
    expect(await store.getChatAttachmentsUsage()).toEqual({
      imageCount: 0,
      textCount: 0,
      totalCount: 0,
      imageBytes: 0,
      textBytes: 0,
      totalBytes: 0
    });

    await saveConversationEntry(truncatedConv, { storage, maxCount: 0 });
    await clearConversationHistory({ storage });
    expect(await store.listAllChatImages()).toEqual([]);
    expect(await store.getChatAttachmentsUsage()).toEqual({
      imageCount: 0,
      textCount: 0,
      totalCount: 0,
      imageBytes: 0,
      textBytes: 0,
      totalBytes: 0
    });
  });

  it("经 SW 缓存 RPC 通道透传文本附件元信息与字节账本查询", async () => {
    const fakeIdb = createFakeIdbEnvironment();
    const remoteStore: SubtitleIdbStore = createSubtitleIdbStore({
      indexedDB: fakeIdb.factory,
      dbName: "test-text-att-rpc"
    });
    const handler = createSubtitleCacheHandler(remoteStore, { resolveChatHistoryMaxCount: async () => 0 });
    const sendMessage = vi.fn(
      (message: unknown, callback?: (response: SubtitleCacheResponse) => void) => {
        const msg = message as SubtitleCacheMessage;
        handler(msg, {}, (resp) => callback?.(resp));
        return undefined;
      }
    );

    const ref = computeChatTextAttachmentId(
      "conv-rpc",
      SAMPLE_TS_ATTACHMENT.name,
      SAMPLE_TS_ATTACHMENT.mime,
      SAMPLE_TS_ATTACHMENT.content
    );
    const putResp = await new Promise<SubtitleCacheResponse>((resolve) => {
      sendMessage(
        {
          type: "subtitle-cache",
          op: "put-chat-image",
          chatImage: {
            id: ref,
            conversationId: "conv-rpc",
            bvid: "BV1rpcatt",
            mime: SAMPLE_TS_ATTACHMENT.mime,
            name: SAMPLE_TS_ATTACHMENT.name,
            kind: "text",
            data: bytesToBase64(new TextEncoder().encode(SAMPLE_TS_ATTACHMENT.content))
          }
        },
        resolve
      );
    });
    expect(putResp.ok).toBe(true);

    const getResp = await new Promise<SubtitleCacheResponse>((resolve) => {
      sendMessage({ type: "subtitle-cache", op: "get-chat-image", id: ref }, resolve);
    });
    expect(getResp).toMatchObject({
      ok: true,
      handled: true,
      chatImage: {
        id: ref,
        name: "app.ts",
        kind: "text",
        mime: "text/typescript",
        byteLength: SAMPLE_TS_ATTACHMENT.byteLength
      }
    });

    const usageResp = await new Promise<SubtitleCacheResponse>((resolve) => {
      sendMessage({ type: "subtitle-cache", op: "get-chat-attachments-usage" }, resolve);
    });
    expect(usageResp).toMatchObject({
      ok: true,
      handled: true,
      usage: {
        textCount: 1,
        textBytes: SAMPLE_TS_ATTACHMENT.byteLength,
        totalBytes: SAMPLE_TS_ATTACHMENT.byteLength
      }
    });
  });
});
