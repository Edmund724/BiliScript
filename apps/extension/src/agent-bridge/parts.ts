import { fetchBiliPartDirectory, type BiliDirectorySource } from "@biliscript/core/bilibili/part-directory";
import { parseBiliTargetInput } from "@biliscript/core/bilibili/target-input";
import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import { compactPartHit, findPartHits } from "../bilibili/part-search.js";
import { sendRuntimeMessagePromise } from "../shared/messaging.js";
import { createBridgeError } from "./error-meta.js";
import type { AgentBridgeVideoServiceDeps } from "./video-service.js";

function parseSource({ scope = "video", bvid, mid, listId }: Record<string, unknown>): BiliDirectorySource {
  if (bvid === undefined && typeof mid === "string" && typeof listId === "string" &&
      /^[1-9]\d*$/.test(mid) && /^[1-9]\d*$/.test(listId)) {
    if (scope === "series") return { kind: scope, mid, seriesId: listId };
    if (scope === "season") return { kind: scope, mid, seasonId: listId };
  }
  if (typeof bvid === "string" && mid === undefined && listId === undefined && (scope === "video" || scope === "season")) {
    const parsed = parseBiliTargetInput(bvid);
    if (parsed.ok && parsed.target.kind === "ugc") return { kind: scope, bvid: parsed.target.bvid };
  }
  throw createBridgeError("请指定 BV 号或 B 站视频链接。按编号查合集或系列时，请同时指定 scope、mid 和 listId。", "INVALID_URL");
}

function paginate<T>(items: T[], page: number, size: number) {
  const offset = (page - 1) * size;
  return {
    total: items.length, page,
    ...(offset + size < items.length ? { nextPage: page + 1 } : {}),
    items: items.slice(offset, offset + size)
  };
}

export async function executePartCommand(
  transport: JsonTransport, command: "parts" | "search-parts", options: Record<string, unknown>,
  readPublicTrack: AgentBridgeVideoServiceDeps["readPublicTrack"]
) {
  const source = parseSource(options);
  const { page = 1, titleKeyword } = options;
  if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1) {
    throw createBridgeError("page 必须是正整数。", "INVALID_URL");
  }
  const keyword = typeof options.keyword === "string" ? options.keyword.trim() : "";
  if (command === "search-parts" && (!keyword || keyword.length > 120 ||
      (titleKeyword !== undefined && typeof titleKeyword !== "string"))) {
    throw createBridgeError("请提供 1 到 120 字的字幕关键词和可选的标题关键词。", "INVALID_URL");
  }

  const directory = await fetchBiliPartDirectory(transport, source);
  const summary = { scope: source.kind, totalDuration: directory.totalDuration, untrusted_content: true };
  if (command === "parts") {
    const { items, ...cursor } = paginate(directory.entries, page, 50);
    return {
      ...summary, ...cursor,
      entries: items.map(entry => ({
        index: entry.index, bvid: entry.bvid, title: entry.title.slice(0, 120), duration: entry.duration,
        ...("cid" in entry ? { page: entry.pageIndex, cid: entry.cid } : {}),
        ...(entry.blocked ? { blocked: true } : {})
      }))
    };
  }

  const { coverage, hits } = await findPartHits(transport, {
    directory, keyword, ...(typeof titleKeyword === "string" ? { titleKeyword } : {}),
    ...(readPublicTrack ? { readPublicTrack } : {})
  }, async (bvid, cid) => {
    const hit = await sendRuntimeMessagePromise({ type: "subtitle-cache", op: "get-page", bvid, cid });
    return hit?.ok && "page" in hit ? hit.page : null;
  });
  const { items, ...cursor } = paginate(hits, page, 20);
  return { ...summary, ...cursor, coverage, hits: items.map(match => compactPartHit(match, keyword)) };
}
