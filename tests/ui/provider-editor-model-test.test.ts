import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PRESETS } from "@biliscript/core/settings/presets";
import {
  HOST_INVALID_ORIGIN_HINT,
  HOST_IPC_ERROR_HINT,
  HOST_PERMISSION_HINT
} from "../../apps/extension/src/core/host-permissions.js";
import { ids } from "../../packages/reader/src/reader/state.js";
import { openProviderEditor } from "../../apps/extension/src/ui/provider-editor.js";
import { resetProviderEditorState } from "../helpers/reset-provider-editor-state.js";

type RuntimeMessage = {
  type: string;
  baseUrls?: string[];
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};

type ProxyResponder = (message: RuntimeMessage) => unknown;

function mountHost(): HTMLElement {
  const host = document.createElement("div");
  host.id = ids.readingView;
  document.body.appendChild(host);
  return host;
}

function getDialog(): HTMLElement {
  return document.querySelector<HTMLElement>(".provider-editor-dialog")!;
}

function fireClick(node: Element | null): void {
  node!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function setFieldValue(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function addModelRow(dialog: HTMLElement, value = ""): HTMLElement {
  fireClick(dialog.querySelector('[data-provider-editor-action="add-model"]'));
  const rows = dialog.querySelectorAll<HTMLElement>(".provider-editor-model-row");
  const row = rows[rows.length - 1]!;
  if (value) {
    setFieldValue(row.querySelector<HTMLInputElement>(".provider-editor-model-id")!, value);
  }
  return row;
}

async function waitForAssertion(assertion: () => void): Promise<void> {
  await vi.waitFor(assertion, { interval: 5, timeout: 1500 });
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

function readSource(relativePath: string): string {
  return stripComments(readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8"));
}

let sent: RuntimeMessage[] = [];
let permissionResponder: ProxyResponder;
let httpResponder: ProxyResponder;

function setupBus(overrides?: {
  permission?: ProxyResponder;
  http?: ProxyResponder;
}): void {
  permissionResponder = overrides?.permission ?? (() => ({ ok: true }));
  httpResponder = overrides?.http ?? (() => ({ ok: true, status: 200, body: "{}" }));
  const localSent: RuntimeMessage[] = [];
  const sendMessage = vi.fn((rawMessage: unknown, callback?: (response: unknown) => void) => {
    const message = rawMessage as RuntimeMessage;
    localSent.push(message);
    const responder =
      message.type === "request-provider-origins"
        ? permissionResponder
        : message.type === "provider-http"
          ? httpResponder
          : null;
    if (!responder) {
      throw new Error(`未登记的 runtime 消息类型：${String(message.type || "")}`);
    }
    const result = responder(message);
    if (result && typeof (result as PromiseLike<unknown>).then === "function") {
      void Promise.resolve(result).then((resolved) => callback?.(resolved));
    } else {
      callback?.(result);
    }
    return undefined;
  });
  (chrome as unknown as { runtime: { sendMessage: unknown } }).runtime.sendMessage = sendMessage;
  sent = localSent;
}

beforeEach(() => {
  resetProviderEditorState();
  mountHost();
  setupBus();
});

describe("AI 平台编辑器单模型行测试：前置置灰守卫", () => {
  it("空模型 ID、空 baseUrl、必填 API Key 缺失时按钮置灰，三项齐备后恢复可点击", () => {
    openProviderEditor({
      kind: "ai",
      presets: PRESETS,
      onSave: vi.fn(async () => ({ ok: true }))
    });
    const dialog = getDialog();
    const baseUrlInput = dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!;
    const apiKeyInput = dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!;

    const row = addModelRow(dialog, "");
    const modelInput = row.querySelector<HTMLInputElement>(".provider-editor-model-id")!;
    const testBtn = row.querySelector<HTMLButtonElement>(".provider-editor-model-test")!;

    expect(testBtn.disabled).toBe(true);
    expect(testBtn.getAttribute("aria-busy")).toBeNull();

    setFieldValue(modelInput, "   ");
    expect(testBtn.disabled).toBe(true);
    expect(testBtn.getAttribute("aria-busy")).toBeNull();

    setFieldValue(modelInput, "gpt-4o-mini");
    expect(testBtn.disabled).toBe(true);
    expect(testBtn.getAttribute("aria-busy")).toBeNull();

    setFieldValue(baseUrlInput, "https://api.example.com/v1");
    expect(testBtn.disabled).toBe(true);
    expect(testBtn.getAttribute("aria-busy")).toBeNull();

    setFieldValue(apiKeyInput, "sk-live");
    expect(testBtn.disabled).toBe(false);

    setFieldValue(modelInput, " ");
    expect(testBtn.disabled).toBe(true);
    expect(testBtn.getAttribute("aria-busy")).toBeNull();
    setFieldValue(modelInput, "gpt-4o-mini");
    expect(testBtn.disabled).toBe(false);

    setFieldValue(baseUrlInput, "");
    expect(testBtn.disabled).toBe(true);
    expect(testBtn.getAttribute("aria-busy")).toBeNull();
    setFieldValue(baseUrlInput, "https://api.example.com/v1");
    expect(testBtn.disabled).toBe(false);

    setFieldValue(apiKeyInput, "");
    expect(testBtn.disabled).toBe(true);
    expect(testBtn.getAttribute("aria-busy")).toBeNull();
  });

  it("编辑态有可复用已保存 Key 时无需重填即可点击；更换 origin 后立即置灰", () => {
    openProviderEditor({
      kind: "ai",
      presets: PRESETS,
      item: {
        id: "p_saved",
        presetId: "custom",
        name: "已存端点",
        baseUrl: "https://api.trusted.example.com/v1",
        models: ["gpt-4o-mini", ""],
        requiresKey: true,
        hasSavedKey: true
      },
      onSave: vi.fn(async () => ({ ok: true }))
    });
    const dialog = getDialog();
    const rows = dialog.querySelectorAll<HTMLElement>(".provider-editor-model-row");
    const firstBtn = rows[0]!.querySelector<HTMLButtonElement>(".provider-editor-model-test")!;
    const secondBtn = rows[1]!.querySelector<HTMLButtonElement>(".provider-editor-model-test")!;

    expect(firstBtn.disabled).toBe(false);
    expect(secondBtn.disabled).toBe(true);

    setFieldValue(
      dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!,
      "https://api.other.example.com/v1"
    );
    expect(firstBtn.disabled).toBe(true);

    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-reconfirmed");
    expect(firstBtn.disabled).toBe(false);
  });

  it("免密本地预设（ollama，requiresKey:false）在无 API Key 时保持可点击", () => {
    openProviderEditor({
      kind: "ai",
      presets: PRESETS,
      presetId: "ollama",
      onSave: vi.fn(async () => ({ ok: true }))
    });
    const dialog = getDialog();
    const row = addModelRow(dialog, "qwen3:8b");
    const testBtn = row.querySelector<HTMLButtonElement>(".provider-editor-model-test")!;

    expect(testBtn.disabled).toBe(false);

    setSelectValue(dialog.querySelector<HTMLSelectElement>(".provider-editor-preset")!, "custom");
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");
    expect(testBtn.disabled).toBe(true);
    expect(testBtn.getAttribute("aria-busy")).toBeNull();
  });
});

describe("AI 平台编辑器单模型行测试：同步授权与 max_tokens:1 探针", () => {
  it("未保存自定义平台点击测试：零先行 await 同步申请域名权限，允许后发非流式 max_tokens:1 探针且不保存", async () => {
    const order: string[] = [];
    const onSave = vi.fn(async () => ({ ok: true }));
    setupBus({
      permission: () => {
        order.push("permission");
        return { ok: true };
      },
      http: () => {
        order.push("http");
        return { ok: true, status: 200, body: "{}" };
      }
    });

    openProviderEditor({ kind: "ai", presets: PRESETS, onSave });
    const dialog = getDialog();
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://custom.example.com/v1");
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-unsaved");
    const row = addModelRow(dialog, "gpt-4o-mini");
    const testBtn = row.querySelector<HTMLButtonElement>(".provider-editor-model-test")!;

    fireClick(testBtn);

    expect(testBtn.disabled).toBe(true);
    expect(testBtn.getAttribute("aria-busy")).toBe("true");
    expect(order).toEqual(["permission"]);
    expect(sent[0]?.type).toBe("request-provider-origins");
    expect(sent[0]?.baseUrls).toEqual(["https://custom.example.com/v1"]);

    const result = row.querySelector<HTMLElement>(".provider-editor-model-result")!;
    await waitForAssertion(() => {
      expect(result.dataset.state).toBe("ok");
    });
    expect(testBtn.disabled).toBe(false);
    expect(testBtn.getAttribute("aria-busy")).toBeNull();

    expect(order).toEqual(["permission", "http"]);
    const httpReq = sent.find((m) => m.type === "provider-http");
    expect(httpReq?.url).toBe("https://custom.example.com/v1/chat/completions");
    expect(httpReq?.method).toBe("POST");
    expect(httpReq?.headers?.authorization).toBe("Bearer sk-unsaved");
    const body = JSON.parse(String(httpReq?.body || "{}")) as Record<string, unknown>;
    expect(body).toEqual({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "ping" }],
      stream: false,
      max_tokens: 1
    });
    expect(body.tools).toBeUndefined();
    expect(body.web_search_options).toBeUndefined();
    expect(onSave).not.toHaveBeenCalled();

    expect(row.dataset.testState).toBe("ok");
    expect(result.dataset.unsaved).toBe("true");
    expect(result.title).toMatch(/^连通 · \d+ms（当前表单未保存）$/);
  });

  it("按表单实时协议与推理模型自适应最小输出参数（reasoning / anthropic / gemini）", async () => {
    openProviderEditor({
      kind: "ai",
      presets: PRESETS,
      onSave: vi.fn(async () => ({ ok: true }))
    });
    const dialog = getDialog();
    const protocolSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-protocol")!;
    const baseUrlInput = dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!;
    const apiKeyInput = dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!;

    setFieldValue(baseUrlInput, "https://api.openai.com/v1");
    setFieldValue(apiKeyInput, "sk-openai");
    const row = addModelRow(dialog, "gpt-5.1");
    const result = row.querySelector<HTMLElement>(".provider-editor-model-result")!;
    fireClick(row.querySelector(".provider-editor-model-test"));
    await waitForAssertion(() => {
      expect(result.dataset.state).toBe("ok");
    });

    const reasoningReq = sent.filter((m) => m.type === "provider-http").at(-1);
    expect(JSON.parse(String(reasoningReq?.body || "{}"))).toEqual({
      model: "gpt-5.1",
      messages: [{ role: "user", content: "ping" }],
      stream: false,
      max_completion_tokens: 1
    });

    setSelectValue(protocolSelect, "anthropic");
    setFieldValue(baseUrlInput, "https://api.anthropic.example.com");
    setFieldValue(row.querySelector<HTMLInputElement>(".provider-editor-model-id")!, "claude-sonnet-4-5");
    fireClick(row.querySelector(".provider-editor-model-test"));
    await waitForAssertion(() => {
      expect(result.dataset.state).toBe("ok");
    });

    const anthropicReq = sent.filter((m) => m.type === "provider-http").at(-1);
    expect(anthropicReq?.url).toBe("https://api.anthropic.example.com/v1/messages");
    expect(anthropicReq?.headers?.["x-api-key"]).toBe("sk-openai");
    expect(JSON.parse(String(anthropicReq?.body || "{}"))).toMatchObject({
      model: "claude-sonnet-4-5",
      stream: false,
      max_tokens: 1
    });

    setSelectValue(protocolSelect, "gemini");
    setFieldValue(baseUrlInput, "https://generativelanguage.googleapis.com");
    setFieldValue(row.querySelector<HTMLInputElement>(".provider-editor-model-id")!, "gemini-2.5-flash");
    fireClick(row.querySelector(".provider-editor-model-test"));
    await waitForAssertion(() => {
      expect(result.dataset.state).toBe("ok");
    });

    const geminiReq = sent.filter((m) => m.type === "provider-http").at(-1);
    expect(geminiReq?.url).toContain("/models/gemini-2.5-flash:generateContent");
    expect(JSON.parse(String(geminiReq?.body || "{}"))).toMatchObject({
      generationConfig: { maxOutputTokens: 1 }
    });
  });
});

describe("AI 平台编辑器单模型行测试：多行独立反馈与诊断文案", () => {
  it("多行测试互不覆盖：成功行绿勾与耗时，失败行标红并在列表下方展示剥离误导前缀后的具体原因", async () => {
    setupBus({
      http: (msg) => {
        const parsed = JSON.parse(String(msg.body || "{}")) as { model?: string };
        if (parsed.model === "gpt-4o-mini") {
          return { ok: true, status: 200, body: "{}" };
        }
        if (parsed.model === "bad-key-model") {
          return { ok: true, status: 401, body: JSON.stringify({ error: { message: "Invalid API key" } }) };
        }
        if (parsed.model === "missing-model") {
          return { ok: true, status: 404, body: JSON.stringify({ error: { message: "model not found" } }) };
        }
        if (parsed.model === "ipc-model") {
          return { ok: false, error: HOST_IPC_ERROR_HINT };
        }
        if (parsed.model === "invalid-origin-model") {
          return { ok: false, error: HOST_INVALID_ORIGIN_HINT };
        }
        return { ok: false, error: "网络错误：connection reset" };
      }
    });

    openProviderEditor({
      kind: "ai",
      presets: PRESETS,
      onSave: vi.fn(async () => ({ ok: true }))
    });
    const dialog = getDialog();
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");

    const rowOk = addModelRow(dialog, "gpt-4o-mini");
    const row401 = addModelRow(dialog, "bad-key-model");
    const row404 = addModelRow(dialog, "missing-model");
    const rowIpc = addModelRow(dialog, "ipc-model");
    const rowInvalid = addModelRow(dialog, "invalid-origin-model");
    const rowNet = addModelRow(dialog, "net-model");
    const catalogError = dialog.querySelector<HTMLElement>(".provider-editor-catalog-error")!;

    fireClick(rowOk.querySelector(".provider-editor-model-test"));
    await waitForAssertion(() => {
      expect(rowOk.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("ok");
    });
    expect(rowOk.querySelector<HTMLElement>(".provider-editor-model-result")!.title).toMatch(/^连通 · \d+ms/);
    expect(catalogError.hidden).toBe(true);

    fireClick(row401.querySelector(".provider-editor-model-test"));
    await waitForAssertion(() => {
      expect(row401.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("error");
    });
    expect(row401.dataset.testState).toBe("error");
    expect(catalogError.hidden).toBe(false);
    expect(catalogError.textContent).toContain("HTTP 401");
    expect(catalogError.textContent).not.toContain("网络错误：");
    expect(rowOk.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("ok");

    fireClick(row404.querySelector(".provider-editor-model-test"));
    await waitForAssertion(() => {
      expect(row404.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("error");
    });
    expect(catalogError.textContent).toContain("HTTP 404");
    expect(catalogError.textContent).toContain("model not found");
    expect(catalogError.textContent).not.toContain("网络错误：");

    fireClick(rowIpc.querySelector(".provider-editor-model-test"));
    await waitForAssertion(() => {
      expect(rowIpc.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("error");
    });
    expect(catalogError.textContent).toContain(HOST_IPC_ERROR_HINT);
    expect(catalogError.textContent).not.toContain("网络错误：");

    fireClick(rowInvalid.querySelector(".provider-editor-model-test"));
    await waitForAssertion(() => {
      expect(rowInvalid.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("error");
    });
    expect(catalogError.textContent).toContain(HOST_INVALID_ORIGIN_HINT);
    expect(catalogError.textContent).not.toContain("网络错误：");

    fireClick(rowNet.querySelector(".provider-editor-model-test"));
    await waitForAssertion(() => {
      expect(rowNet.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("error");
    });
    expect(catalogError.textContent).toContain("无法连接：connection reset");
    expect(catalogError.textContent).not.toContain("网络错误：");
    expect(rowOk.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("ok");
  });

  it("域名拒权时行标红并在列表下方展示拒权原因且不冠网络错误前缀", async () => {
    setupBus({
      permission: () => ({ ok: false, error: HOST_PERMISSION_HINT })
    });
    openProviderEditor({
      kind: "ai",
      presets: PRESETS,
      onSave: vi.fn(async () => ({ ok: true }))
    });
    const dialog = getDialog();
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://denied.example.com/v1");
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");
    const row = addModelRow(dialog, "gpt-4o-mini");

    fireClick(row.querySelector(".provider-editor-model-test"));
    await waitForAssertion(() => {
      expect(row.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("error");
    });

    const catalogError = dialog.querySelector<HTMLElement>(".provider-editor-catalog-error")!;
    expect(row.dataset.testState).toBe("error");
    expect(row.querySelector<HTMLElement>(".provider-editor-model-result")!.title).toBe(HOST_PERMISSION_HINT);
    expect(catalogError.hidden).toBe(false);
    expect(catalogError.textContent).toBe(HOST_PERMISSION_HINT);
    expect(catalogError.textContent).not.toContain("网络错误：");
    expect(sent.some((m) => m.type === "provider-http")).toBe(false);
  });

  it("真实非法 baseUrl 端到端失败：行标红且列表下方展示清晰原因、不发出 HTTP 探针", async () => {
    setupBus();
    openProviderEditor({
      kind: "ai",
      presets: PRESETS,
      onSave: vi.fn(async () => ({ ok: true }))
    });
    const dialog = getDialog();
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "not-a-valid-url");
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");
    const row = addModelRow(dialog, "gpt-4o-mini");

    fireClick(row.querySelector(".provider-editor-model-test"));
    await waitForAssertion(() => {
      expect(row.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("error");
    });

    const catalogError = dialog.querySelector<HTMLElement>(".provider-editor-catalog-error")!;
    expect(row.dataset.testState).toBe("error");
    expect(catalogError.hidden).toBe(false);
    expect(catalogError.textContent).toBe(HOST_INVALID_ORIGIN_HINT);
    expect(catalogError.textContent).not.toContain("网络错误：");
    expect(sent.some((m) => m.type === "request-provider-origins")).toBe(false);
    expect(sent.some((m) => m.type === "provider-http")).toBe(false);
  });
});

describe("AI 平台编辑器单模型行测试：编辑失效联动复位", () => {
  it("修改单行模型 ID 仅复位该行（并使该行在途探测失效），不影响其他行", async () => {
    let resolveInFlight: ((value: unknown) => void) | undefined;
    let firstCall = true;
    setupBus({
      http: (msg) => {
        const parsed = JSON.parse(String(msg.body || "{}")) as { model?: string };
        if (parsed.model === "gpt-4o-mini") {
          return { ok: true, status: 200, body: "{}" };
        }
        if (parsed.model === "slow-model" && firstCall) {
          firstCall = false;
          return new Promise((resolve) => {
            resolveInFlight = resolve;
          });
        }
        return { ok: true, status: 200, body: "{}" };
      }
    });

    openProviderEditor({
      kind: "ai",
      presets: PRESETS,
      onSave: vi.fn(async () => ({ ok: true }))
    });
    const dialog = getDialog();
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!, "https://api.example.com/v1");
    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-test");

    const rowOk = addModelRow(dialog, "gpt-4o-mini");
    const rowSlow = addModelRow(dialog, "slow-model");

    fireClick(rowOk.querySelector(".provider-editor-model-test"));
    await waitForAssertion(() => {
      expect(rowOk.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("ok");
    });

    fireClick(rowSlow.querySelector(".provider-editor-model-test"));
    await waitForAssertion(() => {
      expect(resolveInFlight).toBeDefined();
    });
    expect(rowSlow.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("loading");
    const oldToken = Number(rowSlow.dataset.testToken);

    setFieldValue(rowSlow.querySelector<HTMLInputElement>(".provider-editor-model-id")!, "slow-model-v2");

    expect(Number(rowSlow.dataset.testToken)).toBeGreaterThan(oldToken);
    expect(rowSlow.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("idle");
    expect(rowSlow.querySelector<HTMLElement>(".provider-editor-model-result")!.hidden).toBe(true);
    expect(rowSlow.querySelector<HTMLButtonElement>(".provider-editor-model-test")!.disabled).toBe(false);
    expect(rowOk.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("ok");

    resolveInFlight!({ ok: true, status: 200, body: "{}" });
    for (let i = 0; i < 16; i += 1) {
      await Promise.resolve();
    }
    expect(rowSlow.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("idle");
    expect(rowOk.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("ok");
  });

  it("修改顶部 protocol / preset / baseUrl / apiKey 时复位全部行并清空错误提示", async () => {
    setupBus({
      http: (msg) => {
        const parsed = JSON.parse(String(msg.body || "{}")) as { model?: string };
        if (parsed.model === "ok-model") return { ok: true, status: 200, body: "{}" };
        return { ok: true, status: 404, body: JSON.stringify({ error: { message: "model not found" } }) };
      }
    });

    openProviderEditor({
      kind: "ai",
      presets: PRESETS,
      onSave: vi.fn(async () => ({ ok: true }))
    });
    const dialog = getDialog();
    const presetSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-preset")!;
    const protocolSelect = dialog.querySelector<HTMLSelectElement>(".provider-editor-protocol")!;
    const baseUrlInput = dialog.querySelector<HTMLInputElement>(".provider-editor-baseurl")!;
    const apiKeyInput = dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!;
    const catalogError = dialog.querySelector<HTMLElement>(".provider-editor-catalog-error")!;

    setFieldValue(baseUrlInput, "https://api.example.com/v1");
    setFieldValue(apiKeyInput, "sk-test");
    const rowA = addModelRow(dialog, "ok-model");
    const rowB = addModelRow(dialog, "bad-model");

    const runBothAndVerify = async (): Promise<[number, number]> => {
      fireClick(rowA.querySelector(".provider-editor-model-test"));
      fireClick(rowB.querySelector(".provider-editor-model-test"));
      await waitForAssertion(() => {
        expect(rowA.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("ok");
        expect(rowB.querySelector<HTMLElement>(".provider-editor-model-result")!.dataset.state).toBe("error");
      });
      expect(catalogError.hidden).toBe(false);
      return [Number(rowA.dataset.testToken), Number(rowB.dataset.testToken)];
    };

    const assertAllReset = (prevTokens: [number, number]): void => {
      expect(Number(rowA.dataset.testToken)).toBeGreaterThan(prevTokens[0]);
      expect(Number(rowB.dataset.testToken)).toBeGreaterThan(prevTokens[1]);
      for (const row of [rowA, rowB]) {
        const result = row.querySelector<HTMLElement>(".provider-editor-model-result")!;
        expect(result.dataset.state).toBe("idle");
        expect(result.hidden).toBe(true);
        expect(row.dataset.testState).toBeUndefined();
      }
      expect(catalogError.hidden).toBe(true);
      expect(catalogError.textContent).toBe("");
    };

    let tokens = await runBothAndVerify();
    setFieldValue(baseUrlInput, "https://api2.example.com/v1");
    assertAllReset(tokens);

    tokens = await runBothAndVerify();
    setFieldValue(apiKeyInput, "sk-test-2");
    assertAllReset(tokens);

    tokens = await runBothAndVerify();
    setSelectValue(protocolSelect, "anthropic");
    assertAllReset(tokens);

    tokens = await runBothAndVerify();
    setSelectValue(presetSelect, "ollama");
    assertAllReset(tokens);
  });
});

describe("静态零先行 await 手势守卫（单模型行测试）", () => {
  it("点击行「测试」→ runModelTest → runWithOriginPreflight → requestProviderOriginsViaBackground 之间零先行 await", () => {
    const adapter = readSource("../../apps/extension/src/ui/provider-editor.ts");
    expect(adapter).toContain("request: requestProviderOriginsViaBackground");
    const editorSrc = readSource("../../packages/reader/src/ui/provider-editor.ts");
    const clickStart = editorSrc.indexOf('session.host.addEventListener("click"');
    const actionBranch = editorSrc.indexOf('action === "test-model"', clickStart);
    const runCall = editorSrc.indexOf("runModelTest(", actionBranch);
    expect(clickStart).toBeGreaterThan(-1);
    expect(actionBranch).toBeGreaterThan(clickStart);
    expect(runCall).toBeGreaterThan(actionBranch);
    expect(
      editorSrc.slice(clickStart, runCall).match(/\basync\b|\bawait\b/g) || [],
      "click 监听到 runModelTest 调用之间不得存在 async/await"
    ).toEqual([]);

    const sessionSrc = readSource("../../packages/reader/src/ui/provider-editor-session.ts");
    const fnStart = sessionSrc.indexOf("runModelTest(row: HTMLElement | null): Promise<void>");
    const preflightCall = sessionSrc.indexOf("this.runWithOriginPreflight(", fnStart);
    expect(fnStart, "runModelTest 应为同步方法（非 async）").toBeGreaterThan(-1);
    expect(
      sessionSrc.slice(Math.max(0, fnStart - 12), fnStart),
      "runModelTest 必须为同步方法（非 async）"
    ).not.toMatch(/\basync\b/);
    expect(preflightCall).toBeGreaterThan(fnStart);
    expect(
      sessionSrc.slice(fnStart, preflightCall).match(/\bawait\b/g) || [],
      "runModelTest 调用 runWithOriginPreflight 之前不得有 await"
    ).toEqual([]);

    const preflightStart = sessionSrc.indexOf("runWithOriginPreflight<T>(");
    const reqCall = sessionSrc.indexOf("this.options.services.permissions?.request(", preflightStart);
    expect(preflightStart).toBeGreaterThan(-1);
    expect(reqCall).toBeGreaterThan(preflightStart);
    expect(
      sessionSrc.slice(Math.max(0, preflightStart - 12), preflightStart),
      "runWithOriginPreflight 必须为同步函数（非 async）"
    ).not.toMatch(/\basync\b/);
    expect(
      sessionSrc.slice(preflightStart, reqCall).match(/\bawait\b/g) || [],
      "runWithOriginPreflight 调用 requestProviderOriginsViaBackground 之前不得有 await"
    ).toEqual([]);
  });
});
