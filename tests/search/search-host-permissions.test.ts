import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";

function stubChrome(options: {
  chain?: Array<{ provider: Record<string, unknown>; apiKey: string }>;
  grantedUrls?: readonly string[];
  requestOk?: boolean;
  requestError?: string;
} = {}) {
  const sent: Array<Record<string, unknown>> = [];
  const grantedSet = new Set(options.grantedUrls ?? []);
  vi.stubGlobal("chrome", {
    runtime: {
      lastError: null as { message?: string } | null,
      getURL: (path: string) => `chrome-extension://test/${path}`,
      sendMessage: (msg: Record<string, unknown>, cb?: (response: unknown) => void) => {
        sent.push(msg);
        if (msg?.type === "resolve-search-provider") {
          cb?.(options.chain ? { ok: true, chain: options.chain, maxToolCalls: 3 } : { ok: true });
          return undefined;
        }
        if (msg?.type === "check-provider-origin") {
          const granted = grantedSet.has(String(msg.origin || ""));
          cb?.({ ok: true, granted, status: granted ? "granted" : "denied" });
          return undefined;
        }
        if (msg?.type === "request-provider-origins") {
          cb?.(
            options.requestOk === false
              ? { ok: false, ...(options.requestError ? { error: options.requestError } : {}) }
              : { ok: true }
          );
          return undefined;
        }
        cb?.({ ok: true });
        return undefined;
      }
    }
  });
  return { sent };
}

beforeEach(() => {
  resetModuleState();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ensureSearchChainHostPermissions：搜索链域名按需补权", () => {
  it("仅对未授权的搜索链域名发起一次权限申请", async () => {
    const { sent } = stubChrome({
      chain: [
        { provider: { id: "search_tavily", presetId: "tavily", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com" }, apiKey: "" },
        { provider: { id: "search_exa", presetId: "exa", name: "Exa", type: "exa", baseUrl: "https://api.exa.ai" }, apiKey: "k-exa" }
      ],
      grantedUrls: ["https://api.tavily.com/*"]
    });
    const { ensureSearchChainHostPermissions } = await import("../../apps/extension/src/search/search-host-permissions.js");

    const result = await ensureSearchChainHostPermissions();
    expect(result).toEqual({ ok: true, requestedUrls: ["https://api.exa.ai"] });
    expect(sent).toContainEqual({
      type: "request-provider-origins",
      baseUrls: ["https://api.exa.ai"]
    });
  });

  it("所有域名已授权时不发起权限申请", async () => {
    const { sent } = stubChrome({
      chain: [
        { provider: { id: "search_tavily", presetId: "tavily", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com" }, apiKey: "" }
      ],
      grantedUrls: ["https://api.tavily.com/*"]
    });
    const { ensureSearchChainHostPermissions } = await import("../../apps/extension/src/search/search-host-permissions.js");

    const result = await ensureSearchChainHostPermissions();
    expect(result).toEqual({ ok: true, requestedUrls: [] });
    expect(sent.some((m) => m.type === "request-provider-origins")).toBe(false);
  });

  it("权限被拒绝且无 error 文案时返回 ok: false 并保持 error 可选", async () => {
    stubChrome({
      chain: [
        { provider: { id: "search_exa", presetId: "exa", name: "Exa", type: "exa", baseUrl: "https://api.exa.ai" }, apiKey: "k-exa" }
      ],
      grantedUrls: [],
      requestOk: false
    });
    const { ensureSearchChainHostPermissions } = await import("../../apps/extension/src/search/search-host-permissions.js");

    const result = await ensureSearchChainHostPermissions();
    expect(result).toEqual({ ok: false, requestedUrls: ["https://api.exa.ai"] });
    expect("error" in result).toBe(false);
  });
});
