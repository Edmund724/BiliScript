import { checkIdle } from "./host.mjs";
import meta from "../../../tests/fixtures/bilibili/bilingual-walkthrough/meta.json";
import bundles from "../../../tests/fixtures/bilibili/bilingual-walkthrough/bundles.json";
import bodies from "../../../tests/fixtures/bilibili/bilingual-walkthrough/bodies.json";
import fixture from "../../../tests/fixtures/mobile-replay/stream.json";

const { request, response, expected } = fixture;
const { sampleBvid: bvid, sampleAid: aid, sampleCid: cid, sampleDuration: duration } = meta;
const bundle = bundles[bvid];
const calls = new Map();
let serial = 0;
let opened = 0;
let late = 0;
let current;
const trace = [];
let changeReply = false;
const replacement = response.alternateDelta;

function check(pass, message) {
  if (!pass) throw new Error(message);
}

function biliResponse({ pathname: path, searchParams }) {
  if (path === "/x/polymer/web-dynamic/v1/opus/detail" && searchParams.get("id") === "112233445566778899") {
    return { code: 0, data: { item: {
      basic: { comment_type: 17, comment_id_str: "112233445566778899" },
      modules: [
        { module_author: { name: "作者甲", mid: 42 } },
        { module_content: { paragraphs: [
          { text: { nodes: [{ word: { words: "图文回放样本" } }] } },
          { pic: { pics: [{ url: "https://i0.hdslb.com/bfs/new_dyn/a.jpg" }] } }
        ] } }
      ]
    } } };
  }
  if (path === "/x/web-interface/view") {
    return { code: 0, data: {
      aid, bvid, title: "AI 与幻觉的讨论", owner: { name: "BiliScript", mid: 42 },
      pages: [{ cid, page: 1, part: "双语样本", duration }]
    } };
  }
  if (path === "/x/web-interface/nav") {
    return { code: 0, data: { wbi_img: {
      img_url: "https://i0.hdslb.com/bfs/wbi/0123456789abcdef0123456789abcdef.png",
      sub_url: "https://i0.hdslb.com/bfs/wbi/fedcba9876543210fedcba9876543210.png"
    } } };
  }
  if (path === "/x/web-interface/view/conclusion/get" && searchParams.get("w_rid") && searchParams.get("up_mid") === "42") {
    return { code: 0, data: { code: 0, model_result: {
      result_type: 2, summary: "核实信息来源。",
      outline: [{ title: "原始资料", timestamp: 13, part_outline: [{ timestamp: 14, content: "核对原文" }] }]
    } } };
  }
  if (path === "/x/v2/reply/main") {
    const latest = searchParams.get("mode") === "2";
    return { code: 0, data: { replies: [latest
      ? { rpid: 2, ctime: 1735689600, content: { message: "近期勘误" } }
      : { rpid: 1, like: 28, content: { message: "查看原始资料" } }
    ] } };
  }
  if (path === "/x/v2/reply/reply") {
    return { code: 0, data: { replies: [{ mid: 42, ctime: 1735603200, content: { message: "作者回复" } }] } };
  }
  if (path.startsWith("/x/player/")) return bundle;
  if (path === "/x/tag/archive/tags") return { code: 0, data: [] };
  if (path.includes("/walkthrough-fixture/")) return bodies[path.split("/").at(-1).replace(/\.json$/, "")];
  return { code: -404 };
}

function stream(body, attempt) {
  const payload = JSON.parse(new TextDecoder().decode(body));
  check(payload.model === request.model && payload.stream && JSON.stringify(payload.messages.at(-1)).includes(request.question), "model-input");
  const input = JSON.stringify(payload.messages);
  check(input.includes("图文回放样本") === current.article, "article-isolation");
  const original = expected.retry[1].slice("delta:".length);
  const sse = changeReply && attempt === 2 ? response.sse.replace(original, replacement) : response.sse;
  const bytes = new TextEncoder().encode(sse);
  const offsets = [0, ...response.cuts, bytes.length];
  return offsets.slice(1).map((end, i) => bytes.subarray(offsets[i], end));
}

Object.assign(globalThis, {
  __httpReserve: () => String(++serial),
  async __httpOpen(id, raw, body) {
    const { url } = JSON.parse(raw);
    const model = url === request.endpoint;
    if (model) opened++;
    const chunks = model ? stream(body, opened) : [new TextEncoder().encode(JSON.stringify(biliResponse(new URL(url))))];
    calls.set(id, { chunks, index: 0, cancel: model && opened === 1 });
    return JSON.stringify({ url, status: 200, headers: { "content-type": model ? "text/event-stream" : "application/json" } });
  },
  async __httpRead(id) {
    const call = calls.get(id);
    const chunk = call.chunks[call.index++];
    if (call.cancel && call.index === 3) {
      check(current.events.length === 1, "missing-first-delta");
      const pending = __replayRead(id, chunk, true);
      await __replayBlocked();
      biliscriptCore.abortGeneration();
      const result = await pending;
      late++;
      return result;
    }
    return chunk ? __replayRead(id, chunk, false) : null;
  },
  __httpCancel(id) {
    const call = calls.get(id);
    calls.delete(id);
    if (call?.cancel) __replay.cancel(id);
  },
  __aiTakeSteers: async () => "[]",
  __aiEvent(raw) {
    const frame = JSON.parse(raw);
    check(frame.requestId === current.id && frame.conversationId === current.conversation, "wrong-session");
    const event = frame.event;
    current.events.push(event.type === "token" ? "delta:" + event.data : event.type);
  }
});

async function openVideo() {
  const { reader } = biliscriptCore;
  const session = await reader.prepareOpen("https://www.bilibili.com/video/" + bvid);
  reader.finishOpen(session.clipKey);
  check(session.clip.selectedSubtitleLang === "ai-" + request.track, "subtitle-track");
  const summary = await reader.loadOfficialSummary(session.clipKey);
  check(summary?.summary === "核实信息来源。" && summary.chapters[0]?.from === 13 && opened === 0, "official-summary");
  const { comments } = await biliscriptCore.loadCommunity(session.clip);
  check(comments.comments.some(c => c.source === "latest" && c.publishedAt === 1735689600), "latest-comment");
  check(comments.comments.some(c => c.source === "hot" && c.subReplies?.[0]?.isAuthor), "hot-reply");
  const zh = session.clip.subtitleBody;
  const english = bundle.data.subtitle.subtitles.find(track => track.lan === "ai-en");
  const en = await reader.loadSubtitles(session.clipKey, english.id_str);
  check(zh.length === 69 && en.body.length === 51 && zh.filter(cue => cue.content.includes("AI")).length === 20, "subtitle-counts");
  return session;
}

async function openArticle() {
  const result = await biliscriptCore.reader.resolveReadingInput("https://t.bilibili.com/112233445566778899");
  const { article } = result;
  check(result.kind === "article" && article.author === "作者甲" && article.images.length === 1, "article-content");
  check(article.prompt.includes("近期勘误") && article.prompt.includes("untrusted_external_content"), "article-prompt");
  check(opened === 0 && __bsStorage.cacheEmpty(), "article-no-video");
  const content = article.prompt;
  return [{ name: "动态.txt", mime: "text/plain", content, byteLength: new TextEncoder().encode(content).length }];
}

async function run(kind, round) {
  const bytes = new Uint8Array([1, 0, 255, 127, 2]);
  const copy = __replay.echo(bytes.subarray(1, 4));
  bytes.fill(0);
  check(copy.join(",") === "0,255,127", "binary-ownership");
  const before = JSON.parse(__bsStorage.settingsSnapshot());
  await biliscriptCore.settings.saveSettings({ enableCostGuard: true });
  const stale = __bsStorage.saveSettings(before.revision, "{}");
  check(typeof stale === "string" && (await biliscriptCore.settings.getSettings()).enableCostGuard === true, "stale-settings");
  const video = kind === "video";
  changeReply = video && round === 2;
  const { clipKey, clip } = video ? await openVideo() : {
    clipKey: biliscriptCore.GENERAL_CHAT_CONTEXT_KEY, clip: { isVideoContext: false }
  };
  const attachments = video ? undefined : await openArticle();
  const id = kind + "-" + round;
  check(__replay.id() === id, "session-id");
  const conversation = __winterUuid();
  const config = {
    provider: { protocol: "openai", baseUrl: request.endpoint.replace(/\/chat\/completions$/, ""), model: request.model, requiresKey: false },
    settings: { enableCostGuard: false, autoGenerateQuestions: false, webSearchEnabled: false }, searchProviders: []
  };
  async function generate(attempt) {
    current = { id: id + "-" + attempt, conversation, events: [], article: !video };
    try {
      await biliscriptCore.generate({
        kind: "chat", clipKey, requestId: current.id, conversationId: conversation,
        messages: [{ role: "user", content: request.question, attachments }]
      }, clip, config);
    } catch (error) {
      if (error.name !== "AbortError") throw error;
      current.events.push("cancelled");
    }
    const wanted = expected[attempt].slice();
    if (changeReply && attempt === "retry") wanted[1] = "delta:" + replacement;
    check(JSON.stringify(current.events) === JSON.stringify(wanted), "events-" + attempt);
    trace.push(current.events.join(","));
    check(!calls.size, "open-http");
  }
  await generate("cancelled");
  await generate("retry");
  check(opened === 2 && late === 1, "http-order");
  checkIdle();
  return "ok id=" + id + " batch=" + __replayBatch + (video ? " zh=69 en=51 ai=20" : "") +
    " changed=" + Number(changeReply) + " late=" + late + " retry=1 inflight=" + calls.size +
    " events=" + trace.join("|");
}

globalThis.startReplay = async (kind, round) => {
  const cancelled = setTimeout(() => { throw new Error("cancelled-timer"); }, 0);
  clearTimeout(cancelled);
  await new Promise(resolve => setTimeout(resolve, 1));
  return run(kind, round);
};
