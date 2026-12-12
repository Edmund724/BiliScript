import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRESETS } from "../../apps/extension/src/core/presets.js";
import type { ProviderRowItem } from "../../apps/extension/src/ui/provider-row.js";
import { closeProviderEditor, openProviderEditor } from "../../apps/extension/src/ui/provider-editor.js";
import { resetProviderEditorState, waitForFast } from "../helpers/reset-provider-editor-state.js";

type SaveResult = { ok: boolean; error?: string };

async function openFirstSetupEditor(session: {
  onSave?: (kind: string, upsert: ProviderRowItem) => Promise<SaveResult>;
  onAfterSave?: (() => void) | null;
  onSessionEnd?: (() => void) | null;
  firstSetup?: boolean;
  submitLabel?: string;
}) {
  const firstSetup = session.firstSetup ?? true;
  const submitLabel = session.submitLabel ?? (firstSetup ? "保存并继续" : undefined);
  openProviderEditor({
    kind: "ai",
    item: null,
    presets: PRESETS,
    onSave: session.onSave ?? (async () => ({ ok: true })),
    onDelete: async () => ({ ok: true }),
    ...(submitLabel !== undefined ? { submitLabel } : {}),
    firstSetup,
    onAfterSave: session.onAfterSave ?? null,
    onSessionEnd: session.onSessionEnd ?? null
  });
  return document.querySelector<HTMLElement>(".provider-editor-dialog")!;
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".provider-editor-dialog");
}

function statusText(): string {
  return document.querySelector<HTMLElement>(".provider-editor-status")?.textContent || "";
}

function fireClick(node: Element) {
  node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function setFieldValue(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function fillRequiredFields(model = "test-model") {
  setFieldValue(".provider-editor-baseurl", "https://api.test/v1");
  setFieldValue(".provider-editor-apikey", "sk-test");
  fireClick(document.querySelector('[data-provider-editor-action="add-model"]')!);
  setFieldValue(".provider-editor-model-id", model);
}

beforeEach(() => {
  resetProviderEditorState();
  document.body.innerHTML = `<div id="biliscript-reading-view"></div>`;
});

afterEach(() => {
  closeProviderEditor(true);
});

describe("首配保存钮文案", () => {
  it("首配模式：保存钮为「保存并继续」", async () => {
    const editor = await openFirstSetupEditor({});
    expect(editor.querySelector(".provider-editor-save")?.textContent).toBe("保存并继续");
  });

  it("普通编辑：保存钮仍为「保存」", async () => {
    const editor = await openFirstSetupEditor({ firstSetup: false });
    expect(editor.querySelector(".provider-editor-save")?.textContent).toBe("保存");
  });
});

describe("首配模型门槛", () => {
  it("缺模型：拦截保存、状态行提示、onSave 不触发", async () => {
    const onSave = vi.fn(async () => ({ ok: true }));
    await openFirstSetupEditor({ onSave });
    setFieldValue(".provider-editor-baseurl", "https://api.test/v1");
    setFieldValue(".provider-editor-apikey", "sk-test");
    fireClick(document.querySelector('[data-provider-editor-action="save"]')!);
    await waitForFast(() => {
      expect(statusText()).toContain("请至少添加一个模型");
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
  });

  it("有模型：保存通过，upsert 带 Key 与模型目录", async () => {
    const onSave = vi.fn(async (_kind: string, _upsert: ProviderRowItem) => ({ ok: true }));
    await openFirstSetupEditor({ onSave });
    fillRequiredFields();
    fireClick(document.querySelector('[data-provider-editor-action="save"]')!);
    await waitForFast(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    const upsert = onSave.mock.calls[0][1] as ProviderRowItem;
    expect(upsert.apiKey).toBe("sk-test");
    expect(upsert.models).toEqual(["test-model"]);
  });

  it("普通编辑：空模型目录仍可保存（Q13 语义不被首配收紧）", async () => {
    const onSave = vi.fn(async (_kind: string, _upsert: ProviderRowItem) => ({ ok: true }));
    await openFirstSetupEditor({ onSave, firstSetup: false });
    setFieldValue(".provider-editor-baseurl", "https://api.test/v1");
    setFieldValue(".provider-editor-apikey", "sk-test");
    fireClick(document.querySelector('[data-provider-editor-action="save"]')!);
    await waitForFast(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect((onSave.mock.calls[0][1] as ProviderRowItem).models).toEqual([]);
  });
});

describe("首配会话回调", () => {
  it("保存成功：先 onAfterSave（此刻 Modal 未关）再关 Modal，onSessionEnd 最后结算", async () => {
    const events: string[] = [];
    await openFirstSetupEditor({
      onAfterSave: () => {
        events.push(`afterSave:dialog=${dialog() !== null}`);
      },
      onSessionEnd: () => {
        events.push("sessionEnd");
      }
    });
    fillRequiredFields();
    fireClick(document.querySelector('[data-provider-editor-action="save"]')!);
    await waitForFast(() => {
      expect(events.length).toBe(2);
    });
    expect(events[0]).toBe("afterSave:dialog=true");
    expect(events[1]).toBe("sessionEnd");
    expect(dialog()).toBeNull();
  });

  it("保存失败：不关 Modal、状态行报错、onAfterSave 不触发、意图语义可重试", async () => {
    const onAfterSave = vi.fn();
    await openFirstSetupEditor({
      onSave: async () => ({ ok: false, error: "落盘失败" }),
      onAfterSave
    });
    fillRequiredFields();
    fireClick(document.querySelector('[data-provider-editor-action="save"]')!);
    await waitForFast(() => {
      expect(statusText()).toContain("落盘失败");
    });
    expect(dialog()).not.toBeNull();
    expect(onAfterSave).not.toHaveBeenCalled();
  });

  it("取消（未改动直关）：onSessionEnd 结算，Modal 关闭", async () => {
    const onSessionEnd = vi.fn();
    await openFirstSetupEditor({ onSessionEnd });
    fireClick(document.querySelector('[data-provider-editor-action="close"]')!);
    expect(dialog()).toBeNull();
    expect(onSessionEnd).toHaveBeenCalledTimes(1);
  });

  it("重复保存：合法提交在飞时忽略后一次，只落盘一次、装配方出口只触发一次", async () => {
    const onSave = vi.fn(async (_kind: string, _upsert: ProviderRowItem) => ({ ok: true }));
    const onAfterSave = vi.fn();
    await openFirstSetupEditor({ onSave, onAfterSave });
    fillRequiredFields();
    const saveBtn = document.querySelector('[data-provider-editor-action="save"]')!;
    fireClick(saveBtn);
    fireClick(saveBtn);
    await waitForFast(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(dialog()).toBeNull();
    });
    expect(onAfterSave).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });
});
