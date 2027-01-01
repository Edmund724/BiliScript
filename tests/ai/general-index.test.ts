import { describe, expect, it } from "vitest";
import {
  applyGeneralIndexChanges, DamagedIndex, queryGeneralIndex,
  type GeneralHistoryScope, type GeneralIndexChange, type GeneralIndexStore
} from "@biliscript/core/ai/general-index";
import { pageKey, shardOf } from "@biliscript/core/ai/general-index-directory";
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

function captionHistory() {
  return [
    { ...change(1, "字幕 字幕 字幕 字幕 字幕"), pageOrigin: "https://old.example.org" },
    ...Array.from({ length: 256 }, (_, i) => change(i + 2, "今天讨论了一次关于字幕的事情，请继续推进这次的工作"))
  ];
}

function timed(seq: number, createdAt: number, content = "rust"): GeneralIndexChange {
  const id = "m" + seq;
  return { id, seq, segmentPosition: seq - 1, message: { id, role: "user", content, createdAt, segmentId: "a" } };
}

function varied(seq: number) {
  const text = "字幕 ".repeat(seq % 4) + "sqlite ".repeat(seq % 7) + "翻译 ".repeat(seq % 3) + "清理 ".repeat(seq % 11);
  return { ...timed(seq, seq % 39, text || "空白"), pageOrigin: "https://docs" + (seq % 5) + ".example.org" };
}

async function compareRankings(
  store: ReturnType<typeof storage>, query: string, limit: number,
  filter: { domain?: string; minTs?: number; excludeIds?: ReadonlySet<string> } = {}, scope: GeneralHistoryScope = {}
) {
  const ranked = storage(store.values);
  const full = storage(store.values);
  const fast = await queryGeneralIndex(ranked, scope, query, { ...filter, limit });
  const fullFilter = { ...filter, limit, exhaustive: true };
  const all = await queryGeneralIndex(full, scope, query, fullFilter);
  expect(all.candidates).toHaveLength(limit);
  expect(fast.partial).toBe(false);
  expect(fast.candidates).toEqual(all.candidates);
  return {
    seqs: fast.candidates.map(row => row.seq),
    metadataReads: ranked.reads.flat().filter(key => key.startsWith("b:")).length,
    scoreReads: ranked.reads.flat().filter(key => /^[pPlL]:/.test(key)).length,
    reads: ranked.reads.flat().length, fullReads: full.reads.flat().length
  };
}

describe("通用历史全局排序", () => {
  it("追加第 257 条后仍将最早的高相关字幕记录排在第一", async () => {
    const store = storage();
    const history = captionHistory();
    await applyGeneralIndexChanges(store, history.slice(0, 256));
    expect((await queryGeneralIndex(store, {}, "字幕")).candidates[0].seq).toBe(1);
    await applyGeneralIndexChanges(store, history.slice(256));
    expect((await queryGeneralIndex(store, {}, "字幕")).candidates[0].seq).toBe(1);
  });

  it("域名过滤后只有最早一条匹配，仍能返回这条记录", async () => {
    const store = storage();
    await applyGeneralIndexChanges(store, captionHistory());
    const result = await queryGeneralIndex(store, {}, "字幕", { domain: "old.example.org" });
    expect(result.candidates.map(row => row.seq)).toEqual([1]);
  });

  it("同分时先按消息时间再按序号排序，不受块的补建顺序影响", async () => {
    const store = storage();
    const history = Array.from({ length: 640 }, (_, i) => timed(i + 1, 20));
    await applyGeneralIndexChanges(store, history.slice(384));
    await applyGeneralIndexChanges(store, [timed(1, 30), ...history.slice(1, 192)]);
    await applyGeneralIndexChanges(store, history.slice(192, 384));
    const result = await compareRankings(store, "rust", 3);
    expect(result.seqs).toEqual([1, 640, 639]);
  });

  it("编辑或删除最强命中后按新词频和文档长度重新排序", async () => {
    const store = storage();
    await applyGeneralIndexChanges(store, Array.from({ length: 960 }, (_, i) => change(i + 1, "rust sqlite cache")));
    await applyGeneralIndexChanges(store, [change(1, "rust rust rust"), change(65, "rust")]);
    expect((await compareRankings(store, "rust", 2)).seqs).toEqual([1, 65]);
    await applyGeneralIndexChanges(store, [change(1, "rust " + "cache ".repeat(80))]);
    expect((await compareRankings(store, "rust", 2)).seqs).toEqual([65, 960]);
    await applyGeneralIndexChanges(store, [{ id: "m65", seq: 65, segmentPosition: 64 }]);
    expect((await compareRankings(store, "rust", 2)).seqs).toEqual([960, 959]);
  });

  it("多词与中文双字混排时先过滤来源、时间和活跃段再取前五名", async () => {
    const store = storage();
    await applyGeneralIndexChanges(store, Array.from({ length: 1200 }, (_, i) => varied(i + 1)));
    const result = await compareRankings(store, "翻译 字幕 sqlite", 5, {
      domain: "docs2.example.org", minTs: 16
    }, { activeSegmentId: "a", coveredMessageCount: 420 });
    expect(result.seqs.every(seq => seq <= 420 && seq % 5 === 2 && seq % 39 >= 16)).toBe(true);
  });

  it("高频词各自的最高分来自不同消息时，不必读取每个块的元数据，同分旧消息仍按时间入选", async () => {
    const store = storage();
    const history = Array.from({ length: 4096 }, (_, i) => timed(i + 1, 12, i % 2 ? "rust rust" : "sqlite sqlite"));
    const winners = [4092, 4093, 4094, 4095, 4096].map(seq => timed(seq, 10, "rust sqlite"));
    await applyGeneralIndexChanges(store, [timed(1, 11, "rust sqlite"), ...history.slice(1, 4091), ...winners]);
    const result = await compareRankings(store, "rust sqlite", 5);
    expect(result.seqs).toEqual([1, 4096, 4095, 4094, 4093]);
    expect(result.metadataReads).toBeLessThan(32);
    expect(result.scoreReads).toBeLessThan(64 * 3 / 2);
    await applyGeneralIndexChanges(store, [
      timed(1, 11, "rust sqlite " + "cache ".repeat(50)), { id: "m4096", seq: 4096, segmentPosition: 4095 }
    ]);
    const filtered = await compareRankings(store, "rust sqlite", 3, { excludeIds: new Set(["m4095"]) });
    expect(filtered.seqs).toEqual([4094, 4093, 4092]);
  });

  it("宿主无法为宽查询评分时继续检索旧块，排名与完整评分一致", async () => {
    const store = storage();
    const history = Array.from({ length: 160 }, (_, block) => [
      change(block * 64 + 1, "rust rust"), change(block * 64 + 2, "sqlite sqlite")
    ]).flat();
    await applyGeneralIndexChanges(store, [change(64, "rust sqlite"), ...history]);
    let unavailable = 0;
    const host = { ...store, scoreBlocks() { unavailable++; return undefined; } };
    const full = await queryGeneralIndex(host, {}, "rust sqlite", { limit: 5, exhaustive: true });
    await queryGeneralIndex(host, {}, "rust", { limit: 5 });
    expect(unavailable).toBe(0);
    const result = await queryGeneralIndex(host, {}, "rust sqlite", { limit: 5 });
    expect(unavailable).toBeGreaterThan(0);
    expect(result).toEqual(full);
    expect(result.candidates[0].seq).toBe(64);
  });

  it("单个中文词在每块各命中一次时，首批取齐前五名，同分旧块无需回读", async () => {
    const store = storage();
    const history = Array.from({ length: 32 }, (_, i) => timed(i * 64 + 1, i, "字幕"));
    await applyGeneralIndexChanges(store, history);
    const reopened = storage(store.values);
    const result = await queryGeneralIndex(reopened, {}, "字幕", { limit: 5 });
    expect(result.candidates.map(row => row.createdAt)).toEqual([31, 30, 29, 28, 27]);
    expect(reopened.reads).toHaveLength(2);
    expect(reopened.reads.flat().filter(key => key.startsWith("b:"))).toHaveLength(5);
  });

  it("40 个查询词中 token679 与 token712 共用倒排分片时，稀疏块中每个命中词都只计一次", async () => {
    const store = storage();
    const terms = Array.from({ length: 40 }, (_, i) => "token" + (673 + i));
    const query = terms.join(" ");
    const history = Array.from({ length: 32 }, (_, block) =>
      terms.map((term, i) => change(block * 64 + i + 1, term))).flat();
    await applyGeneralIndexChanges(store, [...history, change(64, query), change(2048, query)]);
    const result = await queryGeneralIndex(store, {}, query, { limit: 2 });
    const full = await queryGeneralIndex(store, {}, query, { limit: 2, exhaustive: true });
    expect(result).toEqual(full);
    expect(result.candidates.map(row => row.seq)).toEqual([2048, 64]);
    expect(result.candidates[0].matchedTerms).toEqual(terms);
  });

  it("查到高分旧消息后跳过不可能超过它的块，结果与完整评分一致", async () => {
    const store = storage();
    const best = Array.from({ length: 5 }, (_, i) => change(i + 1, "rust rust rust"));
    const weak = Array.from({ length: 1536 }, (_, i) => change(i + 6, "rust " + "sqlite ".repeat(12)));
    await applyGeneralIndexChanges(store, [...best, ...weak]);
    const result = await compareRankings(store, "rust", 5);
    expect(result.seqs).toEqual([5, 4, 3, 2, 1]);
    expect(result.reads).toBeLessThan(result.fullReads);
  });

  it("最高词频与最短消息分属两条时仍能剪枝，编辑中间块后能重新合并", async () => {
    const store = storage();
    const history = Array.from({ length: 960 }, (_, i) => change(i + 1,
      i % 2 ? "rust rust cache cache cache" : "rust cache cache"));
    await applyGeneralIndexChanges(store, history);
    const first = await compareRankings(store, "rust", 5);
    expect(first.reads).toBeLessThan(first.fullReads);
    await applyGeneralIndexChanges(store, [change(451, "rust rust rust")]);
    expect((await compareRankings(store, "rust", 5)).seqs[0]).toBe(451);
    await applyGeneralIndexChanges(store, [change(451, "rust cache cache")]);
    expect((await compareRankings(store, "rust", 5)).seqs).toEqual(first.seqs);
  });
});

describe("通用主流召回", () => {
  it("追加第 1025 条时合并旧组，继续追加只写新组，稀有词仍能命中较早的消息", async () => {
    const store = storage();
    const history = Array.from({ length: 1024 }, (_, i) => change(i + 1, i === 2 ? "rust tokio" : "rust"));
    await applyGeneralIndexChanges(store, history);
    const reopened = storage(store.values);
    await applyGeneralIndexChanges(reopened, [change(1025, "rust")]);
    expect([...reopened.values.keys()].filter(key => key.startsWith("o:"))).toEqual(["o:16"]);
    expect([...reopened.values.keys()].filter(key => /^[pl]:/.test(key)).sort())
      .toEqual(["l:16", pageKey(16, shardOf("rust"))]);
    expect(reopened.values.get("L:0")?.split("\n")).toHaveLength(16);
    expect(reopened.values.get("P:0:" + shardOf("rust"))?.split("\n")).toHaveLength(16);
    expect(reopened.writes.flat()).not.toContain("b:0");
    reopened.writes.length = 0;
    await applyGeneralIndexChanges(reopened, [change(1026, "rust")]);
    expect(reopened.writes.flat().filter(key => /^[PL]:/.test(key))).toEqual([]);
    reopened.reads.length = 0;
    const result = await queryGeneralIndex(reopened, {}, "rust tokio");
    expect(result.candidates).toHaveLength(24);
    expect(result.partial).toBe(false);
    expect(result.unavailable).toBeUndefined();
    expect(result.candidates[0]).toMatchObject({ msgId: "m3", rareCount: 1 });
    expect(reopened.reads.flat().some(key => key.startsWith("d:"))).toBe(false);
    expect(reopened.reads.flat().filter(key => key.startsWith("b:")).length).toBeLessThanOrEqual(5);
  });

  it("倒序补建并重放相同批次后，跨组编辑和删除只移除失效词项及空块", async () => {
    const store = storage();
    const history = [2049, 1025, 1024, 65, 1].map(seq => change(seq, "rust"));
    await applyGeneralIndexChanges(store, history.slice(0, 2));
    await applyGeneralIndexChanges(store, history.slice(2));
    await applyGeneralIndexChanges(store, history.slice(2));
    expect((await compareRankings(store, "rust", 5)).seqs).toEqual([2049, 1025, 1024, 65, 1]);
    await applyGeneralIndexChanges(store, [
      change(2050, "sqlite", "m1024"), { id: "m1025", seq: 1025, segmentPosition: 1024 }
    ]);
    expect((await compareRankings(store, "rust", 3)).seqs).toEqual([2049, 65, 1]);
    expect((await compareRankings(store, "sqlite", 1)).seqs).toEqual([2050]);
    expect(store.values.get("P:0:" + shardOf("rust"))?.split("\n")).toHaveLength(2);
    expect(store.values.get("L:0")?.split("\n")).toHaveLength(2);
    expect(store.values.has("L:1")).toBe(false);
    expect(store.values.has("P:1:" + shardOf("rust"))).toBe(false);
    expect(JSON.parse(store.values.get("meta") ?? "{}").count).toBe(4);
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
    expect(store.values.delete(pageKey(0, shardOf("rust")))).toBe(true);
    const broken = await queryGeneralIndex(store, {}, "rust");
    expect(broken.partial).toBe(true);
    expect(broken.repair).toEqual(Array.from({ length: 64 }, (_, i) => i + 1));
    expect(broken.candidates.map(row => row.seq)).toEqual([65]);
    await applyGeneralIndexChanges(store, [change(1, "rust")]);
    const repaired = await queryGeneralIndex(store, {}, "rust");
    expect(repaired.partial).toBe(false);
    expect(repaired.candidates.map(row => row.seq)).toEqual([65, 2, 1]);
  });

  it("长度块缺失后只登记受损块，重写同块消息可恢复其他消息的完整分值", async () => {
    const store = storage();
    await applyGeneralIndexChanges(store, [change(1, "rust"), change(64, "rust 字幕"), change(65, "rust")]);
    const expected = await queryGeneralIndex(store, {}, "rust 字幕", { exhaustive: true });
    store.values.delete("l:0");
    const broken = await queryGeneralIndex(store, {}, "rust 字幕");
    expect(broken.partial).toBe(true);
    expect(broken.repair).toEqual(Array.from({ length: 64 }, (_, i) => i + 1));
    expect(broken.candidates.map(row => row.seq)).toEqual([65]);
    await applyGeneralIndexChanges(store, [change(1, "rust")]);
    expect(await queryGeneralIndex(store, {}, "rust 字幕")).toEqual(expected);
  });

  it.each(["L:0", "P:0:" + shardOf("rust")])("历史组 %s 中一行损坏时只修复该块，保留前后命中", async key => {
    const store = storage();
    const history = [1, 65, 128, 1024, 1025].map(seq => change(seq, "rust"));
    await applyGeneralIndexChanges(store, history);
    const expected = await queryGeneralIndex(store, {}, "rust", { exhaustive: true });
    const rows = store.values.get(key)?.split("\n") ?? [];
    expect(rows).toHaveLength(16);
    rows[1] = "!";
    store.values.set(key, rows.join("\n"));
    const broken = await queryGeneralIndex(store, {}, "rust");
    expect(broken.partial).toBe(true);
    expect(broken.repair).toEqual(Array.from({ length: 64 }, (_, i) => i + 65));
    expect(broken.candidates.map(row => row.seq)).toEqual([1025, 1024, 1]);
    await applyGeneralIndexChanges(store, [change(65, "rust")]);
    expect(await queryGeneralIndex(store, {}, "rust")).toEqual(expected);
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
    store.values.set(pageKey(0, shardOf("rust")), "");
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
