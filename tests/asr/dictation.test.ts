import { afterEach, assert, expect, it, vi } from "vitest";
import { confirmDictation, prepareDictation, transcribeDictation } from "../../packages/mobile-core/src/core-worker/asr.js";
import { createHttpPort } from "../../packages/mobile-core/src/core-worker/http.js";
import { createSettings } from "../../packages/mobile-core/src/core-worker/settings.js";
import { createStoragePort } from "../../packages/mobile-core/src/core-worker/storage.js";

const deepSeek = {
  id: "chat", presetId: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1",
  models: ["deepseek-chat"], apiKey: "fixture-chat"
};
const selected = {
  id: "voice", presetId: "custom", name: "听写", type: "openai-transcriptions",
  baseUrl: "https://speech.example/v1", model: "whisper-1", apiKey: "fixture-voice"
};
const pcm = new Uint8Array([0, 128, 255, 127, 0, 0]);

function device() {
  const store = new Map<string, string>();
  vi.stubGlobal("__bsStorage", {
    read: (scope: string, key: string) => store.get(scope + key),
    write(scope: string, data: string) {
      const rows: { key: string; json: string }[] = JSON.parse(data);
      rows.forEach(row => store.set(scope + row.key, row.json));
    },
    totalBytes: () => 0
  });
  const uploads: Request[] = [];
  const replies: Uint8Array[] = [];
  vi.stubGlobal("__httpReserve", () => String(uploads.length));
  vi.stubGlobal("__httpOpen", async (_id: string, options: string, body: Uint8Array<ArrayBuffer>) => {
    const { url, headers, method } = JSON.parse(options);
    uploads.push(new Request(url, { headers, method, body }));
    return JSON.stringify({ status: 200, headers: {}, url });
  });
  vi.stubGlobal("__httpRead", async () => replies.shift() ?? null);
  vi.stubGlobal("__httpCancel", () => {});
  const storage = createStoragePort();
  const http = createHttpPort();
  return {
    settings: createSettings(storage, http), uploads,
    prepare: () => prepareDictation(storage),
    confirm: (key: string) => confirmDictation(storage, key),
    submit: (key: string, bytes: Uint8Array, before = "", after = "") =>
      transcribeDictation(storage, http, key, bytes, before, after),
    reply: (text: string) => replies.push(new TextEncoder().encode(JSON.stringify({ text })))
  };
}

afterEach(() => vi.unstubAllGlobals());

it("听写只整理本次文字和插入边界，保留代码、路径和数字原意", async () => {
  const app = device();
  await app.settings.saveProviders("asr", [selected]);
  await app.settings.saveSettings({ activeAsrProviderId: selected.id });
  const { key } = await app.prepare();
  await app.confirm(key);
  app.reply("  A S R模型的准确率有90%  吗 ？  再看Bili Script  ");
  await expect(app.submit(key, pcm, "解释", "的")).resolves.toBe(" ASR 模型的准确率有 90% 吗？再看 BiliScript ");
  app.reply("不是A，是B。第3章的一两年\n用`中文A  B`，看C:\\音频1\\run.py 和https://a.test/路径2?q=3。");
  await expect(app.submit(key, pcm, "前 ", "。")).resolves.toBe(
    "不是 A，是 B。第 3 章的一两年\n用`中文A  B`，看 C:\\音频1\\run.py 和 https://a.test/路径2?q=3。"
  );
  app.reply("Qwen3-ASR的结果发给foo_bar@example.com，保留my_key2和50%");
  await expect(app.submit(key, pcm, "用 ", "左右")).resolves.toBe(
    "Qwen3-ASR 的结果发给 foo_bar@example.com，保留 my_key2 和 50% "
  );
  app.reply("比较ASR/OCR的效果和1/2的开销，保留/tmp/语音1/a.wav。");
  await expect(app.submit(key, pcm)).resolves.toBe("比较 ASR/OCR 的效果和 1/2 的开销，保留/tmp/语音1/a.wav。");
  app.reply("API");
  await expect(app.submit(key, pcm, "用 ", " 处理")).resolves.toBe("API");
});

it("仅凭官方对话配置完成听写，单段 PCM 无损封装，保留原字幕设置", async () => {
  const app = device();
  await app.settings.saveProviders("ai", [deepSeek]);
  const before = await app.settings.getSettings();
  const target = await app.prepare();
  expect(target).toMatchObject({ notice: expect.stringContaining("DeepSeek"), confirmed: false, maxSeconds: 120 });
  expect(JSON.stringify(target)).not.toContain(deepSeek.apiKey);
  await expect(app.submit(target.key, pcm)).resolves.toHaveProperty("error");
  expect(app.uploads).toHaveLength(0);
  await app.confirm(target.key);
  await expect(app.prepare()).resolves.toMatchObject({ confirmed: true });
  app.reply("  解释 Compose 的重组。  ");
  await expect(app.submit(target.key, pcm)).resolves.toBe("解释 Compose 的重组。");
  expect(app.uploads).toHaveLength(1);
  const [upload] = app.uploads;
  expect(upload.url).toBe("https://api.deepseek.com/v1/tools/asr");
  const form = await upload.formData();
  const wav = form.get("file");
  assert(wav instanceof Blob);
  const data = new Uint8Array(await wav.arrayBuffer());
  expect(new DataView(data.buffer).getUint32(24, true)).toBe(16000);
  expect(data.slice(44)).toEqual(pcm);
  expect(await app.settings.listProviders("asr")).toEqual([]);
  expect(await app.settings.getSettings()).toEqual(before);
});

it("自定义对话地址不能借用官方密钥，必剪只在用户确认后启用", async () => {
  const app = device();
  await app.settings.saveProviders("ai", [{ ...deepSeek, baseUrl: "https://proxy.example/v1" }]);
  const target = await app.prepare();
  expect(target.notice).toContain("必剪");
  await expect(app.confirm("wrong")).resolves.toHaveProperty("error");
  await expect(app.submit(target.key, pcm)).resolves.toHaveProperty("error");
  expect(app.uploads).toHaveLength(0);
});

it("官方转写服务显示简称，更换地址后显示实际接收录音的主机", async () => {
  const app = device();
  const provider = { ...selected, presetId: "siliconflow-sensevoice", baseUrl: "https://api.siliconflow.cn/v1" };
  await app.settings.saveProviders("asr", [provider]);
  await app.settings.saveSettings({ activeAsrProviderId: provider.id });
  const official = await app.prepare();
  expect(official.notice).toBe("录音将发送给硅基流动转成文字，可能收费。");
  await app.confirm(official.key);
  await app.settings.saveProviders("asr", [{ ...provider, baseUrl: "https://speech.example:8443/v1" }]);
  const custom = await app.prepare();
  expect(custom.confirmed).toBe(false);
  expect(custom.notice).toContain("speech.example:8443");
  expect(custom.notice).not.toContain("硅基流动");
});

it("优先使用选定的转写服务，同一记录更换地址后旧授权和旧录音均不可用", async () => {
  const app = device();
  await app.settings.saveProviders("ai", [deepSeek]);
  await app.settings.saveProviders("asr", [selected]);
  await app.settings.saveSettings({ activeAsrProviderId: selected.id });
  const target = await app.prepare();
  expect(target.notice).toContain("speech.example");
  await app.confirm(target.key);
  await app.settings.saveProviders("asr", [{ ...selected, baseUrl: "https://other.example/v1" }]);
  await expect(app.prepare()).resolves.toMatchObject({ confirmed: false });
  await expect(app.submit(target.key, pcm)).resolves.toHaveProperty("error");
  expect(app.uploads).toHaveLength(0);
});

it("超长录音和半个采样不上传，空转写可手动重试且不请求时间戳", async () => {
  const app = device();
  await app.settings.saveProviders("asr", [selected]);
  await app.settings.saveSettings({ activeAsrProviderId: selected.id, asrLanguage: "en" });
  const { key } = await app.prepare();
  await app.confirm(key);
  await expect(app.submit(key, new Uint8Array(120 * 32000 + 2))).resolves.toHaveProperty("error");
  await expect(app.submit(key, pcm.slice(1))).resolves.toHaveProperty("error");
  expect(app.uploads).toHaveLength(0);
  app.reply(" ");
  await expect(app.submit(key, pcm)).resolves.toHaveProperty("error");
  app.reply("下一条问题");
  await expect(app.submit(key, pcm)).resolves.toBe("下一条问题");
  expect(app.uploads).toHaveLength(2);
  const form = await app.uploads[0].formData();
  expect(form.get("response_format")).toBe("json");
  expect(form.has("language")).toBe(false);
});
