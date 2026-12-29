import type { OverviewAnalysis } from "../ai/analysis-validate.js";
import { parseBvid, parseCid } from "../shared/brand.js";
import { isRecord } from "../shared/record.js";
import { resolveJsonTransport, type BiliJsonTransport, type JsonRequestOptions } from "./gateway-core.js";
import { extractWbiKeysFromNavPayload, signWbiUrl } from "./wbi.js";

export type BiliOfficialSummary = Pick<OverviewAnalysis, "summary" | "chapters">;

export interface BiliOfficialSummaryTarget {
  bvid: string;
  cid: string | number;
  authorMid?: string | number;
  duration?: number;
}

interface OfficialSummaryOptions extends JsonRequestOptions {
  signWbiUrl?: (url: string) => Promise<string>;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseSummary(payload: unknown, duration: number): BiliOfficialSummary | null {
  if (!isRecord(payload) || payload.code !== 0) return null;
  const data = payload.data;
  if (!isRecord(data) || (data.code !== undefined && data.code !== 0)) return null;
  const result = data.model_result;
  if (!isRecord(result) || result.result_type === 0) return null;
  const summary = text(result.summary);
  const chapters: BiliOfficialSummary["chapters"] = [];
  const seen = new Set<number>();
  for (const section of Array.isArray(result.outline) ? result.outline : []) {
    if (!isRecord(section)) continue;
    const from = section.timestamp;
    const title = text(section.title);
    if (!title || typeof from !== "number" || !Number.isFinite(from) || from < 0 || seen.has(from)) continue;
    if (duration > 0 && from >= duration) continue;
    seen.add(from);
    const points = Array.isArray(section.part_outline) ? section.part_outline.filter(isRecord) : [];
    const detail = points.map((point) => text(point.content)).filter(Boolean).join("\n");
    chapters.push({ title, from, to: Math.max(duration, from), summary: detail });
  }
  chapters.sort((a, b) => a.from - b.from);
  for (const [index, chapter] of chapters.entries()) {
    chapter.to = chapters[index + 1]?.from ?? chapter.to;
  }
  return summary || chapters.length ? { summary, chapters } : null;
}

export async function fetchBiliOfficialSummary(
  transport: BiliJsonTransport,
  target: BiliOfficialSummaryTarget,
  { signWbiUrl: sign, signal, timeoutMs = 3500 }: OfficialSummaryOptions = {}
): Promise<BiliOfficialSummary | null> {
  const bvid = parseBvid(target.bvid);
  const cid = parseCid(String(target.cid));
  if (!bvid || !cid || signal?.aborted) return null;
  const fetchJson = resolveJsonTransport(transport);
  const options = { timeoutMs, ...(signal ? { signal } : {}) };
  const params = new URLSearchParams({ bvid, cid });
  if (target.authorMid && /^[1-9]\d*$/.test(String(target.authorMid))) params.set("up_mid", String(target.authorMid));
  const url = `https://api.bilibili.com/x/web-interface/view/conclusion/get?${params}`;
  try {
    let signed: string;
    if (sign) {
      signed = await sign(url);
    } else {
      const nav = await fetchJson("https://api.bilibili.com/x/web-interface/nav", options);
      const keys = extractWbiKeysFromNavPayload(nav, Date.now());
      if (!keys) return null;
      signed = signWbiUrl(url, keys);
    }
    if (signal?.aborted || !new URL(signed).searchParams.has("w_rid")) return null;
    const payload = await fetchJson(signed, options);
    return signal?.aborted ? null : parseSummary(payload, target.duration ?? 0);
  } catch {
    return null;
  }
}
