// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";

type StyleInjector = typeof import("../../apps/extension/src/shared/style-injector.js");

const READER_PATHS = [
  "entry/styles/tokens-primitive.css",
  "entry/styles/reader.css",
  "entry/styles/reader-gate.css"
];

let resident: StyleInjector;
let lazy: StyleInjector;

function installRecorder(opts?: { holdInsert?: boolean; holdRead?: boolean }) {
  const calls: Array<{ type: string; files: string[] }> = [];
  const pendingInserts: Array<() => void> = [];
  const pendingReads: Array<() => void> = [];
  const mounted = new Set<string>();

  vi.mocked(chrome.runtime.sendMessage).mockImplementation(
    (raw: unknown, callback?: (resp?: unknown) => void) => {
      const msg = raw as { type?: string; files?: string[] };
      if (msg?.type === "content-style-insert" && Array.isArray(msg.files)) {
        const files = [...msg.files];
        calls.push({ type: msg.type, files });
        const finish = () => {
          files.forEach((f) => mounted.add(f));
          callback?.({ ok: true });
        };
        if (opts?.holdInsert) pendingInserts.push(finish);
        else finish();
        return undefined;
      }
      if (msg?.type === "content-style-remove" && Array.isArray(msg.files)) {
        const files = [...msg.files];
        calls.push({ type: msg.type, files });
        files.forEach((f) => mounted.delete(f));
        callback?.({ ok: true });
        return undefined;
      }
      if (msg?.type === "content-style-read" && Array.isArray(msg.files)) {
        const files = [...msg.files];
        calls.push({ type: msg.type, files });
        const finish = () => {
          const styles: Record<string, string> = {};
          for (const f of files) styles[f] = `/* ${f} */`;
          callback?.({ ok: true, styles });
        };
        if (opts?.holdRead) pendingReads.push(finish);
        else finish();
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    }
  );
  return { calls, pendingInserts, pendingReads, mounted };
}

beforeEach(async () => {
  resetModuleState();
  document.head.innerHTML = "";
  resident = await import("../../apps/extension/src/shared/style-injector.js");
  vi.resetModules();
  lazy = await import("../../apps/extension/src/shared/style-injector.js");
});

describe("style-injector 挂载记录跨实例共享", () => {
  it("一侧挂载、另一侧认账（只发一次 content-style-insert，零 DOM link）", async () => {
    const rec = installRecorder();
    await resident.ensureReaderStyles();
    await lazy.ensureReaderStyles();

    expect(rec.calls).toEqual([{ type: "content-style-insert", files: READER_PATHS }]);
    expect([...rec.mounted]).toEqual(READER_PATHS);
    expect(document.querySelectorAll("link")).toHaveLength(0);
  });

  it("设置表 ready promise 跨实例同一份（whenReaderSettingsStylesReady 等的是同一个）", () => {
    installRecorder({ holdInsert: true });
    resident.ensureReaderSettingsStyles();
    const residentReady = resident.whenReaderSettingsStylesReady();
    const lazyReady = lazy.whenReaderSettingsStylesReady();

    expect(lazyReady).toBe(residentReady);
  });
});
