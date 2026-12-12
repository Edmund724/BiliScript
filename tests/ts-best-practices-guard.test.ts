import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkTsBestPractices,
  CONSOLE_ALLOWED_FILES,
  diffRatchetCounts,
  RATCHET_METRICS,
  type RatchetCountsByFile
} from "../scripts/check-ts-best-practices.mjs";

const tempRoots: string[] = [];

function createFixtureProject(files: Record<string, string>): string {
  const rootDir = fs.mkdtempSync(path.resolve(os.tmpdir(), "biliscript-ts-bp-"));
  tempRoots.push(rootDir);
  const tsconfig = {
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "bundler",
      strict: true,
      noEmit: true,
      skipLibCheck: true
    },
    include: ["apps/extension/src/**/*.ts", "packages/core/src/**/*.ts", "tests/**/*.ts", "eval/**/*.ts"]
  };
  fs.writeFileSync(path.resolve(rootDir, "tsconfig.json"), JSON.stringify(tsconfig, null, 2), "utf8");
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.resolve(rootDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }
  return rootDir;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("typescript-best-practices guard", () => {
  it(
    "reports zero violations and exact ratchet baseline across the repository",
    { timeout: 20000 },
    () => {
      expect(CONSOLE_ALLOWED_FILES.has("apps/extension/src/shared/logging.ts")).toBe(true);
      expect(RATCHET_METRICS).toEqual(["doubleAs", "literalAs", "otherAs", "nonNull"]);
      const result = checkTsBestPractices({ rootDir: process.cwd() });
      expect(result.filesChecked).toBeGreaterThan(500);
      expect(result.violations).toEqual([]);
    }
  );

  it("blocks explicit any and angle-bracket assertions across both extension and tests", () => {
    const rootDir = createFixtureProject({
      "apps/extension/src/bad-any.ts": [
        "export function parse(input: any): number {",
        "  const n = <number>input;",
        "  return n;",
        "}"
      ].join("\n"),
      "tests/bad-any.test.ts": [
        "export const leaked: any = 1;",
        "export const cast = <string>(leaked as unknown);"
      ].join("\n")
    });

    const result = checkTsBestPractices({ rootDir, enforceRatchet: false });
    expect(result.violations.map((v) => ({ file: v.file, line: v.line, rule: v.rule }))).toEqual([
      { file: "apps/extension/src/bad-any.ts", line: 1, rule: "no-explicit-any" },
      { file: "apps/extension/src/bad-any.ts", line: 2, rule: "no-angle-bracket-assertion" },
      { file: "tests/bad-any.test.ts", line: 1, rule: "no-explicit-any" },
      { file: "tests/bad-any.test.ts", line: 2, rule: "no-angle-bracket-assertion" }
    ]);
  });

  it("blocks direct as casts to branded types while allowing verifying type guards", () => {
    const rootDir = createFixtureProject({
      "apps/extension/src/brand-sample.ts": [
        "type Brand<T, Name extends string> = T & { readonly __brand: Name };",
        "type UserId = Brand<string, 'UserId'>;",
        "export function isUserId(v: unknown): v is UserId {",
        "  return typeof v === 'string' && v.length > 0;",
        "}",
        "export function parseOk(raw: unknown): UserId | null {",
        "  return isUserId(raw) ? raw : null;",
        "}",
        "export function parseBad(raw: string): UserId {",
        "  return raw as UserId;",
        "}",
        "export function parseBadUnion(raw: string | null): UserId | null {",
        "  return raw as UserId | null;",
        "}"
      ].join("\n")
    });

    const result = checkTsBestPractices({ rootDir, enforceRatchet: false });
    expect(result.violations.map((v) => ({ file: v.file, line: v.line, rule: v.rule }))).toEqual([
      { file: "apps/extension/src/brand-sample.ts", line: 10, rule: "no-brand-cast" },
      { file: "apps/extension/src/brand-sample.ts", line: 13, rule: "no-brand-cast" }
    ]);
  });

  it("blocks console calls in shipped extension and core code outside apps/extension/src/shared/logging.ts", () => {
    const rootDir = createFixtureProject({
      "apps/extension/src/shared/logging.ts": [
        "export function logInfo(msg: string): void {",
        "  console.info(msg);",
        "}"
      ].join("\n"),
      "apps/extension/src/feature.ts": [
        "export function run(): void {",
        "  console.log('bad');",
        "  console.warn('also bad');",
        "  console['error']('computed bad');",
        "}"
      ].join("\n"),
      "packages/core/src/core-feature.ts": [
        "export function runCore(): void {",
        "  console.warn('core bad');",
        "}"
      ].join("\n"),
      "tests/feature.test.ts": [
        "export function debugTest(): void {",
        "  console.log('allowed in tests');",
        "}"
      ].join("\n")
    });

    const result = checkTsBestPractices({ rootDir, enforceRatchet: false });
    expect(result.violations.map((v) => ({ file: v.file, line: v.line, rule: v.rule }))).toEqual([
      { file: "apps/extension/src/feature.ts", line: 2, rule: "no-console-in-shipped" },
      { file: "apps/extension/src/feature.ts", line: 3, rule: "no-console-in-shipped" },
      { file: "apps/extension/src/feature.ts", line: 4, rule: "no-console-in-shipped" },
      { file: "packages/core/src/core-feature.ts", line: 2, rule: "no-console-in-shipped" }
    ]);
  });

  it("enforces type guard naming and blocks unconditional true lying guards", () => {
    const rootDir = createFixtureProject({
      "apps/extension/src/guards.ts": [
        "interface Item { id: string }",
        "export function isItem(v: unknown): v is Item {",
        "  return typeof v === 'object' && v !== null && 'id' in v;",
        "}",
        "export const hasId = (v: unknown): v is Item => typeof v === 'object' && v !== null && 'id' in v;",
        "export function assertItem(v: unknown): asserts v is Item {",
        "  if (!isItem(v)) throw new Error('invalid');",
        "}",
        "export function checkItem(v: unknown): v is Item {",
        "  return typeof v === 'object' && v !== null && 'id' in v;",
        "}",
        "export function verifyItem(v: unknown): asserts v is Item {",
        "  if (!isItem(v)) throw new Error('invalid');",
        "}",
        "export const isAlwaysItem = (_v: unknown): _v is Item => true;",
        "export function isLyingItem(_v: unknown): _v is Item {",
        "  return true;",
        "}"
      ].join("\n")
    });

    const result = checkTsBestPractices({ rootDir, enforceRatchet: false });
    expect(result.violations.map((v) => ({ file: v.file, line: v.line, rule: v.rule }))).toEqual([
      { file: "apps/extension/src/guards.ts", line: 9, rule: "type-guard-naming" },
      { file: "apps/extension/src/guards.ts", line: 12, rule: "type-guard-naming" },
      { file: "apps/extension/src/guards.ts", line: 15, rule: "no-lying-trivial-type-guard" },
      { file: "apps/extension/src/guards.ts", line: 16, rule: "no-lying-trivial-type-guard" }
    ]);
  });

  it("enforces exhaustive switch handling with never check on literal unions while ignoring wide string switches", () => {
    const rootDir = createFixtureProject({
      "apps/extension/src/switches.ts": [
        "type Mode = 'a' | 'b';",
        "export function good(m: Mode): number {",
        "  switch (m) {",
        "    case 'a': return 1;",
        "    case 'b': return 2;",
        "    default: {",
        "      const _exhaustive: never = m;",
        "      return _exhaustive;",
        "    }",
        "  }",
        "}",
        "export function wideString(s: string): number {",
        "  switch (s) {",
        "    case 'a': return 1;",
        "    default: return 0;",
        "  }",
        "}",
        "export function missingDefault(m: Mode): number {",
        "  switch (m) {",
        "    case 'a': return 1;",
        "    case 'b': return 2;",
        "  }",
        "}",
        "export function missingCase(m: Mode): number {",
        "  switch (m) {",
        "    case 'a': return 1;",
        "    default: return 0;",
        "  }",
        "}",
        "export function missingNever(m: Mode): number {",
        "  switch (m) {",
        "    case 'a': return 1;",
        "    case 'b': return 2;",
        "    default: return 0;",
        "  }",
        "}"
      ].join("\n")
    });

    const result = checkTsBestPractices({ rootDir, enforceRatchet: false });
    expect(result.violations.map((v) => ({ file: v.file, line: v.line, rule: v.rule }))).toEqual([
      { file: "apps/extension/src/switches.ts", line: 19, rule: "exhaustive-union-switch" },
      { file: "apps/extension/src/switches.ts", line: 25, rule: "exhaustive-union-switch" },
      { file: "apps/extension/src/switches.ts", line: 31, rule: "exhaustive-union-switch" }
    ]);
  });

  it("counts mutually exclusive ratchet buckets without double-counting as unknown as and enforces bidirectional ratchet bounds", () => {
    const rootDir = createFixtureProject({
      "apps/extension/src/ratchet-sample.ts": [
        "interface Box { a: number }",
        "export const safeConst = { a: 1 } as const;",
        "export const safeSatisfies = { a: 1 } satisfies Box;",
        "export const doubleCast = ('x' as unknown) as Box;",
        "export const literalCast = { a: 1 } as Box;",
        "export const arrayLiteralCast = [1] as number[];",
        "export function otherCast(v: unknown): Box {",
        "  return v as Box;",
        "}",
        "export function nonNullAccess(v: Box | null): number {",
        "  return v!.a;",
        "}"
      ].join("\n"),
      "tests/ratchet-ignored.test.ts": [
        "interface Box { a: number }",
        "export const testCast = ('x' as unknown as Box)!;"
      ].join("\n")
    });

    const result = checkTsBestPractices({ rootDir, enforceRatchet: false });
    expect(result.violations).toEqual([]);
    expect(result.ratchetCounts).toEqual({
      "apps/extension/src/ratchet-sample.ts": {
        doubleAs: 1,
        literalAs: 2,
        otherAs: 1,
        nonNull: 1
      }
    });

    const baseline: RatchetCountsByFile = {
      "apps/extension/src/ratchet-sample.ts": {
        doubleAs: 1,
        literalAs: 1,
        otherAs: 2,
        nonNull: 1
      },
      "apps/extension/src/cleaned-up.ts": {
        nonNull: 1
      }
    };
    const diff = diffRatchetCounts(result.ratchetCounts, baseline);
    expect(diff.map((v) => ({ file: v.file, rule: v.rule }))).toEqual([
      { file: "apps/extension/src/cleaned-up.ts", rule: "ratchet-stale:nonNull" },
      { file: "apps/extension/src/ratchet-sample.ts", rule: "ratchet-exceeded:literalAs" },
      { file: "apps/extension/src/ratchet-sample.ts", rule: "ratchet-stale:otherAs" }
    ]);
  });
});
