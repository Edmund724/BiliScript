import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  applySubtitleSpillover,
  formatMcpSubtitlePayload,
  isSubtitleContinuationRequest,
  prepareCliSubtitlePayload
} from "../../agent-bridge/formatting.mjs";
import {
  buildDshToolSpecs,
  executeBridgeTool,
  MCP_TOOLS,
  McpParamError
} from "../../agent-bridge/tool-schema.mjs";
import { MCP_SERVER_INSTRUCTIONS, parseCliArgs } from "../../agent-bridge/cli-entry.mjs";
import { createBiliScriptSkill } from "../../packages/dsh-plugin/src/skill.mjs";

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

function assertAllowedDshSchema(node: unknown, path = "root"): void {
  if (!node || typeof node !== "object" || Array.isArray(node)) return;
  const record = node as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    expect(ALLOWED_DSH_SCHEMA_KEYS.has(key), `${path}.${key}`).toBe(true);
  }
  if (record.properties && typeof record.properties === "object") {
    for (const [prop, child] of Object.entries(record.properties as Record<string, unknown>)) {
      assertAllowedDshSchema(child, `${path}.properties.${prop}`);
    }
  }
  if (record.items) {
    assertAllowedDshSchema(record.items, `${path}.items`);
  }
  if (Array.isArray(record.oneOf)) {
    record.oneOf.forEach((branch, index) => assertAllowedDshSchema(branch, `${path}.oneOf[${index}]`));
  }
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  mkdirSync(join(process.cwd(), ".scratch"), { recursive: true });
  const dir = mkdtempSync(join(process.cwd(), ".scratch", prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createChapterVideoPayload(command = "fetch") {
  const chapters = [
    { title: "开场", from: 0, to: 100 },
    { title: "核心方案", from: 100, to: 200 },
    { title: "总结", from: 200, to: 300 }
  ];
  const items = [
    { from: 0, to: 10, content: "开场第一句" },
    { from: 40, to: 50, content: "开场第二句" },
    { from: 100, to: 110, content: "核心第一句" },
    { from: 150, to: 160, content: "核心第二句" },
    { from: 180, to: 190, content: "核心第三句" },
    { from: 210, to: 220, content: "总结第一句" }
  ];
  return {
    ok: true,
    command,
    site: "bilibili",
    bvid: "BV1index00001",
    cid: "10001",
    video: {
      site: "bilibili",
      bvid: "BV1index00001",
      cid: "10001",
      page: 1,
      title: "索引与分段测试视频",
      duration: 300,
      description: "不应出现在续页中的简介"
    },
    pages: [{ page: 1, cid: "10001", part: "正片", duration: 300 }],
    chapters,
    subtitle: {
      source: "bilibili",
      trackId: "zh-CN",
      language: "中文",
      items
    },
    comments: [{ uname: "观众", like: 5, message: "评论" }],
    commentsStatus: "present"
  };
}

describe("字幕分段索引与按需区间拉取 (#324)", () => {
  it("index 模式返回章节分段目录与总量元数据，不含正文且不透传 mode/segment 给守护进程", async () => {
    const seenDaemonOptions: Array<{ command: string; options: unknown }> = [];
    const transport = async (command: string, options?: unknown) => {
      seenDaemonOptions.push({ command, options });
      return createChapterVideoPayload(command);
    };

    const result = await executeBridgeTool(
      "biliscript_fetch",
      { video: "BV1index00001", mode: "index" },
      transport,
      { surfaceLabel: "MCP", subtitleDelivery: "windowed" }
    );

    expect(seenDaemonOptions).toEqual([
      { command: "fetch", options: { bvid: "BV1index00001" } }
    ]);
    expect(result.untrusted_content).toBe(true);
    expect(result.provenance).toMatchObject({
      subtitleSource: "native_cc",
      timestampsReliable: true,
      commentsStatus: "present"
    });
    const subtitle = result.subtitle as Record<string, unknown>;
    expect(subtitle).toMatchObject({
      mode: "index",
      outlineSource: "chapters",
      count: 6,
      totalCount: 6,
      totalDuration: 300,
      segmentCount: 3,
      from: 0,
      to: 220
    });
    expect(subtitle.text).toBeUndefined();
    expect(subtitle.items).toBeUndefined();
    expect(subtitle.previewText).toBeUndefined();
    expect(subtitle.outline).toEqual([
      { segment: 1, title: "开场", from: 0, to: 100, count: 2, preview: "开场第一句 开场第二句" },
      { segment: 2, title: "核心方案", from: 100, to: 200, count: 3, preview: "核心第一句 核心第二句 核心第三句" },
      { segment: 3, title: "总结", from: 200, to: 300, count: 1, preview: "总结第一句" }
    ]);
    expect(String(subtitle.hint)).toContain("segment");
    expect(String(subtitle.hint)).toContain("from, to");
  });

  it("无章节视频在跨空时间桶时生成连续 1-based segment 编号", () => {
    const result = formatMcpSubtitlePayload(
      {
        video: { bvid: "BV1bucket0001", duration: 1200 },
        chapters: [],
        subtitle: {
          source: "bilibili",
          trackId: "zh-CN",
          language: "中文",
          items: [
            { from: 5, to: 10, content: "第一段开头" },
            { from: 910, to: 920, content: "跳过两桶后的内容" }
          ]
        }
      },
      { mode: "index" }
    );
    expect(result.subtitle).toMatchObject({
      mode: "index",
      outlineSource: "buckets",
      segmentCount: 2,
      totalCount: 2,
      totalDuration: 1200
    });
    expect((result.subtitle as { outline: Array<Record<string, unknown>> }).outline).toEqual([
      { segment: 1, from: 0, to: 300, count: 1, preview: "第一段开头" },
      { segment: 2, from: 900, to: 1200, count: 1, preview: "跳过两桶后的内容" }
    ]);
  });

  it("segment 支持整数与字符串 ID 精确拉取并保持与 index 计数一致，segment>1 触发续页精简信封", async () => {
    const seenDaemonOptions: Array<{ command: string; options: unknown }> = [];
    const transport = async (command: string, options?: unknown) => {
      seenDaemonOptions.push({ command, options });
      return createChapterVideoPayload(command);
    };

    const byNumber = await executeBridgeTool(
      "biliscript_subtitles",
      { video: "BV1index00001", segment: 2 },
      transport,
      { surfaceLabel: "MCP", subtitleDelivery: "windowed" }
    );
    const byString = await executeBridgeTool(
      "biliscript_subtitles",
      { video: "BV1index00001", segment: "2" },
      transport,
      { surfaceLabel: "MCP", subtitleDelivery: "windowed" }
    );

    expect(seenDaemonOptions).toEqual([
      { command: "subtitles", options: { bvid: "BV1index00001" } },
      { command: "subtitles", options: { bvid: "BV1index00001" } }
    ]);
    expect(byNumber).toEqual(byString);
    expect(byNumber.untrusted_content).toBe(true);
    expect(byNumber.video).toEqual({ site: "bilibili", bvid: "BV1index00001", cid: "10001", page: 1 });
    expect(byNumber.chapters).toBeUndefined();
    expect(byNumber.comments).toBeUndefined();
    expect(byNumber.pages).toBeUndefined();
    expect(byNumber.subtitle).toMatchObject({
      mode: "inline",
      segment: 2,
      segmentTitle: "核心方案",
      segmentCount: 3,
      totalCount: 6,
      totalDuration: 300,
      count: 3,
      from: 100,
      to: 190,
      text: "1:40 核心第一句\n2:30 核心第二句\n3:00 核心第三句"
    });
    expect(isSubtitleContinuationRequest({ segment: 1 })).toBe(false);
    expect(isSubtitleContinuationRequest({ segment: 2 })).toBe(true);
    expect(isSubtitleContinuationRequest({ segment: "3" })).toBe(true);
  });

  it("越界 segment、空字幕 index 与空 from/to 区间安全返回 emptyRange 与总览元数据", async () => {
    const transport = async (command: string) => createChapterVideoPayload(command);

    const outOfRangeSeg = await executeBridgeTool(
      "biliscript_subtitles",
      { video: "BV1index00001", segment: 99 },
      transport,
      { surfaceLabel: "MCP", subtitleDelivery: "windowed" }
    );
    expect(outOfRangeSeg.untrusted_content).toBe(true);
    expect(outOfRangeSeg.subtitle).toMatchObject({
      mode: "inline",
      emptyRange: true,
      segment: 99,
      segmentCount: 3,
      totalCount: 6,
      totalDuration: 300,
      count: 0,
      from: 0,
      to: 220
    });
    expect(String((outOfRangeSeg.subtitle as Record<string, unknown>).hint)).toContain("1..3");

    const emptyRange = await executeBridgeTool(
      "biliscript_subtitles",
      { video: "BV1index00001", from: 5000, to: 6000 },
      transport,
      { surfaceLabel: "MCP", subtitleDelivery: "windowed" }
    );
    expect(emptyRange.untrusted_content).toBe(true);
    expect(emptyRange.subtitle).toMatchObject({
      mode: "inline",
      emptyRange: true,
      requestedFrom: 5000,
      requestedTo: 6000,
      segmentCount: 3,
      totalCount: 6,
      totalDuration: 300,
      count: 0,
      from: 0,
      to: 220
    });
    expect(String((emptyRange.subtitle as Record<string, unknown>).hint)).toContain("mode=\"index\"");

    const emptyVideoIndex = formatMcpSubtitlePayload(
      {
        video: { bvid: "BV1empty00001", duration: 120 },
        chapters: [],
        subtitle: { source: "none", items: [] }
      },
      { mode: "index" }
    );
    expect(emptyVideoIndex.subtitle).toMatchObject({
      mode: "index",
      count: 0,
      totalCount: 0,
      segmentCount: 0,
      totalDuration: 120,
      from: null,
      to: null,
      outline: []
    });
  });

  it("CLI 和 MCP 对空章节保留该章标题与时间范围", () => {
    const video = createChapterVideoPayload();
    video.subtitle.items = video.subtitle.items.slice(0, 2);
    const cli = prepareCliSubtitlePayload(video, { segment: "2" });
    const mcp = formatMcpSubtitlePayload(video, { segment: 2 });
    expect(cli.subtitle).toMatchObject({
      emptyRange: true,
      segment: 2,
      segmentTitle: "核心方案",
      segmentCount: 3,
      totalCount: 2,
      from: 100,
      to: 200
    });
    expect(mcp.subtitle).toEqual(cli.subtitle);
  });

  it("长视频的空区间提示按视频时长显示小时，命中正文按字幕跨度显示时间", () => {
    const video = createChapterVideoPayload();
    video.video.duration = 4100;
    const empty = prepareCliSubtitlePayload(video, { from: 4000 });
    expect(empty.subtitle).toMatchObject({ hint: expect.stringContaining("0:00:00–0:03:40") });
    expect(formatMcpSubtitlePayload(video, { from: 4000 }).subtitle).toEqual(empty.subtitle);
    expect(formatMcpSubtitlePayload(video, { from: 220 }).subtitle).toMatchObject({ text: "3:30 总结第一句" });
  });

  it("同一字节预算下分段截断保留全片计数，时间范围截断保留区间计数", () => {
    const video = createChapterVideoPayload();
    const budget = { maxRangeBytes: new TextEncoder().encode("1:40 核心第一句").length };
    const segment = formatMcpSubtitlePayload(video, { segment: 2 }, budget);
    const range = formatMcpSubtitlePayload(video, { from: 100, to: 190 }, budget);
    expect(segment.subtitle).toMatchObject({ text: "1:40 核心第一句", totalCount: 6, nextFrom: 150 });
    expect(range.subtitle).toMatchObject({ text: "1:40 核心第一句", totalCount: 3, nextFrom: 150 });
  });

  it("from/to 对未预过滤列表按重叠边界准确裁剪，且超 48 KiB 截断提示推荐索引或缩小范围", () => {
    const clipped = formatMcpSubtitlePayload(
      {
        video: { bvid: "BV1clip000001", duration: 300 },
        chapters: [],
        subtitle: {
          source: "bilibili",
          trackId: "zh-CN",
          language: "中文",
          items: [
            { from: 0, to: 8, content: "范围前" },
            { from: 9, to: 12, content: "重叠边界" },
            { from: 15, to: 20, content: "范围内" },
            { from: 25, to: 30, content: "范围后" }
          ]
        }
      },
      { from: 10, to: 20 }
    );
    expect(clipped.subtitle).toMatchObject({
      mode: "inline",
      count: 2,
      from: 9,
      to: 20,
      text: "0:09 重叠边界\n0:15 范围内"
    });

    const largeItems = Array.from({ length: 120 }, (_, index) => ({
      from: index * 3,
      to: index * 3 + 2,
      content: `第${index + 1}条长分段测试字幕内容`.repeat(4)
    }));
    const truncated = formatMcpSubtitlePayload(
      {
        video: { bvid: "BV1trunc00001", duration: 400 },
        chapters: [
          { title: "长章节", from: 0, to: 400 },
          { title: "尾声", from: 400, to: 420 }
        ],
        subtitle: { source: "bilibili", trackId: "zh-CN", language: "中文", items: largeItems }
      },
      { segment: 1 },
      { maxRangeBytes: 2048 }
    );
    const sub = truncated.subtitle as Record<string, unknown>;
    expect(sub.truncated).toBe(true);
    expect(sub.segment).toBe(1);
    expect(typeof sub.nextFrom).toBe("number");
    expect(String(sub.hint)).toContain("mode=\"index\"");
    expect(String(sub.hint)).toContain("segment");
    expect(String(sub.hint)).toContain(`from=${sub.nextFrom}`);
  });

  it("CLI 支持 --index 与 --segment，拦截非法/冲突参数，并在落盘 hint 中提示分段索引", async () => {
    expect(parseCliArgs(["fetch", "--bvid", "BV1index00001", "--index"])).toEqual({
      command: "fetch",
      options: { bvid: "BV1index00001", mode: "index" }
    });
    expect(parseCliArgs(["subtitles", "--bvid", "BV1index00001", "--segment", "2"])).toEqual({
      command: "subtitles",
      options: { bvid: "BV1index00001", segment: 2 }
    });
    expect(parseCliArgs(["fetch", "--bvid", "BV1index00001", "--index", "--segment", "1"])?.error).toContain("不能");
    expect(parseCliArgs(["subtitles", "--bvid", "BV1index00001", "--index", "--from", "0"])?.error).toContain("不能");
    expect(parseCliArgs(["subtitles", "--bvid", "BV1index00001", "--segment", "2", "--to", "60"])?.error).toContain("不能");
    expect(parseCliArgs(["subtitles", "--bvid", "BV1index00001", "--segment", "0"])?.error).toContain("--segment");
    expect(parseCliArgs(["subtitles", "--bvid", "BV1index00001", "--segment", "-1"])?.error).toContain("--segment");
    expect(parseCliArgs(["subtitles", "--bvid", "BV1index00001", "--segment", "1.5"])?.error).toContain("--segment");
    expect(parseCliArgs(["subtitles", "--bvid", "BV1index00001", "--segment", "abc"])?.error).toContain("--segment");
    expect(parseCliArgs(["transcribe", "--bvid", "BV1index00001", "--index"])).toBeNull();

    const transport = async (command: string) => createChapterVideoPayload(command);
    const cliIndex = await executeBridgeTool(
      "biliscript_fetch",
      { video: "BV1index00001", mode: "index" },
      transport,
      { surfaceLabel: "CLI", subtitleDelivery: "spillover" }
    );
    expect((cliIndex.subtitle as Record<string, unknown>).mode).toBe("index");
    expect((cliIndex.subtitle as Record<string, unknown>).path).toBeUndefined();

    const cliSegment = await executeBridgeTool(
      "biliscript_subtitles",
      { video: "BV1index00001", segment: 3 },
      transport,
      { surfaceLabel: "CLI", subtitleDelivery: "spillover" }
    );
    expect(cliSegment.subtitle).toMatchObject({
      segment: 3,
      segmentTitle: "总结",
      items: [{ from: 210, to: 220, content: "总结第一句" }]
    });

    const cliEmptySegment = await executeBridgeTool(
      "biliscript_subtitles",
      { video: "BV1index00001", segment: 9 },
      transport,
      { surfaceLabel: "CLI", subtitleDelivery: "spillover" }
    );
    expect(cliEmptySegment.subtitle).toMatchObject({
      emptyRange: true,
      segment: 9,
      segmentCount: 3,
      count: 0
    });
    expect((cliEmptySegment.subtitle as Record<string, unknown>).path).toBeUndefined();

    const prepared = prepareCliSubtitlePayload(createChapterVideoPayload("subtitles"), { segment: 2 });
    expect((prepared.subtitle as { items: unknown[] }).items).toHaveLength(3);

    const outDir = makeTempDir("subtitle-spill-");
    const spilled = applySubtitleSpillover(
      {
        video: { bvid: "BV1spill00001", page: 1 },
        subtitle: {
          source: "bilibili",
          trackId: "zh-CN",
          language: "中文",
          items: Array.from({ length: 180 }, (_, index) => ({
            from: index * 10,
            to: index * 10 + 5,
            content: `超长落盘提示测试字幕第${index + 1}行内容`
          }))
        }
      },
      outDir
    );
    const sub = spilled.subtitle as { path: string; hint: string };
    expect(dirname(sub.path)).toBe(resolve(outDir));
    expect(sub.path.startsWith(resolve(tmpdir())) || sub.path.startsWith(resolve(process.cwd()))).toBe(true);
    expect(sub.hint).toContain("--index");
    expect(sub.hint).toContain("--segment");
    expect(sub.hint).toContain("--from");
  });

  it("参数校验拒绝非法 mode 与互斥参数，Schema/Skill/Instructions 均一致暴露新契约且不污染 frame mode", async () => {
    const transport = async (command: string) => createChapterVideoPayload(command);
    await expect(
      executeBridgeTool("biliscript_subtitles", { video: "BV1index00001", mode: "full" }, transport)
    ).rejects.toBeInstanceOf(McpParamError);
    await expect(
      executeBridgeTool("biliscript_subtitles", { video: "BV1index00001", mode: "index", segment: 1 }, transport)
    ).rejects.toBeInstanceOf(McpParamError);
    await expect(
      executeBridgeTool("biliscript_subtitles", { video: "BV1index00001", segment: 1, from: 0 }, transport)
    ).rejects.toBeInstanceOf(McpParamError);
    await expect(
      executeBridgeTool("biliscript_fetch", { video: "BV1index00001", mode: "index", to: 100 }, transport)
    ).rejects.toBeInstanceOf(McpParamError);

    const mcpFetch = MCP_TOOLS.find((tool) => tool.name === "biliscript_fetch");
    const mcpSubs = MCP_TOOLS.find((tool) => tool.name === "biliscript_subtitles");
    const mcpFrame = MCP_TOOLS.find((tool) => tool.name === "biliscript_frame");
    expect(mcpFetch?.inputSchema.properties?.mode).toMatchObject({ type: "string", enum: ["index"] });
    expect(mcpSubs?.inputSchema.properties?.mode).toMatchObject({ type: "string", enum: ["index"] });
    expect(mcpFetch?.inputSchema.properties?.segment).toBeDefined();
    expect(mcpSubs?.inputSchema.properties?.segment).toBeDefined();
    expect(mcpFrame?.inputSchema.properties?.mode).toMatchObject({
      type: "string",
      enum: ["single", "storyboard", "slides", "peaks"]
    });

    const dshSpecs = buildDshToolSpecs();
    for (const spec of dshSpecs) {
      assertAllowedDshSchema(spec.parameters, spec.name);
    }

    const dshSkill = createBiliScriptSkill({ maxFrames: 6 }).content;
    const skillMd = readFileSync(resolve("skills/biliscript/SKILL.md"), "utf8");
    expect(MCP_SERVER_INSTRUCTIONS).toContain("mode=\"index\"");
    expect(MCP_SERVER_INSTRUCTIONS).toContain("segment=");
    expect(dshSkill).toContain("mode: \"index\"");
    expect(dshSkill).toContain("segment: <编号>");
    expect(skillMd).toContain("--index");
    expect(skillMd).toContain("--segment <编号>");
  });

  it("章节存在前置开场、章间空隙或尾部超时字幕时不静默丢弃，且空字幕索引保留上游 hint", async () => {
    const raw = {
      ok: true,
      command: "fetch",
      site: "bilibili",
      bvid: "BV1gap0000001",
      video: { site: "bilibili", bvid: "BV1gap0000001", title: "章节空隙样本", duration: 400 },
      chapters: [
        { title: "第一章", from: 30, to: 100 },
        { title: "第二章", from: 150, to: 220 }
      ],
      subtitle: {
        source: "bilibili",
        items: [
          { from: 5, to: 12, content: "开场白" },
          { from: 40, to: 50, content: "第一章内容" },
          { from: 120, to: 130, content: "章间过渡" },
          { from: 160, to: 170, content: "第二章内容" },
          { from: 260, to: 270, content: "片尾补充" }
        ]
      }
    };
    const indexRes = await executeBridgeTool(
      "biliscript_subtitles",
      { video: "BV1gap0000001", mode: "index" },
      async () => raw,
      { surfaceLabel: "MCP", subtitleDelivery: "windowed" }
    );
    expect(indexRes.subtitle.totalCount).toBe(5);
    const totalSegmented = indexRes.subtitle.outline.reduce(
      (sum: number, seg: { count: number }) => sum + seg.count,
      0
    );
    expect(totalSegmented).toBe(5);
    expect(indexRes.subtitle.outline[0].title).toBe("开场");
    expect(indexRes.subtitle.outline[0].count).toBe(1);
    expect(indexRes.subtitle.outline[1].count).toBe(2);
    expect(indexRes.subtitle.outline[2].count).toBe(2);

    const emptyWithHint = await executeBridgeTool(
      "biliscript_fetch",
      { video: "BV1emptyHint1", mode: "index" },
      async () => ({
        ok: true,
        command: "fetch",
        site: "bilibili",
        bvid: "BV1emptyHint1",
        video: { site: "bilibili", bvid: "BV1emptyHint1", title: "无公开字幕" },
        subtitle: { items: [], hint: "请打开浏览器扩展使用 ASR 转写。" }
      }),
      { surfaceLabel: "MCP", subtitleDelivery: "windowed" }
    );
    expect(emptyWithHint.subtitle.hint).toBe("请打开浏览器扩展使用 ASR 转写。");
  });
});
