import { CipherSuite, HkdfSha256, Aes128Gcm, DhkemX25519HkdfSha256 } from "../../apps/extension/node_modules/@hpke/core";
import { base64ToBytes } from "@biliscript/core/shared/bytes";
import { beforeEach, describe, expect, it } from "vitest";
import { AI_PROVIDER_MODELS_LOCAL_KEY } from "@biliscript/core/settings/defaults";
import { receiverFingerprint } from "../../apps/extension/src/credential-transfer/protocol.js";
import { encryptSelected, listTransferRows } from "../../apps/extension/src/credential-transfer/providers.js";

async function receiver() {
  const suite = new CipherSuite({
    kem: new DhkemX25519HkdfSha256(),
    kdf: new HkdfSha256(),
    aead: new Aes128Gcm()
  });
  const recipientKey = await suite.kem.generateKeyPair();
  const bytes = new Uint8Array(37);
  bytes[0] = 1;
  new DataView(bytes.buffer).setUint32(1, Math.floor(Date.now() / 1000) + 600);
  bytes.set(new Uint8Array(await suite.kem.serializePublicKey(recipientKey.publicKey)), 5);
  const bits = Array.from(bytes, value => value.toString(2).padStart(8, "0")).join("").padEnd(300, "0");
  const code = bits.replace(/.{5}/g, chunk => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[parseInt(chunk, 2)]);
  const info = new TextEncoder().encode("BiliScript:credentials:v1:" + code);
  return {
    code, fingerprint: await receiverFingerprint(code),
    async open(qr: string) {
      const bytes = base64ToBytes(qr.slice(4).replaceAll("-", "+").replaceAll("_", "/"));
      const plaintext = await suite.open({ recipientKey, info, enc: bytes.subarray(0, 32) }, bytes.subarray(32));
      return JSON.parse(new TextDecoder().decode(plaintext));
    }
  };
}

const ai = {
  id: "shared", presetId: "custom", name: "自定义 AI", baseUrl: "https://ai.example/v1",
  enabled: true, protocol: "openai", requiresKey: true, models: ["one"]
};
const asr = {
  id: "shared", presetId: "custom", name: "自定义转写", baseUrl: "https://asr.example/v1",
  enabled: false, type: "openai-transcriptions", model: "whisper", supportsTimestamps: true
};

describe("桌面迁移平台选择与密文", () => {
  beforeEach(async () => {
    await chrome.storage.sync.set({
      aiProviders: [{ ...ai, unrelated: "omit" }, { ...ai, id: "bad", baseUrl: "https://ai.example/?token=omit" }],
      asrProviders: [asr, { ...asr, id: "reference", type: "deepseek-asr" }],
      searchProviders: [{ id: "search", type: "exa", baseUrl: "https://search.example" }],
      liveProviders: [{ id: "live", type: "gemini-live" }]
    });
    await chrome.storage.local.set({
      [AI_PROVIDER_MODELS_LOCAL_KEY]: { shared: ["one", "two"] },
      aiProviderKeys: { shared: "test-ai", orphan: "test-orphan", bad: "test-bad" },
      asrProviderKeys: { shared: "test-asr", reference: "test-reference" },
      searchProviderKeys: { search: "test-search" },
      liveProviderKeys: { live: "test-live" },
      subtitleTranslateSiliconFlowKey: "test-translation"
    });
  });

  it("多选仅加密明确选择的同名跨类平台及独立翻译凭据，保留本地模型", async () => {
    const { code, fingerprint, open } = await receiver();
    const rows = await listTransferRows();
    expect(JSON.stringify(rows)).not.toMatch(/test-|omit|orphan/);
    expect(rows.filter(row => !row.reason).map(row => row.kind)).toEqual(["ai", "asr", "search", "translation"]);
    const selection = rows.filter(row => !row.reason && row.kind !== "search");
    const qr = await encryptSelected(selection, code, fingerprint);
    expect(qr).not.toContain("test-");
    expect(await open(qr)).toEqual({ entries: [
      { kind: "ai", ...ai, models: ["one", "two"], apiKey: "test-ai" },
      { kind: "asr", ...asr, apiKey: "test-asr" },
      { kind: "translation", apiKey: "test-translation" }
    ] });
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it("单选搜索不会附带其他平台", async () => {
    const { code, fingerprint, open } = await receiver();
    const selected = (await listTransferRows()).filter(row => row.kind === "search");
    const qr = await encryptSelected(selected, code, fingerprint);
    expect(await open(qr)).toEqual({ entries: [
      { kind: "search", id: "search", presetId: "custom", name: "自定义", baseUrl: "https://search.example",
        type: "exa", enabled: true, apiKey: "test-search" }
    ] });
  });

  it("选中后若同标识的平台改了地址，拒绝整批发送", async () => {
    const selected = (await listTransferRows()).filter(row => !row.reason);
    await chrome.storage.sync.set({ aiProviders: [{ ...ai, baseUrl: "https://changed.example" }] });
    await expect(encryptSelected(selected, "", "")).rejects.toThrow("所选平台已变更");
  });

  it("同类重复标识与依赖其他平台的凭据均不可选", async () => {
    await chrome.storage.sync.set({ aiProviders: [ai, ai] });
    await chrome.storage.local.remove("subtitleTranslateSiliconFlowKey");
    const available = (await listTransferRows()).filter(row => !row.reason);
    expect(available.map(row => row.kind)).toEqual(["asr", "search"]);
  });
});
