import { describe, expect, it } from "vitest";
import { buildMessages } from "@biliscript/core/ai/context";
import {
  nativeWidgetKindForFence,
  parseNativeWidgetBlock
} from "@biliscript/core/ai/native-widget-schema";
import {
  evaluateUiExpression,
  interpolateUiTemplate,
  MAX_UI_NODES,
  MAX_UI_STATE_VARS,
  normalizeUiData,
  serializeUiStateSnapshot,
  UI_EXPR_FALLBACK
} from "@biliscript/core/ai/ui-primitives";

describe("biliscript-ui 安全表达式求值器", () => {
  it("支持运算优先级、括号、一元运算、比较、逻辑短路与右结合三元", () => {
    const env = { a: 2, b: 3, c: 4, ok: true, plan: "pro", tasks: ["t1", "t2"] };
    expect(evaluateUiExpression("a + b * c", env)).toEqual({ ok: true, value: 14, display: "14" });
    expect(evaluateUiExpression("(a + b) * c", env)).toEqual({ ok: true, value: 20, display: "20" });
    expect(evaluateUiExpression("-a + +b", env)).toEqual({ ok: true, value: 1, display: "1" });
    expect(evaluateUiExpression("!ok ? 0 : a < b && c >= 4 ? 10 : 20", env)).toEqual({
      ok: true,
      value: 10,
      display: "10"
    });
    expect(evaluateUiExpression('plan == "pro" ? "专业版" : "基础版"', env)).toEqual({
      ok: true,
      value: "专业版",
      display: "专业版"
    });
    expect(evaluateUiExpression("false && (1 / 0)", env)).toEqual({
      ok: true,
      value: false,
      display: "false"
    });
    expect(evaluateUiExpression("true || (1 / 0)", env)).toEqual({
      ok: true,
      value: true,
      display: "true"
    });
    expect(evaluateUiExpression("tasks / 4 * 100", env)).toEqual({
      ok: true,
      value: 50,
      display: "50"
    });
  });

  it("支持白名单数学与聚合函数", () => {
    const env = { x: -12.345, y: 20, z: 30, tasks: ["a", "b", "c"] };
    expect(evaluateUiExpression("min(x, y, z)", env)).toEqual({ ok: true, value: -12.345, display: "-12.345" });
    expect(evaluateUiExpression("max(x, y, z)", env)).toEqual({ ok: true, value: 30, display: "30" });
    expect(evaluateUiExpression("abs(x)", env)).toEqual({ ok: true, value: 12.345, display: "12.345" });
    expect(evaluateUiExpression("round(x)", env)).toEqual({ ok: true, value: -12, display: "-12" });
    expect(evaluateUiExpression("round(abs(x), 2)", env)).toEqual({ ok: true, value: 12.35, display: "12.35" });
    expect(evaluateUiExpression("clamp(y + z, 0, 40)", env)).toEqual({ ok: true, value: 40, display: "40" });
    expect(evaluateUiExpression("sum(y, z, tasks)", env)).toEqual({ ok: true, value: 53, display: "53" });
    expect(evaluateUiExpression("avg(y, z)", env)).toEqual({ ok: true, value: 25, display: "25" });
  });

  it.each([
    "10 / 0",
    "10 % 0",
    "1e308 * 10",
    "missingVar + 1",
    "constructor",
    "__proto__",
    "toString",
    "a.b",
    "a[0]",
    "a = 2",
    'eval("1+1")',
    'Function("return 1")()',
    "round(1.2, 9)",
    "clamp(5, 10, 2)",
    "1 +",
    "true ? 1",
    '"unclosed',
    "(".repeat(20) + "1" + ")".repeat(20),
    "1 + ".repeat(40) + "1",
    "a".repeat(241)
  ])("非法语法、除零、原型访问或超限表达式安全降级为 --: %s", (expr) => {
    const res = evaluateUiExpression(expr, { a: 1 });
    expect(res).toEqual({ ok: false, display: UI_EXPR_FALLBACK });
  });

  it("模板插值把合法表达式求值且把非法片段降级为 --", () => {
    expect(interpolateUiTemplate("合计 {{a + b}} 元（{{1 / 0}}）", { a: 100, b: 25 })).toBe("合计 125 元（--）");
  });
});

describe("biliscript-ui schema 规范化、边界限制与流式解析", () => {
  it("映射 biliscript-ui 围栏并规范化 14 类原语与状态约束", () => {
    expect(nativeWidgetKindForFence("biliscript-ui")).toBe("ui");
    const parsed = parseNativeWidgetBlock(
      "ui",
      JSON.stringify({
        title: "预算助手",
        subtitle: "拖动滑块即时重算",
        state: {
          budget: { type: "number", value: 99999, min: 1000, max: 10000, step: 500 },
          includeTax: { type: "boolean", value: true },
          tier: { type: "string", value: "invalid", options: ["basic", "pro"] },
          tasks: { type: "checklist", value: ["a", "missing"], options: ["a", "b"] }
        },
        body: [
          {
            type: "section",
            title: "参数",
            children: [
              { type: "slider", id: "budget", bind: "budget", label: "预算", min: 1000, max: 10000, step: 500, unit: "元" },
              { type: "toggle", id: "tax", bind: "includeTax", label: "含税" },
              { type: "select", id: "tier", bind: "tier", label: "档位", options: ["basic", "pro"] },
              { type: "checklist", id: "tasks", bind: "tasks", label: "步骤", items: [{ id: "a", label: "确认" }, { id: "b", label: "复核" }] }
            ]
          },
          {
            type: "grid",
            columns: 2,
            children: [
              { type: "metric", label: "总额", expr: "includeTax ? round(budget * 1.1) : budget", unit: "元" },
              { type: "progress", label: "完成度", expr: "tasks", max: 2 }
            ]
          },
          {
            type: "row",
            children: [
              { type: "badge", label: "状态", expr: 'tier == "pro" ? "专业" : "基础"', tone: "accent" },
              { type: "timestamp", seconds: "01:30", label: "讲解处" }
            ]
          },
          {
            type: "stack",
            children: [
              { type: "text", content: "当前：{{tier}}" },
              { type: "table", columns: ["项", "值"], rows: [["预算", { expr: "budget" }]] }
            ]
          }
        ]
      })
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.kind !== "ui") return;
    expect(parsed.data.state.budget).toMatchObject({ type: "number", value: 10000, min: 1000, max: 10000, step: 500 });
    expect(parsed.data.state.tier).toMatchObject({ type: "string", value: "basic" });
    expect(parsed.data.state.tasks).toMatchObject({ type: "checklist", value: ["a"] });
    const snapshot = serializeUiStateSnapshot(parsed.data, { budget: 4500, includeTax: false, tier: "pro", tasks: ["a", "b"] });
    expect(snapshot).toEqual({ budget: 4500, includeTax: false, tier: "pro", tasks: "a, b" });
  });

  it("限制树深度、节点数与状态变量上限，拒绝病态输入", () => {
    let deepNode: Record<string, unknown> = { type: "text", content: "leaf" };
    for (let i = 0; i < 10; i += 1) {
      deepNode = { type: "stack", children: [deepNode] };
    }
    expect(normalizeUiData({ body: [deepNode] })).toBeNull();

    const manyNodes = Array.from({ length: MAX_UI_NODES + 20 }, (_, i) => ({
      type: "text",
      content: `item-${i}`
    }));
    const manyState: Record<string, number> = {};
    for (let i = 0; i < MAX_UI_STATE_VARS + 10; i += 1) {
      manyState[`v${i}`] = i;
    }
    manyState["constructor"] = 1;
    const normalized = normalizeUiData({ state: manyState, body: manyNodes });
    expect(normalized).not.toBeNull();
    expect(normalized?.body.length).toBe(MAX_UI_NODES);
    expect(Object.keys(normalized?.state ?? {}).length).toBe(MAX_UI_STATE_VARS);
    expect(Object.hasOwn(normalized?.state ?? {}, "constructor")).toBe(false);
  });

  it("流式模式下丢弃未完成节点并保留已完成节点", () => {
    const partial =
      '{"title":"预算分配","state":{"total":{"type":"number","value":5000,"min":1000,"max":10000,"step":500}},' +
      '"body":[{"type":"slider","id":"total","bind":"total","label":"月预算","min":1000,"max":10000,"step":500},' +
      '{"type":"metric","label":"未完';
    const parsed = parseNativeWidgetBlock("ui", partial, { streaming: true });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.kind !== "ui") return;
    expect(parsed.repaired).toBe(true);
    expect(parsed.data.body).toHaveLength(1);
    expect(parsed.data.body[0]?.type).toBe("slider");
  });
});

describe("biliscript-ui 提示词路由分工与前缀稳定性", () => {
  it("桌面端优先引导 biliscript-ui 并保留复杂画布走 widget，video-note 不注入", () => {
    const desktop = buildMessages({ context: { isVideoContext: true }, userPrompt: "帮我做预算分配" })[0]?.content ?? "";
    expect(desktop).toContain("biliscript-ui");
    expect(desktop).toContain("先给 1–2 句结论或已确定要点，再输出代码块");
    expect(desktop).toContain("Canvas");
    expect(desktop).toContain("`widget`");

    const note = buildMessages({ turnKind: "video-note", userPrompt: "整理笔记" })[0]?.content ?? "";
    expect(note).not.toContain("biliscript-ui");
    expect(note).not.toMatch(/window\.biliscript|`widget`/);
  });

  it("supportsHtmlWidgets 为 false 时引导 biliscript-ui 与原生图解，不含 widget 且多轮字节稳定", () => {
    const context = { supportsHtmlWidgets: false, aiSystemPrompt: "简明回答" };
    const turn1 = buildMessages({ context, userPrompt: "做预算表" })[0]?.content ?? "";
    const turn2 = buildMessages({ context, userPrompt: "调整储蓄比例" })[0]?.content ?? "";
    expect(turn1).toContain("biliscript-ui");
    expect(turn1).toContain("biliscript-chart");
    expect(turn1).toContain("biliscript-flow");
    expect(turn1).not.toMatch(/widget|window\.biliscript/);
    expect(turn2).toBe(turn1);
  });
});
