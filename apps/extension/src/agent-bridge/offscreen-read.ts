import { fetchBiliArticle, parseBiliArticleTarget } from "@biliscript/core/bilibili/article";
import { queryBiliCollections } from "@biliscript/core/bilibili/collections-api";
import { normalizeHotCommentsStatus } from "@biliscript/core/shared/video-dto";
import { bgFetchJson, type JsonTransport } from "../bilibili/bg-transport.js";
import { createBridgeError } from "./error-meta.js";
import { createRuntimeAgentBridgeInvoker } from "./host-client.js";
import { executePartCommand } from "./parts.js";
import { createPublicBiliAccess } from "./public-transport.js";
import type { AgentBridgeVideoServiceDeps } from "./video-service.js";

export interface BiliReadQuery {
  action: "collections" | "parts" | "search-parts" | "article";
  input: Record<string, unknown>;
}

export interface BiliReadMessage {
  type: "agent-bridge-bili-read";
  query: BiliReadQuery;
  publicJson: boolean;
}

export function createBiliReader({ transport, readPublicTrack }: {
  transport: JsonTransport;
  readPublicTrack?: AgentBridgeVideoServiceDeps["readPublicTrack"];
}) {
  return async ({ action, input }: BiliReadQuery) => {
    switch (action) {
      case "collections":
        return queryBiliCollections(transport, input);
      case "parts":
      case "search-parts":
        return executePartCommand(transport, action, input, readPublicTrack);
      case "article": {
        const target = typeof input.url === "string" && parseBiliArticleTarget(input.url);
        if (!target) throw createBridgeError("请指定有效的 B 站图文链接。", "INVALID_URL");
        const { comments, commentsError, ...article } = await fetchBiliArticle(transport, target);
        return {
          article, comments, untrusted_content: true,
          commentsStatus: normalizeHotCommentsStatus(undefined, comments, commentsError),
          ...(commentsError ? { commentsError } : {})
        };
      }
      default:
        return action satisfies never;
    }
  };
}

export function readBiliFromOffscreen({ query, publicJson }: BiliReadMessage) {
  const access = publicJson && query.action !== "collections"
    ? createPublicBiliAccess(createRuntimeAgentBridgeInvoker().invokeHost)
    : { transport: bgFetchJson };
  return createBiliReader(access)(query);
}
