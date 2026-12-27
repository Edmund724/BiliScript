import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import baseline from "../scripts/agent-context-budget.json";
import { measure, verify } from "../scripts/check-agent-context.mjs";

function project() {
  const root = mkdtempSync(join(tmpdir(), "biliscript-context-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "AGENTS.md"), "验证\r\n");
  return root;
}

it("keeps the repository baseline equal to the measured UTF-8 size", () => {
  expect(measure(process.cwd())).toEqual(baseline);
});

it("rejects a single extra byte, including when the same change raises the limit", () => {
  const root = project();
  const previous = measure(root);
  writeFileSync(join(root, "AGENTS.md"), "验证\n!");
  const actual = measure(root);
  expect(previous.rules).toBe(7);
  expect(() => verify(actual, previous)).toThrow("8 B");
  expect(() => verify(actual, actual, previous)).toThrow("7 B");
});

it("requires the limit to drop with a smaller result", () => {
  const root = project();
  const previous = measure(root);
  writeFileSync(join(root, "AGENTS.md"), "验证");
  expect(() => verify(measure(root), previous)).toThrow("降至 6 B");
});

it("counts unscoped rules and skill metadata without charging scoped guidance or skill bodies", () => {
  const root = project();
  const rules = join(root, ".claude/rules");
  const skill = join(root, ".agents/skills/read");
  mkdirSync(rules, { recursive: true });
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(rules, "base.md"), "a");
  writeFileSync(join(rules, "local.md"), "---\npaths:\n  - 'src/**'\n---\nb");
  writeFileSync(join(skill, "AGENTS.md"), "local");
  const header = "name: read\ndescription: 读取\n  files\n";
  writeFileSync(join(skill, "SKILL.md"), "---\n" + header + "license: MIT\n---\nbody");
  expect(measure(root)).toEqual({ rules: 8, skills: new TextEncoder().encode(header).byteLength });
});
