import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { API } from "typescript/unstable/sync";
import {
  SyntaxKind,
  type BindingName,
  type Identifier,
  type Node,
  type NodeArray,
  type SourceFile,
  type Statement
} from "typescript/unstable/ast";
import * as tsIs from "typescript/unstable/ast/is";
import { describe, expect, it } from "vitest";

const EXTENSION_ROOT = join(process.cwd(), "apps", "extension", "src");
const CORE_ROOT = join(process.cwd(), "packages", "core", "src");

const LAYERS = [
  "shared",
  "core",
  "agent-bridge",
  "ai",
  "asr",
  "bilibili",
  "chat",
  "live",
  "notes",
  "reader",
  "screenshot",
  "search",
  "side-panel",
  "subtitle",
  "ui",
  "youtube",
  "host-adapters",
  "entry"
];

const HOST_ADAPTER_ALLOWED_TARGET_LAYERS = new Set(["host-adapters", "shared"]);
const HOST_ADAPTER_ALLOWED_LEAF_MODULES = new Set(["ai/sw-keepalive"]);
const HOST_ADAPTER_FORBIDDEN_IMPORTERS = new Set(["shared", "ai"]);

const GENERATED_DIRS = new Set(["icons"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (GENERATED_DIRS.has(name)) continue;
      walk(full, out);
      continue;
    }
    if (/\.d\.ts$/.test(name)) continue;
    if (/\.(ts|js)$/.test(name)) out.push(full);
  }
  return out;
}

interface ImportEdge {
  importer: string;
  spec: string;
  target: string;
  typeOnly: boolean;
  dynamic: boolean;
}

const STATIC_RE = /(?:^|\n)[ \t]*(?:import|export)\s+([^;]*?)\s+from\s*["'](\.[^"']+)["']/g;
const SIDE_EFFECT_RE = /(?:^|\n)[ \t]*import\s*["'](\.[^"']+)["']/g;
const DYNAMIC_RE = /\bimport\s*\(\s*["'](\.[^"']+)["']\s*\)/g;

function collectEdges(file: string): ImportEdge[] {
  const source = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const edges: ImportEdge[] = [];

  for (const match of source.matchAll(STATIC_RE)) {
    const clause = match[1];
    edges.push({
      importer: file,
      spec: match[2],
      target: resolve(dirname(file), match[2]),
      typeOnly: /^\s*type\b/.test(clause) || /^\{\s*type\s/.test(clause),
      dynamic: false
    });
  }

  for (const match of source.matchAll(DYNAMIC_RE)) {
    edges.push({
      importer: file,
      spec: match[1],
      target: resolve(dirname(file), match[1]),
      typeOnly: false,
      dynamic: true
    });
  }

  for (const match of source.matchAll(SIDE_EFFECT_RE)) {
    edges.push({
      importer: file,
      spec: match[1],
      target: resolve(dirname(file), match[1]),
      typeOnly: false,
      dynamic: false
    });
  }

  return edges;
}

function layerOf(file: string): string {
  return relative(EXTENSION_ROOT, file).split(sep)[0];
}

function normalizedModuleId(file: string): string {
  return relative(EXTENSION_ROOT, file)
    .split(sep)
    .join("/")
    .replace(/\.(ts|js)$/, "");
}

const FORBIDDEN_HOST_GLOBALS = new Set(["chrome", "window", "document"]);
const READER_ROOT = join(process.cwd(), "packages", "reader", "src");

function packageImports(sf: SourceFile): string[] {
  const specs: string[] = [];
  function add(node: Node | undefined): void {
    if (node && tsIs.isStringLiteralLikeNode(node)) specs.push(node.text);
  }
  function visit(node: Node): void {
    if (tsIs.isImportDeclaration(node) || tsIs.isExportDeclaration(node)) add(node.moduleSpecifier);
    if (tsIs.isExternalModuleReference(node)) add(node.expression);
    if (tsIs.isImportTypeNode(node) && tsIs.isLiteralTypeNode(node.argument)) add(node.argument.literal);
    if (tsIs.isCallExpression(node) && (node.expression.kind === SyntaxKind.ImportKeyword ||
        (tsIs.isIdentifier(node.expression) && node.expression.text === "require"))) {
      add(node.arguments[0]);
    }
    node.forEachChild(visit);
  }
  visit(sf);
  return specs;
}

function allowedImport(root: string, file: string, spec: string): boolean {
  if (spec.startsWith(".")) return resolve(dirname(file), spec).startsWith(root + sep);
  if (spec.split("/").includes("..")) return false;
  if (/^@biliscript\/core(?:\/|$)/.test(spec)) return true;
  return root === READER_ROOT && (/^@biliscript\/reader(?:\/|$)/.test(spec) || spec === "katex" || spec === "mermaid");
}

function collectBindingNames(name: BindingName | undefined, out: Set<string>): void {
  if (!name) return;
  if (tsIs.isIdentifier(name)) {
    out.add(name.text);
    return;
  }
  for (const el of name.elements) {
    if (tsIs.isBindingElement(el)) {
      collectBindingNames(el.name, out);
    }
  }
}

function collectStatementDeclarations(statements: NodeArray<Statement>, out: Set<string>): void {
  for (const stmt of statements) {
    if (tsIs.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        collectBindingNames(decl.name, out);
      }
    } else if (tsIs.isFunctionDeclaration(stmt) && stmt.name) {
      out.add(stmt.name.text);
    } else if (tsIs.isClassDeclaration(stmt) && stmt.name) {
      out.add(stmt.name.text);
    } else if (tsIs.isEnumDeclaration(stmt)) {
      out.add(stmt.name.text);
    } else if (
      tsIs.isImportDeclaration(stmt) &&
      stmt.importClause &&
      stmt.importClause.phaseModifier !== SyntaxKind.TypeKeyword
    ) {
      if (stmt.importClause.name) {
        out.add(stmt.importClause.name.text);
      }
      const bindings = stmt.importClause.namedBindings;
      if (bindings && tsIs.isNamespaceImport(bindings)) {
        out.add(bindings.name.text);
      } else if (bindings && tsIs.isNamedImports(bindings)) {
        for (const spec of bindings.elements) {
          if (!spec.isTypeOnly) {
            out.add(spec.name.text);
          }
        }
      }
    }
  }
}

function isNonValueIdentifierPosition(node: Identifier): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (tsIs.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (tsIs.isPropertyAssignment(parent) && parent.name === node) return true;
  if (tsIs.isMethodDeclaration(parent) && parent.name === node) return true;
  if (tsIs.isPropertyDeclaration(parent) && parent.name === node) return true;
  if (tsIs.isGetAccessorDeclaration(parent) && parent.name === node) return true;
  if (tsIs.isSetAccessorDeclaration(parent) && parent.name === node) return true;
  if (tsIs.isParameterDeclaration(parent) && parent.name === node) return true;
  if (tsIs.isVariableDeclaration(parent) && parent.name === node) return true;
  if (tsIs.isBindingElement(parent) && (parent.name === node || parent.propertyName === node)) return true;
  if (tsIs.isFunctionDeclaration(parent) && parent.name === node) return true;
  if (tsIs.isFunctionExpression(parent) && parent.name === node) return true;
  if (tsIs.isClassDeclaration(parent) && parent.name === node) return true;
  if (tsIs.isClassExpression(parent) && parent.name === node) return true;
  if (tsIs.isEnumDeclaration(parent) && parent.name === node) return true;
  if (tsIs.isEnumMember(parent) && parent.name === node) return true;
  if (tsIs.isImportClause(parent) || tsIs.isNamespaceImport(parent) || tsIs.isImportSpecifier(parent)) return true;
  if (tsIs.isExportSpecifier(parent) && parent.name === node && parent.propertyName !== undefined) return true;
  if (tsIs.isLabeledStatement(parent) && parent.label === node) return true;
  if (tsIs.isBreakOrContinueStatement(parent) && parent.label === node) return true;
  return false;
}

function findUnboundHostGlobals(sf: SourceFile): string[] {
  const hits = new Set<string>();
  const scopeStack: Set<string>[] = [];

  const isBound = (name: string): boolean => scopeStack.some((scope) => scope.has(name));

  const visit = (node: Node): void => {
    if (
      tsIs.isTypeNode(node) ||
      tsIs.isInterfaceDeclaration(node) ||
      tsIs.isTypeAliasDeclaration(node) ||
      tsIs.isTypeParameterDeclaration(node)
    ) {
      return;
    }

    let pushed = false;
    const pushScope = (): Set<string> => {
      const next = new Set<string>();
      scopeStack.push(next);
      pushed = true;
      return next;
    };

    if (tsIs.isSourceFile(node) || tsIs.isBlock(node) || tsIs.isModuleBlock(node)) {
      const scope = pushScope();
      collectStatementDeclarations(node.statements, scope);
    } else if (tsIs.isCaseClause(node) || tsIs.isDefaultClause(node)) {
      const scope = pushScope();
      collectStatementDeclarations(node.statements, scope);
    } else if (
      tsIs.isFunctionDeclaration(node) ||
      tsIs.isFunctionExpression(node) ||
      tsIs.isArrowFunction(node) ||
      tsIs.isMethodDeclaration(node) ||
      tsIs.isGetAccessorDeclaration(node) ||
      tsIs.isSetAccessorDeclaration(node) ||
      tsIs.isConstructorDeclaration(node)
    ) {
      const scope = pushScope();
      if (tsIs.isFunctionExpression(node) && node.name) {
        scope.add(node.name.text);
      }
      for (const param of node.parameters) {
        collectBindingNames(param.name, scope);
      }
    } else if (tsIs.isCatchClause(node) && node.variableDeclaration) {
      const scope = pushScope();
      collectBindingNames(node.variableDeclaration.name, scope);
    } else if (
      (tsIs.isForStatement(node) || tsIs.isForInStatement(node) || tsIs.isForOfStatement(node)) &&
      node.initializer &&
      tsIs.isVariableDeclarationList(node.initializer)
    ) {
      const scope = pushScope();
      for (const decl of node.initializer.declarations) {
        collectBindingNames(decl.name, scope);
      }
    }

    if (
      tsIs.isPropertyAccessExpression(node) &&
      tsIs.isIdentifier(node.expression) &&
      node.expression.text === "globalThis" &&
      !isBound("globalThis") &&
      FORBIDDEN_HOST_GLOBALS.has(node.name.text)
    ) {
      hits.add(`globalThis.${node.name.text}`);
    } else if (
      tsIs.isIdentifier(node) &&
      FORBIDDEN_HOST_GLOBALS.has(node.text) &&
      !isNonValueIdentifierPosition(node) &&
      !isBound(node.text)
    ) {
      hits.add(node.text);
    }

    node.forEachChild(visit);
    if (pushed) {
      scopeStack.pop();
    }
  };

  visit(sf);
  return [...hits].sort();
}

describe("分层依赖守卫", () => {
  const files = walk(EXTENSION_ROOT);
  const edges = files.flatMap(collectEdges);

  it("扫描到源码（守卫自身有效，不是空转）", () => {
    const emptyLayers = LAYERS.filter((layer) => !files.some((file) => layerOf(file) === layer));
    expect(emptyLayers, `分层 ${emptyLayers.join(", ")} 下无源码文件`).toEqual([]);
    expect(edges.some((edge) => layerOf(edge.importer) === "shared")).toBe(true);
    expect(edges.some((edge) => layerOf(edge.target) === "entry")).toBe(true);
  });

  it("顶层目录全部在已知分层清单内", () => {
    const unknown = [...new Set(files.map(layerOf))].filter((layer) => !LAYERS.includes(layer));
    expect(unknown, `未知顶层分层 ${unknown.join(", ")}——请在 LAYERS 中登记并复核依赖方向`).toEqual([]);
  });

  it("不变量 A：shared 是叶子层（非纯类型的相对 import 不出 shared/）", () => {
    const violations = edges
      .filter((edge) => layerOf(edge.importer) === "shared")
      .filter((edge) => layerOf(edge.target) !== "shared")
      .filter((edge) => !edge.typeOnly)
      .map((edge) => `${relative(EXTENSION_ROOT, edge.importer)} -> ${edge.spec}`);
    expect(violations, `shared 反向依赖：\n  ${violations.join("\n  ")}`).toEqual([]);
  });

  it("不变量 B：只有 entry 可以 import entry", () => {
    const violations = edges
      .filter((edge) => layerOf(edge.target) === "entry")
      .filter((edge) => layerOf(edge.importer) !== "entry")
      .map((edge) => `${relative(EXTENSION_ROOT, edge.importer)} -> ${edge.spec}`);
    expect(violations, `非 entry 层指向组合根：\n  ${violations.join("\n  ")}`).toEqual([]);
  });

  it("不变量 D：host-adapters 仅可依赖允许下层叶模块且不得形成反向依赖或环", () => {
    const outboundViolations = edges
      .filter((edge) => layerOf(edge.importer) === "host-adapters")
      .filter((edge) => !edge.typeOnly)
      .filter((edge) => {
        const targetLayer = layerOf(edge.target);
        if (HOST_ADAPTER_ALLOWED_TARGET_LAYERS.has(targetLayer)) {
          return false;
        }
        return !HOST_ADAPTER_ALLOWED_LEAF_MODULES.has(normalizedModuleId(edge.target));
      })
      .map((edge) => `${relative(EXTENSION_ROOT, edge.importer)} -> ${edge.spec}`);
    expect(outboundViolations, `host-adapters 越界依赖：\n  ${outboundViolations.join("\n  ")}`).toEqual([]);

    const reverseViolations = edges
      .filter((edge) => layerOf(edge.target) === "host-adapters")
      .filter((edge) => HOST_ADAPTER_FORBIDDEN_IMPORTERS.has(layerOf(edge.importer)))
      .map((edge) => `${relative(EXTENSION_ROOT, edge.importer)} -> ${edge.spec}`);
    expect(reverseViolations, `下层反向依赖 host-adapters：\n  ${reverseViolations.join("\n  ")}`).toEqual([]);

    const adjacency = new Map<string, Set<string>>();
    for (const edge of edges) {
      if (edge.typeOnly) {
        continue;
      }
      const from = normalizedModuleId(edge.importer);
      const to = normalizedModuleId(edge.target);
      let next = adjacency.get(from);
      if (!next) {
        next = new Set<string>();
        adjacency.set(from, next);
      }
      next.add(to);
    }

    const cycleViolations: string[] = [];
    const hostAdapterNodes = files
      .filter((file) => layerOf(file) === "host-adapters")
      .map(normalizedModuleId);

    for (const start of hostAdapterNodes) {
      const stack: string[] = [start];
      const visiting = new Set<string>([start]);
      const visited = new Set<string>();

      const dfs = (node: string): void => {
        const neighbors = adjacency.get(node);
        if (!neighbors) {
          return;
        }
        for (const next of neighbors) {
          if (visiting.has(next)) {
            cycleViolations.push(`${stack.join(" -> ")} -> ${next}`);
            continue;
          }
          if (visited.has(next)) {
            continue;
          }
          visiting.add(next);
          stack.push(next);
          dfs(next);
          stack.pop();
          visiting.delete(next);
          visited.add(next);
        }
      };

      dfs(start);
    }

    expect(cycleViolations, `host-adapters 依赖图存在环：\n  ${cycleViolations.join("\n  ")}`).toEqual([]);
  });

  it.each([CORE_ROOT, READER_ROOT])("只允许扩展依赖 reader、reader 依赖 core，且不得访问受限宿主全局符号（%s）", (root) => {
    const sources = walk(root);
    expect(sources.length).toBeGreaterThan(root === CORE_ROOT ? 50 : 0);
    const config = join(root, "..", "tsconfig.json");
    const violations: string[] = [];
    const api = new API();
    const snapshot = api.updateSnapshot({ openProject: config });
    try {
      const program = snapshot.getProject(config)?.program;
      if (!program) throw new Error("无法加载 " + config);
      for (const file of sources) {
        const sf = program.getSourceFile(file);
        if (!sf) throw new Error(config + " 未包含源码 " + file);
        const rel = relative(root, file);
        for (const spec of packageImports(sf)) {
          if (!allowedImport(root, file, spec)) violations.push(rel + " -> " + spec);
        }
        const forbidden = findUnboundHostGlobals(sf).filter((name) =>
          root === CORE_ROOT || name === "chrome" || name === "globalThis.chrome"
        );
        if (forbidden.length) violations.push(rel + ": " + forbidden.join(", "));
      }
    } finally {
      snapshot.dispose();
      api.close();
    }
    expect(violations).toEqual([]);
  });
});
