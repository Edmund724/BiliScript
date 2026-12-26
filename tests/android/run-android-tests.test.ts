import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createInstrumentParser,
  diagnoseCrash,
  normalizeTestClasses,
  parseAdbDevices,
  parseArgs,
  parseDeviceHealth,
  resolveAdbBinary,
  selectDeviceSerial,
  withAndroidTestLock
} from "../../apps/android/scripts/run-android-tests.mjs";

describe("run-android-tests helpers", () => {
  it("accepts a single leading pnpm separator without hiding invalid options", () => {
    expect(parseArgs(["--", "--install", "--classes", "HomeHistoryTest"])).toMatchObject({
      install: true,
      classes: ["HomeHistoryTest"]
    });
    expect(() => parseArgs(["--", "--unknown"])).toThrow(/--unknown/);
    expect(() => parseArgs(["--install", "--", "--classes", "HomeHistoryTest"])).toThrow(/未知参数/);
  });

  it("parses CLI flags and validates numeric and key=value arguments", () => {
    const parsed = parseArgs([
      "--serial",
      "emulator-5554",
      "--classes=SubtitleAndQuoteExportTest,com.biliscript.android.RichMediaSandboxTest#urlPolicy",
      "--arg",
      "readerService=denied",
      "--install",
      "--idle-timeout",
      "120",
      "--load-limit=10"
    ]);
    expect(parsed.serial).toBe("emulator-5554");
    expect(parsed.classes).toEqual([
      "SubtitleAndQuoteExportTest",
      "com.biliscript.android.RichMediaSandboxTest#urlPolicy"
    ]);
    expect(parsed.args).toEqual([["readerService", "denied"]]);
    expect(parsed.install).toBe(true);
    expect(parsed.idleTimeoutSec).toBe(120);
    expect(parsed.loadLimit).toBe(10);

    expect(() => parseArgs(["--idle-timeout", "0"])).toThrow(/--idle-timeout/);
    expect(() => parseArgs(["--arg", "invalid"])).toThrow(/key=value/);
    expect(() => parseArgs(["--classes", "--install"])).toThrow(/--classes/);
    expect(() => parseArgs(["--classes="])).toThrow(/--classes/);
    expect(() => parseArgs(["--unknown"])).toThrow(/未知参数/);
  });

  it("accepts multiple space-split tokens after --classes and --classes=", () => {
    const fromSpace = parseArgs([
      "--classes",
      "SubtitleAndQuoteExportTest",
      "RichMediaSandboxTest,ReaderHostTest",
      "--install"
    ]);
    expect(fromSpace.classes).toEqual([
      "SubtitleAndQuoteExportTest",
      "RichMediaSandboxTest",
      "ReaderHostTest"
    ]);
    expect(fromSpace.install).toBe(true);

    const fromEquals = parseArgs([
      "--classes=SubtitleAndQuoteExportTest",
      "RichMediaSandboxTest",
      "--skip-health"
    ]);
    expect(fromEquals.classes).toEqual([
      "SubtitleAndQuoteExportTest",
      "RichMediaSandboxTest"
    ]);
    expect(fromEquals.skipHealth).toBe(true);
  });

  it("normalizes short test class names with optional method filters and deduplicates", () => {
    expect(
      normalizeTestClasses([
        "SubtitleAndQuoteExportTest",
        "RichMediaSandboxTest#closedSvgCardOpensAndClosesFullscreenDialogOnTap",
        "com.biliscript.android.SubtitleAndQuoteExportTest"
      ])
    ).toEqual([
      "com.biliscript.android.SubtitleAndQuoteExportTest",
      "com.biliscript.android.RichMediaSandboxTest#closedSvgCardOpensAndClosesFullscreenDialogOnTap"
    ]);
  });

  it("resolves adb binary from SDK environment variables before falling back to PATH", () => {
    const resolved = resolveAdbBinary(
      { ANDROID_HOME: "D:\\Android\\Sdk" },
      "win32",
      (candidate) => candidate.includes("platform-tools") && candidate.endsWith("adb.exe")
    );
    expect(resolved).toContain("platform-tools");
    expect(resolved.endsWith("adb.exe")).toBe(true);
    expect(resolveAdbBinary({}, "linux", () => false)).toBe("adb");
  });

  it("matches the exact automation AVD regardless of device order and console port", () => {
    const devices = parseAdbDevices(
      "* daemon started successfully\nList of devices attached\nemulator-5556 device transport_id:1\nUSB device transport_id:2\nemulator-5602 device transport_id:9\n"
    );
    const names = new Map([["emulator-5556", "medium_phone_37"], ["emulator-5602", "test_phone_37"]]);
    expect(selectDeviceSerial(devices, null, serial => names.get(serial))).toBe("emulator-5602");
    expect(devices.transports.get("emulator-5602")).toBe("9");
    expect(() => selectDeviceSerial(devices, null, () => "test_phone_37")).toThrow(/--serial/);
  });

  it("never substitutes the only online device for the automation AVD", () => {
    const single = parseAdbDevices("emulator-5554 device\n");
    expect(selectDeviceSerial(single, null, () => "medium_phone_37")).toBeNull();
    expect(selectDeviceSerial(single, null, () => "test_phone_37_backup")).toBeNull();
    expect(selectDeviceSerial(parseAdbDevices("USB device"), null, () => "test_phone_37")).toBeNull();
  });

  it("uses only the requested online serial for manual runs", () => {
    const offline = parseAdbDevices("List of devices attached\nemulator-5554\toffline\n");
    expect(() => selectDeviceSerial(offline, "emulator-5554")).toThrow(/offline/);

    const multiple = parseAdbDevices(
      "List of devices attached\nemulator-5554\tdevice\nemulator-5556\tdevice\n"
    );
    expect(() => selectDeviceSerial(multiple, "missing")).toThrow(/missing/);
    expect(selectDeviceSerial(multiple, "emulator-5556")).toBe("emulator-5556");
  });

  it("queues the same device through failure while another device can run", async ({ onTestFinished }) => {
    const directory = mkdtempSync(join(tmpdir(), "biliscript-android-lock-"));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const events: string[] = [];
    const first = withAndroidTestLock(directory, "device:A", async () => {
      events.push("install A");
      await withAndroidTestLock(directory, "device:B", async () => events.push("run B"));
      events.push("fail A");
      throw new Error("installation failed");
    });
    const next = withAndroidTestLock(directory, "device:A", async () => events.push("retry A"));
    await expect(first).rejects.toThrow("installation failed");
    await next;
    expect(events).toEqual(["install A", "run B", "fail A", "retry A"]);
  });

  it("flags degraded emulator load and unbooted state in health preflight", () => {
    const healthy = parseDeviceHealth(
      [
        "BOOT_COMPLETED=1",
        " 19:23:08 up 1 min,  0 users,  load average: 0.70, 0.15, 0.05",
        "Mem:             3912        2189        1722           4          17",
        "Swap:            2934           0        2934"
      ].join("\n")
    );
    expect(healthy.ok).toBe(true);
    expect(healthy.warnings).toEqual([]);
    expect(healthy.metrics.load1m).toBeCloseTo(0.7);

    const degraded = parseDeviceHealth(
      [
        "BOOT_COMPLETED=1",
        " 19:07:35 up 1:40, 0 users, load average: 25.68, 23.24, 18.07",
        "Mem: 3912 3481 430 17 44",
        "Swap: 2934 620 2314"
      ].join("\n")
    );
    expect(degraded.ok).toBe(false);
    expect(degraded.errors[0]).toContain("25.68");
    expect(degraded.warnings[0]).toContain("620 MB");

    const unbooted = parseDeviceHealth("BOOT_COMPLETED=0\nload average: 0.20, 0.10, 0.05\n");
    expect(unbooted.ok).toBe(false);
    expect(unbooted.errors[0]).toContain("sys.boot_completed");
  });

  it("streams pass, fail, and skip events from am instrument -r output", () => {
    const events: Array<Record<string, unknown>> = [];
    const parser = createInstrumentParser((event) => events.push(event));

    parser.feedOutput(
      [
        "INSTRUMENTATION_STATUS: class=com.biliscript.android.RichMediaSandboxTest",
        "INSTRUMENTATION_STATUS: current=1",
        "INSTRUMENTATION_STATUS: numtests=3",
        "INSTRUMENTATION_STATUS: test=urlPolicy",
        "INSTRUMENTATION_STATUS_CODE: 1",
        "INSTRUMENTATION_STATUS: class=com.biliscript.android.RichMediaSandboxTest",
        "INSTRUMENTATION_STATUS: current=1",
        "INSTRUMENTATION_STATUS: numtests=3",
        "INSTRUMENTATION_STATUS: test=urlPolicy",
        "INSTRUMENTATION_STATUS_CODE: 0",
        "INSTRUMENTATION_STATUS: class=com.biliscript.android.ReaderGenerationsTest",
        "INSTRUMENTATION_STATUS: current=2",
        "INSTRUMENTATION_STATUS: numtests=3",
        "INSTRUMENTATION_STATUS: test=multimodalChat",
        "INSTRUMENTATION_STATUS: stack=java.lang.AssertionError: missing image_url",
        "\tat ReaderGenerationsTest.kt:336",
        "INSTRUMENTATION_STATUS_CODE: -2",
        "INSTRUMENTATION_STATUS: class=com.biliscript.android.ReaderTaskServiceTest",
        "INSTRUMENTATION_STATUS: current=3",
        "INSTRUMENTATION_STATUS: numtests=3",
        "INSTRUMENTATION_STATUS: test=serviceDenied",
        "INSTRUMENTATION_STATUS_CODE: -4",
        "INSTRUMENTATION_CODE: -1"
      ].join("\n")
    );

    const summary = parser.getSummary();
    expect(summary.passed).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.skipped).toBe(1);
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0]?.stack).toContain("ReaderGenerationsTest.kt:336");
    expect(summary.suites["com.biliscript.android.RichMediaSandboxTest"]).toEqual({
      passed: 1,
      failed: 0,
      skipped: 0
    });
    expect(events.map((e) => e.type)).toEqual(["test-start", "test-end", "test-end", "test-end"]);
  });

  it("diagnoses startup ANRs, system_server crashes, and Compose idling stalls", () => {
    const anrParser = createInstrumentParser();
    anrParser.feedLine("INSTRUMENTATION_RESULT: shortMsg=Process crashed.");
    anrParser.feedLine("INSTRUMENTATION_CODE: 0");
    const anrDiag = diagnoseCrash(
      anrParser.getSummary(),
      "ActivityManager: ANR in com.biliscript.android\nReason: Process failed to complete startup\n89% TOTAL: 1.8% user + 86% kernel"
    );
    expect(anrDiag.category).toBe("startup_anr");
    expect(anrDiag.message).toContain("emulator/qemu");
    expect(anrDiag.message).toContain("内核态 CPU");

    const sysParser = createInstrumentParser();
    sysParser.feedLine("INSTRUMENTATION_ABORTED: System has crashed.");
    expect(diagnoseCrash(sysParser.getSummary()).category).toBe("system_server_crash");

    const idleParser = createInstrumentParser();
    idleParser.feedLine("INSTRUMENTATION_STATUS: class=com.biliscript.android.RichMediaSandboxTest");
    idleParser.feedLine("INSTRUMENTATION_STATUS: test=closedSvgCardOpensAndClosesFullscreenDialogOnTap");
    idleParser.feedLine("INSTRUMENTATION_STATUS_CODE: 1");
    const idleDiag = diagnoseCrash(
      idleParser.getSummary(),
      "W IdlingPolicy: These resources are not idle: [Compose-Espresso link]"
    );
    expect(idleDiag.category).toBe("compose_idling_stall");
    expect(idleDiag.message).toContain("closedSvgCardOpensAndClosesFullscreenDialogOnTap");
  });
});
