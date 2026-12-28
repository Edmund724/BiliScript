import type { StorageArea } from "@biliscript/core/shared/storage-area";
import { isRecord } from "@biliscript/core/shared/record";
import { sendRuntimeMessagePromise } from "../shared/messaging.js";
import { MAGPIE_BASE_URL } from "../core/ai-presets.js";
import { createRuntimeAgentBridgeHostClient } from "./host-client.js";
import { MCP_SECRET_MASK, type McpConfigSnapshot, type RedactedMcpServerConfig } from "./host-protocol.js";

const SEARCH_PATH = "/mcp/magpie/web-search";
export const MAGPIE_MCP_URL = MAGPIE_BASE_URL + SEARCH_PATH;
const KEYS_STORAGE = "magpieMcpKeys";

function gatewayOrigin(raw: string, paths: readonly string[]): string {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    if (url.username || url.password || url.search || url.hash) return "";
    return paths.includes(url.pathname.replace(/\/$/, "")) ? url.origin : "";
  } catch {
    return "";
  }
}

export function magpieMcpUrl(baseUrl: string): string {
  const origin = gatewayOrigin(baseUrl, ["", "/v1"]);
  return origin ? origin + SEARCH_PATH : "";
}

export function magpieModelUrl(mcpUrl: string): string {
  const origin = gatewayOrigin(mcpUrl, [SEARCH_PATH]);
  return origin ? origin + "/v1" : "";
}

export async function listMagpieAiSources() {
  const result = await sendRuntimeMessagePromise({ type: "ai-providers-list" });
  if (!result.ok) return [];
  return result.providers.flatMap((item) => {
    if (item.presetId !== "magpie" || item.enabled === false || !item.id) return [];
    const url = magpieMcpUrl(item.baseUrl ?? "");
    return url ? [{ id: item.id, name: item.name || "Magpie", url, hasKey: item.hasSavedKey }] : [];
  });
}

export async function readMagpieAiKey(providerId: string, mcpUrl: string): Promise<string> {
  const result = await sendRuntimeMessagePromise({ type: "get-ai-provider-key", providerId });
  const source = (await listMagpieAiSources()).find((item) => item.id === providerId);
  if (!result.ok || !source?.hasKey || source.url !== mcpUrl || !result.apiKey) {
    throw new Error("Magpie 模型平台或地址已变更，请重新选择平台");
  }
  return result.apiKey;
}

interface MagpieKey {
  name: string;
  baseUrl: string;
  key: string;
}

async function savedKeys(storage: StorageArea): Promise<MagpieKey[]> {
  const keys: unknown = (await storage.get([KEYS_STORAGE]))[KEYS_STORAGE];
  if (!Array.isArray(keys)) return [];
  return keys.filter((item): item is MagpieKey =>
    typeof item?.name === "string" && typeof item.baseUrl === "string" && typeof item.key === "string"
  );
}

function keyedBaseUrl(server: RedactedMcpServerConfig): string {
  if (server.transport !== "http" || !server.maskedHeaderKeys.some((key) => key.toLowerCase() === "authorization")) return "";
  return magpieModelUrl(server.url);
}

export async function syncMagpieMcpKeys(
  storage: StorageArea,
  snapshot: McpConfigSnapshot,
  update?: { name: string; previousName?: string; key?: string } | { rawJson: string }
): Promise<void> {
  const saved = await savedKeys(storage);
  if (!saved.length && !(update && "key" in update && update.key)) return;
  const valid = new Map(snapshot.servers.map((server) => [server.name, keyedBaseUrl(server)]));
  const keys = new Map(saved.map((item) => [item.name, item]));
  if (update && "rawJson" in update) {
    const root: unknown = JSON.parse(update.rawJson);
    if (!isRecord(root)) return;
    for (const [name, config] of Object.entries(isRecord(root.mcpServers) ? root.mcpServers : root)) {
      if (!isRecord(config) || !isRecord(config.headers) || config.headers.Authorization !== MCP_SECRET_MASK) {
        keys.delete(name.trim());
      }
    }
  } else if (update) {
    const { name, previousName, key } = update;
    const old = previousName ? keys.get(previousName) : undefined;
    if (previousName) keys.delete(previousName);
    keys.delete(name);
    const baseUrl = valid.get(name);
    if (baseUrl && key) keys.set(name, { name, baseUrl, key });
    if (old && key === undefined) keys.set(name, { ...old, name });
  }
  const next = [...keys.values()].filter((item) => valid.get(item.name) === item.baseUrl);
  await storage.set({ [KEYS_STORAGE]: next });
}

async function currentMcpSources() {
  const status = await sendRuntimeMessagePromise({ type: "agent-bridge-status" });
  if (!status.ok || !status.connected) return [];
  const snapshot = await createRuntimeAgentBridgeHostClient().getMcpConfig();
  const saved = await savedKeys(chrome.storage.local);
  return snapshot.servers.flatMap((server) => {
    if (!server.enabled || server.transport !== "http") return [];
    const baseUrl = magpieModelUrl(server.url);
    if (!baseUrl) return [];
    const scopedBaseUrl = keyedBaseUrl(server);
    const key = saved.find((item) => item.name === server.name && item.baseUrl === scopedBaseUrl)?.key;
    return [{ name: server.name, baseUrl, key }];
  });
}

export async function listMagpieMcpSources() {
  const sources = await currentMcpSources().catch(() => []);
  return sources.map(({ name, baseUrl, key }) => ({ name, baseUrl, hasKey: Boolean(key) }));
}

export async function readMagpieMcpKey(name: string, baseUrl: string): Promise<string> {
  const source = (await currentMcpSources()).find((item) => item.name === name);
  if (!source?.key || magpieMcpUrl(source.baseUrl) !== magpieMcpUrl(baseUrl)) {
    throw new Error("Magpie 搜索服务或网关密钥已变更，请重新选择服务");
  }
  return source.key;
}
