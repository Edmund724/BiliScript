import { afterEach, expect, it, vi } from "vitest";
import { createCloudAsrTranscriber } from "@biliscript/core/asr/cloud-dispatch";
import { normalizeAsrProvider } from "@biliscript/core/asr/asr-provider-normalize";
import { ASR_PROVIDER_PRESETS } from "@biliscript/core/settings/presets";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { resolveAsrPermissionOrigins } from "../../apps/extension/src/asr/asr-origins.js";
import { resolveAsrSetupState } from "../../apps/extension/src/asr/asr-setup.js";

const preset = ASR_PROVIDER_PRESETS.find(item => item.id === "bcut-asr")!;
const provider = {
  ...normalizeAsrProvider({ ...preset, baseUrl: "https://untrusted.example", model: "other" })!,
  apiKey: ""
};
const upload = "http://jssz-boss.biliapi.net/rubick/audio";
const api = "https://member.bilibili.com/x/bcut/rubick-interface";
const ok = (data: unknown) => Response.json({ code: 0, data });
const create = (second = upload + "?part=2") => ok({
  resource_id: "audio", upload_id: "upload", in_boss_key: "object", per_size: 3,
  upload_urls: [upload + "?part=1", second]
});

function submitted() {
  return vi.fn<typeof fetch>()
    .mockResolvedValueOnce(create())
    .mockResolvedValueOnce(new Response(null, { headers: { ETag: "one" } }))
    .mockResolvedValueOnce(new Response(null, { headers: { ETag: "two" } }))
    .mockResolvedValueOnce(ok({ download_url: "https://jssz-boss.bilibili.co/rubick/audio" }))
    .mockResolvedValueOnce(ok({ task_id: "task" }));
}

function transcribe(fetchImpl: typeof fetch, signal?: AbortSignal) {
  const http = createBrowserHttpStreamPort({ fetchImpl });
  return createCloudAsrTranscriber({ http })({
    provider, wavBlob: new Blob([new Uint8Array([1, 2, 3, 4])]), ...(signal ? { signal } : {})
  });
}

afterEach(() => { vi.useRealTimers(); });

it("必剪免密授权只涵盖固定接口与上传域，按序合并分片并等待缺少 result 的进行中任务", async () => {
  vi.useFakeTimers();
  expect(resolveAsrSetupState({ providers: [provider] }).needsProviderSetup).toBe(false);
  expect(resolveAsrPermissionOrigins(provider)).toEqual([api, "https://jssz-boss.biliapi.net/*"]);
  const fetcher = submitted()
    .mockResolvedValueOnce(ok({ state: 1, remark: "" }))
    .mockResolvedValueOnce(ok({ state: 4, result: JSON.stringify({ utterances: [{
      start_time: 960, end_time: 3680, transcript: "测试",
      words: [{ label: "测", start_time: 960, end_time: 1200 }]
    }] }) }));
  const result = transcribe(fetcher);
  await vi.advanceTimersToNextTimerAsync();
  await vi.advanceTimersToNextTimerAsync();
  await expect(result).resolves.toEqual({
    text: "测试", segments: [{ start: 0.96, end: 3.68, text: "测试" }],
    words: [{ word: "测", start: 0.96, end: 1.2 }]
  });
  const calls = fetcher.mock.calls;
  expect(calls.map(([url]) => url)).toEqual([
    api + "/resource/create", "https://jssz-boss.biliapi.net/rubick/audio?part=1",
    "https://jssz-boss.biliapi.net/rubick/audio?part=2", api + "/resource/create/complete",
    api + "/task", api + "/task/result?model_id=7&task_id=task", api + "/task/result?model_id=7&task_id=task"
  ]);
  expect(calls.every(([, init]) => init?.credentials === "omit" && init.redirect === "error" &&
    !new Headers(init.headers).has("authorization"))).toBe(true);
  expect(calls[1][1]?.body).toEqual(new Uint8Array([1, 2, 3]));
  expect(calls[2][1]?.body).toEqual(new Uint8Array([4]));
  expect(new URLSearchParams(String(calls[3][1]?.body)).get("etags")).toBe("one,two");
});

it("任何分片地址不在授权范围时都不上传音频", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(create("https://untrusted.example/rubick/audio"));
  await expect(transcribe(fetcher)).rejects.toThrow("上传地址");
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each([
  ["HTTP", () => new Response(null, { status: 412 })],
  ["业务码", () => Response.json({ code: -412, message: "request was banned" })]
] as const)("查询结果遇到 %s 412 后立即停止轮询", async (_, limited) => {
  vi.useFakeTimers();
  const fetcher = submitted().mockResolvedValueOnce(limited());
  const assertion = expect(transcribe(fetcher)).rejects.toMatchObject({ kind: "asr-ratelimit", status: 412 });
  await vi.advanceTimersToNextTimerAsync();
  await assertion;
  expect(fetcher).toHaveBeenCalledTimes(6);
  expect(vi.getTimerCount()).toBe(0);
});

it("取消等待中的必剪任务后不继续查询", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const fetcher = submitted().mockResolvedValueOnce(ok({ state: 0 }));
  const result = transcribe(fetcher, controller.signal);
  await vi.advanceTimersToNextTimerAsync();
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(fetcher).toHaveBeenCalledTimes(6);
  expect(vi.getTimerCount()).toBe(0);
});
