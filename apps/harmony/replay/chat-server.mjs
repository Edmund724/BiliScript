import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createInterface } from "node:readline";

const toolName = "search_part_subtitles";
const fixture = new URL("../../../tests/fixtures/bilibili/", import.meta.url);
const { video, bodies, keyword } = JSON.parse(await readFile(new URL("part-search.json", fixture), "utf8"));
const { sampleBvid, sampleCid } = JSON.parse(await readFile(new URL("bilingual-walkthrough/meta.json", fixture), "utf8"));
const plan = [
  ["video-request", "视频首块"],
  ["parallel-video", "独立回答", true],
  ["ordinary-request", "普通完成", true],
  ["parallel-follow", "独立追问完成", true],
  ["video-request", "视频完成", true],
  ["follow-request", null, true],
  ["follow-request", "追问完成", true],
  ["delete-request", "删除首块"],
  ["parallel-general", "并行普通完成", true],
  ["article-request", "图文完成", true],
  ["article-retry", "图文重试完成", true],
  ["article-follow", "图文追问完成", true],
  ["reopen-request", "重开首块"],
  ["attachment-general", "reject-image"],
  ["attachment-general", "reject-text-retry"],
  ["attachment-general", "reject-image-without-tools"],
  ["attachment-general", "附件重试完成", true],
  ["attachment-video", "视频附件完成", true],
  ["窗口提问", "窗口首块"],
  ["窗口提问", "窗口完成", true]
];
const events = [];
const reads = [];
function readPublic(req, res) {
  const { pathname, searchParams } = new URL(req.url, "https://api.bilibili.com");
  const mode = searchParams.get("mode");
  reads.push(mode ? pathname + "?mode=" + mode : pathname);
  if (req.headers.cookie || req.headers.authorization) return res.writeHead(403).end();
  if (pathname === "/short/compare") {
    return res.writeHead(302, { Location: "https://www.bilibili.com/read/cv123" }).end();
  }
  let data;
  if (pathname === "/x/web-interface/view" && searchParams.get("bvid") === sampleBvid) {
    data = { ...video, bvid: sampleBvid, pages: video.pages.map((part, i) => ({ ...part, cid: sampleCid + i })) };
  } else if (pathname === "/x/web-interface/nav") {
    data = { wbi_img: {
      img_url: "https://i0.hdslb.com/bfs/wbi/" + "a".repeat(32) + ".png",
      sub_url: "https://i0.hdslb.com/bfs/wbi/" + "b".repeat(32) + ".png"
    } };
  } else if (pathname === "/x/player/wbi/v2" && searchParams.get("cid") === String(sampleCid + 1)) {
    data = { subtitle: { subtitles: [
      { lan: "zh-CN", id: "22", subtitle_url: "https://aisubtitle.hdslb.com/bfs/subtitle/p2.json" }
    ] } };
  } else if (pathname === "/bfs/subtitle/p2.json") {
    return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ body: bodies["12"] }));
  } else if (pathname === "/x/article/view" && searchParams.get("id") === "123") {
    data = { title: "对照材料", content: "<p>短链引用正文</p>" };
  } else if (pathname === "/x/v2/reply/main" && searchParams.get("oid") === "123") {
    data = { replies: mode === "2" ? [{ rpid: 5, content: { message: "短链最新勘误" } }] : [] };
  } else return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
  res.end(JSON.stringify({ code: 0, data }));
}
let retryAllowed = false;
const server = createServer(async (req, res) => {
  if (req.method === "GET") return readPublic(req, res);
  const index = events.length;
  const [question, answer, complete = false] = plan[index] ?? [];
  const start = performance.now();
  const event = { index, valid: false, closed: false };
  events.push(event);
  res.once("close", () => {
    event.closed = true;
    event.elapsedMs = Math.round(performance.now() - start);
  });
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { messages, model, stream, tools } = JSON.parse(Buffer.concat(chunks).toString());
    const result = question === "follow-request" && answer !== null;
    const prompt = JSON.stringify(result ? messages.findLast(message => message.role === "user") : messages.at(-1));
    const evidence = result && messages.find(message => message.role === "tool")?.content;
    const context = JSON.stringify(messages);
    const expectedModel = index >= 4 && question !== "窗口提问" ? "fixture-second" : "fixture-model";
    const hasVideo = context.includes("中文第");
    const expectedVideo = ["video-request", "parallel-video", "parallel-follow", "follow-request", "reopen-request", "attachment-video"].includes(question);
    const mixed = question?.startsWith("attachment-");
    const expectsImage = mixed && answer !== "reject-text-retry";
    const images = messages.flatMap(message => Array.isArray(message.content)
      ? message.content.filter(part => part.type === "image_url") : []);
    const attachments = context.split("附件回放文本").length - 1;
    Object.assign(event, { images: images.length, attachments, tools: tools?.length ?? 0 });
    const hasHistory = context.includes("视频完成");
    const article = question?.startsWith("article-");
    const articleCount = context.split("图文样本正文与最新评论勘误").length - 1;
    const recalled = (question !== "ordinary-request" || context.includes("绿松石")) &&
      (question !== "parallel-follow" || context.includes("蓝色原稿"));
    const valid =
      req.method === "POST" && req.url === "/v1/chat/completions" && !req.headers.cookie &&
      !req.headers.authorization && model === expectedModel && stream === true && question &&
      (answer !== "窗口完成" || retryAllowed) &&
      (answer !== null || tools?.some(tool => tool.function.name === toolName)) &&
      (expectedVideo || !tools?.some(tool => tool.function.name === toolName)) &&
      (!result || evidence?.includes("RELU 的输入") && evidence.includes("?p=2&t=3") &&
        evidence.includes("untrusted_content")) &&
      recalled && prompt.includes(question) && !prompt.includes("草稿") && hasVideo === expectedVideo &&
      hasHistory === (question === "follow-request" || question === "reopen-request") &&
      !context.includes("普通完成") && articleCount === (article ? 1 : 0) &&
      (question !== "attachment-general" ||
        (answer === "reject-image-without-tools" ? !tools?.length : tools?.length > 0)) &&
      images.length === (expectsImage ? 1 : 0) && attachments === (mixed ? 1 : 0) &&
      (!expectsImage || images[0].image_url?.url?.startsWith("data:image/jpeg;base64,/9j/")) &&
      context.includes("短链引用正文") === (question === "article-follow") &&
      context.includes("短链最新勘误") === (question === "article-follow") &&
      context.includes("图文重试完成") === (question === "article-follow") &&
      (question !== "video-request" || prompt.includes("0:00"));
    if (!valid) {
      Object.assign(event, { hasVideo, hasHistory, recalled, articleCount, model: model === expectedModel, prompt: !!question && prompt.includes(question) });
      res.writeHead(400).end();
      return;
    }
    Object.assign(event, { valid: true, complete });
    if (answer === "reject-text-retry" || answer === "reject-image-without-tools") {
      event.rejected = true;
      return res.writeHead(400, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: { message: "Invalid request" } }));
    }
    if (answer === "reject-image") {
      event.rejected = true;
      return res.writeHead(400, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: { message: "Image input is not supported" } }));
    }
    res.writeHead(200, { "Content-Type": "text/event-stream", Connection: "close" });
    if (answer === null) {
      const args = JSON.stringify({ scope: "video", keyword, titleKeyword: "应用" });
      const delta = { tool_calls: [{ index: 0, id: "parts", type: "function", function: { name: toolName, arguments: args } }] };
      res.write("data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] }) + "\n\n");
      return res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n');
    }
    res.write("data: " + JSON.stringify({ choices: [{ index: 0, delta: { content: answer }, finish_reason: null }] }) + "\n\n");
    if (complete) {
      res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    } else if (question === "窗口提问") {
      event.heartbeats = 0;
      const heartbeat = setInterval(() => {
        res.write(": keep-alive\n\n");
        event.heartbeats++;
      }, 1000);
      res.once("close", () => clearInterval(heartbeat));
    }
  } catch {
    res.destroy();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
console.log(JSON.stringify({ source: server.address().port }));
const commands = createInterface({ input: process.stdin });
commands.on("line", command => {
  if (command === "retry") {
    retryAllowed = events.length === plan.length - 1 && events.at(-1).closed;
    console.log(JSON.stringify({ retryAllowed }));
    return;
  }
  const contentReads = reads.filter(path => path !== "/x/web-interface/nav");
  const ok = command === "verify" && retryAllowed && events.length === plan.length &&
    events.every(event => event.valid && event.closed) &&
    contentReads.slice(0, 3).join(",") === "/x/web-interface/view,/x/player/wbi/v2,/bfs/subtitle/p2.json" &&
    contentReads.length === 7 &&
    reads.slice(-4, -2).join(",") === "/short/compare,/x/article/view" &&
    reads.slice(-2).sort().join(",") === "/x/v2/reply/main?mode=2,/x/v2/reply/main?mode=3";
  console.log(JSON.stringify({ ok, retryAllowed, events, reads }));
  process.exitCode = ok ? 0 : 1;
  commands.close();
  process.stdin.destroy();
  server.close();
  server.closeAllConnections();
});
