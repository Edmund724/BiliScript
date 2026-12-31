import { base64ToBytes } from "@biliscript/core/shared/bytes";
import { decodeTtsAudio, type TtsRequest } from "@biliscript/core/shared/tts";
import { isRecord } from "@biliscript/core/shared/record";
import { openOffscreenPort, type OffscreenPortConnection } from "../core/offscreen-port-client.js";
import {
  ensureOffscreenDocument,
  NON_TAB_DNR_TAB_ID,
  recreateOffscreenDocument
} from "../core/offscreen-host.js";
import { SAMBERT_ERROR, SAMBERT_PORT } from "./sambert-protocol.js";

const RULE_ID = 9004;
let pending = Promise.resolve();

async function synthesize(request: TtsRequest, signal: AbortSignal): Promise<Uint8Array> {
  const auth = request.headers.Authorization;
  if (!auth || request.format !== "sambert") throw new Error(SAMBERT_ERROR);
  signal.throwIfAborted();
  const clear = () => chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [RULE_ID] });
  let installed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  let connection: OffscreenPortConnection | undefined;
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [RULE_ID],
      addRules: [{
        id: RULE_ID, priority: 1,
        condition: {
          urlFilter: "|" + request.url + "|", tabIds: [NON_TAB_DNR_TAB_ID],
          initiatorDomains: [new URL(chrome.runtime.getURL("/")).hostname], resourceTypes: ["websocket"]
        },
        action: {
          type: "modifyHeaders",
          requestHeaders: [{ operation: "set", header: "Authorization", value: auth }]
        }
      }]
    });
    installed = true;
    signal.throwIfAborted();
    connection = await openOffscreenPort({
      name: SAMBERT_PORT,
      policy: "idempotent",
      ensure: async ({ recreate }) => {
        if (recreate) {
          await recreateOffscreenDocument();
        } else {
          await ensureOffscreenDocument();
        }
      },
      signal
    });
    const port = connection;
    return await new Promise<Uint8Array>((resolve, reject) => {
      let settled = false;
      const fail = (error: Error = new Error(SAMBERT_ERROR)) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      const succeed = (audio: Uint8Array) => {
        if (settled) return;
        settled = true;
        resolve(audio);
      };
      cancel = () => {
        if (settled) return;
        settled = true;
        reject(signal.reason);
      };
      signal.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(() => fail(new Error("百炼朗读连接超时，请检查网络或切换为系统朗读。")), 25_000);
      port.onDisconnect((reason) => {
        if (reason === "aborted" && signal.aborted) {
          cancel?.();
          return;
        }
        fail();
      });
      port.onMessage(message => {
        if (settled) return;
        if (!isRecord(message)) return fail();
        if (message.open) {
          void clear().then(() => {
            installed = false;
            if (!signal.aborted && !settled) port.postMessage({ body: request.body });
          }).catch(fail);
          return;
        }
        if (typeof message.audio !== "string") return fail();
        try {
          succeed(decodeTtsAudio(request.format, base64ToBytes(message.audio)));
        } catch {
          fail();
        }
      });
      port.postMessage({ url: request.url });
    });
  } finally {
    clearTimeout(timer);
    if (cancel) signal.removeEventListener("abort", cancel);
    connection?.close();
    if (installed) await clear();
  }
}

export function requestSambert(request: TtsRequest, signal: AbortSignal): Promise<Uint8Array> {
  const result = pending.then(() => synthesize(request, signal));
  pending = result.then(() => {}, () => {});
  return result;
}
