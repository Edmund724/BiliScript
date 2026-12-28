import { afterEach, describe, expect, it, vi } from "vitest";
import { buildAiPreferencesHtml } from "@biliscript/reader/ui/settings/templates/providers-pages";
import { SELECTED_PROVIDER_KEY } from "@biliscript/core/shared/selected-provider";
import {
  AI_COOLDOWNS_KEY,
  AI_FALLBACK_PREFS_KEY,
  aiCooldownKey,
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
  const toggle = root.querySelector<HTMLInputElement>('[aria-label="自动切换备用模型"]')!;
  const upgrade = root.querySelector<HTMLButtonElement>(".biliscript-fallback-upgrade")!;
  const list = root.querySelector<HTMLElement>(".biliscript-fallback-models")!;
  const inputs = () => Array.from(list.querySelectorAll<HTMLInputElement>("input"));
  const checked = () => inputs().filter((input) => input.checked).map((input) => input.parentElement?.textContent);
  picker.render([local, cloud]);
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  return { picker, toggle, list, inputs, checked, reportStatus, upgrade };
}

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("自动切换备用模型", () => {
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
    const handle = list.querySelector<HTMLButtonElement>('[aria-label="调整 本地 / other/general 顺序"]')!;
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect(document.activeElement).toBe(handle);
    expect(list.querySelector('[aria-live="polite"]')?.textContent).toContain("本地 / other/general已移至第 1 位");
    await vi.waitFor(async () => expect(await loadAiFallbackPrefs()).toEqual({
      enabled: true, expanded: true, targets: [first, second]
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

  it("旧授权需手动扩展，保留候选顺序并显示冷却模型的恢复时间", async () => {
    const host = installChromeHost();
    host.map.set(AI_FALLBACK_PREFS_KEY, { enabled: true, targets: [first, second] });
    const until = Date.now() + 60_000;
    host.map.set(AI_COOLDOWNS_KEY, {
      [aiCooldownKey(first)]: { failure: "timeout", level: 1, cooldownUntil: until },
      [aiCooldownKey(second)]: { failure: "rate-limit", level: 1, cooldownUntil: Date.now() - 1 }
    });
    const { picker, list, upgrade, checked } = await mountPicker();
    expect(upgrade.hidden).toBe(false);
    expect(list.textContent).not.toContain("冷却至");
    upgrade.click();
    await vi.waitFor(async () => expect(await loadAiFallbackPrefs()).toEqual({
      enabled: true, expanded: true, targets: [first, second]
    }));
    expect(upgrade.hidden).toBe(true);
    expect(checked()).toEqual(["本地 / other/general", "云端 / group/general"]);
    expect(list.querySelectorAll(".biliscript-provider-cooldown")).toHaveLength(1);
    expect(list.textContent).toContain("超时");
    expect(list.textContent).toContain(new Date(until).toLocaleTimeString());
    picker.dispose();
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
    const handle = list.querySelector<HTMLButtonElement>('[aria-label="调整 云端 / group/general 顺序"]')!;
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await vi.waitFor(() => expect(reportStatus).toHaveBeenCalledWith("备用模型设置保存失败，请重试", true));
    expect(checked()).toEqual(["云端 / group/general", "本地 / other/general"]);
    expect(await loadAiFallbackPrefs()).toEqual({ enabled: true, targets: [second, first] });
    picker.dispose();
  });
});
