import type { BilingualAiRefineAction, BilingualPlan, BilingualTranslationOption } from "@biliscript/core/subtitle/bilingual-policy";
import { resolveSubtitleLangLabel } from "@biliscript/core/subtitle/labels";
import { isReaderTranscribing } from "../state/transcribing.js";
import { state, type SecondarySubtitleState } from "../state/page-state.js";

export type BilingualSecondaryMode = "native" | "translation";

export interface BilingualSecondaryAction {
  kind: "retry" | "start" | "fill";
  label: string;
  disabled: boolean;
}

export interface BilingualPickerView {
  mode: BilingualSecondaryMode;
  bilingual: boolean;
  switchDisabled: boolean;
  heading: string;
  note: string;
  footerNote: string;
  selectedValue: string;
  selectDisabled: boolean;
  busy: boolean;
  canRegenerate?: boolean;
  action: BilingualSecondaryAction | null;
  aiRefineAction: BilingualAiRefineAction | null;
  translationOptions: ReadonlyArray<BilingualTranslationOption>;
}

const SUB_HEAD_TEXT_TRACK = "副字幕";
const SUB_HEAD_TEXT_TRANSLATION = "译文";
const SECONDARY_EMPTY_PICK_TEXT = "选择副字幕语言";
const SECONDARY_COLLISION_TEXT = "主副字幕相同";
const SECONDARY_MISSING_PREFIX = "本视频没有";
const SECONDARY_MISSING_SUFFIX = "轨";
const SECONDARY_RETRY_TEXT = "加载失败 · 重试";

export function projectBilingualPicker(
  plan: BilingualPlan,
  loading: boolean,
  inFlight: boolean,
  progress: { total: number; done: number; failed: number }
): BilingualPickerView {
  const bilingual = state.settings.bilingualSubtitles === true;
  const switchDisabled = !plan.hasLoadableTracks || isReaderTranscribing();
  const aiRefineAction = plan.aiRefineAction;
  const slotState: SecondarySubtitleState = state.clip.secondarySubtitle.state;

  if (plan.kind === "youtube-official") {
    const busy = loading || slotState === "loading";
    const action: BilingualSecondaryAction | null =
      !busy && slotState === "error"
        ? { kind: "retry", label: SECONDARY_RETRY_TEXT, disabled: false }
        : null;
    return {
      mode: "translation",
      bilingual,
      switchDisabled,
      heading: plan.official.kind === "native" ? SUB_HEAD_TEXT_TRACK : SUB_HEAD_TEXT_TRANSLATION,
      note: "",
      footerNote: "",
      selectedValue: plan.targetLang,
      selectDisabled: busy,
      busy,
      canRegenerate: false,
      action,
      aiRefineAction,
      translationOptions: plan.availableTargetLangOptions
    };
  }

  if (plan.kind === "ai-translation") {
    const hasBody = (state.clip.subtitleBody || []).length > 0;
    let note = "";
    let action: BilingualSecondaryAction | null = null;

    if (inFlight) {
      note = progress.total > 0 ? `正在生成译文 ${progress.done}/${progress.total} 片` : "";
    } else if (slotState === "error") {
      action = { kind: "retry", label: "重试", disabled: false };
    } else if (slotState === "ready") {
      if (progress.failed > 0) {
        note = "译文已生成，部分分片失败";
        action = { kind: "fill", label: `补齐失败的 ${progress.failed} 片`, disabled: false };
      }
    } else if (hasBody) {
      action = { kind: "start", label: "开始生成译文", disabled: false };
    }

    return {
      mode: "translation",
      bilingual,
      switchDisabled,
      heading: SUB_HEAD_TEXT_TRANSLATION,
      note,
      footerNote: "",
      selectedValue: plan.targetLang,
      selectDisabled: false,
      busy: inFlight,
      canRegenerate: bilingual && !switchDisabled && (hasBody || inFlight),
      action,
      aiRefineAction,
      translationOptions: plan.availableTargetLangOptions
    };
  }

  const resolution = plan.partner;
  const busy = loading || slotState === "loading";
  let note = "";
  let footerNote = "";
  let selectedValue = "";
  let action: BilingualSecondaryAction | null = null;

  if (resolution.kind === "none") {
    if (resolution.reason === "no-preference") {
      note = SECONDARY_EMPTY_PICK_TEXT;
    } else if (resolution.reason === "no-track") {
      const pick = String(state.settings.secondarySubtitleLang || "").trim();
      const label = resolveSubtitleLangLabel(pick);
      const name = label === pick ? ` ${label} ` : label;
      note = `${SECONDARY_MISSING_PREFIX}${name}${SECONDARY_MISSING_SUFFIX}`;
    } else {
      footerNote = SECONDARY_COLLISION_TEXT;
    }
  } else {
    selectedValue = resolution.target.url;
    if (slotState === "error") {
      action = { kind: "retry", label: SECONDARY_RETRY_TEXT, disabled: false };
    }
  }

  return {
    mode: "native",
    bilingual,
    switchDisabled,
    heading: SUB_HEAD_TEXT_TRACK,
    note,
    footerNote,
    selectedValue,
    selectDisabled: busy,
    busy,
    canRegenerate: false,
    action,
    aiRefineAction,
    translationOptions: []
  };
}
