import { initCustomSelect, rebuildCustomSelectOptions, setCustomSelectValue } from "./custom-select.js";
import type { ProviderEditorSession } from "./provider-editor-session.js";

type BridgeChoice =
  | { kind: "mcp"; serverName: string; toolName: string }
  | { kind: "magpie"; name: string; baseUrl: string; hasKey: boolean };

export function wireBridgeSources(session: ProviderEditorSession, dialog: HTMLElement): void {
  const select = dialog.querySelector<HTMLSelectElement>(".provider-editor-bridge");
  const field = select?.closest<HTMLElement>(".provider-editor-field");
  if (!field || !select) return;
  const { services } = session.options;
  const preset = dialog.querySelector<HTMLSelectElement>(".provider-editor-preset");
  const apiKey = dialog.querySelector<HTMLInputElement>(".provider-editor-apikey");
  const baseUrl = dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl");
  const options = new Map<string, BridgeChoice>();
  let generation = 0;
  initCustomSelect(select);

  function option(value: string, label: string): HTMLOptionElement {
    const item = dialog.ownerDocument.createElement("option");
    item.value = value;
    item.textContent = label;
    return item;
  }

  const load = async () => {
    const token = ++generation;
    const { presetId, mcpServerName, mcpToolName } = session.draft;
    const mcp = session.kind === "search" && presetId === "mcp";
    const magpie = session.kind === "ai" && presetId === "magpie";
    options.clear();
    field.hidden = !mcp;
    if (!mcp && !magpie) return;
    select.replaceChildren(option("", "正在读取本机 Bridge…"));
    rebuildCustomSelectOptions(select);
    let choices: BridgeChoice[];
    try {
      choices = mcp
        ? (await services.listMcpSearchTools?.() ?? []).map(({ serverName, toolName }) => ({ kind: "mcp", serverName, toolName }))
        : (await services.listMagpieMcpSources?.() ?? []).map(item => ({ ...item, kind: "magpie" }));
    } catch {
      choices = [];
    }
    if (!session.isOpen() || token !== generation) return;
    if (!choices.length && magpie) return;
    field.hidden = false;
    const empty = mcp ? "选择搜索工具" : "手动配置";
    const placeholder = option("", choices.length ? empty : "未找到可用的搜索工具");
    select.replaceChildren(placeholder);
    let selected = "";
    for (const choice of choices) {
      const id = String(options.size + 1);
      options.set(id, choice);
      const label = choice.kind === "mcp" ? choice.serverName + " / " + choice.toolName
        : choice.name + (choice.hasKey ? "（地址和 Key）" : "（仅地址）") + " · " + new URL(choice.baseUrl).host;
      select.append(option(id, label));
      if (choice.kind === "mcp" && choice.serverName === mcpServerName && choice.toolName === mcpToolName) selected = id;
    }
    if (mcp && mcpServerName && mcpToolName && !selected) {
      placeholder.textContent = mcpServerName + " / " + mcpToolName + "（不可用）";
    }
    select.value = selected;
    rebuildCustomSelectOptions(select);
    if (mcp && !choices.length) {
      session.showStatus("请在「外部连接」中连接 Bridge，启用带 query 参数的只读 MCP 搜索服务，再重新选择 MCP。", true);
    }
  };
  preset?.addEventListener("change", () => void load());
  select.addEventListener("change", () => {
    const choice = options.get(select.value);
    session.applyDraft(draft => {
      delete draft.magpieKeySource;
      if (session.kind === "search") {
        const oldName = draft.mcpServerName;
        delete draft.mcpServerName;
        delete draft.mcpToolName;
        if (choice?.kind !== "mcp") return;
        draft.mcpServerName = choice.serverName;
        draft.mcpToolName = choice.toolName;
        if (!draft.name || draft.name === "MCP" || draft.name === oldName) draft.name = choice.serverName;
      } else if (choice?.kind === "magpie") {
        draft.baseUrl = draft.protocol === "anthropic" || draft.protocol === "gemini"
          ? new URL(choice.baseUrl).origin : choice.baseUrl;
        if (choice.hasKey) draft.magpieKeySource = choice.name;
        draft.apiKey = "";
        if (apiKey) apiKey.value = "";
      }
    }, { project: true, revalidate: "all", reconfirm: true, clearStatusWhenIdle: true, resetModelTests: true });
  });
  const manual = () => {
    if (select.value && session.kind === "ai") setCustomSelectValue(select, "");
  };
  apiKey?.addEventListener("input", manual);
  baseUrl?.addEventListener("input", manual);
  void load();
}
