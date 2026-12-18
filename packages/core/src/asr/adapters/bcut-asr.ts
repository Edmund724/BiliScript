import type { HttpStreamPort, HttpStreamRequest } from "../../ports/http-stream.js";
import { BCUT_ASR_BASE_URL, BCUT_ASR_MODEL_ID, BCUT_ASR_UPLOAD_HOST } from "../../settings/presets.js";
import { waitWithAbort } from "../../shared/abort.js";
import { isRecord } from "../../shared/record.js";
import { blobToUint8Array } from "../multipart.js";
import {
  makeAsrTranscriptionError,
  type AsrTranscribeArgs,
  type TranscriptionResult,
  type TranscriptWord
} from "../protocol.js";

function failure(stage: string, code?: number) {
  const status = code === undefined ? undefined : Math.abs(code);
  const limited = status === 412 || status === 429;
  const reason = limited ? "触发风控" : code === undefined ? "返回异常" : "失败";
  const message = `必剪${stage}${reason}${code === undefined ? "" : `（${code}）`}，请稍后重试或切换转写平台`;
  return makeAsrTranscriptionError(message, {
    kind: limited ? "asr-ratelimit" : "asr-server",
    ...(status ? { status } : {}),
    detail: message
  });
}

function requiredString(value: unknown, stage: string): string {
  if (typeof value !== "string" || !value.trim()) throw failure(stage);
  return value;
}

function parseResult(raw: unknown): TranscriptionResult {
  const stage = "解析字幕";
  let result: unknown;
  try {
    result = JSON.parse(requiredString(raw, stage));
  } catch {
    throw failure(stage);
  }
  if (!isRecord(result) || !Array.isArray(result.utterances)) throw failure(stage);
  const words: TranscriptWord[] = [];
  const segments = result.utterances.map((line: unknown) => {
    if (!isRecord(line)) throw failure(stage);
    const { start_time: start, end_time: end, transcript } = line;
    if (typeof start !== "number" || typeof end !== "number" || start < 0 || end <= start) throw failure(stage);
    if (Array.isArray(line.words)) {
      for (const word of line.words) {
        if (!isRecord(word)) continue;
        const { label, start_time, end_time } = word;
        if (typeof label === "string" && label.trim() && typeof start_time === "number" &&
          typeof end_time === "number" && start_time >= 0 && end_time > start_time) {
          words.push({ word: label, start: start_time / 1000, end: end_time / 1000 });
        }
      }
    }
    return { start: start / 1000, end: end / 1000, text: requiredString(transcript, stage).trim() };
  });
  return { text: segments.map(line => line.text).join("\n"), segments, ...(words.length ? { words } : {}) };
}

function uploadUrl(raw: unknown): string {
  const stage = "获取上传地址";
  let url: URL;
  try {
    url = new URL(requiredString(raw, stage));
  } catch {
    throw failure(stage);
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.host !== BCUT_ASR_UPLOAD_HOST ||
    !url.pathname.startsWith("/rubick/") || url.username || url.password || url.hash) {
    throw failure(stage);
  }
  url.protocol = "https:";
  return url.href;
}

export async function transcribeBcut(
  { wavBlob, signal, onProgress }: AsrTranscribeArgs,
  http: HttpStreamPort
): Promise<TranscriptionResult> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), 5 * 60_000);
  const model_id = BCUT_ASR_MODEL_ID;

  async function request(stage: string, options: HttpStreamRequest) {
    controller.signal.throwIfAborted();
    const response = await http.request({
      ...options, signal: controller.signal, credentials: "omit", redirect: "error"
    });
    onProgress?.();
    if (!response.ok) {
      await response.cancel();
      throw failure(stage, response.status);
    }
    return response;
  }

  async function api(stage: string, path: string, body?: string, json = false) {
    const response = await request(stage, {
      url: BCUT_ASR_BASE_URL + path,
      method: body ? "POST" : "GET",
      headers: {
        "Cache-Control": "no-cache",
        ...(body ? { "Content-Type": json ? "application/json" : "application/x-www-form-urlencoded" } : {})
      },
      ...(body ? { body } : {})
    });
    const reply = await response.json().catch(() => null);
    if (!isRecord(reply) || typeof reply.code !== "number") throw failure(stage);
    if (reply.code !== 0) throw failure(stage, reply.code);
    if (!isRecord(reply.data)) throw failure(stage);
    return reply.data;
  }

  try {
    const audio = await blobToUint8Array(wavBlob);
    const create = "申请上传";
    const resource = await api(create, "/resource/create", new URLSearchParams({
      type: "2", name: "audio.wav", size: String(audio.length), resource_file_type: "wav", model_id
    }).toString());
    const { per_size: size, upload_urls: urls } = resource;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0 ||
      !Array.isArray(urls) || !urls.length || urls.length !== Math.ceil(audio.length / size)) {
      throw failure(create);
    }
    const fields = {
      in_boss_key: requiredString(resource.in_boss_key, create),
      resource_id: requiredString(resource.resource_id, create),
      upload_id: requiredString(resource.upload_id, create)
    };
    const etags: string[] = [];
    for (const [index, url] of urls.map(uploadUrl).entries()) {
      const part = await request("上传音频", {
        url, method: "PUT", body: audio.subarray(index * size, (index + 1) * size)
      });
      await part.cancel();
      etags.push(requiredString(part.headers.etag, "上传音频"));
    }
    const completed = await api("确认上传", "/resource/create/complete", new URLSearchParams({
      ...fields, etags: etags.join(","), model_id
    }).toString());
    const task = await api("创建任务", "/task", JSON.stringify({
      resource: requiredString(completed.download_url, "确认上传"), model_id
    }), true);
    const query = new URLSearchParams({ model_id, task_id: requiredString(task.task_id, "创建任务") });
    let delay = 2000;
    while (true) {
      await waitWithAbort(delay, controller.signal);
      const result = await api("查询结果", `/task/result?${query}`);
      if (result.state === 4) return parseResult(result.result);
      if (result.state !== 0 && result.state !== 1) throw failure("识别音频");
      delay = Math.min(delay * 2, 10_000);
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (controller.signal.aborted) {
      throw makeAsrTranscriptionError("必剪转写超时，请稍后重试或切换转写平台", { kind: "asr-network" });
    }
    if (isRecord(error) && error.kind) throw error;
    throw makeAsrTranscriptionError("必剪连接失败，请检查网络或切换转写平台", { kind: "asr-network" });
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}
