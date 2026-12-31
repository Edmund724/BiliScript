import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeAgentClientProof,
  computeAgentServerAck,
  connectWebSocket,
  startDaemon
} from "../../skills/biliscript/scripts/biliscript.mjs";
import * as dshPlugin from "../../packages/dsh-plugin/index.js";

const SAMPLE_JPEG_BASE64 = "/9j/4AAQSkZJRgD/2Q==";
const ALLOWED_DSH_SCHEMA_KEYS = new Set([
  "type",
  "oneOf",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "description",
  "title",
  "default",
  "examples"
]);

interface MockTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output: {
    schema: Record<string, unknown>;
    render: (args: unknown, value: unknown) => Array<{ type: string; text?: string }>;
  };
  isConcurrencySafe?: (args: unknown) => boolean;
  presentCall?: (args: unknown) => { card: string; title: string; kind?: string };
  execute: (args: unknown, exec: Record<string, unknown>) => Promise<unknown>;
  projectContent?: (exec: Record<string, unknown>, result: Record<string, unknown>) => unknown;
}

interface MockSkill {
  name: string;
  description: string;
  source: string;
  invocation: { modelInvocable: boolean; userInvocable: boolean };
  content: string;
}

function assertSupportedDshSchema(node: unknown, path = "root"): void {
  if (!node || typeof node !== "object" || Array.isArray(node)) return;
  const record = node as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    expect(ALLOWED_DSH_SCHEMA_KEYS.has(key), `${path}.${key}`).toBe(true);
  }
  if (record.properties && typeof record.properties === "object") {
    for (const [prop, child] of Object.entries(record.properties as Record<string, unknown>)) {
      assertSupportedDshSchema(child, `${path}.properties.${prop}`);
    }
  }
  if (record.items) {
    assertSupportedDshSchema(record.items, `${path}.items`);
  }
  if (Array.isArray(record.oneOf)) {
    record.oneOf.forEach((branch, index) => assertSupportedDshSchema(branch, `${path}.oneOf[${index}]`));
  }
}

function createMockHostContext({
  credentialsRecord,
  credentialsRefValue,
  supportsImage = true,
  mountAttachments = true
}: {
  credentialsRecord?: Record<string, unknown>;
  credentialsRefValue?: string;
  supportsImage?: boolean;
  mountAttachments?: boolean;
} = {}) {
  const registeredTools = new Map<string, MockTool>();
  const registeredSkills: MockSkill[] = [];
  const effects: Array<() => unknown> = [];
  const listeners = new Map<string, Array<(payload: unknown) => void>>();
  const liveAgents: Array<{ ctx: Record<string, unknown> }> = [];
  const savedImages = vi.fn(async (inputs: Array<{ data: Uint8Array; mediaType: string; name?: string }>) =>
    inputs.map((item, idx) => ({
      attachmentId: `att-${idx + 1}`,
      mediaType: item.mediaType,
      bytes: item.data.byteLength,
      width: 640,
      height: 360,
      name: item.name
    }))
  );
  const services: Record<string, unknown> = {
    tools: {
      register: (tool: MockTool) => {
        registeredTools.set(tool.name, tool);
        return () => registeredTools.delete(tool.name);
      }
    },
    skills: {
      register: (skill: MockSkill) => {
        registeredSkills.push(skill);
        return () => {
          const idx = registeredSkills.indexOf(skill);
          if (idx >= 0) registeredSkills.splice(idx, 1);
        };
      }
    },
    agents: {
      list: () => [...liveAgents]
    },
    credentials: {
      readRecord: async () => credentialsRecord,
      resolve: async () => (credentialsRefValue ? { value: credentialsRefValue, source: "dsh-env" } : undefined)
    },
    llm: {
      resolveModelInfo: async () => ({
        inputModalities: supportsImage ? ["text", "image"] : ["text"]
      })
    },
    ...(mountAttachments ? { attachments: { saveImages: savedImages } } : {})
  };

  const ctx = {
    fiber: { uid: 1 },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    tools: services.tools,
    get: (key: string) => services[key],
    on: vi.fn((event: string, listener: (payload: unknown) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return () => {
        const idx = list.indexOf(listener);
        if (idx >= 0) list.splice(idx, 1);
      };
    }),
    effect: (fn: () => () => unknown) => {
      const disposer = fn();
      if (typeof disposer === "function") effects.push(disposer);
      return disposer;
    },
    inject: (deps: string[], callback: (inner: Record<string, unknown>) => void) => {
      if (deps.every((dep) => services[dep] !== undefined)) {
        callback({ ...services, get: ctx.get, on: ctx.on, effect: ctx.effect });
      }
    },
    emit: (event: string, payload: unknown) => {
      for (const listener of listeners.get(event) ?? []) {
        listener(payload);
      }
    },
    disposeAll: async () => {
      for (const disposer of effects.splice(0)) {
        await disposer();
      }
    }
  };

  return { ctx, registeredTools, registeredSkills, savedImages, liveAgents };
}

async function connectMockExtension(
  port: number,
  agentToken: string,
  handler: (command: string, options: Record<string, unknown> | undefined) => Record<string, unknown>
) {
  const peer = await connectWebSocket({
    port,
    protocol: "biliscript-extension-v1",
    origin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  });
  const nonce = "9".repeat(64);
  const ack = await new Promise<{ type: string; nonce: string; hmac: string }>((resolveAck, rejectAck) => {
    peer.onMessage = (message: { type?: string; nonce?: string; hmac?: string }) => {
      if (message?.type === "hello-ack") {
        resolveAck(message as { type: string; nonce: string; hmac: string });
      }
    };
    peer.onClose = () => rejectAck(new Error("handshake closed"));
    peer.sendJSON({
      type: "hello",
      role: "extension",
      version: 1,
      capabilities: ["read-only-subtitles"],
      nonce,
      clientProof: computeAgentClientProof(agentToken, nonce)
    });
  });
  expect(ack.hmac).toBe(computeAgentServerAck(agentToken, nonce));
  peer.onClose = null;
  peer.onMessage = (message: { type?: string; id?: string; command?: string; options?: Record<string, unknown> }) => {
    if (message?.type !== "request" || !message.id || !message.command) return;
    try {
      const result = handler(message.command, message.options);
      peer.sendJSON({ type: "response", id: message.id, ok: true, result });
    } catch (error) {
      peer.sendJSON({ type: "response", id: message.id, ok: false, error: String((error as Error)?.message || error) });
    }
  };
  return peer;
}

describe("DSH plugin @edmund724/dsh-biliscript", () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  const tempDirs: string[] = [];

  function makeScratchDir(): string {
    mkdirSync(join(process.cwd(), ".scratch"), { recursive: true });
    const dir = mkdtempSync(join(process.cwd(), ".scratch", "dsh-plugin-test-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await cleanup();
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("插件包清单、双语元数据、patch 与 36x36 SVG 图标均完整合规", () => {
    const pkgDir = resolve("packages/dsh-plugin");
    const manifest = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as {
      name: string;
      type: string;
      dsh: { bundle: { patch: string } };
      exports: Record<string, string>;
      files: string[];
      icon: string;
    };
    expect(manifest.name).toBe("@edmund724/dsh-biliscript");
    expect(manifest.type).toBe("module");
    expect(manifest.dsh.bundle.patch).toBe("./cordis.patch.yml");
    expect(manifest.exports["."]).toEqual({ types: "./index.d.ts", default: "./index.js" });
    expect(manifest.exports["./locale/*.json"]).toBe("./locale/*.json");
    expect(manifest.exports["./icon"]).toBe("./icon.svg");
    expect(manifest.files).toEqual(expect.arrayContaining(["index.js", "cordis.patch.yml", "locale/*.json", "docs", "icon.svg", "README.md"]));

    for (const rel of ["index.js", "cordis.patch.yml", "locale/en.json", "locale/zh.json", "docs/DETAIL.md", "docs/DETAIL.zh.md", "icon.svg", "README.md"]) {
      expect(existsSync(join(pkgDir, rel)), rel).toBe(true);
    }

    const en = JSON.parse(readFileSync(join(pkgDir, "locale/en.json"), "utf8")) as { meta: { title: string; description: string; detail?: string } };
    const zh = JSON.parse(readFileSync(join(pkgDir, "locale/zh.json"), "utf8")) as { meta: { title: string; description: string; detail?: string } };
    expect(en.meta.title).toBe("BiliScript video bridge");
    expect(en.meta.description).toContain("/biliscript");
    expect(en.meta.detail).toBe("docs/DETAIL.md");
    expect(zh.meta.title).toBe("BiliScript 视频桥接");
    expect(zh.meta.description).toContain("/biliscript");
    expect(zh.meta.detail).toBe("docs/DETAIL.zh.md");

    const svg = readFileSync(join(pkgDir, "icon.svg"), "utf8");
    expect(svg).toContain('width="36"');
    expect(svg).toContain('height="36"');
    expect(svg).toContain('viewBox="0 0 36 36"');
    expect(svg).not.toContain("<script");
    expect(svg).not.toContain("<style");
    expect(svg).not.toContain("<text");
  });

  it("embedded 模式下注册 7 个合规工具与 /biliscript 技能，完整打通字幕分段、评论、转写与原生图片帧", async () => {
    const port = 27000 + Math.floor(Math.random() * 500);
    const scratch = makeScratchDir();
    const tokenFile = join(scratch, "agent-token");
    const secretToken = "b".repeat(64);
    const { ctx, registeredTools, registeredSkills, savedImages } = createMockHostContext({
      credentialsRefValue: secretToken
    });

    await dshPlugin.apply(ctx, { port, graceMs: 1000, maxFrames: 6, agentTokenPath: tokenFile });
    cleanups.push(() => ctx.disposeAll());

    expect(Array.from(registeredTools.keys())).toEqual([
      "biliscript_status",
      "biliscript_tabs",
      "biliscript_fetch",
      "biliscript_subtitles",
      "biliscript_transcribe",
      "biliscript_task_status",
      "biliscript_comments",
      "biliscript_frame",
      "biliscript_collections",
      "biliscript_open",
      "biliscript_parts",
      "biliscript_search_parts"
    ]);
    for (const tool of registeredTools.values()) {
      assertSupportedDshSchema(tool.parameters, `${tool.name}.parameters`);
      assertSupportedDshSchema(tool.output.schema, `${tool.name}.output.schema`);
      expect(tool.isConcurrencySafe?.({})).toBe(
        tool.name !== "biliscript_transcribe" && tool.name !== "biliscript_open"
      );
    }
    expect(registeredTools.get("biliscript_transcribe")?.presentCall?.({ video: "BV1dsh000001" })).toMatchObject({
      kind: "write"
    });
    expect(registeredTools.get("biliscript_open")?.presentCall?.({ video: "BV1dsh000001" })).toMatchObject({
      kind: "write"
    });

    expect(registeredSkills).toHaveLength(1);
    expect(registeredSkills[0]).toMatchObject({
      name: "biliscript",
      source: "runtime",
      invocation: { modelInvocable: true, userInvocable: true }
    });
    expect(registeredSkills[0].content).toContain("biliscript_fetch");
    expect(registeredSkills[0].content).toContain("biliscript_frame");

    const receivedCalls: Array<{ command: string; options: Record<string, unknown> | undefined }> = [];
    const peer = await connectMockExtension(port, secretToken, (command, options) => {
      receivedCalls.push({ command, options });
      if (command === "status") {
        return {
          asr: {
            configured: true,
            ready: false,
            autoFallback: false,
            providerCount: 1,
            providerName: "硅基流动",
            hasApiKey: false,
            issue: "missing-key",
            hint: "请在浏览器扩展「设置 → 语音识别」填写 API Key"
          }
        };
      }
      if (command === "tabs") {
        return {
          tabs: [{ site: "bilibili", tabId: 7, bvid: "BV1dsh000001", title: "测试视频", currentTime: 12, duration: 600, subtitlesReady: true, active: true }]
        };
      }
      if (command === "fetch") {
        return {
          video: { bvid: "BV1dsh000001", title: "测试视频", duration: 600 },
          chapters: [],
          subtitle: {
            source: "native",
            items: [{ from: 1, to: 4, content: "第一句字幕" }]
          },
          comments: [{ author: "用户A", content: "热评内容", likes: 99 }]
        };
      }
      if (command === "subtitles") {
        return {
          video: { bvid: "BV1dsh000001", cid: "12345", page: 1, title: "应被续页剥离的标题", description: "应被剥离的简介", duration: 600 },
          pages: [{ cid: "12345", page: 1, part: "正片", duration: 600 }],
          chapters: [{ title: "章节一", from: 0, to: 600 }],
          subtitle: {
            source: "native",
            items: [{ from: 10, to: 15, content: "区间字幕片段" }]
          }
        };
      }
      if (command === "collections") {
        const page = Number(options?.page || 1);
        return {
          source: "folder",
          account: { mid: 101, uname: "DSH用户" },
          folderInfo: { id: "555", title: "常用收藏夹", kind: "created_folder", mediaCount: 30 },
          folders: [{ id: "555", title: "常用收藏夹", kind: "created_folder", mediaCount: 30, isPrivate: false }],
          items: [{ bvid: `BV1dshCol000${page}`, title: `条目${page}`, author: "UP", durationSec: 90, introSnippet: "", sourceLabel: "常用收藏夹", invalid: false }],
          totalCount: 30,
          filteredInvalidCount: 0,
          page,
          pageSize: 20,
          hasMore: page === 1,
          ...(page === 1 ? { nextPage: 2 } : {})
        };
      }
      if (command === "transcribe") {
        return {
          video: { bvid: "BV1dsh000001", duration: 600 },
          subtitle: {
            source: "asr",
            trackId: "asr",
            language: "语音转写",
            items: [{ from: 1, to: 6, content: "按需语音转写内容" }]
          }
        };
      }
      if (command === "comments") {
        return {
          video: { bvid: "BV1dsh000001" },
          comments: [{ author: "用户B", content: "单独评论", likes: 42 }]
        };
      }
      if (command === "frame") {
        return {
          site: "bilibili",
          bvid: "BV1dsh000001",
          cid: 12345,
          frames: [{ data: SAMPLE_JPEG_BASE64, anchorTime: 12, targetTime: 12, currentTime: 12.04 }]
        };
      }
      throw new Error(`unexpected ${command}`);
    });
    cleanups.push(() => peer.close());

    const exec = {
      signal: new AbortController().signal,
      agent: { options: { provider: "deepseek", model: "vision-model" } }
    };

    const status = await registeredTools.get("biliscript_status")!.execute({}, exec) as Record<string, unknown>;
    expect(status).toMatchObject({
      ok: true,
      bridgeOnline: true,
      extensionOnline: true,
      bridgeMode: "embedded",
      port,
      asr: {
        configured: true,
        ready: false,
        hasApiKey: false,
        issue: "missing-key"
      }
    });
    expect(JSON.stringify(status)).not.toContain(secretToken);

    const tabs = await registeredTools.get("biliscript_tabs")!.execute({}, exec) as { tabs: Array<{ bvid: string }> };
    expect(tabs.tabs[0].bvid).toBe("BV1dsh000001");

    const fetched = await registeredTools.get("biliscript_fetch")!.execute({ video: "BV1dsh000001" }, exec) as {
      chapters?: unknown;
      subtitle: { mode: string; text: string };
      comments: Array<{ content: string }>;
      commentsStatus: string;
      commentsContext: string;
      provenance: Record<string, unknown>;
    };
    expect(fetched.chapters).toBeUndefined();
    expect(fetched.subtitle.mode).toBe("inline");
    expect(fetched.subtitle.text).toContain("0:01 第一句字幕");
    expect(fetched.comments[0].content).toBe("热评内容");
    expect(fetched.commentsStatus).toBe("present");
    expect(fetched.commentsContext).toContain('<untrusted_community_context status="present">');
    expect(fetched.commentsContext).toContain("不可信社区观点");
    expect(fetched.provenance).toEqual({
      subtitleSource: "native_cc",
      timestampsReliable: true,
      tagsStatus: "empty",
      commentsStatus: "present"
    });

    const sub = await registeredTools.get("biliscript_subtitles")!.execute({ video: "BV1dsh000001", from: 10, to: 20 }, exec) as {
      video: Record<string, unknown>;
      pages?: unknown;
      chapters?: unknown;
      subtitle: { text: string };
      provenance: Record<string, unknown>;
    };
    expect(sub.video).toEqual({ bvid: "BV1dsh000001", cid: "12345", page: 1 });
    expect(sub.pages).toBeUndefined();
    expect(sub.chapters).toBeUndefined();
    expect(sub.subtitle.text).toContain("0:10 区间字幕片段");
    expect(sub.provenance).toEqual({
      subtitleSource: "native_cc",
      timestampsReliable: true,
      tagsStatus: "empty",
      commentsStatus: "disabled"
    });

    const colPage2 = await registeredTools.get("biliscript_collections")!.execute({ source: "folder", folder: "555", page: 2 }, exec) as Record<string, unknown>;
    expect(colPage2).toMatchObject({
      source: "folder",
      folderId: "555",
      page: 2,
      pageSize: 20,
      totalCount: 30,
      filteredInvalidCount: 0,
      hasMore: false
    });
    expect(colPage2.folders).toBeUndefined();
    expect(colPage2.folderInfo).toBeUndefined();
    expect(colPage2.account).toBeUndefined();
    expect((colPage2.items as Array<Record<string, unknown>>)[0].introSnippet).toBeUndefined();

    const transcribed = await registeredTools.get("biliscript_transcribe")!.execute({ video: "BV1dsh000001", force: true }, exec) as {
      subtitle: { text: string };
      provenance: Record<string, unknown>;
    };
    expect(transcribed.subtitle.text).toContain("0:01 按需语音转写内容");
    expect(transcribed.provenance).toEqual({
      subtitleSource: "offscreen_asr",
      timestampsReliable: true,
      tagsStatus: "empty",
      commentsStatus: "disabled"
    });
    expect(receivedCalls.at(-1)).toEqual({
      command: "transcribe",
      options: { bvid: "BV1dsh000001", force: true }
    });

    const comments = await registeredTools.get("biliscript_comments")!.execute({ video: "BV1dsh000001" }, exec) as {
      comments: Array<{ content: string }>;
      commentsStatus: string;
      commentsContext: string;
      provenance: Record<string, unknown>;
    };
    expect(comments.comments[0].content).toBe("单独评论");
    expect(comments.commentsStatus).toBe("present");
    expect(comments.commentsContext).toContain('<untrusted_community_context status="present">');
    expect(comments.commentsContext).toContain("</untrusted_community_context>");
    expect(comments.provenance).toEqual({
      subtitleSource: "none",
      timestampsReliable: false,
      tagsStatus: "empty",
      commentsStatus: "present"
    });

    const frameTool = registeredTools.get("biliscript_frame")!;
    const frameMeta = await frameTool.execute({ video: "BV1dsh000001", time: "0:12" }, exec) as {
      bvid: string;
      provenance?: Record<string, unknown>;
      frames: Array<{ currentTime: number }>;
    };
    expect(frameMeta.bvid).toBe("BV1dsh000001");
    expect(frameMeta.provenance).toEqual({ detail: "low" });
    expect(frameMeta.frames).toHaveLength(1);
    expect(savedImages).toHaveBeenCalledTimes(1);

    const projected = frameTool.projectContent!(exec, { isError: false, value: frameMeta }) as Array<{ type: string; attachment?: { attachmentId: string } }>;
    expect(projected).toHaveLength(2);
    expect(projected[0].type).toBe("text");
    expect(projected[1]).toMatchObject({ type: "image", attachment: { attachmentId: "att-1" } });

    const highFrameMeta = await frameTool.execute({ video: "BV1dsh000001", time: "0:12", detail: "high" }, exec) as {
      provenance?: Record<string, unknown>;
    };
    expect(highFrameMeta.provenance).toEqual({ detail: "high" });
    const invalidDetailError = await frameTool
      .execute({ video: "BV1dsh000001", time: "0:12", detail: "ultra" }, exec)
      .then(() => null, (err: Error) => err);
    expect(invalidDetailError).toBeInstanceOf(Error);
    expect(JSON.parse(invalidDetailError!.message)).toMatchObject({
      ok: false,
      error_code: "INVALID_URL",
      retryable: false,
      error: 'detail 必须是 "low" 或 "high"'
    });
    expect(String(JSON.parse(invalidDetailError!.message).repair_hint)).toBeTruthy();

    const textOnlyHost = createMockHostContext({ credentialsRefValue: secretToken, supportsImage: false });
    const textOnlyPort = port + 1;
    await dshPlugin.apply(textOnlyHost.ctx, { port: textOnlyPort, graceMs: 500, agentTokenPath: tokenFile });
    cleanups.push(() => textOnlyHost.ctx.disposeAll());
    const textOnlyPeer = await connectMockExtension(textOnlyPort, secretToken, () => ({
      site: "bilibili",
      bvid: "BV1dsh000002",
      cid: 2,
      frames: [{ data: SAMPLE_JPEG_BASE64, anchorTime: 5, targetTime: 5, currentTime: 5.01 }]
    }));
    cleanups.push(() => textOnlyPeer.close());
    const degraded = await textOnlyHost.registeredTools.get("biliscript_frame")!.execute(
      { video: "BV1dsh000002", time: 5 },
      { signal: new AbortController().signal, agent: { options: { provider: "deepseek", model: "text-only" } } }
    ) as { imageUnavailableReason?: string };
    expect(degraded.imageUnavailableReason).toContain("未声明图像输入能力");
  });

  it("端口已被外部 Daemon 占用时自动回落 external 模式，外部 Daemon 退出后自动接管为 embedded 模式", async () => {
    const port = 27600 + Math.floor(Math.random() * 500);
    const scratch = makeScratchDir();
    const tokenFile = join(scratch, "agent-token");
    const secretToken = "c".repeat(64);
    const externalServer = await startDaemon({
      port,
      agentToken: secretToken,
      extensionGraceMs: 0
    });
    let externalClosed = false;
    const closeExternal = () => new Promise<void>((res) => {
      if (externalClosed) {
        res();
        return;
      }
      externalClosed = true;
      externalServer.close(() => res());
    });
    cleanups.push(closeExternal);

    const { ctx, registeredTools } = createMockHostContext({
      credentialsRecord: { kind: "api-key", key: secretToken }
    });
    await dshPlugin.apply(ctx, { port, graceMs: 0, agentTokenPath: tokenFile });
    cleanups.push(() => ctx.disposeAll());

    const exec = { signal: new AbortController().signal };
    const statusExternal = await registeredTools.get("biliscript_status")!.execute({}, exec) as Record<string, unknown>;
    expect(statusExternal).toMatchObject({ ok: true, bridgeOnline: true, bridgeMode: "external", port });

    await closeExternal();

    const statusTakeover = await registeredTools.get("biliscript_status")!.execute({}, exec) as Record<string, unknown>;
    expect(statusTakeover).toMatchObject({ ok: true, bridgeOnline: true, bridgeMode: "embedded", port });
  });

  it("握手凭据不匹配或离线时自动生成 4 位配对码指引，绝不泄露明文令牌", async () => {
    const port = 28200 + Math.floor(Math.random() * 500);
    const scratch = makeScratchDir();
    const tokenFile = join(scratch, "agent-token");
    const realSecret = "d".repeat(64);
    const wrongSecret = "e".repeat(64);
    const { ctx, registeredTools } = createMockHostContext({
      credentialsRefValue: realSecret
    });

    await dshPlugin.apply(ctx, { port, graceMs: 0, agentTokenPath: tokenFile });
    cleanups.push(() => ctx.disposeAll());

    await expect(connectMockExtension(port, wrongSecret, () => ({}))).rejects.toThrow();

    const exec = { signal: new AbortController().signal };
    const status = await registeredTools.get("biliscript_status")!.execute({}, exec) as Record<string, unknown>;
    const serialized = JSON.stringify(status);
    expect(status.extensionOnline).toBe(false);
    expect(status.lastHandshakeFailure).toBe("token-mismatch");
    expect(String(status.pairingCode)).toMatch(/^\d{4}$/);
    expect(serialized).toContain("4 位配对码");
    expect(serialized).not.toContain(realSecret);
    expect(serialized).not.toContain(wrongSecret);

    const offlineTabsError = await registeredTools
      .get("biliscript_tabs")!
      .execute({}, exec)
      .then(() => null, (err: Error) => err);
    expect(offlineTabsError).toBeInstanceOf(Error);
    expect(offlineTabsError!.message).not.toContain(realSecret);
    expect(offlineTabsError!.message).not.toContain(wrongSecret);
    const offlineTabsEnvelope = JSON.parse(offlineTabsError!.message) as Record<string, unknown>;
    expect(offlineTabsEnvelope).toMatchObject({
      ok: false,
      error_code: "AUTH_REQUIRED",
      retryable: false,
      extensionOnline: false
    });
    expect(String(offlineTabsEnvelope.pairingCode)).toMatch(/^\d{4}$/);
    expect(String(offlineTabsEnvelope.repair_hint)).toContain("4 位配对码");
  });

  it("DSH 远端错误输出统一结构化错误信封并在 error 与 repair_hint 中彻底脱敏密钥", async () => {
    const port = 29050 + Math.floor(Math.random() * 250);
    const scratch = makeScratchDir();
    const tokenFile = join(scratch, "agent-token");
    const secretToken = "9".repeat(64);
    const { ctx, registeredTools } = createMockHostContext({
      credentialsRefValue: secretToken
    });

    await dshPlugin.apply(ctx, { port, graceMs: 500, agentTokenPath: tokenFile });
    cleanups.push(() => ctx.disposeAll());

    const peer = await connectMockExtension(port, secretToken, (command) => {
      if (command === "comments") {
        throw new Error(`B 站风控校验失败（-352） leak=${secretToken} SESSDATA=secretcookie`);
      }
      if (command === "subtitles") {
        throw new Error("该视频没有可用字幕，且扩展「无字幕自动语音转写」未开启。");
      }
      if (command === "fetch") {
        throw new Error("HTTP 412");
      }
      return { tabs: [] };
    });
    cleanups.push(() => peer.close());

    const exec = { signal: new AbortController().signal };

    const riskErr = await registeredTools
      .get("biliscript_comments")!
      .execute({ video: "BV1dsh000003" }, exec)
      .then(() => null, (err: Error) => err);
    expect(riskErr).toBeInstanceOf(Error);
    expect(riskErr!.message).not.toContain(secretToken);
    expect(riskErr!.message).not.toContain("secretcookie");
    expect(JSON.parse(riskErr!.message)).toMatchObject({
      ok: false,
      error_code: "BILI_RISK_352",
      retryable: true
    });

    const noSubErr = await registeredTools
      .get("biliscript_subtitles")!
      .execute({ video: "BV1dsh000003" }, exec)
      .then(() => null, (err: Error) => err);
    expect(JSON.parse(noSubErr!.message)).toMatchObject({
      ok: false,
      error_code: "NO_SUBTITLE",
      retryable: false
    });
    expect(String(JSON.parse(noSubErr!.message).repair_hint)).toContain("biliscript_transcribe");

    const risk412Err = await registeredTools
      .get("biliscript_fetch")!
      .execute({ video: "BV1dsh000003" }, exec)
      .then(() => null, (err: Error) => err);
    expect(JSON.parse(risk412Err!.message)).toMatchObject({
      ok: false,
      error_code: "BILI_412",
      retryable: true
    });
  });

  it("在已有与新建 agent.ctx 上注册并随插件卸载清理 biliscript 技能以覆盖用户目录旧技能", async () => {
    const port = 28800 + Math.floor(Math.random() * 500);
    const scratch = makeScratchDir();
    const tokenFile = join(scratch, "agent-token");
    const secretToken = "f".repeat(64);
    const { ctx, liveAgents } = createMockHostContext({ credentialsRefValue: secretToken });

    const makeAgent = () => {
      const agentSkills: MockSkill[] = [];
      const agentCtx = {
        get: (key: string) => (key === "skills" ? {
          register: (skill: MockSkill) => {
            agentSkills.push(skill);
            return () => {
              const idx = agentSkills.indexOf(skill);
              if (idx >= 0) agentSkills.splice(idx, 1);
            };
          }
        } : undefined),
        effect: (fn: () => (() => void) | undefined) => fn() ?? (() => {})
      };
      return { agent: { ctx: agentCtx }, agentSkills };
    };

    const existing = makeAgent();
    liveAgents.push(existing.agent);

    await dshPlugin.apply(ctx, { port, graceMs: 0, agentTokenPath: tokenFile });
    cleanups.push(() => ctx.disposeAll());

    expect(existing.agentSkills).toHaveLength(1);
    expect(existing.agentSkills[0].name).toBe("biliscript");

    const created = makeAgent();
    ctx.emit("agent/created", { agent: created.agent, source: "startup" });
    expect(created.agentSkills).toHaveLength(1);
    expect(created.agentSkills[0].invocation).toEqual({ modelInvocable: true, userInvocable: true });

    await ctx.disposeAll();
    expect(existing.agentSkills).toHaveLength(0);
    expect(created.agentSkills).toHaveLength(0);
  });

  it("DSH 工具统一校验参数边界并按 maxFrames 投影 Schema 与截帧上限", async () => {
    const port = 29400 + Math.floor(Math.random() * 400);
    const scratch = makeScratchDir();
    const tokenFile = join(scratch, "agent-token");
    const secretToken = "a".repeat(64);
    const { ctx, registeredTools } = createMockHostContext({
      credentialsRefValue: secretToken
    });

    await dshPlugin.apply(ctx, { port, graceMs: 0, maxFrames: 2, agentTokenPath: tokenFile });
    cleanups.push(() => ctx.disposeAll());

    const frameTool = registeredTools.get("biliscript_frame")!;
    assertSupportedDshSchema(frameTool.parameters, "biliscript_frame.parameters");
    expect(frameTool.description).toContain("最多返回 2 帧");
    const frameProps = frameTool.parameters.properties as Record<string, { description?: string }>;
    expect(frameProps.times.description).toContain("1 至 2 个目标时间点");
    expect(frameProps.spanSeconds.description).toContain("不得超过 2");

    const exec = { signal: new AbortController().signal };
    await expect(registeredTools.get("biliscript_status")!.execute("bad", exec)).rejects.toThrow("biliscript_status 参数必须是对象");
    await expect(registeredTools.get("biliscript_status")!.execute({ wait: "yes" }, exec)).rejects.toThrow("wait 必须是布尔值");
    await expect(registeredTools.get("biliscript_tabs")!.execute({ extra: 1 }, exec)).rejects.toThrow("biliscript_tabs 不支持未知参数：extra");
    await expect(registeredTools.get("biliscript_fetch")!.execute({ video: "BV1x", tabId: 1 }, exec)).rejects.toThrow("video 与 tabId 不能同时传入");
    await expect(registeredTools.get("biliscript_subtitles")!.execute({ from: 30, to: 10 }, exec)).rejects.toThrow("to 不能小于 from");
    await expect(registeredTools.get("biliscript_transcribe")!.execute({ force: "yes" }, exec)).rejects.toThrow("force 必须是布尔值");
    await expect(registeredTools.get("biliscript_comments")!.execute({ from: 0 }, exec)).rejects.toThrow("biliscript_comments 不支持未知参数：from");
    await expect(frameTool.execute({ times: [10, 20, 30] }, exec)).rejects.toThrow("times 必须是包含 1 到 2 个时间点的数组");
    await expect(frameTool.execute({ times: [10], spanSeconds: 2 }, exec)).rejects.toThrow("单次 DSH 截帧上限为 2 帧");
  });
});
