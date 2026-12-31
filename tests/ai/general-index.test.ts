import { describe, expect, it } from "vitest";
import { applyGeneralIndexChanges, DamagedIndex, queryGeneralIndex, type GeneralIndexChange, type GeneralIndexStore } from "@biliscript/core/ai/general-index";
import type { ChatSessionMessage } from "@biliscript/core/ai/conversation-types";
import {
  createGeneralHistoryTools, precheckGeneralHistory, readGeneralHistoryContext
} from "@biliscript/core/ai/general-recall";

const messages: ChatSessionMessage[] = [
  { id: "first", role: "user", content: "找回 Rust Tokio 集成步骤", segmentId: "a" },
  { id: "other", role: "user", content: "晚饭吃什么", segmentId: "b" },
  { id: "answer", role: "assistant", content: "Tokio 的异步运行时", segmentId: "a" },
  { id: "latest", role: "user", content: "再讲讲 Tokio", segmentId: "a" }
];
const query = { activeSegmentId: "a", userText: "之前提到的 Tokio", coveredMessageCount: 2 };

function execute(messages: ChatSessionMessage[], name: string, args: Record<string, unknown>) {
  const tool = createGeneralHistoryTools({ getMessages: () => messages }).find(item => item.name === name);
  if (!tool) throw new Error(name);
  return tool.execute({
    call: { id: "call", type: "function", function: { name, arguments: JSON.stringify(args) } },
    rawArguments: JSON.stringify(args), parsedArgs: args, hopIndex: 0,
    emitStatus() {}, emitNotice() {}
  });
}

function storage(values = new Map<string, string>()) {
  const reads: string[][] = [];
  const writes: string[][] = [];
  return {
    values, writes, reads,
    async read(keys: string[]) {
      reads.push(keys);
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
  } satisfies GeneralIndexStore & { values: Map<string, string>; writes: string[][]; reads: string[][] };
}

function change(seq: number, content: string, id = "m" + seq): GeneralIndexChange {
  return { id, seq, segmentPosition: seq - 1, message: { id, role: "user", content, segmentId: "a" } };
}

function dropPosting(store: ReturnType<typeof storage>, term: string) {
  const posting = [...store.values].find(([key, value]) => key.startsWith("p:") && value.includes(term));
  if (!posting) throw new Error("缺少测试词项 " + term);
  store.values.delete(posting[0]);
}

describe("通用主流召回", () => {
  it("补建后只读命中块，追加高频词不重写旧块，稀有词仍能命中较早的消息", async () => {
    const store = storage();
    const history = Array.from({ length: 1024 }, (_, i) => change(i + 1, i === 2 ? "rust tokio" : "rust"));
    await applyGeneralIndexChanges(store, history);
    const reopened = storage(store.values);
    await applyGeneralIndexChanges(reopened, [change(1025, "rust")]);
    expect(reopened.writes.flat().filter(key => key.startsWith("p:"))).toHaveLength(1);
    expect(reopened.writes.flat()).not.toContain("b:0");
    reopened.reads.length = 0;
    const result = await queryGeneralIndex(reopened, {}, "rust tokio");
    expect(result.candidates).toHaveLength(24);
    expect(result.partial).toBe(true);
    expect(result.unavailable).toBeUndefined();
    expect(result.candidates[0]).toMatchObject({ msgId: "m3", rareCount: 1 });
    expect(reopened.reads.flat().some(key => key.startsWith("d:"))).toBe(false);
    expect(reopened.reads.flat().filter(key => key.startsWith("b:")).length).toBeLessThanOrEqual(5);
  });

  it("按 id 合并同批变更，跨块换序号后删除旧词，不影响同词其他消息", async () => {
    const store = storage();
    await applyGeneralIndexChanges(store, [change(1, "rust tokio"), change(2, "rust")]);
    const edited = change(70, "sqlite", "m1");
    await applyGeneralIndexChanges(store, [{ id: "m1", seq: 1, segmentPosition: 0 }, edited]);
    await applyGeneralIndexChanges(store, [edited]);
    expect(store.writes[1]).not.toContain("d:m2");
    expect((await queryGeneralIndex(store, {}, "tokio")).candidates).toEqual([]);
    expect((await queryGeneralIndex(store, {}, "rust")).candidates.map(row => row.msgId)).toEqual(["m2"]);
    expect((await queryGeneralIndex(store, {}, "sqlite")).candidates.map(row => row.seq)).toEqual([70]);
    expect(JSON.parse(store.values.get("meta") ?? "{}").count).toBe(2);
    await applyGeneralIndexChanges(store, [
      { id: "m1", seq: 70, segmentPosition: 69 }, { id: "m2", seq: 2, segmentPosition: 1 }
    ]);
    expect(store.values.size).toBe(0);
  });

  it("乱序补建相邻块，移除再补回中间块时保留两端", async () => {
    const store = storage();
    await applyGeneralIndexChanges(store, [change(129, "rust"), change(1, "rust"), change(65, "rust")]);
    await applyGeneralIndexChanges(store, [change(65, "sqlite")]);
    expect((await queryGeneralIndex(store, {}, "rust")).candidates.map(row => row.seq)).toEqual([129, 1]);
    await applyGeneralIndexChanges(store, [change(65, "rust")]);
    expect((await queryGeneralIndex(store, {}, "rust")).candidates.map(row => row.seq)).toEqual([129, 65, 1]);
  });

  it("按段内原始位置排除活跃段尾部，按继承域名、时间过滤，不索引思考文本", async () => {
    const store = storage();
    await applyGeneralIndexChanges(store, [
      { ...change(1, "tokio"), pageOrigin: "https://docs.example.org" },
      { ...change(2, ""), message: { role: "assistant", content: "<think>secret</think>tokio", createdAt: 20, segmentId: "b" },
        pageOrigin: "https://docs.example.org" },
      { ...change(3, "tokio"), segmentPosition: 2 }
    ]);
    const active = await queryGeneralIndex(store, query, "tokio");
    expect(active.candidates.map(row => row.seq).sort()).toEqual([1, 2]);
    expect((await queryGeneralIndex(store, {}, "", { domain: "example.org", minTs: 10 })).candidates.map(row => row.seq)).toEqual([2]);
    expect((await queryGeneralIndex(store, {}, "secret")).candidates).toEqual([]);
  });

  it("BM25 优先命中密集的消息，中文双字词可直接校验原文", async () => {
    const store = storage();
    await applyGeneralIndexChanges(store, [
      change(1, "tokio tokio 异步调度器"), change(2, "tokio " + "rust ".repeat(100))
    ]);
    const result = await queryGeneralIndex(store, {}, "tokio");
    expect(result.candidates.map(row => row.seq)).toEqual([1, 2]);
    expect(result.candidates[0].score).toBeGreaterThan(result.candidates[1].score);
    const chinese = await queryGeneralIndex(store, {}, "调度器");
    expect(chinese.candidates[0].matchedTerms).toContain("度器");
  });

  it.each(["BV1xx411c7mD", "https://example.org/install", "example.org", "getSessionId", "user_name", "v2.0.1"])(
    "实体 %s 参与精确召回", async (entity) => {
      const store = storage();
      await applyGeneralIndexChanges(store, [change(1, "记录 " + entity)]);
      const result = await queryGeneralIndex(store, {}, entity);
      expect(result.candidates[0].matchedTerms).toContain(entity.toLowerCase());
      expect(result.candidates[0].hasVeryRareEntity).toBe(true);
    }
  );

  it("缺词频块时按序号定位修复，单条重写可还原同块其他消息", async () => {
    const store = storage();
    await applyGeneralIndexChanges(store, [change(1, "rust"), change(2, "rust"), change(65, "rust")]);
    dropPosting(store, "rust");
    const broken = await queryGeneralIndex(store, {}, "rust");
    expect(broken.partial).toBe(true);
    expect(broken.repair).toEqual(Array.from({ length: 64 }, (_, i) => i + 1));
    expect(broken.candidates.map(row => row.seq)).toEqual([65]);
    await applyGeneralIndexChanges(store, [change(1, "rust")]);
    const repaired = await queryGeneralIndex(store, {}, "rust");
    expect(repaired.partial).toBe(false);
    expect(repaired.candidates.map(row => row.seq)).toEqual([65, 2, 1]);
  });

  it("消息位置块损坏后跨块编辑，未编辑消息仍可检索", async () => {
    const store = storage();
    await applyGeneralIndexChanges(store, [change(1, "rust"), change(2, "tokio")]);
    store.values.set("b:0", "invalid");
    expect((await queryGeneralIndex(store, {}, "tokio")).repair).toContain(2);
    await applyGeneralIndexChanges(store, [change(65, "sqlite", "m1")]);
    const repaired = await queryGeneralIndex(store, {}, "tokio");
    expect(repaired.partial).toBe(false);
    expect(repaired.candidates.map(row => row.seq)).toEqual([2]);
  });

  it("空词频块和位置块按损坏处理，增量写入时恢复未编辑消息", async () => {
    const store = storage();
    await applyGeneralIndexChanges(store, [change(1, "rust"), change(2, "rust")]);
    const key = [...store.values.keys()].find(key => key.startsWith("p:"));
    store.values.set(key ?? "", "[]");
    store.values.set("b:0", "[]");
    expect((await queryGeneralIndex(store, {}, "rust")).repair).toContain(2);
    await applyGeneralIndexChanges(store, [change(1, "sqlite")]);
    expect((await queryGeneralIndex(store, {}, "rust")).candidates.map(row => row.seq)).toEqual([2]);
  });

  it("丢失反向记录时重写同一条消息请求重建，避免重复计数", async () => {
    const store = storage();
    await applyGeneralIndexChanges(store, [change(1, "rust")]);
    store.values.delete("d:m1");
    await expect(applyGeneralIndexChanges(store, [change(1, "sqlite")])).rejects.toThrow(DamagedIndex);
  });

  it("区分未补建、版本过期、词项目录缺失和临时读写错误", async () => {
    const store = storage();
    const fail = async () => { throw new Error("unavailable"); };
    const changes = [change(1, "rust")];
    expect((await queryGeneralIndex(store, {}, "rust")).unavailable).toBe(true);
    await expect(applyGeneralIndexChanges({ ...store, write: fail }, changes)).rejects.toThrow("unavailable");
    await applyGeneralIndexChanges(store, changes);
    await expect(queryGeneralIndex({ read: fail }, {}, "rust")).rejects.toThrow("unavailable");
    const key = [...store.values.keys()].find(key => key.startsWith("t:"));
    store.values.delete(key ?? "");
    await expect(queryGeneralIndex(store, {}, "rust")).rejects.toThrow(DamagedIndex);
    store.values.set("meta", JSON.stringify({ ...JSON.parse(store.values.get("meta") ?? "{}"), version: "obsolete" }));
    await expect(applyGeneralIndexChanges(store, changes)).rejects.toThrow(/版本/);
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
