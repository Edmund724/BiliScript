# ADR-0009：引入第三种线格式协议（Gemini 原生 `generateContent`）

> 状态：有效

在 `openai`（Chat Completions）与 `anthropic`（Messages）之外，引入第三种平台协议 `gemini`，由 `extension/ai/adapters/gemini.ts` 基于标准 `fetch` + SSE 实现原生 `generateContent` 协议适配器，零新增运行时依赖。

## 背景与理由

1. **思考签名与工具循环校验在兼容层缺失**：Gemini 的 OpenAI 兼容层只暴露粗粒度思考强度并静默丢弃未列参数，不提供多轮思考块与工具调用必需逐块保留回放的 `thoughtSignature`，也缺少原生协议的严格角色交替合并、顶层系统指令与 1:1 工具调用/响应配对校验。
2. **原生协议面封闭可控**：角色交替合并、函数配对与 `thoughtSignature` 回放边界清晰，可由表驱动单测封闭锁死。

## 已定决策

1. **原生协议优先，兼容端点作后路**：预设默认使用原生 `gemini` 协议，同时保留 OpenAI 兼容端点供用户按需切换。
2. **仅映射离散 `thinkingLevel`，不提供连续数值预算轨**：对齐 [ADR-0008](0008-thinking-tiers-and-wire-maps.md)，仅将事实层产出的离散档位映射为原生 `thinkingLevel`。对仅登记连续预算区间或无词表的模型，不发明任意折算值，线上不发送思考字段以保持平台默认行为。
3. **明确排除 Vertex AI**：Vertex AI 依赖 Google Cloud ADC 鉴权与项目级资源路径，超出本扩展统一的纯 API Key 接入模型，列为有意缺口。

## 考虑过的方案

- **仅接入 Gemini OpenAI 兼容端点**：省去适配器实现，但丢失 `thoughtSignature` 与原生工具调用配对校验。
- **打包 `@google/genai` 官方 SDK**：显著增大扩展包体，流式与中止生命周期封装过重，且引入额外打包与 CSP 风险（同 [ADR-0007](0007-upstream-model-facts-snapshot.md) 不嵌入第三方 SDK 原则）。

## 后果

- 线格式协议扩展为 `openai` / `anthropic` / `gemini` 三种；新增协议必须经过同等必要性审查并同步接入适配器、思考映射与后台构建守卫。
