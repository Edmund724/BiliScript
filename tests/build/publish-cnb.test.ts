import { Buffer } from "node:buffer";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SCRIPT = path.join(ROOT, "scripts/publish-cnb.mjs");
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const TAG = `v${VERSION}`;

const tempDirs: string[] = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "biliscript-publish-cnb-"));
  tempDirs.push(dir);
  return dir;
}

function writeAsset(dir: string, filename: string, content: string | Buffer) {
  const filePath = path.join(dir, filename);
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  fs.writeFileSync(filePath, buffer);
  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  return { filePath, sha256, size: buffer.length };
}

function makeIsolatedRepo() {
  const repoDir = makeTempDir();
  const scriptsDir = path.join(repoDir, "scripts");
  fs.mkdirSync(scriptsDir, { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(scriptsDir, "publish-cnb.mjs"));
  fs.writeFileSync(path.join(repoDir, "package.json"), JSON.stringify({ version: VERSION }, null, 2));
  const git = (args: string[]) => {
    const res = spawnSync("git", args, { cwd: repoDir, encoding: "utf8", windowsHide: true });
    if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  };
  git(["init", "-q"]);
  git(["config", "user.name", "test"]);
  git(["config", "user.email", "test@example.com"]);
  git(["add", "package.json", "scripts/publish-cnb.mjs"]);
  git(["commit", "-q", "-m", "fixture"]);
  git(["tag", TAG]);
  return repoDir;
}

function runPublishCnb(args: string[], repoDir = makeIsolatedRepo()) {
  return spawnSync(process.execPath, [path.join(repoDir, "scripts/publish-cnb.mjs"), ...args], {
    cwd: repoDir,
    encoding: "utf8",
    windowsHide: true
  });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("publish-cnb --hap support", () => {
  it("supports --hap dry-run without requiring APK or IPA", () => {
    const dir = makeTempDir();
    const hapName = `BiliScript-v${VERSION}-HarmonyOS-unsigned.hap`;
    const hap = writeAsset(dir, hapName, "fake-hap-archive");
    const notes = `附带 ${hapName}\nSHA-256: ${hap.sha256}`;

    const result = runPublishCnb(["--tag", TAG, "--notes", notes, "--hap", hap.filePath, "--dry-run"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("dry-run ok");
    expect(result.stdout).toContain(`HarmonyOS unsigned HAP=${hap.filePath}`);
    expect(result.stdout).toContain(`sha256=${hap.sha256}`);
    expect(result.stdout).not.toContain("Android APK=");
    expect(result.stdout).not.toContain("iOS unsigned IPA=");
  });

  it("rejects --hap with unexpected filename", () => {
    const dir = makeTempDir();
    const hap = writeAsset(dir, "entry-default-unsigned.hap", "fake-hap-archive");
    const notes = `SHA-256: ${hap.sha256}`;

    const result = runPublishCnb(["--tag", TAG, "--notes", notes, "--hap", hap.filePath, "--dry-run"]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(`BiliScript-v${VERSION}-HarmonyOS-unsigned.hap`);
  });

  it("rejects empty --hap file", () => {
    const dir = makeTempDir();
    const hapName = `BiliScript-v${VERSION}-HarmonyOS-unsigned.hap`;
    const hap = writeAsset(dir, hapName, Buffer.alloc(0));
    const notes = `附带 ${hapName}\nSHA-256: ${hap.sha256}`;

    const result = runPublishCnb(["--tag", TAG, "--notes", notes, "--hap", hap.filePath, "--dry-run"]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("HarmonyOS unsigned HAP is empty");
  });

  it("rejects --hap when notes omit SHA-256 or filename", () => {
    const dir = makeTempDir();
    const hapName = `BiliScript-v${VERSION}-HarmonyOS-unsigned.hap`;
    const hap = writeAsset(dir, hapName, "fake-hap-archive");

    const missingSha = runPublishCnb(["--tag", TAG, "--notes", hapName, "--hap", hap.filePath, "--dry-run"]);
    expect(missingSha.status).not.toBe(0);
    expect(missingSha.stderr).toContain(hap.sha256);

    const missingName = runPublishCnb(["--tag", TAG, "--notes", hap.sha256, "--hap", hap.filePath, "--dry-run"]);
    expect(missingName.status).not.toBe(0);
    expect(missingName.stderr).toContain(hapName);
  });

  it("keeps --ipa only working and supports combined --apk + --ipa + --hap", () => {
    const dir = makeTempDir();
    const apkName = `BiliScript-v${VERSION}-Android.apk`;
    const ipaName = `BiliScript-v${VERSION}-iOS-unsigned.ipa`;
    const hapName = `BiliScript-v${VERSION}-HarmonyOS-unsigned.hap`;
    const apk = writeAsset(dir, apkName, "fake-apk");
    const ipa = writeAsset(dir, ipaName, "fake-ipa");
    const hap = writeAsset(dir, hapName, "fake-hap");

    const ipaOnly = runPublishCnb([
      "--tag",
      TAG,
      "--notes",
      `${ipaName} ${ipa.sha256}`,
      "--ipa",
      ipa.filePath,
      "--dry-run"
    ]);
    expect(ipaOnly.status).toBe(0);
    expect(ipaOnly.stdout).toContain("iOS unsigned IPA=");
    expect(ipaOnly.stdout).not.toContain("Android APK=");
    expect(ipaOnly.stdout).not.toContain("HarmonyOS unsigned HAP=");

    const combined = runPublishCnb([
      "--tag",
      TAG,
      "--notes",
      `${apkName} ${apk.sha256}\n${ipaName} ${ipa.sha256}\n${hapName} ${hap.sha256}`,
      "--apk",
      apk.filePath,
      "--ipa",
      ipa.filePath,
      "--hap",
      hap.filePath,
      "--dry-run"
    ]);
    expect(combined.status).toBe(0);
    expect(combined.stdout).toContain("Android APK=");
    expect(combined.stdout).toContain("iOS unsigned IPA=");
    expect(combined.stdout).toContain("HarmonyOS unsigned HAP=");
  });
});
