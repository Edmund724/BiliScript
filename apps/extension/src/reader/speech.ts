import { normalizeSpeechVoiceVolume } from "@biliscript/core/settings/validators";
import { state } from "@biliscript/reader/state/page-state";
import { createChatSpeechController, stopReadingSpeech } from "../chat/chat-speech.js";
import { showPanelToast } from "@biliscript/reader/ui/panel-toast";

export { stopReadingSpeech };

const reading = createChatSpeechController({
  getVolume: () => normalizeSpeechVoiceVolume(state.settings?.speechVoiceVolume) / 100,
  onError: message => showPanelToast(message, 5000)
});

export function toggleReadingSpeech(button: HTMLButtonElement, content: string | HTMLElement): void {
  void reading.toggle(button, content);
}
