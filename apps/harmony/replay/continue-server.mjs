import { once } from "node:events";
import { createServer } from "node:http";
import { serveAudio } from "./audio-source.mjs";

const bvid = "BV1mAam6tEL9";
const aid = 117370433574329;

const pages = [
  { cid: 50001, page: 1, part: "主动提问", duration: 8 },
  { cid: 50002, page: 2, part: "同分P去重", duration: 8 },
  { cid: 50003, page: 3, part: "手动总结", duration: 8 },
  { cid: 50004, page: 4, part: "复制字幕", duration: 8 },
  { cid: 50005, page: 5, part: "分享字幕", duration: 8 },
  { cid: 50006, page: 6, part: "普通对话链接", duration: 8 },
  { cid: 50007, page: 7, part: "视频对话链接", duration: 8 },
  { cid: 50008, page: 8, part: "停止不续接", duration: 240 },
  { cid: 50009, page: 9, part: "切上下文不续接", duration: 240 },
  { cid: 50010, page: 10, part: "登录失效不续接", duration: 8 },
  { cid: 50011, page: 11, part: "模型失效不续接", duration: 240 },
  { cid: 50012, page: 12, part: "只读与反向守卫", duration: 8 },
  { cid: 50013, page: 13, part: "已有原生字幕", duration: 8 },
  { cid: 50014, page: 14, part: "字幕获取失败", duration: 8 }
];

const longCids = new Set(["50008", "50009", "50011"]);
const playByCid = {};
const rangeByCid = {};
const uploadsByCid = {};
const chatByTag = {};
const failures = [];
let totalPlayRequests = 0;
let totalRangeRequests = 0;
let totalAsrUploads = 0;
let totalChatCompletions = 0;
let totalOverviewCompletions = 0;
let modelLookupSawNoSubtitles = false;
let lastAudioCid = "unknown";

function inc(map, key) {
  map[key] = (map[key] ?? 0) + 1;
}

function json(res, data, status = 200) {
  res.writeHead(status, { "content-type": "application/json", connection: "close" });
  res.end(JSON.stringify(data));
}

function fail(res, reason, detail = "") {
  failures.push({ reason, detail });
  json(res, { error: reason }, 400);
}

function sseChunk(content) {
  return "data: " + JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] }) + "\n\n";
}

async function handleAsrUpload(req, res) {
  const key = req.headers.authorization ?? "";
  if (!key.startsWith("Bearer ") || !req.headers["content-type"]?.startsWith("multipart/form-data;")) {
    return fail(res, "invalid-asr-headers");
  }
  const parts = [];
  let size = 0;
  for await (const block of req) {
    size += block.length;
    if (size > 4 * 1024 * 1024) return fail(res, "asr-body-too-large");
    parts.push(block);
  }
  const body = Buffer.concat(parts);
  const start = body.indexOf("RIFF");
  if (start < 0 || start + 44 >= size || !body.includes("whisper-1") ||
      body.readUInt16LE(start + 22) !== 1 || body.readUInt32LE(start + 24) !== 16000 ||
      body.readUInt16LE(start + 34) !== 16) {
    return fail(res, "invalid-asr-wav");
  }
  totalAsrUploads++;
  const cid = lastAudioCid;
  inc(uploadsByCid, cid);
  if (longCids.has(cid) && uploadsByCid[cid] > 1) {
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 4000);
      req.once("close", () => { clearTimeout(timer); resolve(); });
    });
    if (req.destroyed || res.destroyed) return;
  }
  const text = `自动转写正文_${cid}_${uploadsByCid[cid]}。`;
  json(res, { text, segments: [{ start: 0.1, end: 1.5, text }] });
}

async function handleChat(req, res) {
  if (req.headers.cookie) return fail(res, "chat-leaked-cookie");
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const { messages, model, stream, tools } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (model !== "continue-model" || !stream) return fail(res, "invalid-chat-request");
  const serialized = JSON.stringify(messages);
  const lastUser = [...messages].reverse().find(m => m.role === "user");
  const content = lastUser?.content;
  const text = Array.isArray(content) ? content.map(part => part.text).join("\n") : content ?? "";
  // 回放问题均为单行。前面的历史召回与视频资料可能含有旧问题的场景标记。
  const userText = text.trimEnd().split("\n").at(-1);
  const isOverview = !Array.isArray(tools) || tools.length === 0;

  if (isOverview) {
    totalOverviewCompletions++;
    const tag = serialized.includes("自动转写正文_50003_") ? "summary"
      : serialized.includes("自动转写正文_50001_") ? "reused-summary"
      : serialized.includes("原生字幕样本") ? "native-summary"
      : "unexpected-overview";
    inc(chatByTag, tag);
    const payload = JSON.stringify({
      summary: `总结完成_${tag}`,
      chapters: [{ title: "要点", timestamp: "0:00", timestampSeconds: 0, summary: "已汇总。" }],
      questions: ["还有什么细节？"]
    });
    res.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
    res.write(sseChunk(payload));
    res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    return;
  }

  if (userText.includes("model-lookup-only")) {
    const toolMessage = messages.find(m => m.role === "tool");
    if (!toolMessage) {
      if (!tools?.some(t => t.function?.name === "get_bilibili_subtitles")) {
        return fail(res, "missing-subtitle-tool");
      }
      inc(chatByTag, "model-lookup-tool");
      const args = JSON.stringify({ video: `https://www.bilibili.com/video/${bvid}?p=12` });
      const delta = { tool_calls: [{ index: 0, id: "lookup-p12", type: "function", function: { name: "get_bilibili_subtitles", arguments: args } }] };
      res.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
      res.write("data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] }) + "\n\n");
      res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n');
      return;
    }
    if (String(toolMessage.content).includes("暂无原生字幕")) {
      modelLookupSawNoSubtitles = true;
    }
    totalChatCompletions++;
    inc(chatByTag, "model-lookup");
    res.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
    res.write(sseChunk("模型查找完成_无新转写"));
    res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    return;
  }

  totalChatCompletions++;
  let tag = "other";
  if (userText.includes("ask-p1-first")) {
    if (!serialized.includes("自动转写正文_50001_")) return fail(res, "ask-p1-missing-transcript");
    tag = "ask";
  } else if (userText.includes("ask-p1-reuse")) {
    if (!serialized.includes("自动转写正文_50001_")) return fail(res, "ask-p1-reuse-missing-transcript");
    tag = "ask-reuse";
  } else if (userText.includes("ask-p2-dedupe")) {
    if (!serialized.includes("自动转写正文_50002_")) return fail(res, "ask-p2-missing-transcript");
    tag = "dedupe";
  } else if (userText.includes("general-link-p6")) {
    if (!serialized.includes("自动转写正文_50006_")) return fail(res, "general-link-missing-transcript");
    tag = "general-link";
  } else if (userText.includes("general-link-reuse-p6")) {
    if (!serialized.includes("自动转写正文_50006_")) return fail(res, "general-link-reuse-missing-transcript");
    tag = "general-link-reuse";
  } else if (userText.includes("video-link-p7")) {
    if (!serialized.includes("自动转写正文_50007_") || !serialized.includes("原生字幕样本")) {
      return fail(res, "video-link-missing-context");
    }
    tag = "video-link";
  } else if (userText.includes("general-link-native-p13")) {
    if (!serialized.includes("原生字幕样本")) return fail(res, "native-link-missing-subtitle");
    tag = "native-link";
  } else if (userText.includes("general-link-preview")) {
    tag = "preview-link";
  } else if (userText.includes("general-link-failed")) {
    tag = "failed-link";
  } else if (userText.includes("stopped-p8") || userText.includes("revoked-p11")) {
    return fail(res, "unexpected-continued-chat", userText);
  }
  inc(chatByTag, tag);
  res.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
  res.write(sseChunk(`回答完成_${tag}`));
  res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
}

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const path = url.pathname;
  if (path === "/asr/v1/audio/transcriptions" && req.method === "POST") {
    handleAsrUpload(req, res).catch(() => { if (!req.destroyed) fail(res, "asr-stream-error"); });
    return;
  }
  if (path === "/ai/v1/chat/completions" && req.method === "POST") {
    handleChat(req, res).catch(() => { if (!req.destroyed) fail(res, "chat-stream-error"); });
    return;
  }
  if (req.method !== "GET") return fail(res, "unexpected-method", `${req.method} ${path}`);

  const audioMatch = /^\/audio\/(\d+)\.m4a$/.exec(path);
  if (audioMatch) {
    const cid = audioMatch[1];
    totalRangeRequests++;
    inc(rangeByCid, cid);
    req.url = longCids.has(cid) ? "/long.m4a" : "/short.m4a";
    if (req.headers.range && serveAudio(req, res)) return;
    return fail(res, "invalid-audio-range", path);
  }

  switch (path) {
    case "/x/web-interface/view":
      return json(res, { code: 0, data: { bvid, aid, title: "自动转写样本", owner: { name: "BiliScript" }, pages } });
    case "/x/web-interface/nav":
      return json(res, {
        code: 0,
        data: {
          isLogin: Boolean(req.headers.cookie),
          wbi_img: {
            img_url: "https://i0.hdslb.com/bfs/wbi/" + "a".repeat(32) + ".png",
            sub_url: "https://i0.hdslb.com/bfs/wbi/" + "b".repeat(32) + ".png"
          }
        }
      });
    case "/x/tag/archive/tags":
      return json(res, { code: 0, data: [] });
    case "/x/v2/dm/view":
    case "/x/player/v2":
    case "/x/player/wbi/v2": {
      const cid = url.searchParams.get("cid") ?? "";
      if (cid === "50014") return json(res, { code: -400 });
      if (cid === "50013") {
        return json(res, {
          code: 0,
          data: {
            subtitle: {
              subtitles: [{ lan: "zh-CN", lan_doc: "中文", id: "50013", subtitle_url: "https://aisubtitle.hdslb.com/bfs/subtitle/50013.json" }]
            }
          }
        });
      }
      return json(res, { code: 0, data: { subtitle: { subtitles: [] } } });
    }
    case "/bfs/subtitle/50013.json":
      return json(res, {
        body: [
          { from: 0.2, to: 2.0, content: "原生字幕样本第一句。" },
          { from: 2.1, to: 4.5, content: "原生字幕样本第二句。" }
        ]
      });
    case "/pgc/view/web/season":
      return json(res, {
        code: 0,
        result: {
          title: "试看番剧",
          episodes: [{ id: 1, aid, bvid, cid: 50099, is_preview: 1 }]
        }
      });
    case "/x/player/playurl": {
      const cid = url.searchParams.get("cid") ?? "unknown";
      totalPlayRequests++;
      inc(playByCid, cid);
      lastAudioCid = cid;
      if (cid === "50010") return json(res, { code: -101 });
      return json(res, {
        code: 0,
        data: { dash: { audio: [{ id: 30216, baseUrl: `https://audio.bilivideo.com/audio/${cid}.m4a` }] } }
      });
    }
    default:
      return fail(res, "unknown-path", path);
  }
});

server.listen(0, "127.0.0.1");
await once(server, "listening");
console.log(JSON.stringify({ port: server.address().port }));

process.stdin.once("data", () => {
  const zeroForbidden = ["50012", "50013", "50014", "50099"].every(cid =>
    (playByCid[cid] ?? 0) === 0 && (rangeByCid[cid] ?? 0) === 0 && (uploadsByCid[cid] ?? 0) === 0
  );
  const exactOnce = ["50001", "50002", "50003", "50004", "50005", "50006", "50007"].every(cid =>
    playByCid[cid] === 1 && (rangeByCid[cid] ?? 0) > 0 && uploadsByCid[cid] === 1
  );
  const expiredNoAudio = playByCid["50010"] === 1 && (rangeByCid["50010"] ?? 0) === 0 && (uploadsByCid["50010"] ?? 0) === 0;
  const abortedStarted = ["50008", "50009", "50011"].every(cid =>
    playByCid[cid] === 1 && (uploadsByCid[cid] ?? 0) >= 1
  );
  const chatOnce =
    chatByTag.ask === 1 &&
    chatByTag["ask-reuse"] === 1 &&
    chatByTag.dedupe === 1 &&
    chatByTag.summary === 1 &&
    chatByTag["reused-summary"] === 1 &&
    chatByTag["general-link"] === 1 &&
    chatByTag["general-link-reuse"] === 1 &&
    chatByTag["video-link"] === 1 &&
    chatByTag["native-link"] === 1 &&
    chatByTag["model-lookup"] === 1 &&
    chatByTag["unexpected-overview"] === undefined;
  const ok = failures.length === 0 && zeroForbidden && exactOnce && expiredNoAudio && abortedStarted &&
    chatOnce && modelLookupSawNoSubtitles;
  console.log(JSON.stringify({
    ok,
    totalPlayRequests,
    totalRangeRequests,
    totalAsrUploads,
    totalChatCompletions,
    totalOverviewCompletions,
    playByCid,
    rangeByCid,
    uploadsByCid,
    chatByTag,
    modelLookupSawNoSubtitles,
    zeroForbidden,
    exactOnce,
    expiredNoAudio,
    abortedStarted,
    chatOnce,
    failures
  }));
  process.exitCode = ok ? 0 : 1;
  process.stdin.destroy();
  server.close();
  server.closeAllConnections();
});
