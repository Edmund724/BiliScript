import { NON_TAB_DNR_TAB_ID, updateExtensionScopedSessionRule } from "../core/offscreen-host.js";

export const LIVE_CAPTION_STREAMING_WS_RULE_ID = 9005;
export const ASR_STREAMING_PROBE_WS_RULE_ID = 9006;

function canUseDnr(): boolean {
  return (
    typeof chrome !== "undefined" &&
    Boolean(chrome.declarativeNetRequest) &&
    typeof chrome.declarativeNetRequest.updateSessionRules === "function"
  );
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export async function setStreamingWsAuthRule(
  ruleId: number,
  url: string,
  authorizationHeaderValue: string
): Promise<void> {
  if (!canUseDnr()) return;
  const hostname = hostnameOf(url);
  const value = String(authorizationHeaderValue || "").trim();
  if (!hostname || !value) return;
  await updateExtensionScopedSessionRule(
    ruleId,
    {
      type: "modifyHeaders",
      requestHeaders: [{ header: "Authorization", operation: "set", value }]
    },
    {
      requestDomains: [hostname],
      tabIds: [NON_TAB_DNR_TAB_ID],
      resourceTypes: ["websocket"]
    }
  );
}

export async function clearStreamingWsAuthRule(ruleId: number): Promise<void> {
  if (!canUseDnr()) return;
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] });
}
