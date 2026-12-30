import { describe, expect, it } from "vitest";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { BAILIAN_ASR_PRESET_ID } from "@biliscript/core/settings/presets";
import {
  MAX_TTS_INSTRUCTIONS_BYTES, MOSS_TTS_SPEECH_URL, TTS_PRESETS, buildTtsRequest, cleanTtsText, clampOpenAiTtsSpeed,
  decodeTtsAudio, isLoopbackTtsUrl, mergeMossVoices, normalizeTtsSettings, normalizeTtsText,
  parseMossVoicesResponse, resolveTtsCredential, resolveTtsUrl, splitTtsText, ttsPlaybackRate,
  validateTtsProvider, type TtsCredentialSource, type TtsKind, type TtsProvider
} from "@biliscript/core/shared/tts";

function provider(kind: TtsKind): TtsProvider {
  const preset = TTS_PRESETS.find(p => p.kind === kind);
  if (!preset) throw Error(kind);
  if (kind === "openai") {
    return { ...preset, id: "sample", baseUrl: "https://voice.example.com/v1/audio/speech", model: "custom-tts" };
  }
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

  it("MOSS 使用 voice_id 与 delivery_method=audio，并兼容解析公开/私有音色响应", () => {
    const moss = { ...provider("moss"), voice: "94aa4989-c7e9-5007-ae42-ab401823e6c9" };
    const request = buildTtsRequest(moss, "moss-key", sample, "");
    expect(request.url).toBe(MOSS_TTS_SPEECH_URL);
    expect(request.format).toBe("audio");
    expect(request.speedApplied).toBe(false);
    expect(request.headers.Authorization).toBe("Bearer moss-key");
    expect(JSON.parse(request.body)).toEqual({
      model: "moss-tts-2.0-flash-preview",
      input: sample,
      voice_id: moss.voice,
      response_format: "mp3",
      delivery_method: "audio"
    });
    expect(() => validateTtsProvider({ ...moss, voice: "" })).toThrow("音色");
    expect(() => resolveTtsUrl({ ...moss, baseUrl: "https://proxy.example.com/v1/audio/speech" })).toThrow("官方朗读平台地址无效");

    const priv = parseMossVoicesResponse({ data: [{ id: "v1", name: "我的音色" }, { voice_id: "v2", display_name: "二号" }], next_cursor: "c1" }, "private");
    const pub = parseMossVoicesResponse({ items: [{ id: "v1", name: "重复音色" }, { id: "v3", name: "暖暖" }], next_cursor: "" }, "public");
    expect(priv.nextCursor).toBe("c1");
    expect(mergeMossVoices([priv.voices, pub.voices])).toEqual([
      { id: "v1", name: "我的音色", scope: "private" },
      { id: "v2", name: "二号", scope: "private" },
      { id: "v3", name: "暖暖", scope: "public" }
    ]);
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

  it("仅允许 127.0.0.1 / localhost / [::1] 的本机回环 HTTP，且空密钥不附带 Authorization", () => {
    const p = provider("openai");
    const allowed = [
      "http://127.0.0.1:8000/v1/audio/speech",
      "http://localhost:8000/v1/audio/speech",
      "http://[::1]:8000/v1/audio/speech"
    ];
    for (const baseUrl of allowed) {
      expect(isLoopbackTtsUrl(baseUrl)).toBe(true);
      expect(resolveTtsUrl({ ...p, baseUrl })).toBe(baseUrl);
      const noKey = buildTtsRequest({ ...p, baseUrl }, "", sample, "");
      expect(noKey.headers).not.toHaveProperty("Authorization");
      const withKey = buildTtsRequest({ ...p, baseUrl }, "local-token", sample, "");
      expect(withKey.headers.Authorization).toBe("Bearer local-token");
    }

    const rejected = [
      "http://example.com/v1/audio/speech",
      "http://192.168.1.10:8000/v1/audio/speech",
      "http://10.0.0.1:8000/v1/audio/speech",
      "http://172.16.0.1:8000/v1/audio/speech",
      "http://0.0.0.0:8000/v1/audio/speech",
      "http://127.0.0.2:8000/v1/audio/speech",
      "http://localhost.evil.com/v1/audio/speech",
      "http://127.0.0.1:8000/",
      "http://user@127.0.0.1:8000/v1/audio/speech",
      "http://127.0.0.1:8000/v1/audio/speech?key=1",
      "http://127.0.0.1:8000/v1/audio/speech#frag"
    ];
    for (const baseUrl of rejected) {
      expect(isLoopbackTtsUrl(baseUrl)).toBe(false);
      expect(() => resolveTtsUrl({ ...p, baseUrl })).toThrow();
    }
    expect(isLoopbackTtsUrl("https://127.0.0.1:8000/v1/audio/speech")).toBe(false);
  });

  it("OmniVoice 预设标记为仅桌面扩展可用，复用 openai 并默认启用数字口语化与自动音色", () => {
    const preset = TTS_PRESETS.find(item => item.id === "openai-omnivoice");
    expect(preset).toMatchObject({
      kind: "openai",
      name: "本地 TTS（OmniVoice / OpenAI 兼容）",
      voice: "",
      normalizeNumbers: true,
      desktopOnly: true
    });
    expect(isLoopbackTtsUrl(preset!.baseUrl)).toBe(true);
    expect(() => validateTtsProvider({ ...preset!, id: "local-omni" })).not.toThrow();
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

  it("normalizeTtsSettings 兼容旧版配置并仅在显式开启时保留 normalizeNumbers", () => {
    const legacy = normalizeTtsSettings({ providers: [provider("openai")], activeId: "sample" });
    expect(legacy.providers[0]).not.toHaveProperty("normalizeNumbers");
    const enabled = normalizeTtsSettings({
      providers: [{ ...provider("openai"), normalizeNumbers: true }],
      activeId: "sample"
    });
    expect(enabled.providers[0]?.normalizeNumbers).toBe(true);
    const disabled = normalizeTtsSettings({
      providers: [{ ...provider("openai"), normalizeNumbers: false }],
      activeId: "sample"
    });
    expect(disabled.providers[0]).not.toHaveProperty("normalizeNumbers");
    const invalid = normalizeTtsSettings({
      providers: [{ ...provider("openai"), normalizeNumbers: "yes" }],
      activeId: "sample"
    });
    expect(invalid.providers[0]).not.toHaveProperty("normalizeNumbers");
  });

  it("openai 透传并裁剪 speed 且标记 speedApplied，其余平台不改请求体", () => {
    const openai = provider("openai");
    expect(clampOpenAiTtsSpeed(0.1)).toBe(0.25);
    expect(clampOpenAiTtsSpeed(1.5)).toBe(1.5);
    expect(clampOpenAiTtsSpeed(5)).toBe(4);
    expect(clampOpenAiTtsSpeed(Number.NaN)).toBe(1);
    expect(clampOpenAiTtsSpeed(Number.POSITIVE_INFINITY)).toBe(1);

    for (const [input, expected] of [
      [undefined, 1],
      [0.1, 0.25],
      [1.5, 1.5],
      [5, 4],
      [Number.NaN, 1]
    ] as const) {
      const req = buildTtsRequest(openai, "", sample, "id", input);
      expect(req.speedApplied).toBe(true);
      expect(JSON.parse(req.body).speed).toBe(expected);
    }

    for (const kind of ["mimo", "sambert", "gemini", "azure"] as const) {
      const req = buildTtsRequest(provider(kind), "key", sample, "task-id", 1.8);
      expect(req.speedApplied).toBe(false);
      expect(req.body).not.toContain('"speed"');
    }

    expect(ttsPlaybackRate(1.5, true)).toBe(1);
    expect(ttsPlaybackRate(1.5, false)).toBe(1.5);
    expect(ttsPlaybackRate(Number.NaN, false)).toBe(1);
  });

  it("openai 允许空音色与可选 instructions，非 openai 维持音色必填且忽略 instructions", () => {
    const openai = provider("openai");

    const autoVoice = { ...openai, voice: "" };
    expect(() => validateTtsProvider(autoVoice)).not.toThrow();
    const autoBody = JSON.parse(buildTtsRequest(autoVoice, "", sample, "id").body) as Record<string, unknown>;
    expect(autoBody).not.toHaveProperty("voice");
    expect(autoBody).not.toHaveProperty("instructions");

    const designed = { ...openai, voice: "  ", instructions: "  female, low pitch, 四川话  " };
    expect(() => validateTtsProvider(designed)).not.toThrow();
    const designedBody = JSON.parse(buildTtsRequest(designed, "", sample, "id").body) as Record<string, unknown>;
    expect(designedBody).not.toHaveProperty("voice");
    expect(designedBody.instructions).toBe("female, low pitch, 四川话");

    const blankInstructions = { ...openai, voice: "", instructions: "   \t  " };
    const normalizedBlank = normalizeTtsSettings({ providers: [blankInstructions], activeId: "sample" });
    expect(normalizedBlank.providers[0]).not.toHaveProperty("instructions");
    const blankBody = JSON.parse(buildTtsRequest(blankInstructions, "", sample, "id").body) as Record<string, unknown>;
    expect(blankBody).not.toHaveProperty("voice");
    expect(blankBody).not.toHaveProperty("instructions");

    const legacyNormalized = normalizeTtsSettings({ providers: [openai], activeId: "sample" });
    expect(legacyNormalized.providers[0]).not.toHaveProperty("instructions");
    const trimmedNormalized = normalizeTtsSettings({
      providers: [{ ...openai, instructions: " warm narrator " }],
      activeId: "sample"
    });
    expect(trimmedNormalized.providers[0]?.instructions).toBe("warm narrator");

    const invalidType = normalizeTtsSettings({
      providers: [{ ...openai, instructions: 123 }],
      activeId: "sample"
    });
    expect(invalidType.providers[0]).not.toHaveProperty("instructions");

    for (const kind of ["mimo", "sambert", "gemini", "azure"] as const) {
      const p = provider(kind);
      expect(() => validateTtsProvider({ ...p, voice: "" })).toThrow("音色");
      const withInstructions = { ...p, instructions: "female, low pitch" };
      expect(() => validateTtsProvider(withInstructions)).not.toThrow();
      const req = buildTtsRequest(withInstructions, "key", sample, "task-id");
      expect(req.body).not.toContain("instructions");
      expect(req.body).not.toContain("female, low pitch");
    }
  });
});

describe("朗读文本两层规范化管线", () => {
  it("第一层去除 Markdown、时间戳、引用号，折叠代码块与裸链接，规整空白与连续标点", () => {
    const input = [
      "## 标题",
      "",
      "> 引用 **加粗** *斜体* ~~删除~~ `code` [官方文档](https://example.com/a_(b)) [12]",
      "",
      "[01:23] 行首时间戳 02:34:56 正文内容",
      "",
      "```ts",
      "const secret = 1;",
      "```",
      "",
      "详见 https://example.com/path?x=1&y=2 。。。   尾句！！！"
    ].join("\n");
    const cleaned = cleanTtsText(input);
    expect(cleaned).toBe([
      "标题",
      "",
      "引用 加粗 斜体 删除 code 官方文档",
      "",
      "行首时间戳 正文内容",
      "",
      "代码块，已跳过。",
      "",
      "详见。 尾句！"
    ].join("\n"));
    expect(cleanTtsText(cleaned)).toBe(cleaned);
  });

  it("第一层保留标识符下划线、比较符号与内联非语言标签，且不改写数字", () => {
    const input = "[laughter] 2026年 12.5% 2345 2.5x 1080p mimo_default 温度 < 25 °C & 正常。";
    expect(normalizeTtsText(input)).toBe(input);
    expect(splitTtsText("**2026年** 12.5% https://example.com", "openai")).toEqual(["2026年 12.5%"]);
  });

  it("第二层按中文口语规范化年份、百分比、整数小数与常见倍率单位，并保留内联非语言标签", () => {
    const input = "[laughter] 2026年增长12.5%，共2345人 [sigh]，倍速2.5x与2x，延迟100ms，体积10GB和500MB，画质1080p [gasp][cough]。";
    const normalized = normalizeTtsText(input, { normalizeNumbers: true });
    expect(normalized).toBe(
      "[laughter] 二零二六年增长百分之十二点五，共二千三百四十五人 [sigh]，倍速二点五倍与二倍，延迟一百毫秒，体积十吉字节和五百兆字节，画质一零八零P [gasp][cough]。"
    );
    expect(normalizeTtsText("100010 1005 0.5 -5% 1,234 mimo-v2.5-tts 0xFF 2×3 2026-12-28", { normalizeNumbers: true }))
      .toBe("十万零一十 一千零五 零点五 负百分之五 一千二百三十四 mimo-v2.5-tts 0xFF 二×三 2026-12-28");
    expect(normalizeTtsText("共2345. v1.2.3", { normalizeNumbers: true }))
      .toBe("共二千三百四十五. v1.2.3");
    expect(splitTtsText("## **2026年** 12.5% 2345 [laughter]", "openai", { normalizeNumbers: true }))
      .toEqual(["二零二六年 百分之十二点五 二千三百四十五 [laughter]"]);
  });

  it("normalizeTtsSettings 截断超长 instructions UTF-8 字节并仅在 openai 保留", () => {
    const long = "川".repeat(300);
    const normalized = normalizeTtsSettings({
      providers: [
        { ...provider("openai"), id: "o1", instructions: long },
        { ...provider("gemini"), id: "g1", instructions: "female, low pitch" }
      ],
      activeId: "o1",
      rate: 1,
      voice: ""
    });
    const stored = normalized.providers.find(p => p.id === "o1")?.instructions ?? "";
    expect(stored.length).toBeGreaterThan(0);
    expect(new TextEncoder().encode(stored).byteLength).toBeLessThanOrEqual(MAX_TTS_INSTRUCTIONS_BYTES);
    expect(normalized.providers.find(p => p.id === "g1")).not.toHaveProperty("instructions");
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

  it("MOSS 仅复用启用且官方同源的伴看 moss-live 密钥", () => {
    const moss = { ...provider("moss"), voice: "v1" };
    expect(resolveTtsCredential(moss, {
      ai: [source({ presetId: "moss-live", baseUrl: "https://api.moss.cn", key: "wrong-family" })],
      live: [
        source({ presetId: "custom", baseUrl: "https://api.moss.cn", key: "custom" }),
        source({ presetId: "moss-live", baseUrl: "https://api.moss.cn", enabled: false, key: "off" }),
        source({ presetId: "moss-live", baseUrl: "https://api.moss.cn.evil.test", key: "proxy" }),
        source({ presetId: "moss-live", baseUrl: "https://api.moss.cn", key: "moss-live-key" })
      ]
    })).toBe("moss-live-key");
    expect(resolveTtsCredential(moss, {
      ai: [],
      live: [source({ presetId: "moss-live", baseUrl: "https://api.moss.cn", key: "moss-live-key" })]
    }, "direct")).toBe("direct");
  });
});
