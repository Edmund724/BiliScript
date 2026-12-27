import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, globSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const read = file => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const bytes = contents => Buffer.byteLength(contents, "utf8");

function samePath(left, right) {
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function frontmatter(text) {
  return /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)?.[1] ?? "";
}

function isUnscopedPattern(pattern) {
  if (/^(?:null|~|true|false)$/i.test(pattern)) return true;
  const normalized = pattern.replace(/^(?:\.\/)+/, "");
  return !normalized || normalized === "." || /^(?:\*+\/)*\*+$/.test(normalized);
}

export function unscopedSize(text) {
  const raw = /^paths:[ \t]*([^\n]*(?:\n[ \t]+[^\n]*)*)/m.exec(frontmatter(text))?.[1] ?? "";
  const patterns = raw
    .replace(/#[^\n]*/g, "")
    .split(/[,\n]/)
    .map(value => value.trim().replace(/^-\s+/, "").replace(/^[[\s'"]+|[\]\s'"]+$/g, ""))
    .filter(Boolean);
  const scoped = patterns.length > 0 && patterns.every(pattern => !isUnscopedPattern(pattern));
  return scoped ? 0 : bytes(text);
}

export function skillSize(file) {
  const header = frontmatter(read(file));
  const fields = header.match(/^(?:name|description):.*(?:\n(?![A-Za-z0-9_-]+:|#).*)*$/gm);
  const keys = fields?.map(field => field.slice(0, field.indexOf(":"))) ?? [];
  if (keys.length !== 2 || !keys.includes("name") || !keys.includes("description")) {
    throw new Error(`${file} frontmatter 须同时包含单次声明的 name 与 description`);
  }
  return bytes(fields.join("\n") + "\n");
}

export function measure(root, personal = false, projectDir = root) {
  const codex = personal ? process.env.CODEX_HOME || join(root, ".codex") : root;
  const files = [
    join(codex, "AGENTS.md"),
    join(codex, "AGENTS.override.md"),
    join(root, "CLAUDE.md"),
    join(root, "CLAUDE.local.md"),
    join(root, ".claude/CLAUDE.md"),
    join(root, "MEMORY.md")
  ];
  if (personal) {
    const project = resolve(projectDir).replace(/[^a-zA-Z0-9]/g, "-");
    files.push(join(codex, "memories/memory_summary.md"), join(root, ".claude/projects", project, "memory/MEMORY.md"));
  }
  let rules = files.filter(existsSync).reduce((sum, file) => sum + bytes(read(file)), 0);
  for (const file of globSync(".claude/rules/**/*.md", { cwd: root })) {
    rules += unscopedSize(read(join(root, file)));
  }
  const folders = [
    join(root, ".agents/skills"),
    join(root, ".claude/skills"),
    join(personal ? codex : join(root, ".codex"), "skills")
  ];
  const skills = folders.flatMap(cwd => globSync("**/SKILL.md", { cwd }).map(file => join(cwd, file)));
  return { rules, skills: skills.reduce((sum, file) => sum + skillSize(file), 0) };
}

export async function catalogBytes(file, projectDir = process.cwd()) {
  const input = createReadStream(file);
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      const { type, payload } = JSON.parse(line);
      if (type === "session_meta" && !samePath(payload.cwd, projectDir)) {
        throw new Error(`会话工作目录 ${payload.cwd} 与目标仓库 ${resolve(projectDir)} 不一致，请提供从仓库根启动的 Codex 新会话 JSONL`);
      }
      if (type !== "response_item" || payload.type !== "message") continue;
      if (payload.role === "user") break;
      const catalog = payload.content.find(item => item.text?.startsWith("<skills_instructions>"));
      if (catalog) return bytes(catalog.text.replaceAll("\r\n", "\n"));
    }
  } finally {
    input.destroy();
  }
  throw new Error(`会话 ${file} 未包含 <skills_instructions> 技能目录，请提供 Codex 新会话 JSONL`);
}

export function verify(actual, budget, previous = {}) {
  for (const [key, size] of Object.entries(actual)) {
    const limit = budget[key];
    if (!Number.isSafeInteger(limit) || limit < 0) {
      throw new Error(`${key} 缺少有效非负整数预算（当前 ${String(limit)}），请在预算文件中配置字节上限。`);
    }
    const previousLimit = previous[key];
    if (previousLimit !== undefined && (!Number.isSafeInteger(previousLimit) || limit > previousLimit)) {
      throw new Error(`${key} 预算从基线 ${String(previousLimit)} B 上调至 ${limit} B；常驻上下文预算只降不升，请恢复基线并移出按需内容。`);
    }
    const ceiling = previousLimit === undefined ? limit : Math.min(limit, previousLimit);
    if (size > ceiling) {
      throw new Error(`${key} 超出常驻上下文预算：实测 ${size} B，上限 ${ceiling} B。请将按需内容移入嵌套指南、限域规则或技能 references/。`);
    }
    if (size < limit) {
      throw new Error(`${key} 已缩小至 ${size} B，请同步将预算从 ${limit} B 降至 ${size} B。`);
    }
  }
}

export function check(root, path, actual, base) {
  const budget = JSON.parse(read(join(root, path)));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  let previous;
  if (base && git("ls-tree", "--name-only", base, "--", path).trim()) {
    previous = JSON.parse(git("show", base + ":" + path));
  }
  verify(actual, budget, previous);
  return actual;
}

if (import.meta.main) {
  const repoRoot = process.cwd();
  const repoActual = check(repoRoot, "scripts/agent-context-budget.json", measure(repoRoot), process.env.CONTEXT_BASE || "HEAD");
  console.log("scripts/agent-context-budget.json", repoActual);
  const session = process.argv[2];
  if (session) {
    const personal = { ...measure(homedir(), true, repoRoot), catalog: await catalogBytes(session, repoRoot) };
    check(join(homedir(), ".agents/skills"), "context-budget.json", personal, "HEAD");
    console.log("context-budget.json", personal);
  }
}
