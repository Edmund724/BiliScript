import { READING_SPEAKER_ICON } from "./reading-icons.js";
import { ids } from "../shared/dom-ids.js";

const speechLabels = {
  overview: "朗读概览",
  chapter: "朗读章节",
  note: "朗读笔记或选中文字",
  selection: "朗读选中文字",
  original: "朗读原文",
  translation: "朗读译文"
};

export function speechButton(action: keyof typeof speechLabels, className = "", display: "icon" | "text" = "icon"): string {
  const label = speechLabels[action];
  const id = action === "overview" ? `id="${ids.readingOverviewSpeechBtn}" hidden` : "";
  const text = display === "text" ? "朗读" : "";
  const classes = text ? className : `biliscript-speech-btn ${className}`;
  return `<button type="button" ${id} class="${classes}" data-speech-action="${action}" data-speech-label="${label}" ${text ? `data-speech-text="${text}"` : ""} title="${label}" aria-label="${label}" aria-pressed="false">${text || READING_SPEAKER_ICON}</button>`;
}
