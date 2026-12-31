import { describe, expect, it } from "vitest";
import { syncGeneralIndex, type GeneralIndexStore } from "@biliscript/core/ai/general-index";
import type { ChatSessionMessage } from "@biliscript/core/ai/conversation-types";
import {
  createGeneralHistoryTools, precheckGeneralHistory, precheckIndexedGeneralHistory, readGeneralHistoryContext
} from "@biliscript/core/ai/general-recall";

const messages: ChatSessionMessage[] = [
  { id: "first", role: "user", content: "找回 Rust Tokio 集成步骤", segmentId: "a" },
  { id: "other", role: "user", content: "晚饭吃什么", segmentId: "b" },
  { id: "answer", role: "assistant", content: "Tokio 的异步运行时", segmentId: "a" },
  { id: "latest", role: "user", content: "再讲讲 Tokio", segmentId: "a" }
];
const query = { activeSegmentId: "a", userText: "之前提到的 Tokio", coveredMessageCount: 2 };

function execute(messages: ChatSessionMessage[], name: string, args: Record<string, unknown>, store?: GeneralIndexStore) {
  const tool = createGeneralHistoryTools({ getMessages: () => messages, ...(store ? { indexStore: store } : {}) }).find(item => item.name === name);
  if (!tool) throw new Error(name);
  return tool.execute({
    call: { id: "call", type: "function", function: { name, arguments: JSON.stringify(args) } },
    rawArguments: JSON.stringify(args), parsedArgs: args, hopIndex: 0,
    emitStatus() {}, emitNotice() {}
  });
}

function storage(values = new Map<string, string>()) {
  const writes: string[][] = [];
  return {
    values, writes,
    async read(keys: string[]) {
      return Object.fromEntries(keys.flatMap(key => {
        const value = values.get(key);
        return value === undefined ? [] : [[key, value]];
      }));
    },
    async write(changes: Record<string, string | null>) {
      writes.push(Object.keys(changes));
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) values.delete(key);
        else values.set(key, value);
      }
    }
  } satisfies GeneralIndexStore & { values: Map<string, string>; writes: string[][] };
}

describe("通用主流召回", () => {
  it("按批补建时检索未覆盖的旧消息，重载后续建，完成后跳过重复写入", async () => {
    const store = storage();
    const history = messages.concat(Array.from({ length: 100 }, (_, i): ChatSessionMessage => ({
      id: "filler" + i, role: "assistant", content: "无关内容"
    })));
    expect(await syncGeneralIndex(store, history)).toBe(false);
    expect(await precheckIndexedGeneralHistory(history, query, store)).toEqual(precheckGeneralHistory(history, query));
    const reopened = storage(store.values);
    expect(await syncGeneralIndex(reopened, history)).toBe(true);
    expect(await syncGeneralIndex(reopened, history)).toBe(true);
    expect(reopened.writes).toHaveLength(1);
    expect(await precheckIndexedGeneralHistory(history, query, reopened)).toEqual(precheckGeneralHistory(history, query));
    expect(await execute(history, "conversation_search", { query: "Rust Tokio" }, reopened))
      .toEqual(await execute(history, "conversation_search", { query: "Rust Tokio" }));
  });

  it("增量修改、删消息并追加时不重写无关记录，未同步期间以原文为准", async () => {
    const store = storage();
    await syncGeneralIndex(store, messages);
    const edited: ChatSessionMessage[] = [
      { id: "first", role: "user", content: "改用 SQLite", segmentId: "a" }, messages[1],
      { id: "new", role: "assistant", content: "SQLite", segmentId: "c" }
    ];
    expect((await precheckIndexedGeneralHistory(edited, query, store)).pointers).toEqual([]);
    expect((await execute(edited, "conversation_search", { query: "Tokio" }, store)).content).toContain("未在");
    await syncGeneralIndex(store, edited);
    expect(store.writes[1]).not.toContain("d:other");
    expect(JSON.stringify([...store.values])).not.toContain("tokio");
    expect(await execute(edited, "conversation_search", { query: "SQLite" }, store))
      .toEqual(await execute(edited, "conversation_search", { query: "SQLite" }));
    await syncGeneralIndex(store, []);
    expect(store.values.size).toBe(0);
  });

  it("切换分词器版本，移除过期词项并重新补建", async () => {
    const store = storage();
    await syncGeneralIndex(store, messages);
    const saved = JSON.parse(store.values.get("meta") ?? "{}");
    store.values.set("meta", JSON.stringify({ ...saved, version: "obsolete" }));
    expect(await syncGeneralIndex(store, messages.slice(1))).toBe(true);
    expect(JSON.stringify([...store.values])).not.toContain("rust");
    expect(await precheckIndexedGeneralHistory(messages.slice(1), query, store))
      .toEqual(precheckGeneralHistory(messages.slice(1), query));
  });

  it("索引读失败时保留检索能力，写失败后可以重试", async () => {
    const store = storage();
    const fail = async () => { throw new Error("unavailable"); };
    await expect(syncGeneralIndex({ ...store, write: fail }, messages)).rejects.toThrow("unavailable");
    expect(await precheckIndexedGeneralHistory(messages, query, { read: fail }))
      .toEqual(precheckGeneralHistory(messages, query));
    expect(await syncGeneralIndex(store, messages)).toBe(true);
  });

  it("索引缺片时临时回退原文，后续编辑自动修复坏片", async () => {
    const store = storage();
    await syncGeneralIndex(store, messages);
    const missing = [...store.values].find(([key, value]) => key.startsWith("t:") && value.includes("tokio"));
    store.values.delete(missing?.[0] ?? "");
    expect(await precheckIndexedGeneralHistory(messages, query, store)).toEqual(precheckGeneralHistory(messages, query));
    expect(await syncGeneralIndex(store, messages.slice(1))).toBe(true);
    expect(store.values.has(missing?.[0] ?? "")).toBe(true);
  });

  it("并行段交错时，自动预检只排除当前段尚未压缩的部分", () => {
    expect(precheckGeneralHistory(messages, query).pointers.map(p => p.msgId).sort()).toEqual(["answer", "first"]);
  });

  it("长邻居不挤掉目标原文，按工具给出的 offset 续读", async () => {
    const history: ChatSessionMessage[] = [
      { id: "before", role: "user", content: "前".repeat(4500) },
      { id: "target", role: "assistant", content: "开头" + "正".repeat(4200) + "末尾" }
    ];
    const first = readGeneralHistoryContext(history, { msgId: "target" });
    expect(first.text).toContain("开头");
    expect(first.text.length).toBeLessThanOrEqual(4000);
    const offset = Number(first.text.match(/offset=(\d+)/)?.[1]);
    expect(offset).toBeGreaterThan(0);
    const second = await execute(history, "conversation_read", { msgId: "target", offset });
    expect(second.content).toContain("末尾");
    expect(second.content).not.toContain("开头");
    expect(second.content.match(/正/g)?.length).toBe(4202 - offset);
  });
});
