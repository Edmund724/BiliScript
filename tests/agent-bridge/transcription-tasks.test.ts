import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computeAgentClientProof, connectWebSocket, createDaemon } from "../../agent-bridge/cli-entry.mjs";

const bvid = "BV1xx411c7mD";
const output = {
  video: { bvid, title: "字幕测试" },
  subtitle: { source: "asr", items: [{ from: 0, to: 2, content: "字幕" }] }
};
const grant = { remote: { allowPrivate: false, allowTranscribe: true }, taskOwner: "1".repeat(64) };
const missing = { error_code: "TASK_NOT_FOUND", retryable: false };
let cleanup: () => Promise<void>;

async function fixture(immediate = false) {
  const agentToken = "b".repeat(64);
  const daemon = await createDaemon({ port: 0, token: "a".repeat(64), agentToken, exitOnIdle: false, extensionGraceMs: 0 });
  const port = (daemon.server.address() as { port: number }).port;
  const peer = await connectWebSocket({
    port, protocol: "biliscript-extension-v1", origin: "chrome-extension://" + "b".repeat(32)
  });
  cleanup = async () => {
    peer.close();
    await daemon.close();
  };
  const nonce = "3".repeat(64);
  await new Promise<void>(resolve => {
    peer.onMessage = message => { if (message.type === "hello-ack") resolve(); };
    peer.sendJSON({ type: "hello", role: "extension", version: 1, nonce, clientProof: computeAgentClientProof(agentToken, nonce) });
  });
  const requests: Record<string, unknown>[] = [];
  const reply = (id: unknown) => peer.sendJSON({ type: "response", id, ok: true, result: { ...output, log: "private" } });
  peer.onMessage = message => {
    if (message.type !== "request") return;
    requests.push(message);
    if (immediate || !(message.options as { trackProgress?: boolean })?.trackProgress) return reply(message.id);
    peer.sendJSON({ type: "progress", id: message.id, progress: { stage: "transcribing", completed: 2, total: 5, log: "private" } });
    peer.sendJSON({ type: "progress", id: message.id, progress: { stage: "saving", completed: -1 } });
  };
  const status = (taskId: unknown, options = {}) => daemon.executeLocal("task-status", { taskId, ...options });
  const progress = async (taskId: unknown, options = {}) => {
    expect(taskId).toMatch(/^asr_[0-9a-f]{32}$/);
    await vi.waitFor(async () => {
      expect((await status(taskId, options)).progress).toEqual({ stage: "transcribing", completed: 2, total: 5 });
    });
  };
  return { daemon, peer, requests, reply, status, progress, port };
}

afterEach(async () => {
  vi.useRealTimers();
  await cleanup?.();
});

describe("Daemon 转写任务", () => {
  it("CLI 退出后新进程用任务号读取同一份字幕，查询不经过扩展", async () => {
    const { port, requests, reply, progress, status } = await fixture();
    const dir = mkdtempSync(join(tmpdir(), "bridge-task-"));
    const tokenPath = join(dir, "token");
    writeFileSync(tokenPath, "a".repeat(64), "utf8");
    const run = (...args: string[]) => new Promise<Record<string, unknown>>((resolve, reject) => {
      execFile(process.execPath, [
        "skills/biliscript/scripts/biliscript.mjs", ...args, "--port", String(port)
      ], { env: { ...process.env, BILISCRIPT_BRIDGE_TOKEN_PATH: tokenPath } }, (error, stdout) => {
        if (error) reject(error);
        else resolve(JSON.parse(stdout));
      });
    });
    try {
      const taskId = String((await run("transcribe", "--video", bvid, "--background")).taskId);
      await progress(taskId);
      reply(requests[0]?.id);
      await vi.waitFor(async () => expect((await status(taskId)).status).toBe("done"));
      expect(await run("task-status", "--task-id", taskId)).toMatchObject({
        taskId, status: "done", untrusted_content: true, result: { subtitle: { items: output.subtitle.items } }
      });
      expect(requests).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([{ background: true }, { wait_seconds: 0 }, { wait_seconds: 0.01 }])("等待结束后只查询同一份转写，扩展离线仍能读取结果 %j", async mode => {
    const { daemon, requests, progress, status, peer, reply } = await fixture();
    const task = await daemon.executeLocal("transcribe", { bvid, force: true, ...mode });
    expect(task).toMatchObject({ status: "running", retryAfterSeconds: expect.any(Number) });
    await progress(task.taskId);
    expect(requests[0]?.options).toEqual({ bvid, force: true, trackProgress: true });
    reply(requests[0]?.id);
    await vi.waitFor(async () => expect(await status(task.taskId)).toMatchObject({ status: "done", result: output }));
    peer.close();
    const done = await status(task.taskId);
    expect(done.result).toEqual(output);
    expect(done).not.toHaveProperty("retryAfterSeconds");
    expect(requests).toHaveLength(1);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 31 * 60_000);
    await expect(status(task.taskId)).rejects.toMatchObject(missing);
  });

  it("等待期内完成直接返回结果，未选异步保留同步输出", async () => {
    const { daemon } = await fixture(true);
    await expect(daemon.executeLocal("transcribe", { bvid, wait_seconds: 10 }))
      .resolves.toMatchObject({ status: "done", result: output });
    await expect(daemon.executeLocal("transcribe", { bvid })).resolves.toMatchObject(output);
  });

  it("扩展接单后断线标记执行结果未知，查询不会再次派发", async () => {
    const { daemon, peer, requests, status, progress } = await fixture();
    const { taskId } = await daemon.executeLocal("transcribe", { bvid, background: true });
    await progress(taskId);
    peer.close();
    await vi.waitFor(async () => expect(await status(taskId)).toMatchObject({
      status: "failed", error_code: "EXECUTION_UNKNOWN", retryable: false
    }));
    expect(requests).toHaveLength(1);
  });

  it("远程任务按授权隔离，查询不能扩大权限或向扩展发送归属信息", async () => {
    const { daemon, requests, status, progress, peer } = await fixture();
    const task = await daemon.executeLocal("remote-video", { command: "transcribe", bvid, ...grant, background: true });
    await progress(task.taskId, grant);
    expect(requests[0]).toMatchObject({ command: "remote-video" });
    expect(requests[0]?.options).toEqual({ bvid, command: "transcribe", remote: grant.remote, trackProgress: true });
    await expect(status(task.taskId)).rejects.toMatchObject(missing);
    await expect(status(task.taskId, { ...grant, taskOwner: "2".repeat(64) })).rejects.toMatchObject(missing);
    await expect(status(task.taskId, { ...grant, remote: { ...grant.remote, allowTranscribe: false } })).rejects.toMatchObject(missing);
    peer.sendJSON({ type: "progress", id: requests[0]?.id, progress: { stage: "transcribing", completed: 3, checkpointFailed: true } });
    peer.sendJSON({ type: "response", id: requests[0]?.id, ok: false, error_code: "NO_SUBTITLE", error: "/private/path", repair_hint: "/private/path" });
    await vi.waitFor(async () => expect(await status(task.taskId, grant)).toMatchObject({ status: "failed" }));
    const error = await status(task.taskId, grant);
    expect(JSON.stringify(error)).not.toContain("/private");
    expect(error).not.toHaveProperty("taskOwner");
    expect(error.repair_hint).not.toContain("biliscript_transcribe");
    expect(error.progress).toMatchObject({ checkpointFailed: true });
    expect(requests).toHaveLength(1);
  });

  it("标签页任务查询仍需个人数据权限，远程不能查询本地任务", async () => {
    const { daemon, status } = await fixture(true);
    const personal = { ...grant, remote: { ...grant.remote, allowPrivate: true } };
    const tab = await daemon.executeLocal("remote-video", { command: "transcribe", tabId: 3, ...personal, wait_seconds: 5 });
    expect(tab.status).toBe("done");
    await expect(status(tab.taskId, grant)).rejects.toMatchObject(missing);
    await expect(status(tab.taskId, personal)).resolves.toMatchObject({ result: output });
    const local = await daemon.executeLocal("transcribe", { bvid, wait_seconds: 5 });
    await expect(status(local.taskId, personal)).rejects.toMatchObject(missing);
  });

  it("参数冲突或远程授权不完整时在派发前拒绝", async () => {
    const { daemon, requests } = await fixture(true);
    await expect(daemon.executeLocal("transcribe", { bvid, background: true, wait_seconds: 10 })).rejects.toMatchObject({ retryable: false });
    await expect(daemon.executeLocal("remote-video", { command: "transcribe", remote: grant.remote, bvid, background: true }))
      .rejects.toMatchObject({ retryable: false });
    expect(requests).toHaveLength(0);
  });
});
