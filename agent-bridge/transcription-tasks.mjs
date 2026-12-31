import { randomBytes } from "node:crypto";
import { isTranscriptionTaskId, MAX_TRANSCRIPTION_WAIT_SECONDS } from "./asr-dispatch.mjs";
import { BRIDGE_ERROR_CODES, buildBridgeErrorEnvelope, defaultRepairHintForCode } from "./error-envelope.mjs";
import { checkBoundAccount } from "./remote-binding.mjs";

const RETENTION_MS = 15 * 60_000;
const MAX_RUNNING = 16;
const MAX_FINISHED = 64;
const MAX_RESULT_BYTES = 32 * 1024 * 1024;
const stages = ["preparing", "transcribing", "saving"];

export const onTaskProgress = Symbol("onTaskProgress");

function updateProgress(previous, progress) {
  const { stage, completed, total } = progress ?? {};
  if (stages.indexOf(stage) < stages.indexOf(previous.stage)) return previous;
  if (completed === undefined && total === undefined) return stage === previous.stage ? previous : { stage };
  if (!Number.isSafeInteger(completed) || completed < 0 ||
      (total !== undefined && (!Number.isSafeInteger(total) || completed > total || total < 1)) ||
      (stage === previous.stage && completed < previous.completed)) return previous;
  return {
    stage, completed, ...(total !== undefined ? { total } : {}),
    ...(progress.checkpointFailed === true || previous.checkpointFailed ? { checkpointFailed: true } : {})
  };
}

function validOwner({ remote, taskOwner }) {
  if (remote === undefined) return taskOwner === undefined;
  return remote?.allowTranscribe === true && typeof remote.allowPrivate === "boolean" &&
    typeof taskOwner === "string" && /^[0-9a-f]{64}$/.test(taskOwner);
}

function terminalFields(payload, remote) {
  if (payload.ok) {
    const { video, pages, chapters, subtitle, provenance } = payload.result;
    return { status: "done", result: { video, pages, chapters, subtitle, provenance } };
  }
  const { error_code, retryable } = payload;
  return {
    status: "failed", error_code, retryable,
    error: remote ? "扩展未返回转写结果，请核对已有字幕与服务商用量。" : payload.error,
    repair_hint: !remote ? payload.repair_hint : error_code === BRIDGE_ERROR_CODES.NO_SUBTITLE
      ? "请在扩展中核对识别平台配置、计费确认和音轨是否有语音。请勿自动重提。"
      : defaultRepairHintForCode(error_code)
  };
}

export function createTranscriptionTasks(dispatchLocal) {
  const running = new Map();
  const finished = new Map();
  let resultBytes = 0;

  function forget(id) {
    const task = finished.get(id);
    clearTimeout(task.timer);
    resultBytes -= task.bytes;
    finished.delete(id);
  }

  function retain(task) {
    const { taskId } = task.snapshot;
    if (!running.delete(taskId)) return;
    task.bytes = Buffer.byteLength(JSON.stringify(task.snapshot));
    task.expires = Date.now() + RETENTION_MS;
    task.timer = setTimeout(() => forget(taskId), RETENTION_MS).unref();
    resultBytes += task.bytes;
    finished.set(taskId, task);
    while (finished.size > MAX_FINISHED || resultBytes > MAX_RESULT_BYTES) {
      forget(finished.keys().next().value);
    }
  }

  function status(options, binding, identity) {
    const { taskId, taskOwner, remote } = options ?? {};
    const task = running.get(taskId) ?? finished.get(taskId);
    if (!isTranscriptionTaskId(taskId) || !task || task.expires <= Date.now() ||
        !validOwner(options) || task.owner !== taskOwner || (task.private && !remote?.allowPrivate) ||
        task.binding?.instanceId !== binding?.instanceId || task.binding?.mid !== binding?.mid) {
      return buildBridgeErrorEnvelope("转写任务不存在或不可读取", { defaultCode: BRIDGE_ERROR_CODES.TASK_NOT_FOUND });
    }
    if (binding && !task.youtube) checkBoundAccount(binding, identity);
    return { ok: true, result: task.snapshot };
  }

  function start(options, respond, { binding, youtube, dispatch = dispatchLocal } = {}) {
    const { background, wait_seconds, taskOwner, remote, ...target } = options;
    if (!validOwner(options) || (remote && (target.tabId !== undefined ? !remote.allowPrivate : !target.bvid)) ||
        (background !== undefined && typeof background !== "boolean") ||
        (wait_seconds !== undefined && (background || !Number.isFinite(wait_seconds) ||
          wait_seconds < 0 || wait_seconds > MAX_TRANSCRIPTION_WAIT_SECONDS))) {
      respond(buildBridgeErrorEnvelope("转写任务参数或授权无效", { defaultCode: BRIDGE_ERROR_CODES.INVALID_URL }));
      return;
    }
    if (running.size >= MAX_RUNNING) {
      respond(buildBridgeErrorEnvelope("正在执行的转写任务过多，未启动新任务。", {
        repairHint: "请等待已有任务完成后再提交。"
      }));
      return;
    }
    const taskId = "asr_" + randomBytes(16).toString("hex");
    const task = {
      binding, youtube,
      owner: taskOwner, private: Boolean(remote && target.tabId !== undefined),
      snapshot: { ok: true, taskId, status: "running", progress: { stage: "preparing" }, retryAfterSeconds: 5 }
    };
    running.set(taskId, task);
    let waiting = true;
    let timer;
    function reply() {
      if (!waiting) return;
      waiting = false;
      clearTimeout(timer);
      respond({ ok: true, result: task.snapshot });
    }
    dispatch({
      ...target, ...(remote && { remote }), trackProgress: true,
      [onTaskProgress]: progress => {
        task.snapshot = { ...task.snapshot, progress: updateProgress(task.snapshot.progress, progress) };
      }
    }, payload => {
      task.snapshot = { ok: payload.ok, taskId, progress: task.snapshot.progress, ...terminalFields(payload, remote) };
      retain(task);
      reply();
    });
    if (!wait_seconds) reply();
    else if (waiting) timer = setTimeout(reply, wait_seconds * 1000);
  }

  return {
    start, status,
    hasResults: () => finished.size > 0,
    clear() {
      running.clear();
      for (const id of finished.keys()) forget(id);
    }
  };
}
