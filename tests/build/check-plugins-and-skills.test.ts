import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32 as zlibCrc32, deflateRawSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const SCRIPT_PATH = path.join(REPO_ROOT, "scripts/check-plugins-and-skills.mjs");
const SCHEMAS_DIR = path.join(REPO_ROOT, "schemas");
const FIXTURES_DIR = path.join(REPO_ROOT, "tests/fixtures/plugins-and-skills");

interface ZipEntrySpec {
  name: string;
  content: string | Buffer;
  method?: 0 | 8;
  overrideCrc?: number;
  overrideUncompressedSize?: number;
}

function createTempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "biliscript-plugin-check-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runChecker(args: string[]) {
  const result = spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8"
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr
  };
}

function buildZip(entries: ZipEntrySpec[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const raw = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, "utf8");
    const method = entry.method ?? 8;
    const payload = method === 0 ? raw : deflateRawSync(raw);
    const crc = entry.overrideCrc ?? zlibCrc32(raw);
    const uncompressedSize = entry.overrideUncompressedSize ?? raw.length;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc >>> 0, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(uncompressedSize, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    const localRecord = Buffer.concat([lfh, nameBuf, payload]);
    localParts.push(localRecord);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc >>> 0, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(uncompressedSize, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    cdParts.push(Buffer.concat([cdh, nameBuf]));
    offset += localRecord.length;
  }

  const cdBuffer = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

function writeSkillCase(baseDir: string, skillName: string, skillMd: string | Buffer) {
  const skillsDir = path.join(baseDir, "skills");
  const skillDir = path.join(skillsDir, skillName);
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(path.join(skillDir, "SKILL.md"), skillMd);
  return skillsDir;
}

function writePluginZipCase(baseDir: string, zipName: string, zipBuffer: Buffer) {
  const pluginsDir = path.join(baseDir, "plugins");
  mkdirSync(pluginsDir, { recursive: true });
  writeFileSync(path.join(pluginsDir, zipName), zipBuffer);
  return pluginsDir;
}

const VALID_SKILLS_DIR = path.join(FIXTURES_DIR, "skills/valid");
const VALID_PLUGINS_DIR = path.join(FIXTURES_DIR, "plugins/valid");
const VALID_MANIFEST = JSON.stringify({
  $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  name: "zip-plugin",
  version: "0.1.0",
  description: "Zip fixture plugin",
  author: { name: "BiliScript" },
  license: "MIT",
  extensions: {
    "com.openai": {
      interface: {
        displayName: "Zip Plugin",
        shortDescription: "Zip plugin short description",
        logo: "./assets/logo.svg",
        composerIcon: "./assets/logo.svg"
      }
    }
  }
});
const VALID_EMBEDDED_SKILL = "---\nname: zip-skill\ndescription: Embedded skill in zip\n---\n\n# Zip Skill\n";
const VALID_SVG = "<svg xmlns=\"http://www.w3.org/2000/svg\"/>";

it("仓库现有 skills/biliscript 与 plugins/biliscript.zip 通过校验", () => {
  const res = runChecker([]);
  expect(res.status).toBe(0);
  expect(res.stderr).toBe("");
  expect(res.stdout).toContain("OK: validated 1 skill(s) and 1 plugin(s).");
});

it("有效 skill 与 plugin 目录 fixture 通过校验", () => {
  const res = runChecker([
    "--skills-dir", VALID_SKILLS_DIR,
    "--plugins-dir", VALID_PLUGINS_DIR,
    "--schemas-dir", SCHEMAS_DIR
  ]);
  expect(res.status).toBe(0);
  expect(res.stdout).toContain("OK: validated 1 skill(s) and 1 plugin(s).");
});

it("缺失 frontmatter 的 skill 被拒绝", () => {
  const res = runChecker([
    "--skills-dir", path.join(FIXTURES_DIR, "skills/missing-frontmatter"),
    "--plugins-dir", VALID_PLUGINS_DIR,
    "--schemas-dir", SCHEMAS_DIR
  ]);
  expect(res.status).toBe(1);
  expect(res.stderr).toContain("skill:bad-skill");
  expect(res.stderr).toContain("缺少顶部 YAML frontmatter");
});

it("frontmatter 缺必填字段与非法 name 的 skill 被拒绝", () => {
  const res = runChecker([
    "--skills-dir", path.join(FIXTURES_DIR, "skills/invalid-frontmatter"),
    "--plugins-dir", VALID_PLUGINS_DIR,
    "--schemas-dir", SCHEMAS_DIR
  ]);
  expect(res.status).toBe(1);
  expect(res.stderr).toContain("skill:bad-name");
  expect(res.stderr).toContain("$.name");
  expect(res.stderr).toContain("$.description");
  expect(res.stderr).toContain("$.unknownField");
});

it("目录名与 frontmatter name 不一致的 skill 被拒绝", () => {
  const res = runChecker([
    "--skills-dir", path.join(FIXTURES_DIR, "skills/name-mismatch"),
    "--plugins-dir", VALID_PLUGINS_DIR,
    "--schemas-dir", SCHEMAS_DIR
  ]);
  expect(res.status).toBe(1);
  expect(res.stderr).toContain("skill:actual-dir");
  expect(res.stderr).toContain("与目录名 (actual-dir) 不一致");
});

it("引用不存在脚本的 skill 被拒绝", () => {
  const res = runChecker([
    "--skills-dir", path.join(FIXTURES_DIR, "skills/missing-script"),
    "--plugins-dir", VALID_PLUGINS_DIR,
    "--schemas-dir", SCHEMAS_DIR
  ]);
  expect(res.status).toBe(1);
  expect(res.stderr).toContain("skill:ghost-script");
  expect(res.stderr).toContain("scripts/missing.mjs");
});

it("含路径穿越脚本引用的 skill 被拒绝", () => {
  const res = runChecker([
    "--skills-dir", path.join(FIXTURES_DIR, "skills/traversal-script"),
    "--plugins-dir", VALID_PLUGINS_DIR,
    "--schemas-dir", SCHEMAS_DIR
  ]);
  expect(res.status).toBe(1);
  expect(res.stderr).toContain("skill:evil-script");
  expect(res.stderr).toContain("非法路径穿越");
});

it("未闭合 YAML frontmatter、制表符缩进、重复键和非法 UTF-8 被拒绝", () => {
  const tmp = createTempDir();

  const unclosed = writeSkillCase(path.join(tmp, "unclosed"), "unclosed-skill", "---\nname: unclosed-skill\ndescription: oops\n");
  const unclosedRes = runChecker(["--skills-dir", unclosed, "--plugins-dir", VALID_PLUGINS_DIR, "--schemas-dir", SCHEMAS_DIR]);
  expect(unclosedRes.status).toBe(1);
  expect(unclosedRes.stderr).toContain("未闭合");

  const tabIndent = writeSkillCase(path.join(tmp, "tab"), "tab-skill", "---\nname: tab-skill\ndescription: ok\nmetadata:\n\ta: b\n---\n");
  const tabRes = runChecker(["--skills-dir", tabIndent, "--plugins-dir", VALID_PLUGINS_DIR, "--schemas-dir", SCHEMAS_DIR]);
  expect(tabRes.status).toBe(1);
  expect(tabRes.stderr).toContain("制表符缩进");

  const dupKey = writeSkillCase(path.join(tmp, "dup"), "dup-skill", "---\nname: dup-skill\nname: dup-skill\ndescription: ok\n---\n");
  const dupRes = runChecker(["--skills-dir", dupKey, "--plugins-dir", VALID_PLUGINS_DIR, "--schemas-dir", SCHEMAS_DIR]);
  expect(dupRes.status).toBe(1);
  expect(dupRes.stderr).toContain("重复键");

  const badUtf8 = writeSkillCase(path.join(tmp, "utf8"), "utf8-skill", Buffer.from([0xff, 0xfe, 0x00]));
  const utf8Res = runChecker(["--skills-dir", badUtf8, "--plugins-dir", VALID_PLUGINS_DIR, "--schemas-dir", SCHEMAS_DIR]);
  expect(utf8Res.status).toBe(1);
  expect(utf8Res.stderr).toContain("UTF-8");
});

it("缺 plugin.json、非法清单、缺 icon、缺 LICENSE 和内嵌 skill 异常的 plugin 目录被拒绝", () => {
  const noManifest = runChecker([
    "--skills-dir", VALID_SKILLS_DIR,
    "--plugins-dir", path.join(FIXTURES_DIR, "plugins/missing-manifest"),
    "--schemas-dir", SCHEMAS_DIR
  ]);
  expect(noManifest.status).toBe(1);
  expect(noManifest.stderr).toContain("缺少 plugin.json");

  const badManifest = runChecker([
    "--skills-dir", VALID_SKILLS_DIR,
    "--plugins-dir", path.join(FIXTURES_DIR, "plugins/invalid-manifest"),
    "--schemas-dir", SCHEMAS_DIR
  ]);
  expect(badManifest.status).toBe(1);
  expect(badManifest.stderr).toContain("$.name");
  expect(badManifest.stderr).toContain("$.version");
  expect(badManifest.stderr).toContain("$.extraKey");

  const noIcon = runChecker([
    "--skills-dir", VALID_SKILLS_DIR,
    "--plugins-dir", path.join(FIXTURES_DIR, "plugins/missing-icon"),
    "--schemas-dir", SCHEMAS_DIR
  ]);
  expect(noIcon.status).toBe(1);
  expect(noIcon.stderr).toContain("interface.logo");
  expect(noIcon.stderr).toContain("interface.composerIcon");

  const noLicense = runChecker([
    "--skills-dir", VALID_SKILLS_DIR,
    "--plugins-dir", path.join(FIXTURES_DIR, "plugins/missing-license"),
    "--schemas-dir", SCHEMAS_DIR
  ]);
  expect(noLicense.status).toBe(1);
  expect(noLicense.stderr).toContain("缺少 LICENSE 文件");

  const badSkill = runChecker([
    "--skills-dir", VALID_SKILLS_DIR,
    "--plugins-dir", path.join(FIXTURES_DIR, "plugins/invalid-skill"),
    "--schemas-dir", SCHEMAS_DIR
  ]);
  expect(badSkill.status).toBe(1);
  expect(badSkill.stderr).toContain("skills/embedded-dir");
  expect(badSkill.stderr).toContain("不一致");
});

it("有效 deflated 与 stored zip 插件通过校验", () => {
  const tmp = createTempDir();

  const deflatedDir = writePluginZipCase(
    path.join(tmp, "deflated"),
    "valid-deflated.zip",
    buildZip([
      { name: "plugin.json", content: VALID_MANIFEST, method: 8 },
      { name: "LICENSE", content: "MIT\n", method: 8 },
      { name: "assets/logo.svg", content: VALID_SVG, method: 8 },
      { name: "skills/zip-skill/SKILL.md", content: VALID_EMBEDDED_SKILL, method: 8 }
    ])
  );
  const deflatedRes = runChecker(["--skills-dir", VALID_SKILLS_DIR, "--plugins-dir", deflatedDir, "--schemas-dir", SCHEMAS_DIR]);
  expect(deflatedRes.status).toBe(0);

  const storedDir = writePluginZipCase(
    path.join(tmp, "stored"),
    "valid-stored.zip",
    buildZip([
      { name: "plugin.json", content: VALID_MANIFEST, method: 0 },
      { name: "LICENSE", content: "MIT\n", method: 0 },
      { name: "assets/logo.svg", content: VALID_SVG, method: 0 },
      { name: "skills/zip-skill/SKILL.md", content: VALID_EMBEDDED_SKILL, method: 0 }
    ])
  );
  const storedRes = runChecker(["--skills-dir", VALID_SKILLS_DIR, "--plugins-dir", storedDir, "--schemas-dir", SCHEMAS_DIR]);
  expect(storedRes.status).toBe(0);
});

it("损坏 zip、CRC32 错误、解压大小错误被拒绝", () => {
  const tmp = createTempDir();

  const corruptDir = writePluginZipCase(path.join(tmp, "corrupt"), "broken.zip", Buffer.from("not-a-valid-zip-archive"));
  const corruptRes = runChecker(["--skills-dir", VALID_SKILLS_DIR, "--plugins-dir", corruptDir, "--schemas-dir", SCHEMAS_DIR]);
  expect(corruptRes.status).toBe(1);
  expect(corruptRes.stderr).toContain("EOCD");

  const badCrcDir = writePluginZipCase(
    path.join(tmp, "crc"),
    "bad-crc.zip",
    buildZip([
      { name: "plugin.json", content: VALID_MANIFEST, method: 8, overrideCrc: 0x12345678 },
      { name: "LICENSE", content: "MIT\n", method: 8 },
      { name: "assets/logo.svg", content: VALID_SVG, method: 8 }
    ])
  );
  const badCrcRes = runChecker(["--skills-dir", VALID_SKILLS_DIR, "--plugins-dir", badCrcDir, "--schemas-dir", SCHEMAS_DIR]);
  expect(badCrcRes.status).toBe(1);
  expect(badCrcRes.stderr).toContain("CRC32 校验失败");

  const badSizeDir = writePluginZipCase(
    path.join(tmp, "size"),
    "bad-size.zip",
    buildZip([
      { name: "plugin.json", content: VALID_MANIFEST, method: 8, overrideUncompressedSize: 9999 },
      { name: "LICENSE", content: "MIT\n", method: 8 },
      { name: "assets/logo.svg", content: VALID_SVG, method: 8 }
    ])
  );
  const badSizeRes = runChecker(["--skills-dir", VALID_SKILLS_DIR, "--plugins-dir", badSizeDir, "--schemas-dir", SCHEMAS_DIR]);
  expect(badSizeRes.status).toBe(1);
  expect(badSizeRes.stderr).toContain("解压大小校验失败");
});

it("路径穿越、绝对路径、重复规范化路径和缺资源 zip 被拒绝", () => {
  const tmp = createTempDir();

  const traversalDir = writePluginZipCase(
    path.join(tmp, "traversal"),
    "traversal.zip",
    buildZip([
      { name: "plugin.json", content: VALID_MANIFEST },
      { name: "LICENSE", content: "MIT\n" },
      { name: "assets/logo.svg", content: VALID_SVG },
      { name: "../evil.txt", content: "boom" }
    ])
  );
  const traversalRes = runChecker(["--skills-dir", VALID_SKILLS_DIR, "--plugins-dir", traversalDir, "--schemas-dir", SCHEMAS_DIR]);
  expect(traversalRes.status).toBe(1);
  expect(traversalRes.stderr).toContain("非法穿越段");

  const absDir = writePluginZipCase(
    path.join(tmp, "abs"),
    "abs.zip",
    buildZip([
      { name: "plugin.json", content: VALID_MANIFEST },
      { name: "LICENSE", content: "MIT\n" },
      { name: "/etc/passwd", content: "root" }
    ])
  );
  const absRes = runChecker(["--skills-dir", VALID_SKILLS_DIR, "--plugins-dir", absDir, "--schemas-dir", SCHEMAS_DIR]);
  expect(absRes.status).toBe(1);
  expect(absRes.stderr).toContain("绝对路径");

  const dupDir = writePluginZipCase(
    path.join(tmp, "dup"),
    "dup.zip",
    buildZip([
      { name: "plugin.json", content: VALID_MANIFEST },
      { name: "./plugin.json", content: VALID_MANIFEST },
      { name: "LICENSE", content: "MIT\n" },
      { name: "assets/logo.svg", content: VALID_SVG }
    ])
  );
  const dupRes = runChecker(["--skills-dir", VALID_SKILLS_DIR, "--plugins-dir", dupDir, "--schemas-dir", SCHEMAS_DIR]);
  expect(dupRes.status).toBe(1);
  expect(dupRes.stderr).toContain("重复规范化路径");

  const logoTraversalManifest = JSON.stringify({
    name: "logo-traversal",
    version: "0.1.0",
    description: "logo traversal",
    extensions: {
      "com.openai": {
        interface: {
          displayName: "Logo Traversal",
          shortDescription: "bad logo path",
          logo: "../outside.svg"
        }
      }
    }
  });
  const logoTraversalDir = writePluginZipCase(
    path.join(tmp, "logo-traversal"),
    "logo-traversal.zip",
    buildZip([
      { name: "plugin.json", content: logoTraversalManifest },
      { name: "LICENSE", content: "MIT\n" }
    ])
  );
  const logoTraversalRes = runChecker(["--skills-dir", VALID_SKILLS_DIR, "--plugins-dir", logoTraversalDir, "--schemas-dir", SCHEMAS_DIR]);
  expect(logoTraversalRes.status).toBe(1);
  expect(logoTraversalRes.stderr).toContain("interface.logo");
});

it("插件内嵌 skill 缺失脚本被拦截，反斜杠脚本引用被拒而子路径 foo/scripts/ 不误报", () => {
  const tmp = createTempDir();
  const embeddedMissingDir = writePluginZipCase(
    path.join(tmp, "embedded-missing"),
    "embedded-missing.zip",
    buildZip([
      { name: "plugin.json", content: VALID_MANIFEST },
      { name: "LICENSE", content: "MIT\n" },
      { name: "assets/logo.svg", content: VALID_SVG },
      {
        name: "skills/sub-skill/SKILL.md",
        content: "---\nname: sub-skill\ndescription: embedded missing script\n---\n\nRun `scripts/missing.mjs`.\n"
      }
    ])
  );
  const embeddedMissingRes = runChecker(["--skills-dir", VALID_SKILLS_DIR, "--plugins-dir", embeddedMissingDir, "--schemas-dir", SCHEMAS_DIR]);
  expect(embeddedMissingRes.status).toBe(1);
  expect(embeddedMissingRes.stderr).toContain("scripts/missing.mjs");

  const backslashSkillDir = path.join(tmp, "backslash-skills", "bs-skill");
  mkdirSync(backslashSkillDir, { recursive: true });
  writeFileSync(
    path.join(backslashSkillDir, "SKILL.md"),
    "---\nname: bs-skill\ndescription: backslash script ref\n---\n\nRun `scripts\\..\\evil.mjs`.\n",
    "utf8"
  );
  const backslashRes = runChecker(["--skills-dir", path.join(tmp, "backslash-skills"), "--plugins-dir", path.join(FIXTURES_DIR, "plugins/valid"), "--schemas-dir", SCHEMAS_DIR]);
  expect(backslashRes.status).toBe(1);
  expect(backslashRes.stderr).toContain("反斜杠");

  const subPathSkillDir = path.join(tmp, "subpath-skills", "sp-skill");
  mkdirSync(subPathSkillDir, { recursive: true });
  writeFileSync(
    path.join(subPathSkillDir, "SKILL.md"),
    "---\nname: sp-skill\ndescription: nested mention should not trigger\n---\n\nSee `foo/scripts/other.mjs` for docs.\n",
    "utf8"
  );
  const subPathRes = runChecker(["--skills-dir", path.join(tmp, "subpath-skills"), "--plugins-dir", path.join(FIXTURES_DIR, "plugins/valid"), "--schemas-dir", SCHEMAS_DIR]);
  expect(subPathRes.status).toBe(0);

  const dotSlashSkillDir = path.join(tmp, "dotslash-skills", "ds-skill");
  mkdirSync(dotSlashSkillDir, { recursive: true });
  writeFileSync(
    path.join(dotSlashSkillDir, "SKILL.md"),
    "---\nname: ds-skill\ndescription: dot slash missing script\n---\n\nRun `./scripts/missing.mjs`.\n",
    "utf8"
  );
  const dotSlashRes = runChecker(["--skills-dir", path.join(tmp, "dotslash-skills"), "--plugins-dir", path.join(FIXTURES_DIR, "plugins/valid"), "--schemas-dir", SCHEMAS_DIR]);
  expect(dotSlashRes.status).toBe(1);
  expect(dotSlashRes.stderr).toContain("scripts/missing.mjs");

  const dotBackslashSkillDir = path.join(tmp, "dotbackslash-skills", "dbs-skill");
  mkdirSync(dotBackslashSkillDir, { recursive: true });
  writeFileSync(
    path.join(dotBackslashSkillDir, "SKILL.md"),
    "---\nname: dbs-skill\ndescription: dot backslash missing script\n---\n\nRun `.\\scripts\\missing.mjs`.\n",
    "utf8"
  );
  const dotBackslashRes = runChecker(["--skills-dir", path.join(tmp, "dotbackslash-skills"), "--plugins-dir", path.join(FIXTURES_DIR, "plugins/valid"), "--schemas-dir", SCHEMAS_DIR]);
  expect(dotBackslashRes.status).toBe(1);
  expect(dotBackslashRes.stderr).toContain("scripts\\missing.mjs");
});
