import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import baseline from "../scripts/agent-context-budget.json";
import { catalogBytes, check, measure, skillSize, unscopedSize, verify } from "../scripts/check-agent-context.mjs";

function project() {
  const root = mkdtempSync(join(tmpdir(), "biliscript-context-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "AGENTS.md"), "验证\r\n");
  return root;
}

it("keeps the repository baseline equal to measured UTF-8 size and within git base ceiling", () => {
  const root = process.cwd();
  const actual = measure(root);
  expect(actual).toEqual(baseline);
  expect(check(root, "scripts/agent-context-budget.json", actual, process.env.CONTEXT_BASE || "HEAD")).toEqual(baseline);
});

it("rejects extra bytes, raised baselines, cross-key offsets and missing budget fields distinctly", () => {
  const root = project();
  const previous = measure(root);
  writeFileSync(join(root, "AGENTS.md"), "验证\n!");
  const actual = measure(root);
  expect(previous.rules).toBe(7);
  expect(() => verify(actual, previous)).toThrow("实测 8 B，上限 7 B");
  expect(() => verify(actual, actual, previous)).toThrow("从基线 7 B 上调至 8 B");
  expect(() => verify({ rules: 8, skills: 0 }, { rules: 8, skills: 0 }, { rules: 7, skills: 10 })).toThrow("从基线 7 B 上调至 8 B");
  expect(() => verify({ rules: 7, catalog: 10 }, { rules: 7 })).toThrow("catalog 缺少有效非负整数预算");
});

it("requires the limit to drop with a smaller result", () => {
  const root = project();
  const previous = measure(root);
  writeFileSync(join(root, "AGENTS.md"), "验证");
  expect(() => verify(measure(root), previous)).toThrow("降至 6 B");
});

it("counts unscoped rules and skill metadata while handling multiline YAML and wildcard traps", () => {
  const root = project();
  const rules = join(root, ".claude/rules");
  const skill = join(root, ".agents/skills/read");
  mkdirSync(rules, { recursive: true });
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(rules, "base.md"), "a");
  writeFileSync(join(rules, "local.md"), "---\npaths:\n  - 'src/**'\n---\nb");
  writeFileSync(join(rules, "flow-local.md"), '---\npaths: [\n  "packages/**"\n]\n---\nc');
  writeFileSync(join(rules, "wildcard.md"), "---\npaths: './**'\n---\nd");
  writeFileSync(join(skill, "AGENTS.md"), "local");
  const header = "name: read\ndescription: 读取\n  files\n";
  writeFileSync(join(skill, "SKILL.md"), "---\n" + header + "license: MIT\n---\nbody");

  expect(unscopedSize("---\npaths: false\n---\nx")).toBeGreaterThan(0);
  expect(unscopedSize("---\npaths: '**/**'\n---\nx")).toBeGreaterThan(0);
  expect(measure(root)).toEqual({
    rules: 8 + new TextEncoder().encode("---\npaths: './**'\n---\nd").byteLength,
    skills: new TextEncoder().encode(header).byteLength
  });

  const brokenSkill = join(root, "broken-skill.md");
  writeFileSync(brokenSkill, "---\nname: only-name\n---\nbody");
  expect(() => skillSize(brokenSkill)).toThrow("name 与 description");
});

it("matches Codex session cwd case-insensitively on Windows and extracts catalog size", async () => {
  const root = project();
  const session = join(root, "session.jsonl");
  const catalog = "<skills_instructions>\n- demo\n</skills_instructions>";
  const lines = [
    JSON.stringify({ type: "session_meta", payload: { cwd: root.toUpperCase() } }),
    JSON.stringify({
      type: "response_item",
      payload: { type: "message", role: "developer", content: [{ text: catalog }] }
    })
  ];
  writeFileSync(session, lines.join("\n") + "\n");
  const expectedBytes = new TextEncoder().encode(catalog).byteLength;
  if (sep === "\\") {
    await expect(catalogBytes(session, root.toLowerCase())).resolves.toBe(expectedBytes);
  } else {
    await expect(catalogBytes(session, root.toUpperCase())).resolves.toBe(expectedBytes);
  }
  await expect(catalogBytes(session, join(root, "other"))).rejects.toThrow("不一致");
});
