import { fetchBiliTargetUnit } from "@biliscript/core/bilibili/video-api";
import { parseCid } from "@biliscript/core/shared/brand";
import { isRecord } from "@biliscript/core/shared/record";
import type { JsonTransport } from "../bilibili/bg-transport.js";
import type { BiliResolvedTarget } from "../bilibili/video-id-shared.js";
import { createBridgeError } from "./error-meta.js";
import type {
  AgentBridgeContentCommentsResult,
  AgentBridgeContentSubtitlesResult,
  AgentBridgeFramesResult,
  AgentBridgeRemotePermissions,
  AgentBridgeRemoteTarget,
  AgentBridgeTabSnapshot
} from "./protocol.js";

export function parseRemoteVideoRequest(options: Record<string, unknown>) {
  const { command, remote, tabId, bvid, targetTime, times, mode } = options;
  if (command !== "fetch" && command !== "subtitles" && command !== "comments" &&
      command !== "transcribe" && command !== "frame") {
    throw createBridgeError("不支持的远程视频命令", "INVALID_URL");
  }
  if (!isRecord(remote) || typeof remote.allowPrivate !== "boolean" || typeof remote.allowTranscribe !== "boolean") {
    throw createBridgeError("远程视频请求缺少有效的权限设置", "INVALID_URL");
  }
  if (tabId !== undefined) {
    if (!remote.allowPrivate) throw createBridgeError("远程访问未获标签页权限，请指定视频链接或编号", "INVALID_URL");
    if (typeof tabId !== "number" || !Number.isInteger(tabId) || tabId <= 0 || bvid !== undefined) {
      throw createBridgeError("请单独指定正整数标签页 ID", "INVALID_URL");
    }
  } else if (typeof bvid !== "string" || !bvid.trim()) {
    throw createBridgeError("请指定远程视频链接或编号", "INVALID_URL");
  }
  if (command === "transcribe" && !remote.allowTranscribe) {
    throw createBridgeError("远程访问未获语音转写权限", "INVALID_URL");
  }
  if (command === "frame" && !remote.allowPrivate && targetTime === undefined && times === undefined &&
      mode !== "storyboard" && mode !== "slides" && mode !== "peaks") {
    throw createBridgeError("远程访问未获当前帧权限，请指定截帧时间或自动拼图模式", "INVALID_URL");
  }
  return { command, remote: { allowPrivate: remote.allowPrivate, allowTranscribe: remote.allowTranscribe } } as const;
}

function targetMismatch() {
  return createBridgeError("视频目标或分 P 不一致，请确认链接并刷新目标标签页后重试", "INVALID_URL");
}

export async function resolveRemoteBiliVideo(
  transport: JsonTransport,
  target: BiliResolvedTarget,
  pageIndex: number,
  remote: AgentBridgeRemotePermissions
) {
  const ugc = target.kind === "ugc" || target.kind === "ugc-av";
  if (!ugc && target.targetType !== "ep") {
    throw createBridgeError("请指定单集视频链接或编号", "INVALID_URL");
  }
  const checkedTransport: JsonTransport = async (url, options) => {
    const response = await transport(url, options);
    if (new URL(url).pathname === "/x/web-interface/view" && isRecord(response) && response.code === 0) {
      const data = response.data;
      if (!isRecord(data) || (target.kind === "ugc" && data.bvid !== target.bvid) ||
          (target.kind === "ugc-av" && String(data.aid) !== target.aid)) throw targetMismatch();
    }
    return response;
  };
  const unit = await fetchBiliTargetUnit(ugc ? checkedTransport : transport, target, ugc ? { pageIndex } : { epId: target.id });
  const cid = parseCid(unit.cid);
  const matchedPage = unit.page ? unit.page.cid === cid : unit.pageCount === 0 && unit.pageIndex === 1;
  if (!cid || !matchedPage || (ugc && unit.pageIndex !== pageIndex) ||
      (target.kind === "ugc" && target.bvid !== unit.storageBvid) ||
      (target.kind === "ugc-av" && target.aid !== unit.aid) ||
      (!ugc && (target.kind !== unit.contentKind || target.id !== unit.epId))) {
    throw targetMismatch();
  }
  return {
    bvid: unit.storageBvid,
    cid,
    pageIndex: unit.pageIndex,
    remoteMeta: unit.meta,
    remote: { ...remote, site: "bilibili" as const, bvid: unit.storageBvid, cid, pageIndex: unit.pageIndex }
  };
}

type RemoteTabResult =
  | Omit<AgentBridgeTabSnapshot, "tabId">
  | AgentBridgeContentSubtitlesResult
  | AgentBridgeContentCommentsResult
  | AgentBridgeFramesResult;

export function verifyRemoteTabResult(target: AgentBridgeRemoteTarget, result: RemoteTabResult): void {
  if (result.site !== target.site) throw targetMismatch();
  if (!("comments" in result)) {
    if (result.bvid !== target.bvid || result.cid !== target.cid) throw targetMismatch();
    if (!("frames" in result) && result.pageIndex !== target.pageIndex) throw targetMismatch();
  }
  const video = "video" in result ? result.video : undefined;
  if (!("comments" in result) && !video) return;
  if (video?.site !== target.site || video.bvid !== target.bvid || video.cid !== target.cid ||
      video.page !== target.pageIndex) {
    throw targetMismatch();
  }
}
