import { attachBridgeErrorMeta, BRIDGE_ERROR_CODES } from "./error-envelope.mjs";
import { classifyBridgeTarget } from "./target-input.mjs";

export function isInstanceId(value) {
  return typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
}

export function isRemoteBinding(value) {
  return isInstanceId(value?.instanceId) && Number.isSafeInteger(value.mid) && value.mid >= 0;
}

function bindingError(message) {
  return attachBridgeErrorMeta(new Error(message), {
    error_code: BRIDGE_ERROR_CODES.AUTH_REQUIRED, retryable: false,
    repair_hint: "请在本机检查已绑定的浏览器配置和 B 站登录状态，必要时重新绑定。"
  });
}

export function isExplicitYouTubeVideo(command, options) {
  return command === "remote-video" && options?.tabId === undefined && typeof options?.bvid === "string" &&
    classifyBridgeTarget(options.bvid) === "youtube-video";
}

export function checkBoundAccount(binding, identity) {
  if (identity.mid === null) throw bindingError("无法确认绑定浏览器的 B 站登录状态。");
  if (identity.mid !== binding.mid) throw bindingError("绑定浏览器的 B 站账号或登录状态已改变。");
}

export async function probeRemoteInstances(sessions, sendRequest) {
  const probes = await Promise.allSettled(Array.from(sessions, async session => {
    const identity = await sendRequest(session, "remote-identity");
    const { instanceId, uname, browser } = identity;
    if (!isInstanceId(instanceId)) return null;
    return {
      session,
      identity: {
        instanceId, mid: isRemoteBinding(identity) ? identity.mid : null,
        uname: typeof uname === "string" ? uname : "",
        browser: typeof browser === "string" ? browser : ""
      }
    };
  }));
  return probes.filter(probe => probe.status === "fulfilled" && probe.value && sessions.has(probe.value.session))
    .map(probe => probe.value);
}

export async function resolveRemoteInstance(sessions, sendRequest, binding) {
  if (!isRemoteBinding(binding)) throw bindingError("远程请求缺少有效的浏览器实例或 B 站账号绑定。");
  const probes = await probeRemoteInstances(sessions, sendRequest);
  const matches = probes.filter(({ identity }) => identity.instanceId === binding.instanceId);
  if (!matches.length) throw bindingError("绑定浏览器未连接，或扩展不支持远程绑定。");
  if (matches.length > 1) throw bindingError("多个在线浏览器使用同一个实例 ID，请关闭重复实例。");
  return matches[0];
}
