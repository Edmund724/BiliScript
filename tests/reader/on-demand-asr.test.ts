import { beforeEach, describe, expect, it, vi } from "vitest";
import { clipState, state } from "../../packages/reader/src/core/state.js";
import {
  ensureOnDemandAsrSubtitle,
  runWithOnDemandAsr
} from "../../apps/extension/src/reader/on-demand-asr.js";
import { resetModuleState } from "../setup.js";

const READY_BODY = [{ from: 0, to: 8, content: "按需转写完成的字幕" }];

beforeEach(() => {
  resetModuleState();
  clipState.setSite("bilibili");
  clipState.setBvid("BV1ondemand01");
  clipState.setCid("1001");
  clipState.setFetchRunId(5);
  clipState.setSubtitleFetchState("empty");
  clipState.setNoSubtitleReason("asr-disabled");
  clipState.setSubtitleBody([]);
  state.patchSettings({ asrAutoFallback: "on-demand" });
});

describe("可复用按需转写并续接接口（ensureOnDemandAsrSubtitle / runWithOnDemandAsr）", () => {
  it("已有字幕时直接返回 already-ready 并执行续接回调，不触发 ASR", async () => {
    clipState.setSubtitleFetchState("ready");
    clipState.setNoSubtitleReason(null);
    clipState.setSubtitleBody(READY_BODY);
    const runOnDemandAsr = vi.fn(async () => "done" as const);
    const action = vi.fn(async () => "summary-result");

    const result = await runWithOnDemandAsr(action, {
      deps: {
        readSettings: async () => ({ asrAutoFallback: "on-demand" }),
        runOnDemandAsr,
        isTranscribing: () => false
      }
    });

    expect(result).toEqual({
      ok: true,
      value: "summary-result",
      asr: { ok: true, status: "already-ready" }
    });
    expect(runOnDemandAsr).not.toHaveBeenCalled();
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("on-demand 策略遇到 asr-disabled 无字幕时自动转写并续接后续动作", async () => {
    const runOnDemandAsr = vi.fn(async () => {
      clipState.setSubtitleFetchState("ready");
      clipState.setNoSubtitleReason(null);
      clipState.setSubtitleBody(READY_BODY);
      return "done" as const;
    });
    const action = vi.fn(async () => ({ count: state.clip.subtitleBody.length }));

    const result = await runWithOnDemandAsr(action, {
      deps: {
        readSettings: async () => ({ asrAutoFallback: "on-demand" }),
        runOnDemandAsr,
        isTranscribing: () => false
      }
    });

    expect(result).toEqual({
      ok: true,
      value: { count: 1 },
      asr: { ok: true, status: "transcribed" }
    });
    expect(runOnDemandAsr).toHaveBeenCalledWith({ runId: 5 });
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("manual 策略不自动拉起 ASR，返回 manual-only 且不执行续接回调", async () => {
    const runOnDemandAsr = vi.fn(async () => "done" as const);
    const action = vi.fn(async () => "should-not-run");

    const result = await runWithOnDemandAsr(action, {
      deps: {
        readSettings: async () => ({ asrAutoFallback: "manual" }),
        runOnDemandAsr,
        isTranscribing: () => false
      }
    });

    expect(result).toEqual({
      ok: false,
      asr: { ok: false, status: "manual-only", reason: "asr-disabled" }
    });
    expect(state.settings.asrAutoFallback).toBe("manual");
    expect(runOnDemandAsr).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
  });

  it("ASR 未配置或计费拦截返回 skipped 并回传更新后的 noSubtitleReason，不执行续接回调", async () => {
    const runOnDemandAsr = vi.fn(async () => {
      clipState.setNoSubtitleReason("no-asr-config");
      return "skip" as const;
    });
    const action = vi.fn(async () => "should-not-run");

    const result = await runWithOnDemandAsr(action, {
      deps: {
        readSettings: async () => ({ asrAutoFallback: "on-demand" }),
        runOnDemandAsr,
        isTranscribing: () => false
      }
    });

    expect(result).toEqual({
      ok: false,
      asr: { ok: false, status: "skipped", reason: "no-asr-config" }
    });
    expect(action).not.toHaveBeenCalled();
  });

  it("不可转写原因（充电专属、无人声）或非 empty 抓取态返回 ineligible 且不发起转写", async () => {
    const runOnDemandAsr = vi.fn(async () => "done" as const);

    clipState.setNoSubtitleReason("upower-exclusive");
    const upowerResult = await ensureOnDemandAsrSubtitle({
      deps: {
        readSettings: async () => ({ asrAutoFallback: "on-demand" }),
        runOnDemandAsr,
        isTranscribing: () => false
      }
    });
    expect(upowerResult).toEqual({ ok: false, status: "ineligible", reason: "upower-exclusive" });

    clipState.setNoSubtitleReason("asr-empty");
    const emptySpeechResult = await ensureOnDemandAsrSubtitle({
      deps: {
        readSettings: async () => ({ asrAutoFallback: "on-demand" }),
        runOnDemandAsr,
        isTranscribing: () => false
      }
    });
    expect(emptySpeechResult).toEqual({ ok: false, status: "ineligible", reason: "asr-empty" });

    clipState.setSubtitleFetchState("idle");
    clipState.setNoSubtitleReason("asr-disabled");
    const idleResult = await ensureOnDemandAsrSubtitle({
      deps: {
        readSettings: async () => ({ asrAutoFallback: "on-demand" }),
        runOnDemandAsr,
        isTranscribing: () => false
      }
    });
    expect(idleResult).toEqual({ ok: false, status: "ineligible", reason: "asr-disabled" });
    expect(runOnDemandAsr).not.toHaveBeenCalled();
  });

  it("转写进行中已切视频导致 fetchRunId 变化时返回 stale 且中止续接", async () => {
    const runOnDemandAsr = vi.fn(async () => {
      clipState.setFetchRunId(6);
      clipState.setSubtitleBody(READY_BODY);
      return "done" as const;
    });
    const action = vi.fn(async () => "stale-action");

    const result = await runWithOnDemandAsr(action, {
      runId: 5,
      deps: {
        readSettings: async () => ({ asrAutoFallback: "on-demand" }),
        runOnDemandAsr,
        isTranscribing: () => false
      }
    });

    expect(result).toEqual({
      ok: false,
      asr: { ok: false, status: "stale", reason: "asr-disabled" }
    });
    expect(action).not.toHaveBeenCalled();
  });

  it("已有在途转写（isTranscribing=true）时即便策略为 manual 也会汇合等待并续接", async () => {
    const runOnDemandAsr = vi.fn(async () => {
      clipState.setSubtitleFetchState("ready");
      clipState.setNoSubtitleReason(null);
      clipState.setSubtitleBody(READY_BODY);
      return "done" as const;
    });
    const action = vi.fn(async () => "joined-ok");

    const result = await runWithOnDemandAsr(action, {
      deps: {
        readSettings: async () => ({ asrAutoFallback: "manual" }),
        runOnDemandAsr,
        isTranscribing: () => true
      }
    });

    expect(result).toEqual({
      ok: true,
      value: "joined-ok",
      asr: { ok: true, status: "transcribed" }
    });
    expect(runOnDemandAsr).toHaveBeenCalledWith({ runId: 5 });
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("传入 AbortSignal 时透传至 runOnDemandAsr，转写途中中止返回 stale", async () => {
    const abortController = new AbortController();
    let forwardedSignal: AbortSignal | undefined;
    const runOnDemandAsr = vi.fn(
      (opts: { runId?: number; signal?: AbortSignal }) =>
        new Promise<"done" | "skip" | "empty" | "error">((resolve) => {
          forwardedSignal = opts.signal;
          opts.signal?.addEventListener("abort", () => resolve("skip"), { once: true });
        })
    );

    const pending = ensureOnDemandAsrSubtitle({
      signal: abortController.signal,
      deps: {
        readSettings: async () => ({ asrAutoFallback: "on-demand" }),
        runOnDemandAsr,
        isTranscribing: () => false
      }
    });

    await vi.waitFor(() => expect(forwardedSignal).toBe(abortController.signal));
    abortController.abort();

    const result = await pending;
    expect(result).toEqual({ ok: false, status: "stale", reason: "asr-disabled" });
  });
});
