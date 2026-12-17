import { CipherSuite, HkdfSha256, Aes128Gcm, DhkemX25519HkdfSha256 } from "../../apps/extension/node_modules/@hpke/core";
import { base64ToBytes } from "@biliscript/core/shared/bytes";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createHttpPort } from "../../apps/android/src/core-worker/http";
import { asrConfig, createSettings, generationConfig, translationConfig } from "../../apps/android/src/core-worker/settings";
import { createStoragePort } from "../../apps/android/src/core-worker/storage";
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
      return new TextDecoder().decode(plaintext);
    }
  };
}

function android() {
  const values = new Map<string, string>();
  const nativeStorage = {
    totalBytes: () => 0,
    read: (scope: string, key: string) => values.get(scope + ":" + key) ?? null,
    write(scope: string, data: string) {
      const rows: { key: string; json: string }[] = JSON.parse(data);
      rows.forEach(row => values.set(scope + ":" + row.key, row.json));
    }
  };
  const reserve = vi.fn();
  Object.assign(globalThis, { __bsStorage: nativeStorage, __httpReserve: reserve });
  onTestFinished(() => {
    Reflect.deleteProperty(globalThis, "__bsStorage");
    Reflect.deleteProperty(globalThis, "__httpReserve");
  });
  const storage = createStoragePort();
  return { settings: createSettings(storage, createHttpPort()), storage, reserve };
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
      searchProviders: [
        { id: "shared", type: "exa", baseUrl: "HTTPS://search.example/Api" },
        { id: "empty-user", type: "exa", baseUrl: "https://@search.example" },
        { id: "empty-host", type: "exa", baseUrl: "https:///search.example" }
      ],
      liveProviders: [{ id: "live", type: "gemini-live" }]
    });
    await chrome.storage.local.set({
      [AI_PROVIDER_MODELS_LOCAL_KEY]: { shared: ["one", "two"] },
      aiProviderKeys: { shared: "test-ai", orphan: "test-orphan", bad: "test-bad" },
      asrProviderKeys: { shared: "test-asr", reference: "test-reference" },
      searchProviderKeys: { shared: "test-search", "empty-user": "test-user", "empty-host": "test-host" },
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
    expect(JSON.parse(await open(qr))).toEqual({ entries: [
      { kind: "ai", ...ai, models: ["one", "two"], apiKey: "test-ai" },
      { kind: "asr", ...asr, apiKey: "test-asr" },
      { kind: "translation", apiKey: "test-translation" }
    ] });
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it("同一张码迁移同标识的 ModelScope、转写、搜索及同址独立翻译，Android 按用途读取", async () => {
    const baseUrl = "https://api.siliconflow.cn/v1";
    await chrome.storage.sync.set({
      aiProviders: [{ ...ai, presetId: "modelscope", name: "ModelScope", baseUrl: "", protocol: "anthropic" }],
      asrProviders: [{ ...asr, presetId: "siliconflow-sensevoice", enabled: true, baseUrl, model: "FunAudioLLM/SenseVoiceSmall" }]
    });
    const { code, fingerprint, open } = await receiver();
    const selected = (await listTransferRows()).filter(row => !row.reason);
    const text = await open(await encryptSelected(selected, code, fingerprint));
    const { settings, storage, reserve } = android();
    const preview = await settings.previewTransfer("batch", text, Date.now() + 60_000);
    expect(preview).toMatchObject([
      { kind: "ai", name: "ModelScope", baseUrl: "https://api-inference.modelscope.cn", status: "add" },
      { kind: "asr", baseUrl, status: "add" },
      { kind: "search", baseUrl: "https://search.example/Api", status: "add" },
      { kind: "translation", baseUrl, status: "add" }
    ]);
    expect(JSON.stringify(preview)).not.toContain("test-");
    await settings.confirmTransfer("batch", preview.map(row => row.index), []);
    const task = { kind: "overview" as const, requestId: "request", clipKey: "clip" };
    expect(await generationConfig.call({ storage }, task)).toMatchObject({
      provider: { id: "shared", presetId: "modelscope", protocol: "anthropic", models: ["one", "two"], apiKey: "test-ai" },
      searchProviders: [{ id: "shared", type: "exa", apiKey: "test-search" }]
    });
    expect(await asrConfig(storage)).toMatchObject({
      provider: { id: "shared", baseUrl, supportsTimestamps: false }, apiKey: "test-asr"
    });
    await settings.saveSettings({ subtitleTranslateProviderId: "siliconflow-translate" });
    expect(await translationConfig(storage)).toMatchObject({ provider: { baseUrl, apiKey: "test-translation" } });
    expect(reserve).not.toHaveBeenCalled();
  });

  it("单选搜索只规范化 HTTPS 协议，保留路径大小写且不附带其他平台", async () => {
    const { code, fingerprint, open } = await receiver();
    const selected = (await listTransferRows()).filter(row => row.kind === "search" && !row.reason);
    const qr = await encryptSelected(selected, code, fingerprint);
    const text = await open(qr);
    const { settings } = android();
    const preview = await settings.previewTransfer("single", text, Date.now() + 60_000);
    expect(preview).toMatchObject([{ kind: "search", status: "add" }]);
    await settings.confirmTransfer("single", [0], []);
    expect(await settings.listProviders("search")).toMatchObject([{ id: "shared", hasSavedKey: true }]);
    expect(await settings.listProviders("ai")).toEqual([]);
    expect(await settings.listProviders("asr")).toEqual([]);
    expect(JSON.parse(text)).toEqual({ entries: [
      { kind: "search", id: "shared", presetId: "custom", name: "自定义", baseUrl: "https://search.example/Api",
        type: "exa", enabled: true, apiKey: "test-search" }
    ] });
  });

  it("发送前重新检查模型，拒绝把未选转写密钥带到手机", async () => {
    const selected = (await listTransferRows()).filter(row => row.kind === "ai" && !row.reason);
    await chrome.storage.local.set({ [AI_PROVIDER_MODELS_LOCAL_KEY]: { shared: ["prefix-test-asr"] } });
    const { code, fingerprint } = await receiver();
    await expect(encryptSelected(selected, code, fingerprint)).rejects.toThrow("所选平台已变更");
  });

  it("候选隐藏误填的独立翻译、腾讯云、孤立及不支持平台的密钥，允许其余项单独发送", async () => {
    await chrome.storage.local.set({
      asrProviderKeys: { voice: JSON.stringify({ secretId: "test-id", secretKey: "test-secret" }) },
      [AI_PROVIDER_MODELS_LOCAL_KEY]: { shared: ["prefix-test-translation"] }
    });
    await chrome.storage.sync.set({
      asrProviders: [{ ...asr, id: "voice", type: "tencent-asr", presetId: "tencent-asr", name: "转写 test-secret" }],
      searchProviders: [{ id: "shared", type: "exa", baseUrl: "https://search.example/test-id" }],
      liveProviders: [{ id: "test-orphan", name: "直播" }, { id: "live", name: "直播 test-live" }]
    });
    const rows = await listTransferRows();
    expect(JSON.stringify(rows).includes("test-")).toBe(false);
    const selected = rows.filter(row => !row.reason);
    expect(selected.map(row => row.kind)).toEqual(["translation"]);
    const { code, fingerprint, open } = await receiver();
    const text = await open(await encryptSelected(selected, code, fingerprint));
    expect(JSON.parse(text)).toEqual({ entries: [{ kind: "translation", apiKey: "test-translation" }] });
  });

  it("全选跳过腾讯云凭据含制表符的平台，Android 仍能预览有效转写平台", async () => {
    const voice = { ...asr, type: "tencent-asr", presetId: "tencent-asr", name: "腾讯云" };
    await chrome.storage.sync.set({ asrProviders: [voice, { ...voice, id: "invalid", name: "异常" }] });
    await chrome.storage.local.set({
      asrProviderKeys: {
        shared: JSON.stringify({ secretId: "test-id", secretKey: "test-secret" }),
        invalid: JSON.stringify({ secretId: "test-id", secretKey: "test-\tsecret" })
      }
    });
    const selected = (await listTransferRows()).filter(row => !row.reason);
    const { code, fingerprint, open } = await receiver();
    const text = await open(await encryptSelected(selected, code, fingerprint));
    const { settings } = android();
    const preview = await settings.previewTransfer("voice", text, Date.now() + 60_000);
    await settings.cancelTransfer("voice");
    expect(preview.filter(row => row.kind === "asr")).toMatchObject([{ name: "腾讯云", status: "add" }]);
  });

  it("全选跳过名称和模型含方向控制符的平台，其余条目能在 Android 预览", async () => {
    await chrome.storage.sync.set({
      aiProviders: [{ ...ai, name: "AI\u202e" }],
      asrProviders: [{ ...asr, model: "whis\u2066per" }]
    });
    const rows = await listTransferRows();
    const selected = rows.filter(row => !row.reason);
    const { code, fingerprint, open } = await receiver();
    const text = await open(await encryptSelected(selected, code, fingerprint));
    const { settings } = android();
    const preview = await settings.previewTransfer("safe", text, Date.now() + 60_000);
    await settings.cancelTransfer("safe");
    expect(preview.map(row => row.kind)).toEqual(["search", "translation"]);
    expect(JSON.stringify(rows)).not.toMatch(/[\u202e\u2066]/);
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
