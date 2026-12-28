import { afterEach, describe, expect, it, vi } from "vitest";
import { buildAiPreferencesHtml } from "@biliscript/reader/ui/settings/templates/providers-pages";
import { SELECTED_PROVIDER_KEY } from "@biliscript/core/shared/selected-provider";
import {
  AI_FALLBACK_PREFS_KEY,
  loadAiFallbackPrefs
} from "../../apps/extension/src/core/ai-fallback-prefs.js";
import { createAiFallbackSettings } from "../../apps/extension/src/ui/ai-fallback-settings.js";
import { installChromeHost } from "../helpers/chrome-host.js";

const local = {
  id: "local", name: "本地", baseUrl: "http://127.0.0.1:3425/v1/",
  requiresKey: false, models: ["group/general", "other/general"]
};
const cloud = {
  id: "cloud", name: "云端", baseUrl: "https://api.example.com/v1",
  hasSavedKey: true, models: ["group/general"]
};
const first = { providerId: "local", model: "other/general", baseUrl: "http://127.0.0.1:3425/v1" };
const second = { providerId: "cloud", model: "group/general", baseUrl: cloud.baseUrl };

async function mountPicker() {
  const root = document.createElement("section");
  document.body.append(root);
  root.innerHTML = buildAiPreferencesHtml();
  const reportStatus = vi.fn();
  const picker = createAiFallbackSettings({ root, reportStatus })!;
  const toggle = root.querySelector<HTMLInputElement>('[aria-label="限流时自动切换模型"]')!;
  const list = root.querySelector<HTMLElement>(".biliscript-fallback-models")!;
  const inputs = () => Array.from(list.querySelectorAll<HTMLInputElement>("input"));
  const checked = () => inputs().filter((input) => input.checked).map((input) => input.parentElement?.textContent);
  picker.render([local, cloud]);
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  return { picker, toggle, list, inputs, checked, reportStatus };
}

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("限流备用模型", () => {
  it("默认关闭，按手选顺序跨平台重排同名模型，重新打开后可逐项撤销且不修改首选模型", async () => {
    const host = installChromeHost();
    const primary = { providerId: "local", model: "group/general" };
    host.map.set(SELECTED_PROVIDER_KEY, primary);
    const { toggle, inputs, checked, list, picker } = await mountPicker();
    expect(toggle.checked).toBe(false);
    expect(host.map.has(AI_FALLBACK_PREFS_KEY)).toBe(false);
    toggle.click();
    expect(checked()).toEqual([]);
    inputs()[2]!.click();
    inputs()[2]!.click();
    expect(checked()).toEqual(["云端 / group/general", "本地 / other/general"]);
    list.querySelector<HTMLButtonElement>('[aria-label="上移 本地 / other/general"]')!.click();
    await vi.waitFor(async () => expect(await loadAiFallbackPrefs()).toEqual({
      enabled: true, targets: [first, second]
    }));
    picker.dispose();
    const next = await mountPicker();
    expect(next.checked()).toEqual(["本地 / other/general", "云端 / group/general"]);
    next.inputs()[1]!.click();
    next.toggle.click();
    await vi.waitFor(async () => expect(await loadAiFallbackPrefs()).toEqual({
      enabled: false, targets: [first]
    }));
    expect(host.map.get(SELECTED_PROVIDER_KEY)).toEqual(primary);
    expect(host.syncMap.size).toBe(0);
    next.picker.dispose();
  });

  it("平台地址变更后须重选，不展示停用、缺密钥或地址带有凭据的模型", async () => {
    const host = installChromeHost();
    host.map.set(AI_FALLBACK_PREFS_KEY, { enabled: true, targets: [first, second] });
    const { picker, inputs, checked, list } = await mountPicker();
    const baseUrl = "https://new.example.com/v1";
    picker.render([
      { ...local, enabled: false }, { ...cloud, baseUrl },
      { ...cloud, id: "other", hasSavedKey: false },
      { ...cloud, id: "url", baseUrl: "https://api.example.com/v1?auth=redacted" }
    ]);
    expect(inputs()).toHaveLength(1);
    expect(checked()).toEqual([]);
    inputs()[0]!.click();
    await vi.waitFor(() => expect(host.map.get(AI_FALLBACK_PREFS_KEY)).toEqual({
      enabled: true, targets: [{ ...second, baseUrl }]
    }));
    picker.render([]);
    expect(list.textContent).toContain("暂无可选模型");
    picker.dispose();
  });

  it("保存失败时保留先前顺序并提示重试", async () => {
    const host = installChromeHost();
    host.map.set(AI_FALLBACK_PREFS_KEY, { enabled: true, targets: [second, first] });
    const { picker, list, checked, reportStatus } = await mountPicker();
    host.failNextWrite();
    list.querySelector<HTMLButtonElement>('[aria-label="下移 云端 / group/general"]')!.click();
    await vi.waitFor(() => expect(reportStatus).toHaveBeenCalledWith("备用模型设置保存失败，请重试", true));
    expect(checked()).toEqual(["云端 / group/general", "本地 / other/general"]);
    expect(await loadAiFallbackPrefs()).toEqual({ enabled: true, targets: [second, first] });
    picker.dispose();
  });
});
