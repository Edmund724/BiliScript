import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeProviderEditor, openProviderEditor } from "../../apps/extension/src/ui/provider-editor.js";
import { EXTENSION_AI_PRESETS } from "../../apps/extension/src/core/ai-presets.js";
import { EXTENSION_SEARCH_PROVIDER_PRESETS } from "../../apps/extension/src/search/search-presets.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import { resetProviderEditorState, waitForFast } from "../helpers/reset-provider-editor-state.js";

beforeEach(() => {
  resetProviderEditorState();
  document.body.innerHTML = '<div id="biliscript-reading-view"><section id="biliscript-reading-settings-panel"></section></div>';
});

afterEach(() => {
  closeProviderEditor(true);
  vi.unstubAllGlobals();
});

function choose(selector: string, value: string) {
  const select = document.querySelector<HTMLSelectElement>(selector)!;
  select.value = value;
  select.dispatchEvent(new Event("change"));
}

function bindGateway() {
  const baseUrl = "http://127.0.0.1:4177/v1";
  const gateway = { name: "本机搜索", transport: "http", enabled: true, maskedHeaderKeys: ["Authorization"],
    url: "http://127.0.0.1:4177/mcp/magpie/web-search" };
  const tool = { serverName: gateway.name, toolName: "web_search", inputSchema: {
    type: "object", properties: { query: { type: "string" } }, required: ["query"]
  }, annotations: { readOnlyHint: true } };
  const replies = new Map<string, unknown>([
    ["mcp.config.get", { servers: [gateway] }],
    ["mcp.tools.list", { tools: [tool, { ...tool, toolName: "write", annotations: { readOnlyHint: false } }] }],
    ["mcp.tools.call", { content: [{ type: "text", text: "1. 标题 — https://example.org/page" }] }]
  ]);
  const host = installMinimalChromeHost({ preserveExisting: true, replyStyle: "both", storage: true, replies: {
    "agent-bridge-status": { ok: true, connected: true },
    "agent-bridge-host-request": ({ command }: { command: string }) => ({ ok: true, result: replies.get(command) })
  } });
  return { ...host, baseUrl, gateway };
}

it("切换免 Key 搜索清除未保存的豆包凭据，SearXNG 需自填地址", () => {
  bindGateway();
  openProviderEditor({ kind: "search", presets: EXTENSION_SEARCH_PROVIDER_PRESETS, onSave: vi.fn() });
  const input = document.querySelector<HTMLInputElement>(".provider-editor-apikey")!;
  const address = document.querySelector<HTMLInputElement>(".provider-editor-baseurl")!;
  const note = document.querySelector<HTMLElement>(".provider-editor-preset-note")!;
  choose(".provider-editor-preset", "volcengine");
  expect(input.required).toBe(true);
  expect(note.hidden).toBe(false);
  expect(note.textContent).toContain("计费");
  input.value = crypto.randomUUID();
  input.dispatchEvent(new Event("input"));
  choose(".provider-editor-preset", "contextdev");
  expect(input.value).toBe("");
  expect(input.closest(".provider-editor-field")?.hasAttribute("hidden")).toBe(true);
  expect(address.value).toBe("https://api.context.dev");
  choose(".provider-editor-preset", "searxng");
  expect(address.required).toBe(true);
  expect(address.value).toBe("");
  expect(note.textContent).toContain("JSON");
});

it("选择只读搜索工具后可在编辑器内测试并保存，Bridge 请求不走域名授权", async () => {
  const { sendMessage, gateway } = bindGateway();
  const onSave = vi.fn(async () => ({ ok: true as const }));
  openProviderEditor({ kind: "search", presets: EXTENSION_SEARCH_PROVIDER_PRESETS, onSave });
  expect(sendMessage).not.toHaveBeenCalled();
  choose(".provider-editor-preset", "mcp");
  await waitForFast(() => expect(document.querySelectorAll(".provider-editor-bridge option")).toHaveLength(2));
  expect(document.querySelector(".provider-editor-bridge")?.textContent).not.toContain("write");
  expect(document.querySelector(".provider-editor-baseurl")?.closest(".provider-editor-field")?.hasAttribute("hidden")).toBe(true);
  expect(document.querySelector(".provider-editor-apikey")?.closest(".provider-editor-field")?.hasAttribute("hidden")).toBe(true);
  choose(".provider-editor-bridge", "1");
  document.querySelector<HTMLButtonElement>(".provider-editor-test")!.click();
  await waitForFast(() => expect(document.querySelector(".provider-editor-status")?.textContent).toContain("连接成功"));
  document.querySelector<HTMLButtonElement>(".provider-editor-save")!.click();
  await waitForFast(() => expect(onSave).toHaveBeenCalledWith("search", expect.objectContaining({
    type: "mcp", name: gateway.name, mcpServerName: gateway.name, mcpToolName: "web_search", apiKey: "", baseUrl: ""
  })));
  expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "request-provider-origins" }));
});

async function openMagpie() {
  const { storage, baseUrl, gateway } = bindGateway();
  const key = crypto.randomUUID();
  await storage!.set({ magpieMcpKeys: [{ name: gateway.name, baseUrl, key }] });
  const onSave = vi.fn(async () => ({ ok: true as const }));
  openProviderEditor({ kind: "ai", presets: EXTENSION_AI_PRESETS, onSave,
    item: { presetId: "magpie", baseUrl: "http://127.0.0.1:3425/v1", models: ["group/chat"] } });
  await waitForFast(() => expect(document.querySelector(".provider-editor-bridge")?.textContent).toContain("地址和 Key"));
  choose(".provider-editor-bridge", "1");
  return { baseUrl, key, onSave, url: document.querySelector<HTMLInputElement>(".provider-editor-baseurl")! };
}

it("模型平台按需复用 Magpie MCP 地址与凭据，不回填密码框", async () => {
  const { onSave, url, key, baseUrl } = await openMagpie();
  expect(url.value).toBe(baseUrl);
  expect(document.querySelector<HTMLInputElement>(".provider-editor-apikey")!.value).toBe("");
  expect(document.body.innerHTML).not.toContain(key);
  document.querySelector<HTMLButtonElement>(".provider-editor-save")!.click();
  await waitForFast(() => expect(onSave).toHaveBeenCalledWith("ai", expect.objectContaining({ baseUrl, apiKey: key, requiresKey: false })));
});

it("手动改地址后取消复用，保存不带旧网关密钥", async () => {
  const { onSave, url } = await openMagpie();
  url.value = "http://127.0.0.1:3437/v1";
  url.dispatchEvent(new Event("input"));
  document.querySelector<HTMLButtonElement>(".provider-editor-save")!.click();
  await waitForFast(() => expect(onSave).toHaveBeenCalledWith("ai", expect.objectContaining({ baseUrl: url.value, apiKey: "" })));
});

it("从其他模型平台切换到 Magpie 预设时清除未保存的密钥", () => {
  bindGateway();
  openProviderEditor({ kind: "ai", presets: EXTENSION_AI_PRESETS, onSave: async () => ({ ok: true }) });
  const input = document.querySelector<HTMLInputElement>(".provider-editor-apikey")!;
  input.value = "previous";
  input.dispatchEvent(new Event("input"));
  choose(".provider-editor-preset", "magpie");
  expect(input.value).toBe("");
});
