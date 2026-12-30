import { describe, expect, it } from "vitest";
import { buildMessages } from "@biliscript/core/ai/context";
import { parseNativeWidgetBlock } from "@biliscript/core/ai/native-widget-schema";

describe("对话图解跨端协议", () => {
  it("数值横轴保留实际间距，点和参考线按同一索引读取，时间戳零点有效", () => {
    const result = parseNativeWidgetBlock("chart", JSON.stringify({
      x: [0, 2, 8], timestamps: [0, "1:20", -1],
      series: [
        { name: "读数", type: "point", values: [1, null, 9] },
        { name: "参考", type: "rule", value: 4 }
      ]
    }));
    expect(result).toMatchObject({
      ok: true, data: {
        positions: [0, 0.25, 1], timestamps: [0, 80, null],
        series: [{ values: [1, null, 9] }, { values: [4, 4, 4] }]
      }
    });
  });

  it("同一横坐标的正负柱分别堆叠，折线不参与求和，错位时间戳整体忽略", () => {
    const result = parseNativeWidgetBlock("chart", JSON.stringify({
      x: ["周一", "周二"], timestamps: [13], stacked: true,
      series: [
        { name: "甲", type: "bar", values: [5, -1] },
        { name: "乙", type: "bar", values: [3, -6] },
        { name: "丙", type: "bar", values: [-3, 4] },
        { name: "均值", type: "line", values: [2, -2] }
      ]
    }));
    expect(result).toMatchObject({
      ok: true, data: { min: -7, max: 8, positions: [0.25, 0.75], timestamps: [null, null] }
    });
  });

  it("单个零值有可绘制的范围", () => {
    const result = parseNativeWidgetBlock("chart", '{"x":[0],"series":[{"type":"area","name":"值","values":[0]}]}');
    expect(result).toMatchObject({ ok: true, data: { min: 0, max: 1, positions: [0.5] } });
  });

  it("大数相差一个单位时仍可通过刻度区分上下界", () => {
    const result = parseNativeWidgetBlock("chart", '{"x":[0,1],"series":[{"type":"line","name":"累计","values":[1000001,1000002]}]}');
    expect(result).toMatchObject({ ok: true, data: { ticks: expect.arrayContaining([
      { value: 1000001, label: "1000001" }, { value: 1000002, label: "1000002" }
    ]) } });
  });

  it.each([
    '{"sample":"true","x":[1],"series":[{"type":"bar","name":"读数","values":[1]}]}',
    '{"x":[1,2],"series":[{"type":"line","name":"读数","values":[1]}]}',
    '{"x":[1,1],"series":[{"type":"line","name":"读数","values":[1,2]}]}',
    '{"x":[1,2],"series":[{"type":"line","name":"读数","values":[1,2]}',
    '{"x":[0],"series":[{"type":"line","name":"读数","values":[1e900]}]}'
  ])("拒绝错位、截断和非有限的图表数据 %s", raw => {
    expect(parseNativeWidgetBlock("chart", raw)).toMatchObject({ ok: false, lines: [expect.stringContaining("表格")] });
  });

  it("无效路径不显示错误连线，保留可读步骤", () => {
    const result = parseNativeWidgetBlock("flow", '{"nodes":["甲","乙"],"steps":[{"label":"发送","path":[0,2],"detail":"尝试连接"}]}');
    expect(result).toMatchObject({ ok: false, lines: expect.arrayContaining(["发送 · 尝试连接"]) });
  });

  it("桌面工具可恢复参数，仅视频问答提供播放同步与跳转，笔记不引入脚本工具", () => {
    const userPrompt = "做一份可调整组数的训练计划";
    const general = buildMessages({ context: { isVideoContext: false }, userPrompt })[0]?.content;
    const video = buildMessages({ context: { isVideoContext: true }, userPrompt })[0]?.content;
    const note = buildMessages({ turnKind: "video-note", userPrompt })[0]?.content;
    expect(general).toContain("window.biliscript.state");
    expect(general).toContain("window.biliscript.setState");
    expect(general).not.toMatch(/onTimeChange|biliscriptSeek/);
    expect(video).toContain("window.biliscript.setState");
    expect(video).toContain("window.biliscript.onTimeChange");
    expect(video).toContain("window.biliscriptSeek");
    expect(note).not.toMatch(/window\.biliscript|`widget`/);
  });

  it("流式模式下 chart 仅渲染与 x 对齐的完整系列且不补 null，flow 逐条渲染完整步骤", () => {
    const partialChart = parseNativeWidgetBlock(
      "chart",
      '{"title":"延迟","x":["甲","乙"],"series":[{"type":"bar","name":"今日","values":[2,4]},{"type":"line","name":"昨日","values":[3',
      { streaming: true }
    );
    expect(partialChart).toMatchObject({
      ok: true,
      kind: "chart",
      repaired: true,
      data: {
        title: "延迟",
        labels: ["甲", "乙"],
        series: [{ name: "今日", type: "bar", values: [2, 4] }]
      }
    });

    const misalignedOnly = parseNativeWidgetBlock(
      "chart",
      '{"title":"延迟","x":["甲","乙"],"series":[{"type":"line","name":"今日","values":[2',
      { streaming: true }
    );
    expect(misalignedOnly).toMatchObject({ ok: false });

    const partialFlow = parseNativeWidgetBlock(
      "flow",
      '{"title":"路径","nodes":["客户端","服务端","缓存"],"steps":[{"label":"请求","path":[0,1],"detail":"发起调用"},{"label":"查缓存","path":[1',
      { streaming: true }
    );
    expect(partialFlow).toMatchObject({
      ok: true,
      kind: "flow",
      repaired: true,
      data: {
        title: "路径",
        nodes: ["客户端", "服务端", "缓存"],
        steps: [{ label: "请求", path: [0, 1], detail: "发起调用" }]
      }
    });
  });

  it("视频问答按宿主能力提供原生图解，受限宿主的自定义偏好不会引入 HTML 微件", () => {
    const context = { supportsHtmlWidgets: false, aiSystemPrompt: "简明回答" };
    const system = buildMessages({ context, userPrompt: "展示请求路径" })[0]?.content;
    expect(system).toContain("biliscript-chart");
    expect(system).toContain("biliscript-flow");
    expect(system).not.toMatch(/widget|window\.biliscript/);
    expect(buildMessages({ context, userPrompt: "换成表格" })[0]?.content).toBe(system);
  });
});
