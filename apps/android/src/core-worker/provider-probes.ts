import { chatCompletion } from "@biliscript/core/ai/completion";
import { listProviderModels } from "@biliscript/core/ai/provider-models";
import { normalizeAsrProvider } from "@biliscript/core/asr/asr-provider-normalize";
import { encodeWav } from "@biliscript/core/asr/chunker";
import { createCloudAsrTranscriber } from "@biliscript/core/asr/cloud-dispatch";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import { executeWebSearch } from "@biliscript/core/search/search-executor";
import { normalizeSearchProvider } from "@biliscript/core/search/search-provider-normalize";
import type { ReaderHost, ReaderProviderInput } from "./host-contracts";
import { aiPresets, keyFor, normalize, type Family, type Providers } from "./providers";

export async function listModels(http: HttpStreamPort, input: ReaderProviderInput, providers: Providers) {
  const row = normalize("ai", input, providers.ai);
  const preset = aiPresets.find(item => item.id === row.presetId);
  const result = await listProviderModels({ ...row, http, ...(preset ? { preset } : {}) });
  if (!result.ok) throw new Error("无法获取模型列表，请检查接口地址和密钥。");
  return result.models.filter(id => !row.apiKey || !id.includes(row.apiKey));
}

export async function testProvider(http: HttpStreamPort, kind: Family, input: ReaderProviderInput, providers: Providers): ReturnType<ReaderHost["testProvider"]> {
  try {
    const row = normalize(kind, input, providers[kind]);
    const apiKey = keyFor(row, providers);
    if (!apiKey && row.type === "deepseek-asr") {
      return { ok: false, error: "请先在 AI 平台配置并启用官方 DeepSeek 密钥。" };
    }
    if (!apiKey && row.requiresKey) return { ok: false, error: "请填写当前接口的 API 密钥。" };
    if (kind === "ai") {
      const model = input.model?.trim() || row.models?.[0];
      if (!model) return { ok: false, error: "请先填写测试模型。" };
      await chatCompletion({
        http, provider: { ...row, apiKey, model }, messages: [{ role: "user", content: "ping" }],
        probe: true, retries: 0
      });
    } else if (kind === "asr") {
      if (row.type === "custom-streaming") {
        return { ok: false, error: "请保存平台后在实时字幕设置中测试连接。" };
      }
      const provider = normalizeAsrProvider(row);
      if (!provider) return { ok: false, error: "请检查语音平台配置。" };
      await createCloudAsrTranscriber({ http })({
        provider: { ...provider, apiKey }, wavBlob: encodeWav(new Float32Array(16000))
      });
    } else {
      const provider = normalizeSearchProvider(row);
      if (!provider) return { ok: false, error: "请检查搜索接口类型。" };
      const result = await executeWebSearch({ ...provider, apiKey }, "联网搜索测试", { http });
      if (!result.results.length) return { ok: false, error: "搜索未返回结果，请检查平台配置。" };
    }
    return { ok: true };
  } catch {
    if (kind === "asr" && input.presetId === "bcut-asr") {
      return { ok: false, error: "必剪连接测试失败，请检查网络，稍后重试或切换转写平台。" };
    }
    return { ok: false, error: "连接测试失败，请检查 HTTPS 接口地址、密钥和平台额度。" };
  }
}
