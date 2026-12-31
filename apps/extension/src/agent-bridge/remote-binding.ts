import { isRecord } from "@biliscript/core/shared/record";
import type { JsonTransport } from "../bilibili/bg-transport.js";
import { detectBrowserLabel } from "../shared/extension-info.js";
import { generateAgentBridgeHex } from "./auth.js";
import { createBridgeError } from "./error-meta.js";

const INSTANCE_KEY = "agentBridgeInstanceId";
let pendingInstance: Promise<string> | undefined;

function bindingError() {
  return createBridgeError("无法确认远程绑定的浏览器或 B 站账号", "AUTH_REQUIRED", {
    repair_hint: "请在本机检查绑定的浏览器和 B 站登录状态。"
  });
}

async function readOrCreateInstanceId(): Promise<string> {
  const storage = chrome.storage.local;
  const stored = (await storage.get(INSTANCE_KEY))[INSTANCE_KEY];
  if (typeof stored === "string" && /^[a-f0-9]{32}$/.test(stored)) return stored;
  const id = generateAgentBridgeHex(16);
  await storage.set({ [INSTANCE_KEY]: id });
  return id;
}

function getInstanceId(): Promise<string> {
  pendingInstance ??= readOrCreateInstanceId().catch(() => {
    throw bindingError();
  }).finally(() => {
    pendingInstance = undefined;
  });
  return pendingInstance;
}

async function readAccount(transport: JsonTransport) {
  const unknown = { mid: null, uname: "" };
  try {
    const raw = await transport("https://api.bilibili.com/x/web-interface/nav", { signal: AbortSignal.timeout(2000) });
    if (!isRecord(raw) || !isRecord(raw.data)) return unknown;
    const { isLogin, mid, uname } = raw.data;
    if ((raw.code === -101 || raw.code === 0) && isLogin === false && (mid === undefined || mid === 0)) {
      return { mid: 0, uname: "" };
    }
    if (raw.code !== 0 || isLogin !== true || typeof mid !== "number" || !Number.isSafeInteger(mid) || mid <= 0) {
      return unknown;
    }
    return { mid, uname: typeof uname === "string" ? uname.trim() : "" };
  } catch {
    return unknown;
  }
}

export async function readRemoteIdentity(transport: JsonTransport, profileOnly: boolean) {
  if (profileOnly) return { instanceId: await getInstanceId() };
  const [instanceId, account] = await Promise.all([getInstanceId(), readAccount(transport)]);
  return { instanceId, ...account, browser: detectBrowserLabel() };
}

export async function executeWithBinding(
  binding: unknown,
  transport: JsonTransport,
  explicitYoutube: boolean,
  run: () => Promise<unknown>
) {
  if (!isRecord(binding)) throw bindingError();
  const { instanceId, mid } = binding;
  if (typeof instanceId !== "string" || typeof mid !== "number" || !Number.isSafeInteger(mid) || mid < 0) {
    throw bindingError();
  }
  const verify = async () => {
    if (instanceId !== await getInstanceId()) throw bindingError();
    if (!explicitYoutube && mid !== (await readAccount(transport)).mid) throw bindingError();
  };
  await verify();
  try {
    return await run();
  } finally {
    await verify();
  }
}
