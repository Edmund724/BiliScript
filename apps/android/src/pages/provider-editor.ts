import type { ReaderProvider, ReaderProviderInput, ReaderProviderKind } from "@biliscript/reader/host/contracts";
import { dispatch } from "../plugins/reader.js";

export type Kind = Exclude<ReaderProviderKind, "live">;
export const translationId = "siliconflow-translate";

export function providerAction(element: HTMLElement, status: HTMLOutputElement) {
  return async (message: string, failure: string, perform: () => Promise<void>) => {
    if (element.inert) return;
    element.inert = true;
    element.ariaBusy = "true";
    status.textContent = message;
    try {
      await perform();
    } catch (error) {
      status.textContent = error instanceof Error && "code" in error && error.code === "LOCAL_NETWORK"
        ? error.message : failure;
    } finally {
      element.inert = false;
      element.ariaBusy = "false";
    }
  };
}

interface EditorOptions {
  kind: Kind;
  presets: ReaderProvider[];
  item?: ReaderProvider;
  save(provider: ReaderProviderInput): Promise<void>;
  remove(id: string): Promise<void>;
  cancel(): void;
}

export function providerEditor({ kind, presets, item, save, remove, cancel }: EditorOptions) {
  const form = document.createElement("form");
  form.className = "provider-editor";
  form.autocomplete = "off";
  form.innerHTML = `
    <label>平台预设<select name="preset"></select></label>
    <label>名称<input name="providerName" required></label>
    <label>接口协议<select name="protocol"></select></label>
    <label>接口地址<input name="url" type="url" required placeholder="https://" autocapitalize="none" spellcheck="false"></label>
    <label>API 密钥<input name="key" type="password" autocomplete="off"></label>
    <label>SecretId<input name="secretId" type="password"></label>
    <label>SecretKey<input name="secretKey" type="password"></label>
    <label>AppId（选填）<input name="appId" type="password" inputmode="numeric"></label>
    <small data-link></small>
    <button type="button" data-clear-key>清除已存密钥</button>
    <label>模型 ID<input name="model" autocapitalize="none" spellcheck="false"></label>
    <button type="button" data-list>获取模型列表</button>
    <label>可选模型<select name="models"></select></label>
    <label>启用平台<input type="checkbox" name="enabled"></label>
    <small>${kind === "asr" ? "测试会发送 1 秒静音，可能消耗语音识别额度。" : "测试连接可能消耗平台额度。"}</small>
    <output></output>
    <div class="provider-actions">
      <button type="button" data-cancel>取消</button>
      <button type="button" data-test>测试连接</button>
      <button type="submit" class="primary">保存</button>
    </div>
    <button type="button" data-remove>删除平台</button>`;

  const input = (name: string) => form.querySelector<HTMLInputElement>(`input[name=${name}]`)!;
  const button = (name: string) => form.querySelector<HTMLButtonElement>(`[data-${name}]`)!;
  const preset = form.querySelector<HTMLSelectElement>("[name=preset]")!;
  const protocol = form.querySelector<HTMLSelectElement>("[name=protocol]")!;
  const models = form.querySelector<HTMLSelectElement>("[name=models]")!;
  const key = input("key");
  const model = input("model");
  const url = input("url");
  const enabled = input("enabled");
  const link = form.querySelector<HTMLElement>("[data-link]")!;
  const status = form.querySelector("output")!;
  const credentials = [input("secretId"), input("secretKey"), input("appId")];
  const protocols = kind === "ai" ? ["openai", "anthropic", "gemini"] : ["tavily", "exa", "firecrawl"];
  protocol.replaceChildren(...protocols.map(value => new Option(value, value)));
  preset.replaceChildren(...presets.map(p => new Option(p.name, p.id)));
  preset.parentElement!.hidden = !!item;
  button("remove").hidden = !item;
  button("cancel").onclick = cancel;
  const id = item?.id ?? crypto.randomUUID();
  let dirty = false;
  let source: ReaderProvider;
  let tencent = false;
  let linked = false;

  function showModels(values: string[]) {
    models.replaceChildren(new Option("选择模型", ""), ...values.map(value => new Option(value, value)));
    models.parentElement!.hidden = !values.length;
    models.value = values.includes(model.value) ? model.value : "";
  }

  function selectProvider(p: ReaderProvider) {
    source = p;
    const custom = (p.presetId ?? p.id) === "custom";
    const translation = p.id === translationId;
    tencent = p.type === "tencent-asr";
    linked = p.type === "deepseek-asr";
    input("providerName").value = custom && !item ? "" : p.name;
    protocol.parentElement!.hidden = !custom || kind === "asr";
    protocol.value = kind === "ai" ? p.protocol ?? "openai" : p.type ?? "tavily";
    url.value = p.baseUrl;
    url.readOnly = !custom;
    enabled.checked = p.enabled !== false;
    key.parentElement!.hidden = tencent || linked;
    link.textContent = linked ? "使用 AI 平台的 DeepSeek 官方密钥。"
      : translation ? "未单独配置密钥时，使用语音识别的硅基流动官方密钥。" : "";
    link.hidden = !link.textContent;
    button("clear-key").hidden = !item?.hasSavedKey || linked;
    for (const field of [key, ...credentials]) {
      field.value = "";
      field.placeholder = item?.hasSavedKey ? "留空沿用已有密钥" : "";
      if (field !== key) field.parentElement!.hidden = !tencent;
    }
    model.value = p.model || p.models?.[0] || "";
    model.parentElement!.hidden = kind === "search" || linked;
    model.readOnly = translation;
    button("list").hidden = kind !== "ai" || translation;
    showModels(p.models && p.models.length > 1 ? p.models : []);
    status.textContent = "";
  }
  selectProvider(item ?? presets[0]!);
  form.oninput = () => { dirty = true; };
  preset.onchange = () => selectProvider(presets[preset.selectedIndex]!);
  models.onchange = () => { if (models.value) model.value = models.value; };
  model.oninput = () => { models.value = ""; };

  function draft(needModel: boolean): ReaderProviderInput | undefined {
    if (!form.reportValidity()) return;
    const name = input("providerName").value.trim();
    if (!name || !/^https:\/\//i.test(url.value.trim())) {
      status.textContent = "请输入平台名称和 HTTPS 接口地址。";
      return;
    }
    const provider: ReaderProviderInput = {
      ...source, name, baseUrl: url.value.trim(), enabled: enabled.checked,
      id: source.id === translationId ? translationId : id,
      presetId: source.presetId ?? source.id
    };
    if (!protocol.parentElement!.hidden) {
      if (kind === "ai") provider.protocol = protocol.value;
      else provider.type = protocol.value;
    }
    const [secretId, secretKey, appId] = credentials.map(field => field.value.trim());
    if (tencent && (secretId || secretKey || appId)) {
      if (!secretId || !secretKey) {
        status.textContent = "请同时填写腾讯云 SecretId 和 SecretKey。";
        return;
      }
      provider.apiKey = JSON.stringify({ secretId, secretKey, ...(appId ? { appId } : {}) });
    } else if (!tencent && !linked && key.value.trim()) {
      provider.apiKey = key.value.trim();
    }
    const changedEndpoint = item?.hasSavedKey && item.baseUrl !== provider.baseUrl;
    const missingKey = !item?.hasSavedKey && source.requiresKey && !linked && source.id !== translationId;
    if (!provider.apiKey && (changedEndpoint || missingKey)) {
      status.textContent = "请为当前接口填写密钥。";
      return;
    }
    if (!model.parentElement!.hidden) {
      provider.model = model.value.trim();
      if (needModel && !provider.model) {
        status.textContent = "请填写模型 ID 或从模型列表选择。";
        return;
      }
      if (kind === "ai") provider.models = [...new Set([provider.model, ...(source.models ?? [])])].filter(Boolean);
    }
    return provider;
  }

  const run = providerAction(form, status);
  button("list").onclick = () => {
    const provider = draft(false);
    if (!provider) return;
    void run("正在获取模型…", "无法获取模型，请检查地址和密钥，或手动填写模型 ID。", async () => {
      const values = await dispatch("listModels", provider);
      showModels(values);
      status.textContent = values.length ? "请从可选模型中选择。" : "平台未返回模型，请手动填写模型 ID。";
    });
  };
  button("test").onclick = () => {
    const provider = draft(true);
    if (!provider) return;
    void run("正在测试…", "连接失败，请检查网络、接口地址和密钥。", async () => {
      const result = await dispatch("testProvider", kind, provider);
      status.textContent = result.ok ? "连接成功。" : result.error;
    });
  };
  form.onsubmit = event => {
    event.preventDefault();
    const provider = draft(true);
    if (!provider) return;
    void run("正在保存…", "无法保存平台，请核对密钥和接口配置后重试。", () => save(provider));
  };
  button("clear-key").onclick = () => {
    if (item && confirm("清除这个平台已保存的密钥并停用平台？")) {
      void run("正在清除…", "无法清除密钥，请重试。", () => save({ ...item, apiKey: "", enabled: false }));
    }
  };
  button("remove").onclick = () => {
    if (item && confirm("删除这个平台及其已保存的密钥？")) {
      void run("正在删除…", "无法删除平台，请重试。", () => remove(item.id));
    }
  };
  return { form, canClose: () => !form.inert && (!dirty || confirm("放弃未保存的平台配置？")) };
}
