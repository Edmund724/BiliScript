import { readFileSync } from "node:fs";
import { join } from "node:path";
import { executeBridgeTool, MCP_TOOLS } from "../agent-bridge/tool-schema.mjs";

export const MCP_BUDGET_CONFIG_PATH = "scripts/mcp-budget.json";

const CONTINUATION_PAIRS = [
  {
    key: "longVideo",
    firstKey: "longVideoFirstPageBytes",
    continuationKey: "longVideoContinuationBytes"
  },
  {
    key: "multiPage",
    firstKey: "multiPageFirstPageBytes",
    continuationKey: "multiPageContinuationBytes"
  },
  {
    key: "collections",
    firstKey: "collectionsFirstPageBytes",
    continuationKey: "collectionsContinuationBytes"
  }
];

function utf8Bytes(value) {
  return Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value), "utf8");
}

function filterSubtitleItemsByRange(items, options = {}) {
  const from = options?.from;
  const to = options?.to;
  if (from === undefined && to === undefined) {
    return items;
  }
  return items.filter((item) => {
    if (from !== undefined && item.to < from && item.from < from) return false;
    if (to !== undefined && item.from > to) return false;
    return true;
  });
}

function buildLongVideoRawPayload(options = {}) {
  const chapters = Array.from({ length: 6 }, (_, index) => ({
    title: `第 ${index + 1} 章：核心架构拆解与实战性能权衡`,
    from: index * 360,
    to: (index + 1) * 360
  }));
  const allItems = Array.from({ length: 360 }, (_, index) => ({
    from: index * 6,
    to: index * 6 + 5.5,
    content: `第 ${index + 1} 句讲解视频中的渲染管线调度、缓存命中率分析与边界回退策略细节。`
  }));
  const items = filterSubtitleItemsByRange(allItems, options);
  const comments = Array.from({ length: 10 }, (_, index) => ({
    uname: `观众_${index + 1}`,
    like: 1200 - index * 95,
    isTop: index === 0 ? true : undefined,
    message: `这条评论针对第 ${(index % 6) + 1} 章的基准测试数据补充了复现环境、硬件型号与额外观察结论。`,
    subMessages: index < 2
      ? [
          {
            uname: `回复者_${index + 1}`,
            like: 88 - index * 20,
            message: "补充说明：在开启缓存预热后该阶段耗时可进一步下降约两成。"
          }
        ]
      : []
  }));
  return {
    ok: true,
    command: "fetch",
    site: "bilibili",
    bvid: "BV1budgetLong01",
    cid: "9001001",
    video: {
      site: "bilibili",
      bvid: "BV1budgetLong01",
      cid: "9001001",
      page: 1,
      title: "大型前端与本地桥接系统深度架构解析：从协议设计到内存预算控制",
      author: "架构实验室",
      duration: 2160,
      description: "本期视频完整拆解长视频字幕分页、上下文裁剪、结构化错误信封与安全隔离边界设计，并附带真实压测数据与实践建议。",
      tags: ["架构设计", "性能优化", "浏览器扩展", "MCP", "工程实践"],
      tagsStatus: "present"
    },
    pages: [
      { page: 1, cid: "9001001", title: "完整版", duration: 2160 }
    ],
    chapters,
    subtitle: {
      source: "bilibili",
      trackId: "zh-CN",
      language: "中文（中国大陆）",
      items
    },
    comments,
    commentsStatus: "present"
  };
}

function buildMultiPageRawPayload(options = {}) {
  const pages = Array.from({ length: 8 }, (_, index) => ({
    page: index + 1,
    cid: String(9002001 + index),
    title: `P${index + 1} 第 ${index + 1} 讲：模块接口设计与边界测试实战`,
    duration: 720 + index * 30
  }));
  const chapters = Array.from({ length: 4 }, (_, index) => ({
    title: `小节 ${index + 1}：核心概念与代码演示`,
    from: index * 180,
    to: (index + 1) * 180
  }));
  const allItems = Array.from({ length: 60 }, (_, index) => ({
    from: index * 12,
    to: index * 12 + 10,
    content: `课程第 ${index + 1} 段示范了如何划分模块职责、处理异常分支以及验证输出契约。`
  }));
  const items = filterSubtitleItemsByRange(allItems, options);
  const comments = Array.from({ length: 6 }, (_, index) => ({
    uname: `学员_${index + 1}`,
    like: 320 - index * 35,
    message: `感谢 UP 主整理的多 P 系列课程，第 ${index + 1} 节的案例对比非常直观。`,
    subMessages: []
  }));
  return {
    ok: true,
    command: "fetch",
    site: "bilibili",
    bvid: "BV1budgetMulti1",
    cid: "9002001",
    video: {
      site: "bilibili",
      bvid: "BV1budgetMulti1",
      cid: "9002001",
      page: 1,
      title: "工程化系统设计八讲：从协议建模到自动化验收",
      author: "系统课程组",
      duration: 720,
      description: "共 8 讲完整系列教程，涵盖协议约束、状态机拆分、错误归一化与自动化门禁实践。",
      tags: ["教程", "系统设计", "测试工程", "TypeScript", "多P课程"],
      tagsStatus: "present"
    },
    pages,
    chapters,
    subtitle: {
      source: "bilibili",
      trackId: "zh-CN",
      language: "中文（中国大陆）",
      items
    },
    comments,
    commentsStatus: "present"
  };
}

function buildCollectionsRawPayload(options = {}) {
  const page = Number(options?.page) || 1;
  const pageSize = Number(options?.pageSize) || 20;
  const folders = Array.from({ length: 12 }, (_, index) => ({
    id: String(1001 + index),
    kind: index < 8 ? "created_folder" : "collected_season",
    title: `技术专题收藏夹 #${index + 1}：前端架构、编译原理与视频精读资料归档`,
    mediaCount: 42 + index * 7,
    ownerName: index < 8 ? "测试收藏者" : `合集作者_${index + 1}`,
    intro: `系统归档第 ${index + 1} 类专题长视频、技术演讲录像、代码实战与延伸阅读参考资料。`
  }));
  const items = Array.from({ length: pageSize }, (_, index) => {
    const seq = (page - 1) * pageSize + index + 1;
    return {
      bvid: `BV1col${String(seq).padStart(7, "0")}`,
      title: `片单样本视频 #${seq}：系统架构演进与工程实践复盘`,
      author: `作者_${(seq % 7) + 1}`,
      duration: 480 + (seq % 15) * 60,
      introSnippet: "包含完整实验对比、关键代码路径与线上故障排查复盘记录。",
      sourceLabel: "技术专题收藏夹 #1",
      sourceId: "1001",
      publishedAt: 1735689600 + seq * 3600,
      favoredAt: 1736000000 + seq * 1800
    };
  });
  return {
    ok: true,
    command: "collections",
    source: "folder",
    order: "mtime",
    folderId: "1001",
    account: {
      mid: 12345678,
      uname: "测试收藏者"
    },
    folderInfo: {
      id: "1001",
      kind: "created_folder",
      title: "技术专题收藏夹 #1：前端架构、编译原理与视频精读资料归档",
      mediaCount: 80,
      ownerName: "测试收藏者",
      intro: "集中收录系统架构、浏览器扩展协议、前端性能优化与自动化测试相关长视频与会议分享。"
    },
    folders,
    items,
    page,
    pageSize,
    totalCount: 80,
    filteredInvalidCount: 2,
    hasMore: page * pageSize < 80,
    nextPage: page * pageSize < 80 ? page + 1 : undefined
  };
}

export function createBudgetSampleTransport() {
  return async (command, options = {}) => {
    if (command === "collections") {
      return buildCollectionsRawPayload(options);
    }
    const bvid = String(options?.bvid || "");
    if (bvid === "BV1budgetMulti1") {
      const payload = buildMultiPageRawPayload(options);
      return command === "subtitles" ? { ...payload, command: "subtitles" } : payload;
    }
    const payload = buildLongVideoRawPayload(options);
    return command === "subtitles" ? { ...payload, command: "subtitles" } : payload;
  };
}

export async function measureMcpBudget() {
  const transport = createBudgetSampleTransport();
  const mcpOpts = { surfaceLabel: "MCP", subtitleDelivery: "windowed" };

  const schemaBytes = utf8Bytes(MCP_TOOLS);
  const longFirst = await executeBridgeTool(
    "biliscript_fetch",
    { video: "BV1budgetLong01" },
    transport,
    mcpOpts
  );
  const longCont = await executeBridgeTool(
    "biliscript_subtitles",
    { video: "BV1budgetLong01", from: 720, to: 1080 },
    transport,
    mcpOpts
  );
  const multiFirst = await executeBridgeTool(
    "biliscript_fetch",
    { video: "BV1budgetMulti1" },
    transport,
    mcpOpts
  );
  const multiCont = await executeBridgeTool(
    "biliscript_subtitles",
    { video: "BV1budgetMulti1", from: 240, to: 420 },
    transport,
    mcpOpts
  );
  const colFirst = await executeBridgeTool(
    "biliscript_collections",
    { source: "folder", folder: "1001", page: 1, pageSize: 20 },
    transport,
    mcpOpts
  );
  const colCont = await executeBridgeTool(
    "biliscript_collections",
    { source: "folder", folder: "1001", page: 2, pageSize: 20 },
    transport,
    mcpOpts
  );

  const payloads = {
    longVideoFirstPage: longFirst,
    longVideoContinuation: longCont,
    multiPageFirstPage: multiFirst,
    multiPageContinuation: multiCont,
    collectionsFirstPage: colFirst,
    collectionsContinuation: colCont
  };

  for (const [label, payload] of Object.entries(payloads)) {
    if (payload?.untrusted_content !== true) {
      throw new Error(`样本 ${label} 缺少顶层 untrusted_content: true 隔离标记`);
    }
  }
  if (longFirst?.subtitle?.mode !== "windowed") {
    throw new Error(`长视频首屏样本未进入 windowed 导览模式（当前：${String(longFirst?.subtitle?.mode)}）`);
  }
  if ("pages" in longFirst) {
    throw new Error("单 P 长视频首屏样本未省略 pages 字段");
  }
  if ("chapters" in longCont || "comments" in longCont || "pages" in multiCont) {
    throw new Error("字幕续页样本包含被禁止的静态元信息字段");
  }
  if ("folders" in colCont || "folderInfo" in colCont || "account" in colCont) {
    throw new Error("片单续页样本包含被禁止的静态目录或账号字段");
  }

  const metrics = {
    schemaBytes,
    longVideoFirstPageBytes: utf8Bytes(longFirst),
    longVideoContinuationBytes: utf8Bytes(longCont),
    multiPageFirstPageBytes: utf8Bytes(multiFirst),
    multiPageContinuationBytes: utf8Bytes(multiCont),
    collectionsFirstPageBytes: utf8Bytes(colFirst),
    collectionsContinuationBytes: utf8Bytes(colCont)
  };

  const ratios = {
    longVideo: Number((metrics.longVideoContinuationBytes / metrics.longVideoFirstPageBytes).toFixed(4)),
    multiPage: Number((metrics.multiPageContinuationBytes / metrics.multiPageFirstPageBytes).toFixed(4)),
    collections: Number((metrics.collectionsContinuationBytes / metrics.collectionsFirstPageBytes).toFixed(4))
  };

  return { metrics, ratios };
}

export function verifyMcpBudget(measurement, budget) {
  const failures = [];
  const maxBytes = budget?.maxBytes;
  if (!maxBytes || typeof maxBytes !== "object") {
    throw new Error("MCP 预算文件缺少 maxBytes 配置对象");
  }

  for (const [key, actual] of Object.entries(measurement.metrics)) {
    const limit = maxBytes[key];
    if (!Number.isSafeInteger(limit) || limit <= 0) {
      failures.push(`${key} 缺少有效正整数预算上限（当前：${String(limit)}）`);
      continue;
    }
    if (actual > limit) {
      failures.push(
        `${key} 超出预算：实测 ${actual} B > 上限 ${limit} B（超出 +${actual - limit} B）`
      );
    }
  }

  const maxContinuationRatio = budget?.maxContinuationRatio;
  if (!maxContinuationRatio || typeof maxContinuationRatio !== "object") {
    failures.push("MCP 预算文件缺少 maxContinuationRatio 配置对象");
  } else {
    for (const pair of CONTINUATION_PAIRS) {
      const firstBytes = measurement.metrics[pair.firstKey];
      const contBytes = measurement.metrics[pair.continuationKey];
      const ratio = contBytes / firstBytes;
      const maxRatio = maxContinuationRatio[pair.key];
      if (typeof maxRatio !== "number" || !Number.isFinite(maxRatio) || maxRatio <= 0 || maxRatio >= 1) {
        failures.push(`maxContinuationRatio.${pair.key} 必须是 (0, 1) 之间的有限数字（当前：${String(maxRatio)}）`);
        continue;
      }
      if (contBytes >= firstBytes) {
        failures.push(
          `${pair.key} 续页未小于首屏：续页 ${contBytes} B >= 首屏 ${firstBytes} B`
        );
      } else if (ratio > maxRatio) {
        failures.push(
          `${pair.key} 续页/首屏比例超限：实测 ${(ratio * 100).toFixed(1)}%（${contBytes} B / ${firstBytes} B）> 上限 ${(maxRatio * 100).toFixed(1)}%`
        );
      }
    }
  }

  if (failures.length > 0) {
    throw new Error(`MCP Schema / 响应体积预算门禁未通过：\n- ${failures.join("\n- ")}`);
  }
  return measurement;
}

export async function checkMcpBudget(root = process.cwd(), budgetPath = MCP_BUDGET_CONFIG_PATH) {
  const budget = JSON.parse(readFileSync(join(root, budgetPath), "utf8"));
  const measurement = await measureMcpBudget();
  return verifyMcpBudget(measurement, budget);
}

if (import.meta.main) {
  try {
    const result = await checkMcpBudget(process.cwd());
    console.log("scripts/mcp-budget.json OK", result);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
