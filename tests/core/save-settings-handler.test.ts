import { describe, expect, it, vi } from "vitest";
import { createSaveSettingsHandler } from "../../apps/extension/src/core/save-settings-handler.js";

function callSave(
  handler: (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => void,
  message: unknown
) {
  return new Promise<unknown>((resolve) => {
    handler(message, {}, (response) => resolve(response));
  });
}

describe("createSaveSettingsHandler（save-settings 编排）", () => {
  it("关闭对话联网胶囊（webSearchEnabled: false）仅落盘并触发常规保存回调，不清空共享搜索缓存", async () => {
    const order: string[] = [];
    const saveSettingsWithInvalidate = vi.fn(async () => {
      order.push("save");
    });
    const getSettingsSnapshot = vi.fn(async () => {
      order.push("read");
      return { webSearchEnabled: true };
    });
    const onSettingsSaved = vi.fn(async () => {
      order.push("saved");
    });
    const handler = createSaveSettingsHandler({
      saveSettingsWithInvalidate,
      getSettingsSnapshot,
      onSettingsSaved
    });

    const response = await callSave(handler, { type: "save-settings", settings: { webSearchEnabled: false } });

    expect(response).toEqual({ ok: true });
    expect(order).toEqual(["read", "save", "saved"]);
    expect(saveSettingsWithInvalidate).toHaveBeenCalledWith({ webSearchEnabled: false });
  });

  it("落盘失败：回 { ok:false, error } 信封，不执行 onSettingsSaved", async () => {
    const onSettingsSaved = vi.fn(async () => {});
    const handler = createSaveSettingsHandler({
      saveSettingsWithInvalidate: vi.fn(async () => {
        throw new Error("storage quota");
      }),
      getSettingsSnapshot: async () => ({ webSearchEnabled: true }),
      onSettingsSaved
    });

    const response = await callSave(handler, { type: "save-settings", settings: { webSearchEnabled: false } });

    expect(response).toEqual({ ok: false, error: "storage quota" });
    expect(onSettingsSaved).not.toHaveBeenCalled();
  });

  it("首次落盘默认 activeAsrProviderId（空串→平台）不清除 asrSiliconFlowPaidConfirmed，切走再切回则重置", async () => {
    const saveSettingsWithInvalidate = vi.fn(async () => {});
    let currentActiveId = "";
    const handler = createSaveSettingsHandler({
      saveSettingsWithInvalidate,
      getSettingsSnapshot: async () => ({
        webSearchEnabled: false,
        activeAsrProviderId: currentActiveId,
        asrSiliconFlowPaidConfirmed: true
      })
    });

    await callSave(handler, { type: "save-settings", settings: { activeAsrProviderId: "sf_1" } });
    expect(saveSettingsWithInvalidate).toHaveBeenNthCalledWith(1, {
      activeAsrProviderId: "sf_1"
    });

    currentActiveId = "sf_1";
    await callSave(handler, { type: "save-settings", settings: { activeAsrProviderId: "bailian_1" } });
    expect(saveSettingsWithInvalidate).toHaveBeenNthCalledWith(2, {
      activeAsrProviderId: "bailian_1",
      asrSiliconFlowPaidConfirmed: false
    });

    currentActiveId = "bailian_1";
    await callSave(handler, { type: "save-settings", settings: { activeAsrProviderId: "sf_1" } });
    expect(saveSettingsWithInvalidate).toHaveBeenNthCalledWith(3, {
      activeAsrProviderId: "sf_1",
      asrSiliconFlowPaidConfirmed: false
    });
  });

  it("增量补丁未显式修改 ASR 平台字段（或值为 undefined）时，不触发计费确认重置", async () => {
    const saveSettingsWithInvalidate = vi.fn(async () => {});
    const handler = createSaveSettingsHandler({
      saveSettingsWithInvalidate,
      getSettingsSnapshot: async () => ({
        webSearchEnabled: true,
        activeAsrProviderId: "sf_1",
        asrSiliconFlowPaidConfirmed: true
      })
    });

    await callSave(handler, {
      type: "save-settings",
      settings: { readerTheme: "dark", readerThemeUserSet: true }
    });
    await callSave(handler, {
      type: "save-settings",
      settings: { bilingualSubtitles: true, secondarySubtitleLang: "en-US" }
    });
    await callSave(handler, {
      type: "save-settings",
      settings: { activeAsrProviderId: undefined, webSearchEnabled: undefined }
    });

    expect(saveSettingsWithInvalidate).toHaveBeenNthCalledWith(1, {
      readerTheme: "dark",
      readerThemeUserSet: true
    });
    expect(saveSettingsWithInvalidate).toHaveBeenNthCalledWith(2, {
      bilingualSubtitles: true,
      secondarySubtitleLang: "en-US"
    });
    expect(saveSettingsWithInvalidate).toHaveBeenNthCalledWith(3, {
      activeAsrProviderId: undefined,
      webSearchEnabled: undefined
    });
  });
});
