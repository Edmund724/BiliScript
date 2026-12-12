import {
  classifyExternalUrl,
  createReadExternalUrlToolDescriptor as coreCreateReadExternalUrlToolDescriptor,
  escapeExternalContentAttr,
  escapeExternalContentText,
  EXTERNAL_URL_DEFAULT_TIMEOUT_MS,
  EXTERNAL_URL_MAX_CHARS,
  extractExternalUrlDisplayDomain,
  formatExternalUrlViaLabel,
  isBlockedExternalHostname,
  MAX_EXTERNAL_URL_CALLS_PER_TURN,
  parseExternalUrlArgs,
  READ_EXTERNAL_URL_TOOL,
  READ_EXTERNAL_URL_TOOL_NAME,
  readExternalUrl as coreReadExternalUrl,
  sanitizeRepoSubpath,
  UNTRUSTED_EXTERNAL_CONTENT_NOTICE,
  UNTRUSTED_EXTERNAL_CONTENT_TAG,
  validatePublicExternalUrl,
  wrapUntrustedExternalContent,
  type ExternalUrlBridgeCallOptions,
  type ExternalUrlBridgeClient,
  type ExternalUrlBridgeFetchInput,
  type ExternalUrlBridgeFetchResult,
  type ExternalUrlFallbackSearchFn,
  type ExternalUrlFetchLike,
  type ExternalUrlFetchResponseLike,
  type ExternalUrlFetchVia,
  type ExternalUrlHeadersLike,
  type ExternalUrlRoute,
  type ExternalUrlSearchOutcome,
  type ExternalUrlToolStatus,
  type ParsedExternalUrlArgs,
  type ReadExternalUrlDeps,
  type ReadExternalUrlResult
} from "@biliscript/core/ai/external-url-tool";
import type { ToolDescriptor } from "@biliscript/core/ai/tool-registry";
import { createBrowserHttpStreamPort } from "../shared/browser-http-stream.js";

export {
  classifyExternalUrl,
  escapeExternalContentAttr,
  escapeExternalContentText,
  EXTERNAL_URL_DEFAULT_TIMEOUT_MS,
  EXTERNAL_URL_MAX_CHARS,
  extractExternalUrlDisplayDomain,
  formatExternalUrlViaLabel,
  isBlockedExternalHostname,
  MAX_EXTERNAL_URL_CALLS_PER_TURN,
  parseExternalUrlArgs,
  READ_EXTERNAL_URL_TOOL,
  READ_EXTERNAL_URL_TOOL_NAME,
  sanitizeRepoSubpath,
  UNTRUSTED_EXTERNAL_CONTENT_NOTICE,
  UNTRUSTED_EXTERNAL_CONTENT_TAG,
  validatePublicExternalUrl,
  wrapUntrustedExternalContent
};

export type {
  ExternalUrlBridgeCallOptions,
  ExternalUrlBridgeClient,
  ExternalUrlBridgeFetchInput,
  ExternalUrlBridgeFetchResult,
  ExternalUrlFallbackSearchFn,
  ExternalUrlFetchLike,
  ExternalUrlFetchResponseLike,
  ExternalUrlFetchVia,
  ExternalUrlHeadersLike,
  ExternalUrlRoute,
  ExternalUrlSearchOutcome,
  ExternalUrlToolStatus,
  ParsedExternalUrlArgs,
  ReadExternalUrlDeps,
  ReadExternalUrlResult
};

const defaultExternalUrlHttpPort = createBrowserHttpStreamPort();

function withDefaultExternalUrlTransport(deps: ReadExternalUrlDeps): ReadExternalUrlDeps {
  if (deps.http !== undefined || deps.fetchImpl !== undefined) {
    return deps;
  }
  return {
    ...deps,
    http: defaultExternalUrlHttpPort
  };
}

export function readExternalUrl(
  args: ParsedExternalUrlArgs,
  deps: ReadExternalUrlDeps = {},
  signal?: AbortSignal | null
): Promise<ReadExternalUrlResult> {
  return coreReadExternalUrl(args, withDefaultExternalUrlTransport(deps), signal);
}

export function createReadExternalUrlToolDescriptor<TStatus = ExternalUrlToolStatus>(
  deps: ReadExternalUrlDeps = {}
): ToolDescriptor<TStatus> {
  return coreCreateReadExternalUrlToolDescriptor<TStatus>(withDefaultExternalUrlTransport(deps));
}
