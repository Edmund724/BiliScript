export * from "@biliscript/core/asr/protocol";

export type AsrDecodePort = Pick<
  chrome.runtime.Port,
  "postMessage" | "onMessage" | "onDisconnect"
>;
