import { probeBiliAccountIdentity, type BiliAccountIdentity } from "@biliscript/core/bilibili/account-probe";
import { parseBiliArticleTarget } from "@biliscript/core/bilibili/article";
import { isRecord } from "@biliscript/core/shared/record";
import { bgFetchJson } from "../bilibili/bg-transport.js";
import { ensureOffscreenDocument } from "../core/offscreen-host.js";
import { createBridgeError, createErrorFromBridgeResponse } from "./error-meta.js";
import { parseOpenVideoInput } from "./open-video.js";
import { parseRemoteVideoRequest } from "./remote-video.js";
import { executeWithBinding, readRemoteIdentity } from "./remote-binding.js";
import { createVideoActions, parseTargetInput, type VideoActionDeps } from "./video-actions.js";
import type { AgentBridgeAsrProgress } from "./protocol.js";
import type { BiliReadQuery, BiliReadMessage } from "./offscreen-read.js";

export type { AgentBridgeHostAdapter, AgentBridgeTabMessage } from "./video-actions.js";

const ERR_UNSUPPORTED_CMD = "不支持的桥接命令";

export interface AgentBridgeCommandRouterDeps extends VideoActionDeps {
  probeBiliAccount?: () => Promise<BiliAccountIdentity>;
  readBili?: (query: BiliReadQuery) => Promise<unknown>;
}

export type AgentBridgeCommandRouter = ReturnType<typeof createAgentBridgeCommandRouter>;

async function requestBiliRead(query: BiliReadQuery, publicJson: boolean): Promise<unknown> {
  await ensureOffscreenDocument();
  const response: unknown = await chrome.runtime.sendMessage({
    type: "agent-bridge-bili-read", query, publicJson
  } satisfies BiliReadMessage);
  if (isRecord(response) && response.ok === true && isRecord(response.result)) return response.result;
  throw createErrorFromBridgeResponse(isRecord(response) ? response : undefined, "读取 B 站资料失败，请重新连接扩展。");
}

function parseBridgeRequestOptions(rawOptions: unknown): Record<string, unknown> {
  return isRecord(rawOptions) ? rawOptions : {};
}

export function createAgentBridgeCommandRouter(deps: AgentBridgeCommandRouterDeps = {}) {
  const transport = deps.transport ?? bgFetchJson;
  const video = createVideoActions(deps);
  const readBili = deps.readBili ?? (query => requestBiliRead(query, Boolean(deps.readPublicTrack)));
  const probeBiliAccount = deps.probeBiliAccount ?? (() => probeBiliAccountIdentity(transport));

  const executeDirect = async (command: unknown, raw: unknown, report?: (progress: AgentBridgeAsrProgress) => void) => {
    const input = parseBridgeRequestOptions(raw);
    const request = command === "remote-video" ? parseRemoteVideoRequest(input) : undefined;
    const action = request?.command ?? command;
    const resolve = () => video.resolveTarget(input, request?.remote);
    switch (action) {
      case "status": {
        const [asr, biliAccount] = await Promise.all([
          video.getAsrDiagnostics(),
          probeBiliAccount().catch((): BiliAccountIdentity => ({ isLogin: false }))
        ]);
        return { ...(asr !== undefined ? { asr } : {}), biliAccount };
      }
      case "tabs":
        return video.listTabs();
      case "collections":
      case "parts":
      case "search-parts":
        return readBili({ action, input });
      case "open":
        return video.openVideo(parseOpenVideoInput(input, { allowBvidAlias: true }));
      case "frame":
        return video.captureFrames(await resolve());
      case "fetch": {
        const article = !request && typeof input.bvid === "string" && parseBiliArticleTarget(input.bvid);
        if (!article) return video.readVideo(await resolve());
        if (input.tabId !== undefined || input.from !== undefined || input.to !== undefined) {
          throw createBridgeError("读取 B 站图文时请只传链接，去掉标签页和视频时间范围。", "INVALID_URL");
        }
        return readBili({ action: "article", input: { url: article.url } });
      }
      case "subtitles":
        return video.readSubtitles(await resolve());
      case "transcribe":
        report?.({ stage: "preparing" });
        return video.transcribe(await resolve(), report);
      case "comments":
        return video.readComments(await resolve());
      default:
        throw createBridgeError(ERR_UNSUPPORTED_CMD, "INVALID_URL");
    }
  };

  const execute = async (command: unknown, options?: unknown, report?: (progress: AgentBridgeAsrProgress) => void) => {
    if (command === "remote-identity") return readRemoteIdentity(transport, parseBridgeRequestOptions(options).profileOnly === true);
    if (command !== "bound-request") return executeDirect(command, options, report);

    const { binding, command: inner, options: raw } = parseBridgeRequestOptions(options);
    if (inner !== "remote-video" && inner !== "tabs" && inner !== "collections" &&
        inner !== "parts" && inner !== "search-parts") {
      throw createBridgeError(ERR_UNSUPPORTED_CMD, "INVALID_URL");
    }
    const request = parseBridgeRequestOptions(raw);
    const explicitYoutube = inner === "remote-video" && request.tabId === undefined &&
      typeof request.bvid === "string" && parseTargetInput(request.bvid).site === "youtube";
    return executeWithBinding(binding, transport, explicitYoutube, () => executeDirect(inner, request, report));
  };

  return { listTabs: video.listTabs, execute, getAsrDiagnostics: video.getAsrDiagnostics };
}
