import { testAiProviderConnection } from "../ai/provider-test.js";
import { describeProviderFailure } from "@biliscript/reader/ui/provider-feedback";
import { listAsrModels } from "../asr/provider-models.js";
import { testAsrConnection } from "../asr/provider-test.js";
import { formatAsrProbeFailureMessage } from "@biliscript/core/settings/asr-failure-notice";
import {
  HOST_INVALID_ORIGIN_HINT,
  requestProviderOriginsViaBackground,
  toPermissionMatchPattern
} from "../core/host-permissions.js";
import { listLiveModels, listLiveVoices, testLiveConnection } from "../live/live-provider-probe.js";
import { parseSearchProviderType, testSearchConnection } from "../search/provider-test.js";
import { contentEventBus } from "../shared/content-event-bus.js";
import { createRuntimeAgentBridgeHostClient } from "../agent-bridge/host-client.js";
import { listMagpieMcpSources, readMagpieMcpKey } from "../agent-bridge/magpie.js";
import { isMcpSearchTool } from "../search/mcp-search.js";
import { fetchProviderModels } from "../ai/provider-models.js";
import { resolveProviderPermissionOrigins } from "./provider-preset-policy.js";
import { openProviderEditor as open, type ProviderEditorOpenOptions as Options } from "@biliscript/reader/ui/provider-editor";
import type { PlatformProbeIo, ProviderEditorKind } from "@biliscript/reader/ui/provider-editor-session";

export * from "@biliscript/reader/ui/provider-editor";
export type ProviderEditorOpenOptions = Omit<Options, "services">;

const PLATFORM_PROBE_IO: Partial<Record<ProviderEditorKind, PlatformProbeIo>> = {
  asr: {
    fetchModels: listAsrModels,
    probePlatform: ({
      id,
      presetId,
      name,
      type,
      baseUrl,
      model,
      apiKey,
      streaming,
      streamingUrl,
      streamingModel,
      streamingLanguage,
      streamingProtocol
    }) =>
      testAsrConnection({
        id,
        presetId,
        name,
        type: type || "openai-transcriptions",
        baseUrl,
        model,
        ...(apiKey ? { apiKey } : {}),
        ...(streaming
          ? {
              streaming: true,
              ...(streamingUrl !== undefined ? { streamingUrl } : {}),
              ...(streamingModel !== undefined ? { streamingModel } : {}),
              ...(streamingLanguage !== undefined ? { streamingLanguage } : {}),
              ...(streamingProtocol !== undefined ? { streamingProtocol } : {})
            }
          : {})
      }),
    formatFailure: formatAsrProbeFailureMessage
  },
  live: {
    fetchModels: listLiveModels,
    probePlatform: ({ id, presetId, name, type, baseUrl, model, apiKey }) =>
      testLiveConnection({
        id,
        presetId,
        name,
        type: type || "moss-live",
        baseUrl,
        model,
        ...(apiKey ? { apiKey } : {})
      }),
    formatFailure: (error) => describeProviderFailure(error, "test")
  },
  search: {
    probePlatform: ({ id, presetId, type, baseUrl, apiKey, requiresKey, mcpServerName, mcpToolName }) => {
      const parsedType = parseSearchProviderType(type);
      return testSearchConnection({
        id,
        presetId,
        ...(parsedType !== undefined ? { type: parsedType } : {}),
        ...(mcpServerName && mcpToolName ? { mcpServerName, mcpToolName } : {}),
        baseUrl,
        ...(apiKey !== undefined ? { apiKey } : {}),
        requiresKey
      });
    },
    formatFailure: (error) => error || "连接失败：未知错误"
  }
};

export function openProviderEditor(options: ProviderEditorOpenOptions): void {
  open({
    ...options,
    services: {
      probes: PLATFORM_PROBE_IO,
      listMagpieMcpSources,
      readMagpieMcpKey,
      listMcpSearchTools: async () => {
        const { tools } = await createRuntimeAgentBridgeHostClient().listMcpTools();
        return tools.filter(isMcpSearchTool);
      },
      permissions: {
        request: requestProviderOriginsViaBackground,
        resolve: resolveProviderPermissionOrigins
      },
      invalidOrigin: url => toPermissionMatchPattern(url) ? null : HOST_INVALID_ORIGIN_HINT,
      testAiProviderConnection,
      fetchProviderModels,
      listLiveVoices,
      onOfflineProbe: modelId => contentEventBus.emit("offline-asr:status-changed", { modelId, source: "probe" })
    }
  });
}
