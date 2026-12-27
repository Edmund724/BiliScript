import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, globSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const read = file => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const bytes = contents => Buffer.byteLength(contents, "utf8");

function frontmatter(text) {
  return /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)?.[1] ?? "";
}

function unscopedSize(text) {
  const paths = /^paths:([^\n]*(?:\n[ \t]*-[ \t]+[^\n]*)*)/m.exec(frontmatter(text))?.[1] ?? "";
  const patterns = paths.replace(/#[^\n]*/g, "").split(/[,\n]/)
    .map(value => value.trim().replace(/^-\s+/, "").replace(/^[[\s'"]+|[\]\s'"]+$/g, ""))
    .filter(Boolean);
  const scoped = patterns.length && patterns.every(pattern => !["*", "**", "**/*", "null", "~"].includes(pattern));
  return scoped ? 0 : bytes(text);
}

function skillSize(file) {
  const header = frontmatter(read(file));
  const fields = header.match(/^(?:name|description):.*(?:\n(?:[ \t].*|(?=\n)))*/gm);
  if (fields?.length !== 2) throw new Error(file + " 缺少可计量的 name 或 description");
  return bytes(fields.join("\n") + "\n");
}

export function measure(root, personal = false) {
  const codex = personal ? process.env.CODEX_HOME || join(root, ".codex") : root;
  const files = [
    join(codex, "AGENTS.md"), join(codex, "AGENTS.override.md"),
    join(root, "CLAUDE.md"), join(root, "CLAUDE.local.md"), join(root, ".claude/CLAUDE.md"),
    join(root, "MEMORY.md")
  ];
  if (personal) {
    const project = process.cwd().replace(/[^a-zA-Z0-9]/g, "-");
    files.push(join(codex, "memories/memory_summary.md"), join(root, ".claude/projects", project, "memory/MEMORY.md"));
  }
  let rules = files.filter(existsSync).reduce((sum, file) => sum + bytes(read(file)), 0);
  for (const file of globSync(".claude/rules/**/*.md", { cwd: root })) {
    rules += unscopedSize(read(join(root, file)));
  }
  const folders = [join(root, ".agents/skills"), join(root, ".claude/skills"), join(personal ? codex : join(root, ".codex"), "skills")];
  const skills = folders.flatMap(cwd => globSync("**/SKILL.md", { cwd }).map(file => join(cwd, file)));
  return { rules, skills: skills.reduce((sum, file) => sum + skillSize(file), 0) };
}

async function catalogBytes(file) {
  const input = createReadStream(file);
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      const { type, payload } = JSON.parse(line);
      if (type === "session_meta" && resolve(payload.cwd) !== process.cwd()) break;
      if (type !== "response_item" || payload.type !== "message") continue;
      if (payload.role === "user") break;
      const catalog = payload.content.find(item => item.text?.startsWith("<skills_instructions>"));
      if (catalog) return bytes(catalog.text.replaceAll("\r\n", "\n"));
    }
  } finally {
    input.destroy();
  }
  throw new Error("请提供从当前仓库根启动的 Codex 新会话 JSONL，需包含技能目录");
}

export function verify(actual, budget, previous = {}) {
  for (const [key, size] of Object.entries(actual)) {
    const limit = budget[key];
    const ceiling = Math.min(limit, previous[key] ?? limit);
    if (!Number.isSafeInteger(limit) || size > ceiling || limit > ceiling) {
      throw new Error(key + " 超出常驻上下文预算，实测 " + size + " B，上限 " + ceiling + " B。请移出按需内容，禁止提高基线。");
    }
    if (size < limit) throw new Error(key + " 已缩小，请将预算从 " + limit + " B 降至 " + size + " B。");
  }
}

function check(root, path, actual, base) {
  const budget = JSON.parse(read(join(root, path)));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  let previous;
  if (base && git("ls-tree", "--name-only", base, "--", path).trim()) {
    previous = JSON.parse(git("show", base + ":" + path));
  }
  console.log(path, actual);
  verify(actual, budget, previous);
}

if (import.meta.main) {
  check(process.cwd(), "scripts/agent-context-budget.json", measure(process.cwd()), process.env.CONTEXT_BASE || "HEAD");
  const session = process.argv[2];
  if (session) {
    const personal = { ...measure(homedir(), true), catalog: await catalogBytes(session) };
    check(join(homedir(), ".agents/skills"), "context-budget.json", personal, "HEAD");
  }
}
