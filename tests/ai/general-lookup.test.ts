import { describe, expect, it } from "vitest";
import type { GeneralIndexChange, GeneralMessageQuery } from "@biliscript/core/ai/general-history-port";
import { applyGeneralIndexChanges } from "@biliscript/core/ai/general-index";
import { createGeneralHistoryTools, precheckIndexedGeneralHistory } from "@biliscript/core/ai/general-recall";

function row(seq: number, content: string, segmentId = "past"): GeneralIndexChange {
  const id = "m" + seq;
  return { id, seq, segmentPosition: seq - 1, message: { id, role: "user", content, segmentId } };
}

function history(rows: GeneralIndexChange[]) {
  const values = new Map<string, string>();
  const dirty: GeneralIndexChange[] = [];
  const repairs: number[][] = [];
  const reads: GeneralMessageQuery[] = [];
  const source = {
    async read(keys: string[]) {
      const entries: Record<string, string> = {};
      for (const key of keys) {
        const value = values.get(key);
        if (value !== undefined) entries[key] = value;
      }
      return entries;
    },
    async write(changes: Record<string, string | null>) {
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) values.delete(key);
        else values.set(key, value);
      }
    },
    async repair(sequences: number[]) { repairs.push(sequences); },
    async messages(q: GeneralMessageQuery) {
      reads.push(q);
      if ("dirty" in q) return dirty.slice(-q.dirty);
      if ("recent" in q) return rows.filter(r => r.seq < (q.before ?? Infinity)).slice(-q.recent);
      if ("ids" in q) return rows.filter(r => q.ids.includes(r.id));
      if ("sequences" in q) return rows.filter(r => q.sequences.includes(r.seq));
      if ("around" in q) {
        const pos = rows.findIndex(r => r.id === q.around);
        return rows.slice(Math.max(0, pos - q.radius), pos + q.radius + 1);
      }
      throw new Error("检索不应加载整段");
    }
  };
  const tools = createGeneralHistoryTools({ source });
  const notices: string[] = [];
  async function execute(args: Record<string, unknown>, name = "conversation_search", signal?: AbortSignal) {
    const tool = tools.find(t => t.name === name);
    if (!tool) throw new Error(name);
    const rawArguments = JSON.stringify(args);
    const result = await tool.execute({
      call: { id: "c", type: "function", function: { name, arguments: rawArguments } },
      rawArguments, parsedArgs: args, hopIndex: 0, ...(signal ? { signal } : {}),
      emitStatus() {}, emitNotice(text) { notices.push(text); }
    });
    return result.content;
  }
  return { values, source, dirty, repairs, reads, execute, notices };
}

const query = "BV1xx411c7mD";
const prompt = { userText: query, activeSegmentId: "now", coveredMessageCount: 1 };

describe("通用对话按需读取", () => {
  it("全局排序取前五条时不误报检索缺失", async () => {
    const rows = Array.from({ length: 640 }, (_, i) => row(i + 1, "sqlite"));
    const { source, execute } = history(rows);
    await applyGeneralIndexChanges(source, rows);
    const reply = await execute({ query: "sqlite" });
    expect(reply).toContain("[m640 |");
    expect(reply).not.toContain("仅检索了部分记录");
  });

  it("低置信度的高分命中不会挤掉旧段长消息中的唯一 BV 号", async () => {
    const topic = "rust sqlite replay cache thread timer network model";
    const rows = [
      row(1, query + " " + "extra ".repeat(500)),
      ...Array.from({ length: 128 }, (_, i) => row(i + 2, topic)),
      ...Array.from({ length: 512 }, (_, i) => row(i + 130, "无关记录"))
    ];
    const { source, reads } = history(rows);
    await applyGeneralIndexChanges(source, rows);
    const result = await precheckIndexedGeneralHistory(source, { ...prompt, userText: topic + " " + query });
    expect(result.pointers.map(p => p.msgId)).toEqual(["m1"]);
    expect(reads).toEqual([{ dirty: 33 }, { ids: ["m1"] }]);
  });

  it("普通提问需两个不同的稀有词，有回指时一个稀有词即可触发预检", async () => {
    const rows = [row(1, "tokio mutex"), row(2, "tokio")];
    const { source } = history(rows);
    await applyGeneralIndexChanges(source, rows);
    const strict = await precheckIndexedGeneralHistory(source, { ...prompt, userText: "tokio mutex" });
    const recall = await precheckIndexedGeneralHistory(source, { ...prompt, userText: "之前说过的 tokio mutex" });
    expect(strict.pointers.map(p => p.msgId)).toEqual(["m1"]);
    expect(recall.pointers.map(p => p.msgId).sort()).toEqual(["m1", "m2"]);
  });

  it("长问题尾部的稀有词优先于开头的常见词进入预检", async () => {
    const common = Array.from({ length: 48 }, (_, i) => "topic" + i).join(" ");
    const rows = [row(1, "tokio mutex"), ...Array.from({ length: 30 }, (_, i) => row(i + 2, common))];
    const { source } = history(rows);
    await applyGeneralIndexChanges(source, rows);
    const result = await precheckIndexedGeneralHistory(source, { ...prompt, userText: common + " tokio mutex" });
    expect(result.pointers.map(p => p.msgId)).toEqual(["m1"]);
  });

  it("待删除项超过候选上限时仍能搜到旧段唯一有效命中", async () => {
    const kept = row(1, "sqlite");
    const removed = Array.from({ length: 30 }, (_, i) => row(i + 2, "sqlite"));
    const { source, dirty, execute } = history([kept]);
    await applyGeneralIndexChanges(source, [kept, ...removed]);
    dirty.push(...removed.map(({ id, seq, segmentPosition }) => ({ id, seq, segmentPosition })));
    expect(await execute({ query: "sqlite" })).toContain("[m1 |");
  });

  it("预检仅回读已归档的命中，工具按消息取相邻原文", async () => {
    const rows = [row(1, query, "now"), row(2, query, "now"), row(3, "无关记录")];
    const { source, reads, execute } = history(rows);
    await applyGeneralIndexChanges(source, rows);
    expect((await precheckIndexedGeneralHistory(source, prompt)).pointers.map(p => p.msgId)).toEqual(["m1"]);
    expect(reads).toEqual([{ dirty: 33 }, { ids: ["m1"] }]);
    expect(await execute({ msgId: "m2", around: 1 }, "conversation_read")).toContain("无关记录");
    expect(reads.at(-1)).toEqual({ around: "m2", radius: 1 });
  });

  it("编辑和删除尚未建索引时排除旧命中并检索新内容", async () => {
    const edited = row(1, "改成 v4.9.21");
    const { source, dirty, execute } = history([edited]);
    await applyGeneralIndexChanges(source, [row(1, query), row(2, query)]);
    dirty.push(edited, { id: "m2", seq: 2, segmentPosition: 1 });
    expect((await precheckIndexedGeneralHistory(source, prompt)).pointers).toEqual([]);
    expect(await execute({ query: "v4.9.21" })).toContain("改成");
  });

  it("局部缺块只回读该块，登记修复并保留其他索引", async () => {
    const rows = [row(1, query), row(70, "无关记录")];
    const { source, values, execute, reads, repairs } = history(rows);
    await applyGeneralIndexChanges(source, rows);
    values.delete("b:0");
    expect(await execute({ query })).toContain(query);
    expect(repairs).toEqual([Array.from({ length: 64 }, (_, i) => i + 1)]);
    expect(reads).not.toContainEqual(expect.objectContaining({ recent: expect.anything() }));
  });

  it("全局损坏默认只查近期，显式扫描按页找回更早的内容并报告进度", async () => {
    const rows = [row(1, query), ...Array.from({ length: 1000 }, (_, i) => row(i + 2, "无关记录"))];
    const { execute, reads, repairs, values, notices } = history(rows);
    values.set("meta", "{");
    expect(await execute({ query })).toContain("仅检索了部分记录");
    expect(repairs).toEqual([[]]);
    expect(reads).toEqual([{ dirty: 33 }, { recent: 64 }]);
    expect(await execute({ query, fullHistory: true })).toContain(query);
    expect(notices).toEqual(["正在检索对话原文，已检查 1000 条消息"]);
    expect(reads.at(-1)).toEqual({ recent: 100, before: 2 });
  });

  it("索引暂时无法读取时保留原索引，取消扫描后不再读原文", async () => {
    const { source, execute, repairs, reads } = history([row(1, query)]);
    source.read = async () => { throw new Error("存储忙"); };
    expect(await execute({ query })).toContain(query);
    expect(repairs).toEqual([]);
    const controller = new AbortController();
    controller.abort(new Error("已取消"));
    await expect(execute({ query, fullHistory: true }, "conversation_search", controller.signal)).rejects.toThrow("已取消");
    expect(reads.at(-1)).toEqual({ recent: 64 });
  });

  it("有可检索原文且队列已空时恢复丢失的统计信息，补建中不重置队列", async () => {
    const item = row(1, query);
    const { execute, dirty, repairs } = history([item]);
    dirty.push(item);
    expect(await execute({ query })).toContain(query);
    expect(repairs).toEqual([]);
    dirty.length = 0;
    expect(await execute({ query })).toContain(query);
    expect(repairs).toEqual([[]]);
  });
});
