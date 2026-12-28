import { describe, expect, it } from "vitest";
import { SEARCH_PROVIDER_PRESETS, type SearchProviderPreset } from "@biliscript/core/settings/presets";
import type { SearchProvider } from "@biliscript/core/search/search-provider-normalize";
import {
  executeSearchChain,
  formatPaidFallbackNotice,
  resolveSearchChain,
  SEARCH_QUOTA_MESSAGE,
  type SearchChainCandidate
} from "../../apps/extension/src/search/search-chain.js";

const PAID_PRESET: SearchProviderPreset = {
  id: "paid-custom",
  name: "Paid Search",
  type: "tavily",
  baseUrl: "https://paid.example.com",
  access: "paid"
};
const TEST_PRESETS: readonly SearchProviderPreset[] = [...SEARCH_PROVIDER_PRESETS, PAID_PRESET];

const PAID_RECORD: SearchProvider = {
  id: "search_paid",
  presetId: "paid-custom",
  name: "Paid Search",
  type: "tavily",
  baseUrl: "https://paid.example.com",
  enabled: true
};
const TAVILY_RECORD: SearchProvider = {
  id: "search_tavily",
  presetId: "tavily",
  name: "Tavily",
  type: "tavily",
  baseUrl: "https://api.tavily.com",
  enabled: true
};

function paidCandidate(): SearchChainCandidate {
  return {
    provider: {
      id: PAID_RECORD.id,
      presetId: "paid-custom",
      name: "Paid Search",
      type: "tavily",
      baseUrl: "https://paid.example.com",
      access: "paid"
    },
    apiKey: "sk-paid"
  };
}

function smartOptions(overrides: Record<string, unknown> = {}) {
  return { mode: "smart" as const, order: [], cooldownUntil: {}, now: 0, ...overrides };
}

describe("链装配：付费候选过滤（付费平台）", () => {
  it("智能链：开关关 → paid 候选跳过（即便有 Key）", () => {
    const resolved = resolveSearchChain({
      providers: [PAID_RECORD, TAVILY_RECORD],
      keys: {},
      activeId: "__smart__",
      presets: TEST_PRESETS,
      ...smartOptions({ allowPaid: false, paidKeys: { "paid-custom": "sk-paid" } })
    });
    expect(resolved.chain.map((c) => c.provider.presetId)).toEqual(["tavily"]);
  });

  it("智能链：开关开 + 有 Key → paid 入链，且默认序排末位", () => {
    const resolved = resolveSearchChain({
      providers: [PAID_RECORD, TAVILY_RECORD],
      keys: {},
      activeId: "__smart__",
      presets: TEST_PRESETS,
      ...smartOptions({ allowPaid: true, paidKeys: { "paid-custom": "sk-paid" } })
    });
    expect(resolved.chain.map((c) => c.provider.presetId)).toEqual(["tavily", "paid-custom"]);
    const paid = resolved.chain[1];
    expect(paid.provider.access).toBe("paid");
    expect(paid.apiKey).toBe("sk-paid");
  });

  it("智能链：开关开但无 Key（凭据引用解析产物为空）→ 跳过（同 free-quota 无 Key 口径）", () => {
    const resolved = resolveSearchChain({
      providers: [PAID_RECORD],
      keys: {},
      activeId: "__smart__",
      presets: TEST_PRESETS,
      ...smartOptions({ allowPaid: true, paidKeys: { "paid-custom": "" } })
    });
    expect(resolved.chain).toEqual([]);
  });

  it("单选：付费平台不受开关限制（单选本身是显式付费意图），有 Key 即独苗链", () => {
    const resolved = resolveSearchChain({
      providers: [PAID_RECORD, TAVILY_RECORD],
      keys: {},
      activeId: "search_paid",
      presets: TEST_PRESETS,
      mode: "single",
      order: [],
      cooldownUntil: {},
      now: 0,
      allowPaid: false,
      paidKeys: { "paid-custom": "sk-paid" }
    });
    expect(resolved.chain).toHaveLength(1);
    expect(resolved.chain[0].provider.presetId).toBe("paid-custom");
  });

  it("单选：无 Key 仍是空链（走既有「未配置」路径）", () => {
    const resolved = resolveSearchChain({
      providers: [PAID_RECORD],
      keys: {},
      activeId: "search_paid",
      presets: TEST_PRESETS,
      mode: "single",
      order: [],
      cooldownUntil: {},
      now: 0,
      allowPaid: true,
      paidKeys: { "paid-custom": "" }
    });
    expect(resolved.chain).toEqual([]);
  });

  it("智能链：开关关仅过滤 paid，已配 Key 的 Tavily / Firecrawl（keyless）与 Exa（free-quota）正常入链", () => {
    const tavilyPrivate: SearchProvider = {
      id: "tavily_private",
      presetId: "tavily",
      name: "Tavily Private",
      type: "tavily",
      baseUrl: "https://api.tavily.com",
      enabled: true
    };
    const exaRecord: SearchProvider = {
      id: "search_exa",
      presetId: "exa",
      name: "Exa",
      type: "exa",
      baseUrl: "https://api.exa.ai",
      enabled: true
    };
    const firecrawlRecord: SearchProvider = {
      id: "search_firecrawl",
      presetId: "firecrawl",
      name: "Firecrawl",
      type: "firecrawl",
      baseUrl: "https://api.firecrawl.dev",
      enabled: true
    };
    const keys = {
      tavily_private: "tvly-private",
      search_exa: "exa-key",
      search_firecrawl: "fc-key"
    };

    const smartOff = resolveSearchChain({
      providers: [PAID_RECORD, tavilyPrivate, exaRecord, firecrawlRecord],
      keys,
      activeId: "__smart__",
      presets: TEST_PRESETS,
      ...smartOptions({ allowPaid: false, paidKeys: { "paid-custom": "sk-paid" } })
    });
    expect(smartOff.chain.map((c) => ({ id: c.provider.id, apiKey: c.apiKey }))).toEqual([
      { id: "tavily_private", apiKey: "tvly-private" },
      { id: "search_exa", apiKey: "exa-key" },
      { id: "search_firecrawl", apiKey: "fc-key" }
    ]);

    const smartOffKeyedTavilyAndKeylessFirecrawl = resolveSearchChain({
      providers: [tavilyPrivate, firecrawlRecord],
      keys: { tavily_private: "tvly-private" },
      activeId: "__smart__",
      presets: SEARCH_PROVIDER_PRESETS,
      ...smartOptions({ allowPaid: false })
    });
    expect(
      smartOffKeyedTavilyAndKeylessFirecrawl.chain.map((c) => ({ id: c.provider.id, apiKey: c.apiKey }))
    ).toEqual([
      { id: "tavily_private", apiKey: "tvly-private" },
      { id: "search_firecrawl", apiKey: "" }
    ]);

    const smartOn = resolveSearchChain({
      providers: [PAID_RECORD, tavilyPrivate, exaRecord, firecrawlRecord],
      keys,
      activeId: "__smart__",
      presets: TEST_PRESETS,
      ...smartOptions({
        allowPaid: true,
        paidKeys: { "paid-custom": "sk-paid" },
        order: ["search_firecrawl", "search_exa", "tavily_private"]
      })
    });
    expect(smartOn.chain.map((c) => ({ id: c.provider.id, apiKey: c.apiKey }))).toEqual([
      { id: "search_firecrawl", apiKey: "fc-key" },
      { id: "search_exa", apiKey: "exa-key" },
      { id: "tavily_private", apiKey: "tvly-private" },
      { id: "search_paid", apiKey: "sk-paid" }
    ]);
  });
});

describe("执行器：付费可见性标注", () => {
  const tavilyCandidate: SearchChainCandidate = {
    provider: { id: "search_tavily", presetId: "tavily", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com" },
    apiKey: ""
  };

  it("付费平台成功 → outcome.paid = true（来源列表「付费」徽标的输入）", async () => {
    const outcome = await executeSearchChain([paidCandidate()], "query", {
      execute: async () => ({ results: [{ title: "t", url: "https://x", snippet: "s" }], platform: "Paid Search" }),
      recordAttempt: () => {}
    });
    expect(outcome.paid).toBe(true);
    expect(outcome.paidFallback).toBeUndefined();
    expect(outcome.platform).toBe("Paid Search");
  });

  it("402 余额不足 → 回退成功带 paidFallback（reason balance）", async () => {
    const outcome = await executeSearchChain([paidCandidate(), tavilyCandidate], "query", {
      execute: async (candidate) => {
        if (candidate.provider.presetId === "paid-custom") {
          throw Object.assign(new Error("HTTP 402"), { status: 402 });
        }
        return { results: [{ title: "t", url: "https://x", snippet: "s" }], platform: "Tavily" };
      },
      recordAttempt: () => {}
    });
    expect(outcome.platform).toBe("Tavily");
    expect(outcome.paid).toBeUndefined();
    expect(outcome.paidFallback).toEqual({ platform: "Paid Search", reason: "balance", fallbackTo: "Tavily" });
  });

  it("付费回退区分限速、超时、连接中断、鉴权和服务端错误", async () => {
    const run = async (error: unknown) => {
      const calls: string[] = [];
      const outcome = await executeSearchChain([paidCandidate(), tavilyCandidate], "query", {
        execute: async (candidate) => {
          calls.push(candidate.provider.presetId);
          if (candidate.provider.presetId === "paid-custom") throw error;
          return { results: [], platform: "Tavily" };
        },
        recordAttempt: () => {}
      });
      return outcome.paidFallback;
    };
    expect(await run(Object.assign(new Error("HTTP 429"), { status: 429 }))).toMatchObject({ reason: "rate-limit" });
    expect(await run(new Error("请求超时，请检查 baseUrl 或稍后重试"))).toMatchObject({ reason: "timeout" });
    expect(await run(new TypeError("Failed to fetch"))).toMatchObject({ reason: "connection" });
    expect(await run(Object.assign(new Error("HTTP 403"), { status: 403 }))).toMatchObject({ reason: "auth" });
    expect(await run(Object.assign(new Error("HTTP 503"), { status: 503 }))).toMatchObject({ reason: "server" });
  });

  it("非付费候选失败维持既有静默纪律：回退成功不带 paidFallback", async () => {
    const outcome = await executeSearchChain([tavilyCandidate, paidCandidate()], "query", {
      execute: async (candidate) => {
        if (candidate.provider.presetId === "tavily") throw Object.assign(new Error("HTTP 429"), { status: 429 });
        return { results: [], platform: "Paid Search" };
      },
      recordAttempt: () => {}
    });
    expect(outcome.paid).toBe(true);
    expect(outcome.paidFallback).toBeUndefined();
  });

  it("整链全挂仍走既有终态：402 在列 → 额度类文案（付费失败不特殊化整链错误）", async () => {
    await expect(
      executeSearchChain([paidCandidate()], "query", {
        execute: async () => {
          throw Object.assign(new Error("HTTP 402"), { status: 402 });
        },
        recordAttempt: () => {}
      })
    ).rejects.toMatchObject({ searchFailureClass: "quota", message: SEARCH_QUOTA_MESSAGE });
  });
});

describe("formatPaidFallbackNotice：额度类与超时/网络类分文案", () => {
  it("余额不足 / 已达限速 / 请求超时三档措辞", () => {
    expect(
      formatPaidFallbackNotice({ platform: "Paid Search", reason: "balance", fallbackTo: "Tavily" })
    ).toBe("Paid Search 搜索不可用（余额不足），已回退至 Tavily");
    expect(
      formatPaidFallbackNotice({ platform: "Paid Search", reason: "rate-limit", fallbackTo: "Tavily" })
    ).toBe("Paid Search 搜索不可用（已达限速），已回退至 Tavily");
    expect(
      formatPaidFallbackNotice({ platform: "Paid Search", reason: "timeout", fallbackTo: "Exa" })
    ).toBe("Paid Search 搜索不可用（请求超时），已回退至 Exa");
  });
});
