import {
  LIVE_INTERPRET_TARGET_BCP47,
  LIVE_INTERPRET_TARGET_LANG_OPTIONS,
  type LiveInterpretTargetLang
} from "../live/interpret-subtitle-preferences.js";

const LANG_FAMILY_ALIASES: Record<string, string> = {
  zh: "zh",
  zho: "zh",
  chi: "zh",
  cmn: "zh",
  yue: "zh",
  wuu: "zh",
  nan: "zh",
  hak: "zh",
  en: "en",
  eng: "en",
  ja: "ja",
  jp: "ja",
  jpn: "ja",
  ko: "ko",
  kor: "ko",
  de: "de",
  deu: "de",
  ger: "de",
  fr: "fr",
  fra: "fr",
  fre: "fr",
  es: "es",
  spa: "es",
  ru: "ru",
  rus: "ru",
  it: "it",
  ita: "it",
  pt: "pt",
  por: "pt",
  tr: "tr",
  tur: "tr",
  el: "el",
  ell: "el",
  gre: "el",
  id: "id",
  ind: "id",
  in: "id",
  ms: "ms",
  msa: "ms",
  may: "ms"
};

export function getLangFamily(lan: unknown): string {
  const cleaned = String(lan || "")
    .trim()
    .toLowerCase()
    .replace(/^(ai|asr)[-_]/, "");
  if (!cleaned || cleaned === "auto" || cleaned === "unknown") {
    return "";
  }
  const primary = cleaned.split(/[-_]/)[0] || "";
  if (!primary) {
    return "";
  }
  return Object.prototype.hasOwnProperty.call(LANG_FAMILY_ALIASES, primary)
    ? (LANG_FAMILY_ALIASES[primary] ?? primary)
    : primary;
}

export function isSameLangFamily(lanA: unknown, lanB: unknown): boolean {
  const familyA = getLangFamily(lanA);
  const familyB = getLangFamily(lanB);
  return Boolean(familyA && familyB && familyA === familyB);
}

export function parseInterpretTargetLang(value: unknown): LiveInterpretTargetLang | null {
  const raw = String(value ?? "").trim();
  if (!raw) {
    return null;
  }
  const exact = LIVE_INTERPRET_TARGET_LANG_OPTIONS.find(
    (option) => option.value === raw.toLowerCase()
  );
  if (exact) {
    return exact.value;
  }
  const family = getLangFamily(raw);
  if (!family) {
    return null;
  }
  return LIVE_INTERPRET_TARGET_LANG_OPTIONS.find((option) => option.value === family)?.value ?? null;
}

export function toCanonicalTargetLangBcp47(targetLang: unknown): string {
  const parsed = parseInterpretTargetLang(targetLang);
  if (parsed) {
    return LIVE_INTERPRET_TARGET_BCP47[parsed];
  }
  return String(targetLang ?? "").trim() || "zh-CN";
}

export function subtitlePrimaryLangTag(lan: unknown): string {
  return getLangFamily(lan);
}
