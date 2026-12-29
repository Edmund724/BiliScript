import { once } from "node:events";
import { createServer } from "node:http";
import { createInterface } from "node:readline";

const plan = [
  ["video-request", "视频首块"],
  ["ordinary-request", "普通完成", true],
  ["video-request", "视频完成", true],
  ["follow-request", "追问完成", true],
  ["delete-request", "删除首块"],
  ["article-request", "图文完成", true],
  ["article-retry", "图文重试完成", true],
  ["article-follow", "图文追问完成", true],
  ["reopen-request", "重开首块"],
  ["窗口提问", "窗口首块"],
  ["窗口提问", "窗口完成", true]
];
const events = [];
const reads = [];
function readArticle(req, res) {
  const { pathname, searchParams } = new URL(req.url, "https://api.bilibili.com");
  const mode = searchParams.get("mode");
  reads.push(mode ? pathname + "?mode=" + mode : pathname);
  if (req.headers.cookie || req.headers.authorization) return res.writeHead(403).end();
  if (pathname === "/short/compare") {
    return res.writeHead(302, { Location: "https://www.bilibili.com/read/cv123" }).end();
  }
  let data;
  if (pathname === "/x/article/view" && searchParams.get("id") === "123") {
    data = { title: "对照材料", content: "<p>短链引用正文</p>" };
  } else if (pathname === "/x/v2/reply/main" && searchParams.get("oid") === "123") {
    data = { replies: mode === "2" ? [{ rpid: 5, content: { message: "短链最新勘误" } }] : [] };
  } else return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
  res.end(JSON.stringify({ code: 0, data }));
}
let retryAllowed = false;
const server = createServer(async (req, res) => {
  if (req.method === "GET") return readArticle(req, res);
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
    const { messages, model, stream } = JSON.parse(Buffer.concat(chunks).toString());
    const prompt = JSON.stringify(messages.at(-1));
    const context = JSON.stringify(messages);
    const expectedModel = index >= 2 && question !== "窗口提问" ? "fixture-second" : "fixture-model";
    const hasVideo = context.includes("中文第");
    const expectedVideo = ["video-request", "follow-request", "reopen-request"].includes(question);
    const hasHistory = context.includes("视频完成");
    const article = question?.startsWith("article-");
    const articleCount = context.split("图文样本正文与最新评论勘误").length - 1;
    const valid =
      req.method === "POST" && req.url === "/v1/chat/completions" && !req.headers.cookie &&
      !req.headers.authorization && model === expectedModel && stream === true && question &&
      (answer !== "窗口完成" || retryAllowed) &&
      prompt.includes(question) && !prompt.includes("草稿") && hasVideo === expectedVideo &&
      hasHistory === (question === "follow-request" || question === "reopen-request") &&
      articleCount === (article ? 1 : 0) &&
      context.includes("短链引用正文") === (question === "article-follow") &&
      context.includes("短链最新勘误") === (question === "article-follow") &&
      context.includes("图文重试完成") === (question === "article-follow") &&
      (question !== "video-request" || prompt.includes("0:00"));
    if (!valid) {
      Object.assign(event, { hasVideo, hasHistory, articleCount, model: model === expectedModel, prompt: !!question && prompt.includes(question) });
      res.writeHead(400).end();
      return;
    }
    Object.assign(event, { valid: true, complete });
    res.writeHead(200, { "Content-Type": "text/event-stream", Connection: "close" });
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
  const ok = command === "verify" && retryAllowed && events.length === plan.length &&
    events.every(event => event.valid && event.closed) &&
    reads.slice(0, 2).join(",") === "/short/compare,/x/article/view" &&
    reads.slice(2).sort().join(",") === "/x/v2/reply/main?mode=2,/x/v2/reply/main?mode=3";
  console.log(JSON.stringify({ ok, retryAllowed, events, reads }));
  process.exitCode = ok ? 0 : 1;
  commands.close();
  process.stdin.destroy();
  server.close();
  server.closeAllConnections();
});
