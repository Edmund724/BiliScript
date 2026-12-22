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

export function speechButton(action: keyof typeof speechLabels, className = ""): string {
  const label = speechLabels[action];
  const id = action === "overview" ? `id="${ids.readingOverviewSpeechBtn}" hidden` : "";
  return `<button type="button" ${id} class="biliscript-speech-btn ${className}" data-speech-action="${action}" data-speech-label="${label}" title="${label}" aria-label="${label}" aria-pressed="false">${READING_SPEAKER_ICON}</button>`;
}
