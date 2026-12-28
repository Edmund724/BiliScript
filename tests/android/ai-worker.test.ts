import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import type { ChatTranscriptMode } from "@biliscript/core/ai/chat-protocol";
import { createHistory } from "../../packages/mobile-core/src/core-worker/history";
import { generateConversationId } from "@biliscript/core/ai/conversation";
import { abortGeneration, generate, type GenerationConfig } from "../../packages/mobile-core/src/core-worker/ai";
import { createHttpPort } from "../../packages/mobile-core/src/core-worker/http";
import { createSettings, generationConfig } from "../../packages/mobile-core/src/core-worker/settings";
import { ANDROID_CONFIG_STORAGE_KEY, createStoragePort } from "../../packages/mobile-core/src/core-worker/storage";

afterEach(() => vi.unstubAllGlobals());

const clip = {
  bvid: "BV1xx411c7mD", cid: "12", aid: "45", videoDuration: 20,
  subtitleBody: [{ from: 1, to: 20, content: "字幕内容" }]
};
const config: GenerationConfig = {
  provider: { baseUrl: "https://service.test/v1", model: "some-model", apiKey: "fixture", protocol: "openai" },
  settings: {},
  searchProviders: [{
    id: "one", name: "Tavily", enabled: true, presetId: "tavily", baseUrl: "https://api.tavily.com", type: "tavily"
  }]
};
const task = { requestId: "r", clipKey: "c" };

function chat() {
  return {
    ...task, kind: "chat" as const, conversationId: generateConversationId(),
    messages: [
      { role: "user" as const, content: "历史问题" },
      { role: "assistant" as const, content: "历史回答" },
      { role: "user" as const, content: "新问题" }
    ]
  };
}

function nativeBindings(...replies: (string | Uint8Array | null)[]) {
  const rows = new Map<string, string>();
  const events: { type: string }[] = [];
  const requests: string[] = [];
  const requestUrls: string[] = [];
  const requestHeaders: Record<string, string>[] = [];
  const calls = new Map<string, Uint8Array[]>();
  const clips: string[] = [];
  let lockDepth = 0;
  onTestFinished(() => {
    expect(clips).toEqual([]);
    expect(lockDepth).toBe(0);
  });
  vi.stubGlobal("__bsStorage", {
    lockCache() { lockDepth++; },
    unlockCache() {
      expect(lockDepth).toBeGreaterThan(0);
      lockDepth--;
    },
    acquireClip(key: string) { clips.push(key); },
    releaseClip(key: string) {
      const index = clips.indexOf(key);
      expect(index).toBeGreaterThanOrEqual(0);
      clips.splice(index, 1);
    },
    activeClips: () => JSON.stringify(clips),
    totalBytes: () => 0,
    read: (_scope: string, key: string) => rows.get(key) ?? null,
    metadata: () => "[]",
    touch: () => {},
    write(_scope: string, json: string) {
      const values: { key: string; json: string }[] = JSON.parse(json);
      values.forEach(row => rows.set(row.key, row.json));
    },
    remove(_scope: string, json: string) {
      const keys: string[] = JSON.parse(json);
      keys.forEach(key => rows.delete(key));
    }
  });
  vi.stubGlobal("__aiEvent", (event: string) => events.push(JSON.parse(event)));
  vi.stubGlobal("__aiTakeSteers", async () => "[]");
  vi.stubGlobal("__httpLocalNotice", (service: string) => service + "连接失败，请检查局域网。");
  vi.stubGlobal("__httpReserve", () => String(requests.length));
  vi.stubGlobal("__httpOpen", async (id: string, input: string, body: Uint8Array | null) => {
    requests.push(body ? new TextDecoder().decode(body) : "");
    const { url, headers } = JSON.parse(input);
    requestUrls.push(url);
    requestHeaders.push(headers);
    const reply = replies[Number(id)];
    if (reply === null) return null;
    const data = reply instanceof Uint8Array ? reply : new TextEncoder().encode(reply);
    calls.set(id, [data.slice(0, 5), data.slice(5)]);
    return JSON.stringify({ status: 200, url, headers: {} });
  });
  vi.stubGlobal("__httpRead", async (id: string) => calls.get(id)?.shift() ?? null);
  vi.stubGlobal("__httpCancel", (id: string) => calls.delete(id));
  const worker = { http: createHttpPort(), storage: createStoragePort(), generate };
  return { worker, requests, requestUrls, requestHeaders, events, calls, rows };
}

function chunk(delta: unknown, reason: string | null) {
  return "data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: reason }] }) + "\n\n";
}

function answer(content: string) {
  return chunk({ reasoning_content: "思考" }, null) + chunk({ content }, "stop") + "data: [DONE]\n\n";
}

function searchCall() {
  const tool = { name: "web_search", arguments: JSON.stringify({ query: "关键词" }) };
  return chunk({ tool_calls: [{ index: 0, id: "one", type: "function", function: tool }] }, "tool_calls") + "data: [DONE]\n\n";
}

it("旧搜索预设改用另一免密协议后，试连和对话使用同一地址与凭据", async () => {
  const results = JSON.stringify({ data: { web: [{ title: "来源", url: "https://result.test/", description: "页面摘要" }] } });
  const { worker, requests, requestUrls, requestHeaders, rows } = nativeBindings(results, searchCall(), results, answer("回答"));
  const settings = createSettings(worker.storage, worker.http);
  const legacy = {
    id: "legacy", name: "自选搜索", presetId: "tavily", type: "firecrawl",
    baseUrl: "https://search.test/tenant", apiKey: "search-fixture", enabled: true
  };
  await settings.saveProviders("ai", [{ ...config.provider, id: "chat", name: "问答", models: ["some-model"] }]);
  await settings.saveProviders("search", [legacy]);
  await settings.saveSettings({ webSearchEnabled: true, activeSearchProviderId: legacy.id, allowPaidSearchProviders: false });
  expect(await settings.testProvider("search", legacy)).toMatchObject({ ok: true });
  const snapshot = rows.get(ANDROID_CONFIG_STORAGE_KEY);
  const turn = chat();
  const saved = await generationConfig.call(worker, turn);
  await worker.generate(turn, clip, saved);
  const model = "https://service.test/v1/chat/completions";
  const endpoint = "https://search.test/tenant/v2/search";
  expect(requestUrls).toEqual([endpoint, model, endpoint, model]);
  expect(requestHeaders[2]?.Authorization === "Bearer search-fixture").toBe(true);
  expect(JSON.parse(requests[2]!).query).toBe("关键词");
  expect(requests[3]).toContain("页面摘要");
  expect(rows.get(ANDROID_CONFIG_STORAGE_KEY) === snapshot).toBe(true);
});

it.each(["tavily", "custom"])("旧 %s 记录切换 Exa 协议时只使用原有地址和专属密钥", async presetId => {
  const { worker, requestUrls, requestHeaders, requests } = nativeBindings(
    searchCall(), JSON.stringify({ results: [{ title: "搜索证据", url: "https://result.test/", summary: "摘要" }] }),
    answer("回答")
  );
  await worker.generate(chat(), clip, {
    ...config, settings: { activeSearchProviderId: "one", allowPaidSearchProviders: false },
    searchProviders: [{
      ...config.searchProviders[0]!, presetId, type: "exa", apiKey: "search-fixture", baseUrl: "https://search.test/tenant"
    }]
  });
  expect(requestUrls[1]).toBe("https://search.test/tenant/search");
  expect(requestHeaders[1]?.["x-api-key"] === "search-fixture").toBe(true);
  expect(requestHeaders[1]?.Authorization).toBeUndefined();
  expect(requests[2]).toContain("搜索证据");
});

it.each([
  ["unknown", "firecrawl"], ["mcp", "tavily"], ["custom", "mcp"], ["tavily", "mcp"], ["tavily", "exa"],
  ["volcengine", "firecrawl"], ["tavily", "volcengine"], ["custom", "you"]
] as const)("选定的 %s / %s 记录无可用授权时不会转交其他搜索平台", async (presetId, type) => {
  const { worker, requests } = nativeBindings(answer("回答"));
  await worker.generate(chat(), clip, {
    ...config, settings: { activeSearchProviderId: "old", allowPaidSearchProviders: true },
    searchProviders: [{ ...config.searchProviders[0]!, id: "old", presetId, type }, ...config.searchProviders]
  });
  expect(requests).toHaveLength(1);
  expect(JSON.parse(requests[0]!).tools ?? []).not.toContainEqual(expect.objectContaining({
    function: expect.objectContaining({ name: "web_search" })
  }));
});

it("局域网搜索失败仍可完成公网对话，提示只发给用户", async () => {
  const { worker, requests, events } = nativeBindings(searchCall(), null, answer("回答"));
  await worker.generate(chat(), clip, {
    ...config, settings: { activeSearchProviderId: "one" },
    searchProviders: [{ ...config.searchProviders[0]!, presetId: "custom", baseUrl: "https://demo.local" }]
  });
  expect(events).toContainEqual(expect.objectContaining({
    type: "chat", event: { type: "notice", data: "搜索服务连接失败，请检查局域网。", code: "LOCAL_NETWORK" }
  }));
  expect(requests[2]).not.toContain("局域网");
  expect(events.at(-1)).toMatchObject({ event: { type: "done" } });
});

it("局域网搜索失败后备选服务成功，只发送搜索结果", async () => {
  const { worker, requests, events } = nativeBindings(
    searchCall(), null, JSON.stringify({ results: [{ url: "https://example.test/ref", title: "备用来源" }] }), answer("回答")
  );
  await worker.generate(chat(), clip, {
    ...config, searchProviders: [
      { ...config.searchProviders[0]!, presetId: "custom", baseUrl: "https://demo.local" },
      { id: "two", name: "Exa", enabled: true, presetId: "exa", baseUrl: "https://example.test", type: "exa", apiKey: "fixture" }
    ]
  });
  expect(requests[3]).toContain("备用来源");
  expect(JSON.stringify(events)).not.toContain("局域网");
});

it("安卓对话保留历史和搜索证据，流式传递思考与正文，禁用画面工具", async () => {
  const { worker, requests, events, calls } = nativeBindings(
    searchCall(),
    JSON.stringify({ results: [{ url: "https://example.test/ref", title: "来源", content: "搜索结果" }] }),
    answer("回答 00:10")
  );
  await worker.generate(chat(), clip, config);
  expect(requests).toHaveLength(3);
  expect(requests[0]).toContain("历史回答");
  expect(JSON.parse(requests[0]).tools).not.toContainEqual(expect.objectContaining({
    function: expect.objectContaining({ name: expect.stringMatching(/^capture_/) })
  }));
  expect(JSON.parse(requests[1]).query).toBe("关键词");
  expect(requests[2]).toContain("搜索结果");
  expect(events.slice(-3)).toMatchObject([
    { type: "chat", event: { type: "reasoning", data: "思考" } },
    { type: "chat", event: { type: "token", data: "回答 00:10" } },
    { type: "chat", event: { type: "done" } }
  ]);
  expect(calls.size).toBe(0);
});

it("工具结果齐备后才追加补充提问，模型和历史各自保留有序的用户消息", async () => {
  const { worker, requests, events } = nativeBindings(
    searchCall(),
    JSON.stringify({ results: [{ url: "https://example.test/ref", title: "来源", content: "搜索结果" }] }),
    answer("已补充")
  );
  const steers = [
    { role: "user", id: "first", content: "补充甲" },
    { role: "user", id: "second", content: "补充乙" }
  ];
  vi.stubGlobal("__aiTakeSteers", async () => JSON.stringify(steers));
  await worker.generate(chat(), clip, config);
  expect(requests).toHaveLength(3);
  expect(requests[0]).not.toContain("补充甲");
  expect(JSON.parse(requests[2]!).messages.slice(-3)).toMatchObject([
    { role: "tool" }, { role: "user", content: "补充甲" }, { role: "user", content: "补充乙" }
  ]);
  expect(events).toContainEqual(expect.objectContaining({ type: "chat", event: { type: "tool-turn", messages: steers } }));
});

it("按当前视频梗概和段号追问，跨流片段的推荐只出现在终态并能随回答重开", async () => {
  const questions = ["如何选电池？", "如何减少损耗？", "电池寿命多长？"];
  const response = chunk({ content: "见第二段。<bs-que" }, null) +
    chunk({ content: "stions>" + JSON.stringify(questions) }, "stop") + "data: [DONE]\n\n";
  const { worker, events, requests } = nativeBindings(response);
  const history = createHistory(worker.storage);
  const displayedOverview = {
    summary: "测试续航",
    chapters: [
      { from: 0, to: 10, title: "测试方法", summary: "方法说明" },
      { from: 10, to: 20, title: "测试结果", summary: "续航十小时" }
    ]
  };
  const turn = { ...chat(), displayedOverview };
  await history.begin(turn, clip);
  await worker.generate(turn, clip, config);
  expect(requests).toHaveLength(1);
  const messages = JSON.parse(requests[0]!).messages;
  expect(messages[0].content).toContain("<bs-questions>");
  expect(messages.at(-1).content).toContain("测试续航\n第1段 0:00 测试方法 方法说明\n第2段 0:10 测试结果 续航十小时");
  expect(messages.at(-1).content).toContain("新问题");
  expect(events).toMatchObject([
    { event: { type: "token", data: "见第二段。" } },
    { event: { type: "done", questions } }
  ]);
  await history.finish(task.clipKey, "chat", { role: "assistant", content: "见第二段。", questions });
  const saved = await createHistory(createStoragePort()).loadConversation(task.clipKey, turn.conversationId);
  expect(saved?.messages.at(-1)).toMatchObject({ content: "见第二段。", questions });
  expect(saved?.messages.at(-2)?.content).toBe("新问题");
});

it("关闭推荐问题后概览和回答不请求追问，仍保留用户可见的段落", async () => {
  const { worker, requests, events } = nativeBindings(
    answer('{"summary":"测试续航","chapters":[],"questions":["耗电多少？"]}'),
    answer("十小时。")
  );
  const disabled = { ...config, settings: { autoGenerateQuestions: false } };
  await worker.generate({ ...task, kind: "overview" }, clip, disabled);
  expect(events.at(-1)).toMatchObject({ type: "overview-ready", analysis: { summary: "测试续航" } });
  expect(events.at(-1)).not.toHaveProperty("analysis.questions");
  const displayedOverview = { summary: "测试续航", chapters: [{ from: 0, to: 20, title: "结果", summary: "十小时" }] };
  await worker.generate({ ...chat(), displayedOverview }, clip, disabled);
  expect(requests).toHaveLength(2);
  expect(requests[0]).not.toContain("以观众口吻");
  expect(requests[1]).not.toContain("bs-questions");
  expect(requests[1]).toContain("第1段 0:00 结果 十小时");
  expect(events.at(-1)).toMatchObject({ event: { type: "done" } });
});

it("正文中的标记示例和末尾小于号完整保留", async () => {
  const example = '示例 `<bs-questions>["示例问题？"]`，后文中还会用到';
  const { worker, events } = nativeBindings(answer(example + "<"));
  await worker.generate(chat(), clip, config);
  expect(events.slice(-3)).toMatchObject([
    { event: { type: "token", data: example } },
    { event: { type: "token", data: "<" } },
    { event: { type: "done" } }
  ]);
  expect(events.at(-1)).not.toHaveProperty("event.questions");
});

it("流式输出的代码示例不覆盖末尾真正的推荐", async () => {
  const response = chunk({ content: '示例：<bs-questions>["示例问题？"]' }, null) +
    chunk({ content: '。正文继续。<bs-questions>["实际问题？","如何验证？","还有哪些情况？"]' }, "stop") + "data: [DONE]\n\n";
  const { worker, events } = nativeBindings(response);
  await worker.generate(chat(), clip, config);
  expect(events).toMatchObject([
    { event: { type: "token", data: "示例：" } },
    { event: { type: "token", data: '<bs-questions>["示例问题？"]。正文继续。' } },
    { event: { type: "done", questions: ["实际问题？", "如何验证？", "还有哪些情况？"] } }
  ]);
});

it("推荐数组损坏不影响正文，不重试，通用对话保留同名文本", async () => {
  const malformed = "内容<bs-questions>[错误]";
  const { worker, requests, events } = nativeBindings(answer(malformed), answer(malformed));
  await worker.generate(chat(), clip, config);
  expect(events.slice(-2)).toMatchObject([
    { event: { type: "token", data: "内容" } },
    { event: { type: "done" } }
  ]);
  expect(events.at(-1)).not.toHaveProperty("event.questions");
  await worker.generate({ ...chat(), clipKey: "general" }, { isVideoContext: false }, config);
  expect(requests).toHaveLength(2);
  expect(requests[1]).not.toContain("bs-questions");
  expect(events.at(-2)).toMatchObject({ event: { type: "token", data: malformed } });
});

it("视频简介已有十章时仍为每一段补齐正文", async () => {
  const chapters = Array.from({ length: 10 }, (_, index) => ({
    title: "章节" + index,
    timestampSeconds: index,
    summary: "正文" + index
  }));
  const description = chapters.map(item => "0:0" + item.timestampSeconds + " " + item.title).join("\n");
  const { worker, events, requests } = nativeBindings(answer(JSON.stringify({ summary: "梗概", chapters })));
  await worker.generate({ ...task, kind: "overview" }, { ...clip, description }, config);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toContain("为每章补写 summary");
  expect(events.at(-1)).toMatchObject({
    type: "overview-ready",
    analysis: { chapters: chapters.map(({ title, summary }) => ({ title, summary })) }
  });
});

it.each([
  ["deepseek", "deepseek-v4-pro", { thinking: { type: "disabled" } }],
  ["openrouter", "z-ai/glm-5.3", { reasoning_effort: "low" }]
] as const)("概览忽略对话档位，%s 关闭思考或使用最低档", async (presetId, model, expected) => {
  const { worker, requests } = nativeBindings(answer('{"summary":"梗概"}'));
  await worker.generate({ ...task, kind: "overview" }, clip, {
    ...config,
    provider: { ...config.provider, presetId, model },
    settings: { chatThinkingLevel: "max" }
  });
  expect(JSON.parse(requests[0]!)).toMatchObject(expected);
});

it("概览深入模式跟随对话高思考档位并与快速缓存隔离", async () => {
  const reply = (summary: string) => answer(JSON.stringify({ summary }));
  const { worker, requests, events } = nativeBindings(reply("快速"), reply("深入"));
  const provider = { ...config.provider, presetId: "deepseek", model: "deepseek-v4-pro" };
  const overviewConfig: GenerationConfig = { ...config, provider, settings: { chatThinkingLevel: "max" } };
  const request = { ...task, kind: "overview" as const };
  await worker.generate(request, clip, overviewConfig);
  expect(JSON.parse(requests[0]!)).toMatchObject({ thinking: { type: "disabled" } });
  expect(requests[0]).toContain("概括本章要点");
  expect(events.at(-1)).toMatchObject({ type: "overview-ready", analysis: { summary: "快速" } });
  await worker.generate({ ...request, deep: true }, clip, overviewConfig);
  expect(requests).toHaveLength(2);
  expect(JSON.parse(requests[1]!)).toMatchObject({ reasoning_effort: "max" });
  expect(requests[1]).toContain("按内容需要自然展开");
  expect(events.at(-1)).toMatchObject({ type: "overview-ready", analysis: { summary: "深入" } });
  await worker.generate(request, clip, overviewConfig);
  expect(requests).toHaveLength(2);
  expect(events.at(-1)).toMatchObject({ type: "overview-ready", analysis: { summary: "快速" } });
  await worker.generate({ ...request, deep: true }, clip, overviewConfig);
  expect(requests).toHaveLength(2);
  expect(events.at(-1)).toMatchObject({ type: "overview-ready", analysis: { summary: "深入" } });
});

it.each(["off", "minimal", "low", "default"] as const)(
  "概览深入模式在对话档位 %s 时保底到模型支持的中档以上",
  async (chatThinkingLevel) => {
    const { worker, requests } = nativeBindings(answer('{"summary":"深入"}'));
    await worker.generate({ ...task, kind: "overview", deep: true }, clip, {
      ...config,
      provider: { ...config.provider, presetId: "deepseek", model: "deepseek-v4-pro" },
      settings: { chatThinkingLevel }
    });
    expect(JSON.parse(requests[0]!)).toMatchObject({ reasoning_effort: "high" });
  }
);

it("总结默认设为深入时普通概览按深入档位生成并与快速缓存隔离", async () => {
  const reply = (summary: string) => answer(JSON.stringify({ summary }));
  const { worker, requests, events } = nativeBindings(reply("深入"), reply("快速"));
  const provider = { ...config.provider, presetId: "deepseek", model: "deepseek-v4-pro" };
  const deepConfig: GenerationConfig = {
    ...config,
    provider,
    settings: { chatThinkingLevel: "max", overviewSummaryMode: "deep" }
  };
  const request = { ...task, kind: "overview" as const };
  await worker.generate(request, clip, deepConfig);
  expect(JSON.parse(requests[0]!)).toMatchObject({ reasoning_effort: "max" });
  expect(events.at(-1)).toMatchObject({ type: "overview-ready", analysis: { summary: "深入" } });
  await worker.generate(request, clip, {
    ...deepConfig,
    settings: { chatThinkingLevel: "max", overviewSummaryMode: "fast" }
  });
  expect(requests).toHaveLength(2);
  expect(JSON.parse(requests[1]!)).toMatchObject({ thinking: { type: "disabled" } });
  expect(events.at(-1)).toMatchObject({ type: "overview-ready", analysis: { summary: "快速" } });
});

it("概览推荐字段格式错误时仍保留完整的梗概", async () => {
  const { worker, requests, events } = nativeBindings(answer('{"summary":"完整梗概","questions":[错误]}'));
  await worker.generate({ ...task, kind: "overview" }, clip, config);
  expect(requests).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({ type: "overview-ready", analysis: { summary: "完整梗概" } });
  expect(events.at(-1)).not.toHaveProperty("analysis.questions");
});

it("概览缓存保留结论、章节与章节引用块，重复请求不再提交模型", async () => {
  const source = { ...clip, subtitleBody: [
    { from: 1, to: 10, content: "字幕内容" },
    { from: 10, to: 14, content: "天空的颜色" },
    { from: 14, to: 20, content: "取决于光的路径。" }
  ] };
  const chapterSummary = "内容\n\n> [0:10] 天空的颜色取决于光的路径。";
  const content = JSON.stringify({
    hasConclusion: true,
    summary: "摘要", chapters: [{ timestampSeconds: 1, title: "章节", summary: chapterSummary }],
    questions: ["结论是什么？", null, "结论是什么？", "依据是什么？", "如何应用？", "如何复现？"]
  });
  const { worker, requests, events } = nativeBindings(answer(content));
  await worker.generate({ ...task, kind: "overview" }, source, config);
  await worker.generate({ ...task, kind: "overview" }, source, config);
  expect(requests).toHaveLength(1);
  expect(events).toContainEqual(expect.objectContaining({
    type: "overview-delta", text: "摘要", hasConclusion: true,
    chapter: expect.objectContaining({ from: 1, summary: chapterSummary })
  }));
  const ready = events.at(-1)!;
  expect(ready).toMatchObject({
    type: "overview-ready",
    analysis: {
      hasConclusion: true, summary: "摘要", chapters: [{ from: 1, summary: chapterSummary }],
      questions: ["结论是什么？", "依据是什么？", "如何应用？"]
    }
  });
  expect(ready).not.toHaveProperty("analysis.quotes");
});

it("分片中的嵌套内容不冒充结论，章节摘要可先流式读取且不再产出旧金句字段", async () => {
  const content = chunk({ content: '{"hasConclusion":fa' }, null) +
    chunk({ content: 'lse,"summary":"一次观测","chapters":[{"timestampSeconds":1,"title":"记录","summary":"**光线**的变化' }, null) +
    chunk({ content: '\\n\\n记录中带有 } 和 \\"引号\\"。","extra":{"hasConclusion":true}}],' }, null) +
    chunk({ content: '}' }, "stop") + "data: [DONE]\n\n";
  const { worker, events } = nativeBindings(content);
  await worker.generate({ ...task, kind: "overview" }, clip, config);
  const summary = '**光线**的变化\n\n记录中带有 } 和 "引号"。';
  expect(events.filter(event => event.type === "overview-delta")).toMatchObject([
    { text: "一次观测" }, { text: "", chapter: { summary } }
  ]);
  const ready = events.at(-1)!;
  expect(ready).toMatchObject({ type: "overview-ready", analysis: { chapters: [{ summary }] } });
  expect(ready).not.toHaveProperty("analysis.hasConclusion");
  expect(ready).not.toHaveProperty("analysis.quotes");
});

it("概览分区缓存按梗概与章节隔离，主动刷新才请求新版", async () => {
  const { worker, requests, events } = nativeBindings(
    answer('{"summary":"仅摘要"}'),
    answer('{"hasConclusion":true,"summary":"完整摘要","chapters":[{"timestampSeconds":1,"title":"章节","summary":"内容"}]}'),
    answer('{"hasConclusion":true,"summary":"刷新摘要","chapters":[{"timestampSeconds":1,"title":"章节","summary":"新内容"}]}')
  );
  const request = { ...task, kind: "overview" as const };
  await worker.generate(request, clip, { ...config, settings: { overviewAiChapters: false } });
  expect(requests).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({ type: "overview-ready", analysis: { summary: "仅摘要" } });
  await worker.generate(request, clip, { ...config, settings: { overviewAiChapters: false } });
  expect(requests).toHaveLength(1);
  await worker.generate(request, clip, config);
  expect(requests).toHaveLength(2);
  expect(events.at(-1)).toMatchObject({
    type: "overview-ready",
    analysis: { hasConclusion: true, summary: "完整摘要", chapters: [{ from: 1, summary: "内容" }] }
  });
  await worker.generate(request, clip, config);
  expect(requests).toHaveLength(2);
  await worker.generate({ ...request, forceRefresh: true }, clip, config);
  expect(requests).toHaveLength(3);
  expect(events.at(-1)).toMatchObject({
    type: "overview-ready",
    analysis: { hasConclusion: true, summary: "刷新摘要", chapters: [{ from: 1, summary: "新内容" }] }
  });
});

it("概览输出截断后新流的首个摘要增量替换旧预览", async () => {
  const first = chunk({ content: '{"summary":"旧摘要' }, "length") + "data: [DONE]\n\n";
  const retry = chunk({ content: '{"summary":"新' }, null) +
    chunk({ content: '摘要","chapters":[]}' }, "stop") + "data: [DONE]\n\n";
  const { worker, events } = nativeBindings(first, retry);
  await worker.generate({ ...task, kind: "overview" }, clip, config);
  expect(events.filter(event => event.type === "overview-delta")).toEqual([
    { ...task, type: "overview-delta", text: "旧摘要" },
    { ...task, type: "overview-delta", text: "新", reset: true },
    { ...task, type: "overview-delta", text: "摘要" }
  ]);
  expect(events.at(-1)).toMatchObject({ type: "overview-ready", analysis: { summary: "新摘要" } });
});

it("阻塞读取时停止生成立即取消原生请求并停止派发事件", async () => {
  const { worker, events } = nativeBindings();
  let release: () => void;
  const reading = new Promise<void>(resolve => { release = resolve; });
  let finish: (value: null) => void;
  const pending = new Promise<null>(resolve => { finish = resolve; });
  vi.stubGlobal("__httpRead", () => { release(); return pending; });
  const cancel = vi.fn(() => finish(null));
  vi.stubGlobal("__httpCancel", cancel);
  const job = worker.generate(chat(), clip, config);
  await reading;
  expect(worker.storage.getActiveClipKeys()).toEqual(new Set([task.clipKey]));
  abortGeneration();
  expect(cancel).toHaveBeenCalledWith("0");
  await expect(job).rejects.toMatchObject({ name: "AbortError" });
  expect(events).toEqual([]);
});

const longClip = {
  ...clip,
  videoDuration: 1900,
  subtitleBody: [
    { from: 0, to: 12, content: "片头内容" },
    { from: 912, to: 1900, content: "后段内容" }
  ]
};

it("按时间提问后，重开会话追问仍保留首轮的目录前缀", async () => {
  const { worker, requests } = nativeBindings(answer("第一轮"), answer("第二轮"));
  const initial = { ...chat(), messages: [{ role: "user" as const, content: "00:10 讲了什么？" }] };
  const history = createHistory(worker.storage);
  await history.begin(initial, longClip);
  let mode: ChatTranscriptMode | undefined;
  await worker.generate(initial, longClip, config, value => { mode = value; });
  const reply = { role: "assistant" as const, content: "第一轮" };
  await history.finish(task.clipKey, "chat", reply, mode);
  const reopened = createHistory(createStoragePort());
  const followup = { ...initial, messages: [...initial.messages, reply, { role: "user" as const, content: "谢谢" }] };
  const transcriptMode = await reopened.begin(followup, longClip);
  await worker.generate({ ...followup, ...(transcriptMode ? { transcriptMode } : {}) }, longClip, config);
  await reopened.finish(task.clipKey, "chat", { role: "assistant", content: "第二轮" });
  expect(JSON.parse(requests[1]).messages[0]).toEqual(JSON.parse(requests[0]).messages[0]);
  expect((await reopened.loadConversation(task.clipKey, initial.conversationId))?.transcriptMode).toBe("hybrid");
});

function relayWindow(timestampSeconds: number) {
  return answer(JSON.stringify({
    chapters: [{ title: "章节", timestampSeconds, summary: "分段论点", keyEntities: ["术语"] }],
    nextStateCard: { rollingSummary: "窗口主线", openThreads: [], confirmedEntities: [] }
  }));
}

it("长视频接力按窗口预览章节，摘要只推送全片内容，缓存命中不重复推送", async () => {
  const summary = chunk({ content: '{"summary":"全片' }, null) +
    chunk({ content: '摘要","questions":["为什么？","何时用？","举个例子？"]}' }, "stop") + "data: [DONE]\n\n";
  const { worker, events, requests } = nativeBindings(relayWindow(0), relayWindow(912), summary);
  await worker.generate({ ...task, kind: "overview" }, longClip, config);
  await worker.generate({ ...task, kind: "overview" }, longClip, config);
  expect(requests).toHaveLength(3);
  expect(requests.filter(request => request.includes("以观众口吻"))).toEqual(requests.slice(-1));
  expect(events.filter(event => event.type === "overview-delta")).toMatchObject([
    { chapter: { from: 0, summary: "分段论点" } },
    { chapter: { from: 912, summary: "分段论点" } },
    { text: "全片" }, { text: "摘要" }
  ]);
  expect(events.at(-1)).toMatchObject({
    type: "overview-ready", analysis: { summary: "全片摘要", questions: ["为什么？", "何时用？", "举个例子？"] }
  });
});

function encodeVarintBytes(value: number): number[] {
  const bytes: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return bytes;
}

function encodeDanmakuSegReply(items: Array<{ progressMs: number; content: string; likes: number }>): Uint8Array {
  const encoder = new TextEncoder();
  const body: number[] = [];
  for (const item of items) {
    const textBytes = encoder.encode(item.content);
    const elem = [
      (2 << 3) | 0, ...encodeVarintBytes(item.progressMs),
      (3 << 3) | 0, 1,
      (7 << 3) | 2, ...encodeVarintBytes(textBytes.length), ...textBytes,
      (15 << 3) | 0, ...encodeVarintBytes(item.likes)
    ];
    body.push((1 << 3) | 2, ...encodeVarintBytes(elem.length), ...elem);
  }
  return new Uint8Array(body);
}

it("隔离运行上下文生成首轮含弹幕对话时，经宿主内存回调将 danmakuDigest 传给 finish 落盘且不写 local 临时键", async () => {
  const dmBytes = encodeDanmakuSegReply([
    { progressMs: 12_000, content: "高赞弹幕勘误：单位是秒", likes: 10 },
    { progressMs: 12_500, content: "高赞弹幕勘误：单位是秒", likes: 9 }
  ]);
  const { requestUrls, rows } = nativeBindings(dmBytes, answer("首轮总结见 00:12"));
  const initial = { ...chat(), messages: [{ role: "user" as const, content: "总结视频" }] };
  const sharedHistory = createHistory(createStoragePort());
  await sharedHistory.begin(initial, clip);

  let capturedDanmaku: unknown;
  vi.resetModules();
  const isolatedAi = await import("../../packages/mobile-core/src/core-worker/ai");
  await isolatedAi.generate.call(
    { http: createHttpPort(), storage: createStoragePort() },
    initial,
    clip,
    { ...config, settings: { summaryIncludeDanmaku: true } },
    undefined,
    (digestJson) => {
      capturedDanmaku = JSON.parse(digestJson);
    }
  );

  expect([...rows.keys()].filter((key) => key.startsWith("androidPendingChatDanmaku:"))).toEqual([]);
  await sharedHistory.finish(
    task.clipKey,
    "chat",
    { role: "assistant", content: "首轮总结见 00:12" },
    undefined,
    capturedDanmaku
  );

  const saved = await sharedHistory.loadConversation(task.clipKey, initial.conversationId);
  expect(saved?.danmakuDigest?.featuredItems).toEqual([
    { timeSec: 12, content: "高赞弹幕勘误：单位是秒", count: 2, likes: 19, isUp: false }
  ]);
  expect([...rows.keys()].filter((key) => key.startsWith("androidPendingChatDanmaku:"))).toEqual([]);
  expect(requestUrls.filter((u) => u.includes("dm/web/seg.so"))).toHaveLength(1);
});
