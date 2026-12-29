import { once } from "node:events";
import { createServer } from "node:http";

const report = { translations: 0, overviews: 0, cancelled: 0, recognitions: 0, unexpected: 0, tracks: [] };
const pauses = { translation: Promise.withResolvers(), refresh: Promise.withResolvers() };

function event(content) {
  return "data: " + JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] }) + "\n\n";
}

function translation(messages) {
  const items = JSON.parse(messages.at(-1).content);
  if (!items.length || !JSON.stringify(items).includes("中文第1段")) throw new Error("source track");
  return JSON.stringify(items.map(({ id }) => ({ id, translation: "Translated cue " + id })));
}

function overview(messages) {
  const prompt = JSON.stringify(messages);
  const source = prompt.includes("中文第1段") ? "zh" : prompt.includes("EN-1") ? "en" : null;
  if (!source) throw new Error("missing subtitles");
  report.tracks.push(source);
  return JSON.stringify({
    summary: "核实来源，检查模型回答中的幻觉。" + report.overviews,
    chapters: [
      { title: "模型幻觉", timestamp: "0:00", timestampSeconds: 0, summary: "检查模型生成的内容。" },
      { title: "验证", timestamp: "0:09", timestampSeconds: 9, summary: "核对原文。" }
    ],
    questions: ["如何识别幻觉？", "如何核实来源？"]
  });
}

const server = createServer(async (req, res) => {
  try {
    const pause = req.method === "GET" && pauses[req.url.slice(1)];
    if (pause) {
      await pause.promise;
      res.writeHead(200, { Connection: "close" });
      res.end("ok");
      return;
    }
    if (req.url.endsWith("/audio/transcriptions")) report.recognitions++;
    if (req.url !== "/v1/chat/completions" || req.method !== "POST") throw new Error("route");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { model, messages, stream } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (model !== "analysis-model" || !stream) throw new Error("model");
    const translating = messages[0].content.includes('"translation"');
    const index = translating ? ++report.translations : ++report.overviews;
    const answer = translating ? translation(messages) : overview(messages);
    res.writeHead(200, { "Content-Type": "text/event-stream", Connection: "close" });
    res.write(event(answer.slice(0, 18)));
    // 仅首个翻译请求和第一次刷新保持在途，由真实客户端中止连接。
    if (translating ? index === 1 : index === 2) {
      res.once("close", () => { if (!res.writableEnded) report.cancelled++; });
      pauses[translating ? "translation" : "refresh"].resolve();
      return;
    }
    res.write(event(answer.slice(18)));
    res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  } catch {
    report.unexpected++;
    res.writeHead(400, { Connection: "close" });
    res.end();
  }
});

server.listen(0, "127.0.0.1");
await once(server, "listening");
console.log(JSON.stringify({ port: server.address().port }));

process.stdin.once("data", () => {
  const ok = report.translations === 2 && report.overviews === 4 && report.cancelled === 2 &&
    report.recognitions === 0 && report.unexpected === 0 && report.tracks.join(",") === "zh,zh,zh,en";
  console.log(JSON.stringify({ ok, ...report }));
  process.exitCode = ok ? 0 : 1;
  process.stdin.destroy();
  server.close();
  server.closeAllConnections();
});
