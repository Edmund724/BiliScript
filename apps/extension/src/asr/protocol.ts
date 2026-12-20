export * from "@biliscript/core/asr/protocol";

export const DICTATION_PORT = "asr-dictation";

export type AsrDecodePort = Pick<
  chrome.runtime.Port,
  "postMessage" | "onMessage" | "onDisconnect"
>;
