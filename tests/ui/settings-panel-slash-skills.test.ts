import { describe, expect, it, vi } from "vitest";
import { CUSTOM_SLASH_SKILLS_STORAGE_KEY } from "../../apps/extension/src/chat/slash-skills.js";
import type { StorageArea } from "@biliscript/core/shared/storage-area";
import { bindSlashSkillsSettings } from "../../apps/extension/src/ui/settings/slash-skills-settings.js";

function createTrackedStorage(): {
  area: StorageArea;
  data: Record<string, unknown>;
  setSpy: ReturnType<typeof vi.fn>;
} {
  const data: Record<string, unknown> = {};
  const setSpy = vi.fn(async (items: Record<string, unknown>) => {
    Object.assign(data, items);
  });
  const area: StorageArea = {
    async get(keys) {
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          if (k in data) out[k] = data[k];
        }
        return out;
      }
      return { ...data };
    },
    set: setSpy
  };
  return { area, data, setSpy };
}

describe("设置界面自定义视频 /指令 CRUD（仅写本地扩展存储）", () => {
  it("支持新增、校验内置冲突、编辑、删除自定义指令且绝不写入 chrome.storage.sync", async () => {
    document.body.innerHTML = `
      <button id="addSlashSkillBtn" type="button">+ 添加</button>
      <div id="slashSkillsEmpty" hidden></div>
      <div id="slashSkillsList"></div>
    `;
    const addSlashSkillBtn = document.getElementById("addSlashSkillBtn") as HTMLButtonElement;
    const slashSkillsEmpty = document.getElementById("slashSkillsEmpty") as HTMLElement;
    const slashSkillsList = document.getElementById("slashSkillsList") as HTMLElement;

    const local = createTrackedStorage();
    const syncSetSpy = vi.fn();
    const prevChrome = globalThis.chrome;
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: local.area,
        sync: { set: syncSetSpy, get: vi.fn(async () => ({})) }
      }
    };

    const statuses: Array<{ message: string; isError: boolean }> = [];
    const controller = bindSlashSkillsSettings(
      { slashSkillsList, slashSkillsEmpty, addSlashSkillBtn },
      {
        storage: local.area,
        onStatus: (message, isError = false) => {
          statuses.push({ message, isError });
        }
      }
    );

    try {
      await controller.load();
      expect(slashSkillsEmpty.hidden).toBe(false);
      expect(slashSkillsList.hidden).toBe(true);

      addSlashSkillBtn.click();
      const cmdInput = slashSkillsList.querySelector<HTMLInputElement>(".biliscript-slash-skill-cmd-input")!;
      const tplInput = slashSkillsList.querySelector<HTMLTextAreaElement>(".biliscript-slash-skill-tpl-input")!;
      const saveBtn = slashSkillsList.querySelector<HTMLButtonElement>(".biliscript-slash-skill-save-btn")!;

      cmdInput.value = "note";
      cmdInput.dispatchEvent(new Event("input", { bubbles: true }));
      tplInput.value = "冲突模板";
      tplInput.dispatchEvent(new Event("input", { bubbles: true }));
      saveBtn.click();
      await vi.waitFor(() => {
        expect(statuses.some((s) => s.isError && s.message.includes("/note"))).toBe(true);
      });
      expect(local.setSpy).not.toHaveBeenCalled();

      const cmdInput2 = slashSkillsList.querySelector<HTMLInputElement>(".biliscript-slash-skill-cmd-input")!;
      const nameInput2 = slashSkillsList.querySelector<HTMLInputElement>(".biliscript-slash-skill-name-input")!;
      const descInput2 = slashSkillsList.querySelector<HTMLInputElement>(".biliscript-slash-skill-desc-input")!;
      const tplInput2 = slashSkillsList.querySelector<HTMLTextAreaElement>(".biliscript-slash-skill-tpl-input")!;
      const saveBtn2 = slashSkillsList.querySelector<HTMLButtonElement>(".biliscript-slash-skill-save-btn")!;

      cmdInput2.value = "/formula";
      cmdInput2.dispatchEvent(new Event("input", { bubbles: true }));
      nameInput2.value = "公式推导";
      nameInput2.dispatchEvent(new Event("input", { bubbles: true }));
      descInput2.value = "按步骤还原视频数学推导";
      descInput2.dispatchEvent(new Event("input", { bubbles: true }));
      tplInput2.value = "请提取视频中的所有数学公式并用 LaTeX 分步推导。";
      tplInput2.dispatchEvent(new Event("input", { bubbles: true }));
      saveBtn2.click();

      await vi.waitFor(() => {
        expect(slashSkillsList.querySelectorAll(".biliscript-slash-skill-row").length).toBe(1);
      });
      expect(slashSkillsEmpty.hidden).toBe(true);
      expect(slashSkillsList.hidden).toBe(false);
      expect(local.data[CUSTOM_SLASH_SKILLS_STORAGE_KEY]).toHaveLength(1);
      expect(syncSetSpy).not.toHaveBeenCalled();

      slashSkillsList.querySelector<HTMLButtonElement>('[data-slash-skill-action="edit"]')!.click();
      const editName = slashSkillsList.querySelector<HTMLInputElement>(".biliscript-slash-skill-name-input")!;
      editName.value = "公式精讲";
      editName.dispatchEvent(new Event("input", { bubbles: true }));
      slashSkillsList.querySelector<HTMLButtonElement>(".biliscript-slash-skill-save-btn")!.click();

      await vi.waitFor(() => {
        expect(slashSkillsList.querySelector(".biliscript-slash-skill-name")?.textContent).toBe("公式精讲");
      });

      slashSkillsList.querySelector<HTMLButtonElement>('[data-slash-skill-action="delete"]')!.click();
      await vi.waitFor(() => {
        expect(slashSkillsList.querySelectorAll(".biliscript-slash-skill-row").length).toBe(0);
      });
      expect(slashSkillsEmpty.hidden).toBe(false);
      expect(slashSkillsList.hidden).toBe(true);
      expect(local.data[CUSTOM_SLASH_SKILLS_STORAGE_KEY]).toEqual([]);
      expect(syncSetSpy).not.toHaveBeenCalled();
    } finally {
      controller.dispose();
      (globalThis as unknown as { chrome: unknown }).chrome = prevChrome;
    }
  });

  it("斜杠指令内联编辑器未改动按 Esc 直接关闭，有未保存输入按 Esc 弹确认弹窗", async () => {
    document.body.innerHTML = `
      <button id="addSlashSkillBtn" type="button">+ 添加</button>
      <div id="slashSkillsEmpty" hidden></div>
      <div id="slashSkillsList"></div>
    `;
    const addSlashSkillBtn = document.getElementById("addSlashSkillBtn") as HTMLButtonElement;
    const slashSkillsEmpty = document.getElementById("slashSkillsEmpty") as HTMLElement;
    const slashSkillsList = document.getElementById("slashSkillsList") as HTMLElement;
    const local = createTrackedStorage();

    const controller = bindSlashSkillsSettings(
      { slashSkillsList, slashSkillsEmpty, addSlashSkillBtn },
      { storage: local.area, onStatus: () => {} }
    );
    try {
      await controller.load();
      addSlashSkillBtn.click();
      expect(controller.hasUnsavedChanges()).toBe(false);
      slashSkillsList.querySelector<HTMLElement>(".biliscript-slash-skill-editor")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
      expect(slashSkillsList.querySelector(".biliscript-slash-skill-editor")).toBeNull();

      addSlashSkillBtn.click();
      const cmdInput = slashSkillsList.querySelector<HTMLInputElement>(".biliscript-slash-skill-cmd-input")!;
      cmdInput.value = "unsaved";
      cmdInput.dispatchEvent(new Event("input", { bubbles: true }));
      expect(controller.hasUnsavedChanges()).toBe(true);

      slashSkillsList.querySelector<HTMLElement>(".biliscript-slash-skill-editor")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
      await vi.waitFor(() => {
        expect(document.querySelector(".confirm-dialog-confirm-danger")).not.toBeNull();
      });
      document.querySelector<HTMLButtonElement>(".confirm-dialog-cancel")!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(slashSkillsList.querySelector(".biliscript-slash-skill-editor")).not.toBeNull();

      slashSkillsList.querySelector<HTMLElement>(".biliscript-slash-skill-editor")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
      await vi.waitFor(() => {
        expect(document.querySelector(".confirm-dialog-confirm-danger")).not.toBeNull();
      });
      document.querySelector<HTMLButtonElement>(".confirm-dialog-confirm-danger")!.click();
      await vi.waitFor(() => {
        expect(slashSkillsList.querySelector(".biliscript-slash-skill-editor")).toBeNull();
      });
      expect(controller.hasUnsavedChanges()).toBe(false);
    } finally {
      controller.dispose();
    }
  });
});
