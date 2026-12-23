import { describe, expect, it } from "vitest";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { BAILIAN_ASR_PRESET_ID } from "@biliscript/core/settings/presets";
import {
  TTS_PRESETS, buildTtsRequest, decodeTtsAudio, normalizeTtsSettings, resolveTtsCredential, resolveTtsUrl,
  splitTtsText, type TtsCredentialSource, type TtsKind, type TtsProvider
} from "@biliscript/core/shared/tts";

function provider(kind: TtsKind): TtsProvider {
  const preset = TTS_PRESETS.find(p => p.kind === kind);
  if (!preset) throw Error(kind);
  return { ...preset, id: "sample" };
}

const sample = "温度 < 25 °C & 正常。";
const wav = new TextEncoder().encode("RIFF0000WAVEfmt ");
const data = bytesToBase64(wav);
const encode = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));

describe("跨端语音合成协议", () => {
  it("Sambert 在所选北京空间按音色建单次任务，正文不携带凭据", () => {
    const p = { ...provider("sambert"), baseUrl: "ws-abc123", voice: "sambert-zhiqi-v1" };
    const request = buildTtsRequest(p, "example-token", sample, "sample-id");
    expect(request.url).toBe("wss://ws-abc123.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference");
    expect(request.body).not.toContain("example-token");
    expect(JSON.parse(request.body)).toMatchObject({
      header: { task_id: "sample-id", action: "run-task", streaming: "out" },
      payload: { model: p.voice, input: { text: sample }, parameters: { text_type: "PlainText", format: "mp3" } }
    });
  });

  it("Azure 按资源区域构造地址，保留原文且限制 SSML 标签", () => {
    const p = { ...provider("azure"), baseUrl: "westus" };
    const request = buildTtsRequest(p, "resource-key", sample, "");
    expect(request.url).toBe("https://westus.tts.speech.microsoft.com/cognitiveservices/v1");
    expect(request.body).toContain("温度 &lt; 25 °C &amp; 正常。");
    expect(() => buildTtsRequest({ ...p, voice: 'zh-CN-X"><audio src="x' }, "k", sample, "")).toThrow();
  });

  it("MiMo 朗读 assistant 原文，解析消息内音频", () => {
    const request = buildTtsRequest(provider("mimo"), "key", sample, "");
    expect(JSON.parse(request.body).messages).toEqual([{ role: "assistant", content: sample }]);
    expect(decodeTtsAudio(request.format, encode({ choices: [{ message: { audio: { data } } }] }))).toEqual(wav);
  });

  it("Gemini 仅采纳模型音频输出，不存储交互", () => {
    const request = buildTtsRequest(provider("gemini"), "key", sample, "");
    expect(JSON.parse(request.body)).toMatchObject({ store: false, response_format: { type: "audio", mime_type: "audio/wav" } });
    const steps = [{ type: "model_output", content: [{ type: "audio", data }] }];
    expect(decodeTtsAudio(request.format, encode({ steps }))).toEqual(wav);
    expect(() => decodeTtsAudio(request.format, encode({ steps: [] }))).toThrow("有效音频");
  });

  it("自定义平台允许免密，拒绝带凭据的 URL 及伪装为音频的错误正文", () => {
    const p = provider("openai");
    expect(buildTtsRequest(p, "", sample, "").headers).not.toHaveProperty("Authorization");
    expect(() => resolveTtsUrl({ ...p, baseUrl: "https://key@example.org/audio/speech" })).toThrow();
    expect(() => decodeTtsAudio("audio", encode({ error: "quota" }))).toThrow("有效音频");
  });

  it("配置只保留平台元数据，拒绝将官方密钥发往替换后的主机", () => {
    const p = { ...provider("mimo"), apiKey: "example-token", baseUrl: "https://proxy.example.org" };
    const settings = normalizeTtsSettings({ providers: [p], activeId: "removed", rate: 20 });
    expect(settings).toMatchObject({ activeId: "", rate: 2 });
    expect(JSON.stringify(settings)).not.toContain("example-token");
    expect(() => buildTtsRequest(p, p.apiKey, sample, "")).toThrow("官方朗读平台地址无效");
    expect(() => resolveTtsUrl({ ...provider("sambert"), baseUrl: "example.org/" })).toThrow();
  });

  it("长文本在句末断开，超长单句保留完整 Unicode 字符", () => {
    const sentence = "测".repeat(216) + "。";
    const chunks = splitTtsText(sentence + "字".repeat(219) + "🎧", "gemini");
    expect(chunks).toEqual([sentence, "字".repeat(219), "🎧"]);
  });
});

function source(overrides: Partial<TtsCredentialSource> = {}): TtsCredentialSource {
  return { presetId: "gemini", baseUrl: "https://generativelanguage.googleapis.com", enabled: true, key: "linked", ...overrides };
}

describe("跨端朗读凭据来源策略", () => {
  it("显式密钥优先于官方链接", () => {
    expect(resolveTtsCredential(provider("gemini"), { ai: [source()] }, "direct")).toBe("direct");
  });

  it("Sambert 先复用百炼官方 ASR 预设密钥，再回落 AI Qwen 链路", () => {
    const sambert = provider("sambert");
    expect(resolveTtsCredential(sambert, {
      ai: [source({ presetId: "qwen", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", key: "qwen" })],
      asr: [source({ presetId: BAILIAN_ASR_PRESET_ID, baseUrl: "https://dashscope.aliyuncs.com", key: "bailian" })]
    })).toBe("bailian");
    expect(resolveTtsCredential(sambert, {
      ai: [source({ presetId: "qwen", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", key: "qwen" })],
      asr: [source({ presetId: BAILIAN_ASR_PRESET_ID, baseUrl: "https://dashscope.aliyuncs.com.proxy.test", key: "proxy" })]
    })).toBe("qwen");
  });

  it("官方预设同源链接，自定义 presetId 命中官方域名也不链接", () => {
    const gemini = provider("gemini");
    expect(resolveTtsCredential(gemini, { ai: [source()] })).toBe("linked");
    expect(resolveTtsCredential(gemini, { ai: [source({ presetId: "custom" })] })).toBe("");
  });

  it("官方来源改址、未启用或无匹配时不链接", () => {
    const gemini = provider("gemini");
    expect(resolveTtsCredential(gemini, { ai: [source({ baseUrl: "https://generativelanguage.googleapis.com.example.com" })] })).toBe("");
    expect(resolveTtsCredential(gemini, { ai: [source({ baseUrl: "https://generativelanguage.googleapis.com:444" })] })).toBe("");
    expect(resolveTtsCredential(gemini, { ai: [source({ enabled: false })] })).toBe("");
    expect(resolveTtsCredential(gemini, { ai: [] })).toBe("");
    expect(resolveTtsCredential(provider("mimo"), { ai: [source({ presetId: "mimo", baseUrl: "https://token-plan-cn.xiaomimimo.com/v1" })] })).toBe("");
  });

  it("MiMo 不复用 AI 平台密钥，即使 AI 平台改址到普通 API 域名", () => {
    const sources = {
      ai: [
        source({ presetId: "mimo", baseUrl: "https://token-plan-cn.xiaomimimo.com/v1", key: "plan" }),
        source({ presetId: "mimo", baseUrl: "https://api.xiaomimimo.com/v1", key: "api" })
      ]
    };
    expect(resolveTtsCredential(provider("mimo"), sources)).toBe("");
    expect(resolveTtsCredential(provider("mimo"), sources, "direct")).toBe("direct");
  });
});
