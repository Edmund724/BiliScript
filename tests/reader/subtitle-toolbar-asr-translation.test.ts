import { beforeEach, describe, expect, it } from "vitest";
import { resetModuleState } from "../setup.js";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import type { SubtitleTrack } from "../../apps/extension/src/bilibili/gateway.js";
import type { BilingualPickerView } from "../../apps/extension/src/reader/subtitle/secondary-track.js";
import type { SubtitleToolbarFacts } from "../../apps/extension/src/reader/subtitle/tab-ui.js";
import { LIVE_INTERPRET_TARGET_LANG_OPTIONS } from "@biliscript/core/settings/interpret-subtitle-preferences";

const READER_MODE_URL = "https://www.bilibili.com/video/BV1test000000/?biliscript_reader=1";

const ASR_TRACK: SubtitleTrack = {
  id: "asr",
  lan: "asr-zh",
  lanDoc: "自配平台转写（中文）",
  subtitleUrl: "",
  source: "asr"
};

let tabUi: typeof import("../../apps/extension/src/reader/subtitle/tab-ui.js");
let toolbar: import("../../apps/extension/src/reader/subtitle/tab-ui.js").SubtitleToolbar;
let ids: typeof import("@biliscript/reader/shared/dom-ids").ids;
let state: (typeof import("@biliscript/reader/state/page-state"))["state"];

function translationPicker(overrides: Partial<BilingualPickerView> = {}): BilingualPickerView {
  return {
    mode: "translation",
    bilingual: true,
    switchDisabled: false,
    heading: "译文",
    note: "",
    footerNote: "",
    selectedValue: "en",
    selectDisabled: false,
    busy: false,
    action: { label: "开始生成译文", kind: "start", disabled: false },
    aiRefineAction: null,
    translationOptions: LIVE_INTERPRET_TARGET_LANG_OPTIONS,
    ...overrides
  };
}

function asrFacts(overrides: Partial<BilingualPickerView> = {}): SubtitleToolbarFacts {
  return {
    tracks: [ASR_TRACK],
    transcribing: false,
    loading: false,
    marked: false,
    selectedTrackId: "asr",
    switchInFlight: null,
    bilingualPicker: translationPicker(overrides)
  };
}

function render(facts: SubtitleToolbarFacts): void {
  toolbar.render(() => facts);
}

function mountAnchor(): void {
  const select = document.createElement("select");
  select.id = ids.readingSubtitleSelect;
  const regen = document.createElement("button");
  regen.id = ids.readingRegenerateSubtitleBtn;
  regen.type = "button";
  regen.hidden = true;
  document.body.append(select, regen);
}

function regenerateButton(): HTMLButtonElement | null {
  const node = document.getElementById(ids.readingRegenerateSubtitleBtn) as HTMLButtonElement | null;
  return shown(node) ? node : null;
}

function wrapper(): HTMLElement {
  return document.getElementById(ids.readingSubtitleSelect)!.closest(".biliscript-reading-track-picker") as HTMLElement;
}

function card(): HTMLElement {
  return wrapper().querySelector(".custom-select-dropdown") as HTMLElement;
}

function shown(node: HTMLElement | null | undefined): node is HTMLElement {
  return !!node && !node.hidden;
}

function col(name: "main" | "sub"): HTMLElement | null {
  const node = card().querySelector<HTMLElement>(`.biliscript-bilingual-col[data-col="${name}"]`);
  return shown(node) ? node : null;
}

function subHeadText(): string {
  return col("sub")?.querySelector(".biliscript-bilingual-col-head")?.textContent || "";
}

function secondarySelect(): HTMLSelectElement {
  return document.getElementById(ids.readingSecondarySubtitleSelect) as HTMLSelectElement;
}

function subRowTexts(): string[] {
  return [...(col("sub")?.querySelectorAll<HTMLElement>(".custom-select-option") ?? [])].map(
    (row) => row.textContent || ""
  );
}

function emptyNote(): string {
  const node = card().querySelector<HTMLElement>(".biliscript-bilingual-empty");
  return shown(node) ? node.textContent || "" : "";
}

function retryButton(): HTMLButtonElement | null {
  const node = card().querySelector<HTMLButtonElement>(".biliscript-bilingual-retry");
  return shown(node) ? node : null;
}

function hintText(): string {
  const node = card().querySelector<HTMLElement>(".biliscript-bilingual-hint");
  return shown(node) ? node.textContent || "" : "";
}

function footer(): HTMLElement {
  return card().querySelector(".biliscript-bilingual-footer") as HTMLElement;
}

function toggle(): HTMLButtonElement {
  return footer().querySelector(".biliscript-bilingual-switch") as HTMLButtonElement;
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  location.href = READER_MODE_URL;
  tabUi = await import("../../apps/extension/src/reader/subtitle/tab-ui.js");
  toolbar = tabUi.createSubtitleToolbar();
  ids = (await import("@biliscript/reader/shared/dom-ids")).ids;
  state = (await import("@biliscript/reader/state/page-state")).state;
  state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: true });
  mountAnchor();
});

describe("伪轨视频的副列（译文目标语言）", () => {
  it("主轨转写部分失败时，单语和双语都显示补片入口，补齐后移除", () => {
    document.body.innerHTML = tabUi.buildSubtitleTabBodyHtml();
    state.clip.setAsrPartial({ message: "转写不完整。", failedChunks: 2, retryId: "run-1" });
    render(asrFacts({ bilingual: false }));
    const retry = document.querySelector<HTMLButtonElement>("[data-subtitle-action='retry-asr']")!;
    expect(retry.textContent).toBe("重试失败的 2 片");
    expect(retry.closest("[hidden]")).toBeNull();
    render(asrFacts());
    expect(retry.closest("[hidden]")).toBeNull();
    expect(retryButton()?.textContent).toBe("开始生成译文");
    state.clip.setAsrPartial(null);
    render(asrFacts());
    expect(retry.closest("[hidden]")).not.toBeNull();
  });

  it("副列 = 14 个译文语言行（与浮层同一份词表），选中 = 当前目标语言", () => {
    render(asrFacts());

    expect(col("sub")).not.toBeNull();
    expect(subRowTexts()).toEqual(LIVE_INTERPRET_TARGET_LANG_OPTIONS.map((option) => option.label));
    expect([...secondarySelect().options].map((option) => option.value)).toEqual(
      LIVE_INTERPRET_TARGET_LANG_OPTIONS.map((option) => option.value)
    );
    expect(secondarySelect().value).toBe("en");
    expect(secondarySelect().options[secondarySelect().selectedIndex].dataset.id).toBe("translate-en");
  });

  it("列首标题是「译文」，不是「副字幕」（这一列装的是译文语言）", () => {
    render(asrFacts());
    expect(subHeadText()).toBe("译文");
  });

  it("单轨说明不再出现，页脚只留「双语字幕 + 开关」", () => {
    render(asrFacts());

    expect(hintText()).toBe("");
    expect(footer().textContent?.trim()).toBe("双语字幕");
    expect(toggle().disabled).toBe(false);
  });

  it("双语关：副列不出，但开关可用（伪轨视频可配对）", () => {
    render(asrFacts({ bilingual: false }));

    expect(col("sub")).toBeNull();
    expect(toggle().disabled).toBe(false);
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  });
});

describe("副列的说明行与按钮（进度 / 启动 / 补齐）", () => {
  it("未开始：按钮 =「开始生成译文」，说明行为空", () => {
    render(asrFacts());

    expect(retryButton()?.textContent).toBe("开始生成译文");
    expect(retryButton()?.disabled).toBe(false);
    expect(emptyNote()).toBe("");
  });

  it("在飞：说明行出进度，按钮收起，副列与返回原生副字幕保持可点（可随时打断切换）", () => {
    render(
      asrFacts({
        aiRefineAction: { kind: "exit-refine", label: "返回原生副字幕" },
        busy: true,
        selectDisabled: false,
        note: "正在生成译文 3/12 片",
        action: null
      })
    );

    const refineBtn = card().querySelector<HTMLButtonElement>(".biliscript-bilingual-ai-refine");
    expect(emptyNote()).toBe("正在生成译文 3/12 片");
    expect(retryButton()).toBeNull();
    expect(secondarySelect().disabled).toBe(false);
    expect(refineBtn?.disabled).toBe(false);
  });

  it("部分失败：说明行 +「补齐失败的 2 片」", () => {
    render(
      asrFacts({
        note: "译文已生成，部分分片失败",
        action: { label: "补齐失败的 2 片", kind: "fill", disabled: false }
      })
    );

    expect(emptyNote()).toBe("译文已生成，部分分片失败");
    expect(retryButton()?.textContent).toBe("补齐失败的 2 片");
  });

  it("零产出：按钮 =「重试」，副列仍可点新语言", () => {
    render(
      asrFacts({
        action: { label: "重试", kind: "retry", disabled: false }
      })
    );

    expect(retryButton()?.textContent).toBe("重试");
    expect(secondarySelect().disabled).toBe(false);
  });

  it("外层工具栏重译按钮：仅 AI 双语开启且 canRegenerate 时显示，生成中置 disabled + aria-busy", () => {
    render(asrFacts({ canRegenerate: true, busy: false }));
    expect(regenerateButton()).not.toBeNull();
    expect(regenerateButton()?.disabled).toBe(false);
    expect(regenerateButton()?.getAttribute("aria-busy")).toBe("false");
    expect(regenerateButton()?.getAttribute("aria-label")).toBe("重新生成译文");

    render(asrFacts({ canRegenerate: true, busy: true }));
    expect(regenerateButton()).not.toBeNull();
    expect(regenerateButton()?.disabled).toBe(true);
    expect(regenerateButton()?.classList.contains("is-loading")).toBe(true);
    expect(regenerateButton()?.getAttribute("aria-busy")).toBe("true");
    expect(regenerateButton()?.getAttribute("aria-label")).toBe("正在生成译文…");

    render(asrFacts({ bilingual: false, canRegenerate: false }));
    expect(regenerateButton()).toBeNull();
  });
});
