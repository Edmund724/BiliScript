import { expect, it, vi } from "vitest";
import { createDisposableContext } from "@biliscript/core/shared/typed-event-bus";
import type { ReaderProvider, ReaderProviderInput } from "@biliscript/reader/host/contracts";
import { mountSettingsPanel } from "@biliscript/reader/ui/settings-panel";
import { memoryClient, roundTrip } from "../helpers/mobile-reader-client.js";

function setup() {
  const { client } = memoryClient();
  let providers: ReaderProvider[] = [];
  const probes: ReaderProviderInput[] = [];
  client.host.listProviders = async kind => kind === "ai" ? roundTrip(providers) : [];
  client.host.testProvider = async (_kind, item) => {
    probes.push(roundTrip(item));
    return { ok: true };
  };
  client.host.saveProviders = async (_kind, items) => {
    providers = roundTrip(items).map(({ apiKey, ...item }) => ({
      ...item, hasSavedKey: Boolean(apiKey || item.hasSavedKey)
    }));
    return roundTrip(providers);
  };
  client.host.deleteProvider = async (_kind, id) => {
    providers = providers.filter(item => item.id !== id);
    return roundTrip(providers);
  };
  const root = document.createElement("div");
  root.id = "biliscript-reading-view";
  document.body.append(root);
  const session = createDisposableContext();
  session.track(() => root.remove());
  mountSettingsPanel(root, client, session);
  const click = (selector: string) => root.querySelector<HTMLElement>(selector)!.click();
  function fill(selector: string, value: string) {
    const input = root.querySelector<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  return { root, session, probes, providers: () => providers, click, fill };
}

it("移动设置通过 JSON 宿主测试、保存、修改和删除 AI 平台，重新编辑时不回填密钥", async ({ onTestFinished }) => {
  const { root, session, probes, providers, click, fill } = setup();
  onTestFinished(() => session.dispose());
  const add = '[data-provider-kind="ai"]';
  await vi.waitFor(() => expect(root.querySelector(add + ":enabled")).toBeTruthy());
  click(add);
  fill(".provider-editor-name", "示例平台");
  fill(".provider-editor-baseurl", "https://example.org/v1");
  fill(".provider-editor-apikey", "example");
  click(".provider-editor-model-add");
  fill(".provider-editor-model-id", "example-model");
  click(".provider-editor-model-test");
  await vi.waitFor(() => expect(root.querySelector('[data-test-state="ok"]')).toBeTruthy());
  expect(probes).toMatchObject([{ baseUrl: "https://example.org/v1", model: "example-model" }]);
  click(".provider-editor-save");
  await vi.waitFor(() => expect(root.querySelector(".ai-provider-row")?.textContent).toContain("示例平台"));
  const id = providers()[0]!.id;
  click(".ai-provider-row .provider-row-edit");
  expect(root.querySelector<HTMLInputElement>(".provider-editor-apikey")!.value).toBe("");
  fill(".provider-editor-name", "新名称");
  click(".provider-editor-save");
  await vi.waitFor(() => expect(providers()).toMatchObject([{ id, name: "新名称", hasSavedKey: true }]));
  click(".ai-provider-row .provider-row-remove");
  click(".confirm-dialog-confirm");
  await vi.waitFor(() => expect(root.querySelector(".ai-provider-row")).toBeNull());
  expect(providers()).toEqual([]);
});

it("共享设置面板渲染三档 asrAutoFallback 选择器，迁移旧布尔值并保存所选策略", async ({ onTestFinished }) => {
  const host = memoryClient();
  (host.settings as Record<string, unknown>).asrAutoFallback = true;
  const root = document.createElement("div");
  root.id = "biliscript-reading-view";
  document.body.append(root);
  const session = createDisposableContext();
  session.track(() => root.remove());
  onTestFinished(() => session.dispose());
  mountSettingsPanel(root, host.client, session);

  const select = await vi.waitFor(() => {
    const el = root.querySelector<HTMLSelectElement>("#asrAutoFallback");
    expect(el).not.toBeNull();
    expect(el!.value).toBe("always");
    return el!;
  });
  expect(Array.from(select.options).map((o) => o.value)).toEqual(["always", "on-demand", "manual"]);

  select.value = "manual";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(host.settings.asrAutoFallback).toBe("manual"));

  expect(host.client.capabilities.hasEmbeddedPlayer).toBe(false);
  expect(root.querySelector("#enableWatchLaterRemoveButton")).toBeNull();
  expect(root.querySelector('[data-settings-section="player-behavior"]')).toBeNull();
});
