import { normalizeSpeechVoiceVolume } from "@biliscript/core/settings/validators";
import { state } from "@biliscript/reader/state/page-state";
import { createChatSpeechController, stopReadingSpeech } from "../chat/chat-speech.js";
import { renderUnsupportedPageToast } from "../shared/page-toast.js";

export { stopReadingSpeech };

const reading = createChatSpeechController({
  getVolume: () => normalizeSpeechVoiceVolume(state.settings?.speechVoiceVolume) / 100,
  onError: message => renderUnsupportedPageToast(message, 5000)
});

export function toggleReadingSpeech(button: HTMLButtonElement, content: string | HTMLElement): void {
  void reading.toggle(button, content);
}
