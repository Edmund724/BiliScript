import { getLangFamily } from "@biliscript/core/subtitle/selection";
import {
  LIVE_INTERPRET_LATIN_TARGET_LANGS,
  type InterpretSubtitleDisplayMode,
  type LiveInterpretTargetLang
} from "@biliscript/core/settings/interpret-subtitle-preferences";

export interface InterpretSubtitleLines {
  showOriginal: boolean;
  showTranslation: boolean;
}

type ScriptCategory = "han" | "kana" | "hangul" | "cyrillic" | "greek";

const SOURCE_LANG_SCRIPTS: Record<string, ScriptCategory> = {
  zh: "han",
  ja: "kana",
  ko: "hangul",
  ru: "cyrillic",
  el: "greek"
};

const TARGET_SCRIPTS: Record<string, readonly ScriptCategory[]> = {
  zh: ["han"],
  ja: ["han", "kana"],
  ko: ["hangul"],
  ru: ["cyrillic"],
  el: ["greek"]
};

function resolveSourceScript(sourceLan: string | null | undefined): ScriptCategory | null {
  const family = getLangFamily(sourceLan);
  return family ? (SOURCE_LANG_SCRIPTS[family] ?? null) : null;
}

export function resolveInterpretSubtitleLines(
  sourceLan: string | null | undefined,
  targetLang: LiveInterpretTargetLang,
  mode: InterpretSubtitleDisplayMode
): InterpretSubtitleLines {
  if (mode === "translation") return { showOriginal: false, showTranslation: true };
  if (mode === "bilingual") return { showOriginal: true, showTranslation: true };
  if (LIVE_INTERPRET_LATIN_TARGET_LANGS.has(targetLang)) {
    return { showOriginal: true, showTranslation: true };
  }

  const sourceScript = resolveSourceScript(sourceLan);
  const sameScript =
    sourceScript !== null && TARGET_SCRIPTS[targetLang]?.includes(sourceScript) === true;
  return { showOriginal: !sameScript, showTranslation: true };
}
