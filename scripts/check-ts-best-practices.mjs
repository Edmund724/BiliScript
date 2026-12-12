import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { API } from "typescript/unstable/sync";
import { SyntaxKind } from "typescript/unstable/ast";
import { skipTrivia } from "typescript/unstable/ast/scanner";

export const RATCHET_FILE_REL = "scripts/ts-best-practices-ratchet.json";
export const RATCHET_METRICS = ["doubleAs", "literalAs", "otherAs", "nonNull"];
export const CONSOLE_ALLOWED_FILES = new Set(["packages/core/src/shared/logging.ts"]);

const TYPE_GUARD_NAME_RE = /^(?:is|has)[A-Z0-9_]/;
const ASSERT_GUARD_NAME_RE = /^assert[A-Z0-9_]/;

function toPosixRel(rootDir, absPath) {
  return path.relative(rootDir, absPath).split(path.sep).join("/");
}

function computeLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function lineNumberAt(lineStarts, pos) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid] <= pos) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return hi + 1;
}

function unwrapParens(node) {
  let current = node;
  while (current && current.kind === SyntaxKind.ParenthesizedExpression) {
    current = current.expression;
  }
  return current;
}

function isAsConstExpression(node) {
  return (
    node.type?.kind === SyntaxKind.TypeReference &&
    node.type.typeName?.kind === SyntaxKind.Identifier &&
    node.type.typeName.text === "const"
  );
}

function isUnknownDoubleCast(node) {
  const inner = unwrapParens(node.expression);
  return Boolean(
    inner &&
      inner.kind === SyntaxKind.AsExpression &&
      inner.type?.kind === SyntaxKind.UnknownKeyword
  );
}

function isLiteralAsCast(node) {
  const inner = unwrapParens(node.expression);
  return Boolean(
    inner &&
      (inner.kind === SyntaxKind.ObjectLiteralExpression ||
        inner.kind === SyntaxKind.ArrayLiteralExpression)
  );
}

function getTypePredicateFunctionName(predicateNode) {
  const fn = predicateNode.parent;
  if (!fn) return null;
  if (
    fn.kind === SyntaxKind.FunctionDeclaration ||
    fn.kind === SyntaxKind.MethodDeclaration
  ) {
    return fn.name?.kind === SyntaxKind.Identifier ? fn.name.text : null;
  }
  if (
    fn.kind === SyntaxKind.ArrowFunction ||
    fn.kind === SyntaxKind.FunctionExpression
  ) {
    if (fn.name?.kind === SyntaxKind.Identifier) {
      return fn.name.text;
    }
    const holder = fn.parent;
    if (
      holder &&
      (holder.kind === SyntaxKind.VariableDeclaration ||
        holder.kind === SyntaxKind.PropertyAssignment ||
        holder.kind === SyntaxKind.PropertyDeclaration) &&
      holder.name?.kind === SyntaxKind.Identifier
    ) {
      return holder.name.text;
    }
  }
  return null;
}

function isUnconditionalTrueTypeGuard(predicateNode) {
  if (predicateNode.assertsModifier) return false;
  const fn = predicateNode.parent;
  const body = fn?.body;
  if (!body) return false;
  const unwrappedBody = unwrapParens(body);
  if (unwrappedBody.kind === SyntaxKind.TrueKeyword) {
    return true;
  }
  if (body.kind === SyntaxKind.Block && body.statements?.length === 1) {
    const stmt = body.statements[0];
    if (stmt.kind === SyntaxKind.ReturnStatement && stmt.expression) {
      return unwrapParens(stmt.expression).kind === SyntaxKind.TrueKeyword;
    }
  }
  return false;
}

function isConsoleCall(callNode) {
  const callee = callNode.expression;
  if (!callee) return false;
  if (
    callee.kind === SyntaxKind.PropertyAccessExpression &&
    callee.expression?.kind === SyntaxKind.Identifier &&
    callee.expression.text === "console"
  ) {
    return callee.name?.text ?? "property";
  }
  if (
    callee.kind === SyntaxKind.ElementAccessExpression &&
    callee.expression?.kind === SyntaxKind.Identifier &&
    callee.expression.text === "console"
  ) {
    return "computed";
  }
  return false;
}

function containsNeverKeyword(node) {
  let found = false;
  const walk = (child) => {
    if (found) return;
    if (child.kind === SyntaxKind.NeverKeyword) {
      found = true;
      return;
    }
    child.forEachChild(walk);
  };
  walk(node);
  return found;
}

function literalKey(value) {
  return `${typeof value}:${String(value)}`;
}

function createHasBrandChecker(checker) {
  const cache = new Map();
  const hasBrand = (type) => {
    if (!type) return false;
    if (cache.has(type.id)) return cache.get(type.id);
    cache.set(type.id, false);
    if (checker.getPropertyOfType(type, "__brand")) {
      cache.set(type.id, true);
      return true;
    }
    if (type.isUnionType() || type.isIntersectionType()) {
      const result = type.getTypes().some(hasBrand);
      cache.set(type.id, result);
      return result;
    }
    return false;
  };
  return hasBrand;
}

function checkUnionSwitchExhaustiveness(switchNode, checker) {
  const exprType = checker.getTypeAtLocation(switchNode.expression);
  if (!exprType || !exprType.isUnionType()) return null;
  const members = exprType.getTypes();
  if (members.length < 2 || !members.every((member) => member.isLiteralType())) {
    return null;
  }

  const clauses = switchNode.caseBlock?.clauses ?? [];
  const defaultClause = clauses.find((c) => c.kind === SyntaxKind.DefaultClause);
  const covered = new Set();
  for (const clause of clauses) {
    if (clause.kind !== SyntaxKind.CaseClause) continue;
    const caseType = checker.getTypeAtLocation(clause.expression);
    if (caseType && caseType.isLiteralType()) {
      covered.add(literalKey(caseType.value));
    }
  }

  const missing = members
    .filter((member) => !covered.has(literalKey(member.value)))
    .map((member) => JSON.stringify(member.value));

  if (!defaultClause) {
    if (missing.length > 0) {
      return `missing literal union case(s) ${missing.join(", ")} and exhaustive default never check`;
    }
    return "literal union switch is missing a default branch with a never exhaustiveness assertion";
  }

  if (missing.length > 0) {
    return `literal union switch does not cover ${missing.join(", ")} before default`;
  }

  if (!containsNeverKeyword(defaultClause)) {
    return "literal union switch default branch must include a never exhaustiveness assertion";
  }

  return null;
}

function normalizeRatchetCounts(countsByFile) {
  const out = {};
  for (const file of Object.keys(countsByFile).sort()) {
    const raw = countsByFile[file];
    const entry = {};
    for (const metric of RATCHET_METRICS) {
      const value = raw?.[metric] ?? 0;
      if (value > 0) entry[metric] = value;
    }
    if (Object.keys(entry).length > 0) {
      out[file] = entry;
    }
  }
  return out;
}

export function loadRatchetBaseline(rootDir = process.cwd(), ratchetPath = path.join(rootDir, RATCHET_FILE_REL)) {
  if (!fs.existsSync(ratchetPath)) return {};
  return JSON.parse(fs.readFileSync(ratchetPath, "utf8"));
}

export function diffRatchetCounts(actualByFile, baselineByFile) {
  const violations = [];
  const allFiles = new Set([
    ...Object.keys(actualByFile),
    ...Object.keys(baselineByFile)
  ]);

  for (const file of [...allFiles].sort()) {
    const actual = actualByFile[file] ?? {};
    const baseline = baselineByFile[file] ?? {};
    for (const metric of RATCHET_METRICS) {
      const actualCount = actual[metric] ?? 0;
      const baselineCount = baseline[metric] ?? 0;
      if (actualCount > baselineCount) {
        violations.push({
          file,
          line: 1,
          rule: `ratchet-exceeded:${metric}`,
          message: `${metric} increased from baseline ${baselineCount} to ${actualCount}`
        });
      } else if (actualCount < baselineCount) {
        violations.push({
          file,
          line: 1,
          rule: `ratchet-stale:${metric}`,
          message: `${metric} decreased from baseline ${baselineCount} to ${actualCount}; tighten ${RATCHET_FILE_REL}`
        });
      }
    }
  }

  return violations;
}

export function checkTsBestPractices(options = {}) {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const tsconfigPath = path.resolve(rootDir, options.tsconfigPath ?? "tsconfig.json");
  const ratchet =
    options.ratchet !== undefined
      ? options.ratchet
      : loadRatchetBaseline(rootDir);
  const enforceRatchet = options.enforceRatchet !== false;

  const api = new API();
  let snap;
  try {
    snap = api.updateSnapshot({ openProject: tsconfigPath });
    const project = snap.getProject(tsconfigPath);
    if (!project) {
      throw new Error(`Unable to load TypeScript project: ${tsconfigPath}`);
    }
    const { program, checker } = project;
    const hasBrand = createHasBrandChecker(checker);
    const rootPrefix = rootDir + path.sep;
    const fileNames = program
      .getSourceFileNames()
      .filter((fileName) => {
        const resolved = path.resolve(fileName);
        if (!resolved.startsWith(rootPrefix)) return false;
        const rel = toPosixRel(rootDir, resolved);
        if (rel.startsWith("node_modules/") || rel.includes("/node_modules/")) return false;
        if (rel.endsWith(".d.ts") || rel.endsWith(".generated.ts")) return false;
        return true;
      })
      .sort();

    const violations = [];
    const actualCountsByFile = {};

    for (const fileName of fileNames) {
      const rel = toPosixRel(rootDir, path.resolve(fileName));
      const sf = program.getSourceFile(fileName);
      if (!sf) continue;
      const isShipped =
        rel.startsWith("apps/extension/src/") || rel.startsWith("packages/core/src/") || rel.startsWith("packages/reader/src/");
      const lineStarts = computeLineStarts(sf.text);
      const lineOf = (node) => lineNumberAt(lineStarts, skipTrivia(sf.text, node.pos));
      const fileCounts = { doubleAs: 0, literalAs: 0, otherAs: 0, nonNull: 0 };

      const visit = (node) => {
        if (node.kind === SyntaxKind.AnyKeyword) {
          violations.push({
            file: rel,
            line: lineOf(node),
            rule: "no-explicit-any",
            message: "use unknown instead of explicit any"
          });
          return;
        }

        if (node.kind === SyntaxKind.TypeAssertionExpression) {
          violations.push({
            file: rel,
            line: lineOf(node),
            rule: "no-angle-bracket-assertion",
            message: "angle-bracket type assertion is disallowed"
          });
          node.forEachChild(visit);
          return;
        }

        if (isShipped && node.kind === SyntaxKind.AsExpression) {
          if (!isAsConstExpression(node)) {
            const targetType = checker.getTypeFromTypeNode(node.type);
            if (hasBrand(targetType)) {
              violations.push({
                file: rel,
                line: lineOf(node),
                rule: "no-brand-cast",
                message: "branded types must come from a verifying type guard, never from an as cast"
              });
            }

            if (isUnknownDoubleCast(node)) {
              fileCounts.doubleAs += 1;
              const inner = unwrapParens(node.expression);
              visit(inner.expression);
              visit(node.type);
              return;
            }

            if (isLiteralAsCast(node)) {
              fileCounts.literalAs += 1;
            } else {
              fileCounts.otherAs += 1;
            }
          }
          node.forEachChild(visit);
          return;
        }

        if (isShipped && node.kind === SyntaxKind.NonNullExpression) {
          fileCounts.nonNull += 1;
          node.forEachChild(visit);
          return;
        }

        if (isShipped && !CONSOLE_ALLOWED_FILES.has(rel) && node.kind === SyntaxKind.CallExpression) {
          const consoleMethod = isConsoleCall(node);
          if (consoleMethod) {
            violations.push({
              file: rel,
              line: lineOf(node),
              rule: "no-console-in-shipped",
              message: `console.${consoleMethod}() is disallowed in shipped code; use packages/core/src/shared/logging.ts`
            });
          }
        }

        if (isShipped && node.kind === SyntaxKind.TypePredicate) {
          const fnName = getTypePredicateFunctionName(node);
          if (fnName) {
            const pattern = node.assertsModifier ? ASSERT_GUARD_NAME_RE : TYPE_GUARD_NAME_RE;
            if (!pattern.test(fnName)) {
              violations.push({
                file: rel,
                line: lineOf(node),
                rule: "type-guard-naming",
                message: node.assertsModifier
                  ? `assertion guard "${fnName}" must start with assert`
                  : `type guard "${fnName}" must start with is or has`
              });
            }
          }
          if (isUnconditionalTrueTypeGuard(node)) {
            violations.push({
              file: rel,
              line: lineOf(node),
              rule: "no-lying-trivial-type-guard",
              message: "type guard unconditionally returns true without verifying its claim"
            });
          }
        }

        if (isShipped && node.kind === SyntaxKind.SwitchStatement) {
          const exhaustivenessError = checkUnionSwitchExhaustiveness(node, checker);
          if (exhaustivenessError) {
            violations.push({
              file: rel,
              line: lineOf(node),
              rule: "exhaustive-union-switch",
              message: exhaustivenessError
            });
          }
        }

        node.forEachChild(visit);
      };

      visit(sf);
      if (isShipped) {
        actualCountsByFile[rel] = fileCounts;
      }
    }

    const normalizedCounts = normalizeRatchetCounts(actualCountsByFile);
    if (enforceRatchet) {
      violations.push(...diffRatchetCounts(normalizedCounts, ratchet));
    }

    return {
      filesChecked: fileNames.length,
      violations,
      ratchetCounts: normalizedCounts
    };
  } finally {
    if (snap) snap.dispose();
    api.close();
  }
}

const isCli =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  const writeRatchet = process.argv.includes("--write-ratchet");
  if (writeRatchet) {
    const { filesChecked, violations, ratchetCounts } = checkTsBestPractices({
      enforceRatchet: false
    });
    if (violations.length > 0) {
      for (const v of violations) {
        console.error(`${v.file}:${v.line}: [${v.rule}] ${v.message}`);
      }
      console.error(`Cannot write ratchet with ${violations.length} rule violation(s).`);
      process.exit(1);
    }
    const targetPath = path.resolve(process.cwd(), RATCHET_FILE_REL);
    fs.writeFileSync(targetPath, JSON.stringify(ratchetCounts, null, 2) + "\n", "utf8");
    const totals = Object.fromEntries(RATCHET_METRICS.map((m) => [m, 0]));
    for (const entry of Object.values(ratchetCounts)) {
      for (const m of RATCHET_METRICS) totals[m] += entry[m] ?? 0;
    }
    console.log(
      `Wrote ${RATCHET_FILE_REL} across ${filesChecked} files (${Object.keys(ratchetCounts).length} files with baseline): ${JSON.stringify(totals)}`
    );
    process.exit(0);
  }

  const { filesChecked, violations } = checkTsBestPractices();
  if (violations.length > 0) {
    for (const v of violations) {
      console.error(`${v.file}:${v.line}: [${v.rule}] ${v.message}`);
    }
    console.error(`Found ${violations.length} TypeScript best-practice violation(s) across ${filesChecked} files.`);
    process.exit(1);
  }
  console.log(`Zero TypeScript best-practice violations across ${filesChecked} files.`);
}
