import { once } from "node:events";
import { createServer } from "node:http";

const events = [];
let streamRes = null;
let streamOpenedAt = -1;
let streamClosedAt = -1;
let betaProbedDuringStream = false;
let betaSwitchedModel = "";
let alphaNewTargetReceivedOldKey = false;
let alphaNewTargetReceivedNewKey = false;
let alphaNewTargetModel = "";
let unexpectedCount = 0;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function jsonReply(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json", Connection: "close" });
  res.end(JSON.stringify(data));
}

const alphaServer = createServer(async (req, res) => {
  const auth = req.headers["authorization"] || "";
  if (req.url === "/v1/models" && req.method === "GET") {
    req.resume();
    if (auth !== "Bearer key-alpha-1") return jsonReply(res, 401, { error: { message: "bad-key" } });
    events.push({ endpoint: "alpha", op: "models", authOk: true });
    return jsonReply(res, 200, { data: [{ id: "alpha-chat" }, { id: "alpha-reasoner" }] });
  }
  if (req.url === "/v1/chat/completions" && req.method === "POST") {
    const raw = await readBody(req);
    if (auth !== "Bearer key-alpha-1") return jsonReply(res, 401, { error: { message: "bad-key" } });
    const body = JSON.parse(raw || "{}");
    if (body.stream === true) {
      streamOpenedAt = events.length;
      events.push({ endpoint: "alpha", op: "stream-open", model: body.model });
      res.writeHead(200, { "Content-Type": "text/event-stream", Connection: "close" });
      res.write('data: {"choices":[{"delta":{"content":"alpha-part-1"}}]}\n\n');
      streamRes = res;
      return;
    }
    events.push({ endpoint: "alpha", op: "chat", model: body.model });
    return jsonReply(res, 200, {
      choices: [{ message: { role: "assistant", content: `reply-from-alpha:${body.model}` }, finish_reason: "stop" }]
    });
  }
  if (req.url === "/advance" && req.method === "GET") {
    req.resume();
    if (!streamRes || streamRes.writableEnded) {
      unexpectedCount++;
      return jsonReply(res, 400, { error: "no-stream" });
    }
    streamRes.write('data: {"choices":[{"delta":{"content":"alpha-part-2"}}]}\n\n');
    streamRes.end("data: [DONE]\n\n");
    streamClosedAt = events.length;
    events.push({ endpoint: "alpha", op: "stream-close" });
    streamRes = null;
    return jsonReply(res, 200, { ok: true });
  }
  req.resume();
  unexpectedCount++;
  return jsonReply(res, 404, { error: "unexpected" });
});

const betaAndV2Server = createServer(async (req, res) => {
  const auth = req.headers["authorization"] || "";
  if (req.url === "/v1/models" && req.method === "GET") {
    req.resume();
    if (auth !== "Bearer key-beta-1") return jsonReply(res, 401, { error: { message: "bad-key" } });
    if (streamRes && !streamRes.writableEnded) betaProbedDuringStream = true;
    events.push({ endpoint: "beta", op: "models", authOk: true });
    return jsonReply(res, 200, { data: [{ id: "beta-fast" }, { id: "beta-pro" }] });
  }
  if (req.url === "/v1/chat/completions" && req.method === "POST") {
    const raw = await readBody(req);
    if (auth !== "Bearer key-beta-1") return jsonReply(res, 401, { error: { message: "bad-key" } });
    const body = JSON.parse(raw || "{}");
    if (streamRes && !streamRes.writableEnded) betaProbedDuringStream = true;
    if (body.messages?.[0]?.content === "switch-check") {
      betaSwitchedModel = body.model || "";
    }
    events.push({ endpoint: "beta", op: "chat", model: body.model });
    return jsonReply(res, 200, {
      choices: [{ message: { role: "assistant", content: `reply-from-beta:${body.model}` }, finish_reason: "stop" }]
    });
  }
  if (req.url === "/v2/chat/completions" && req.method === "POST") {
    const raw = await readBody(req);
    const body = JSON.parse(raw || "{}");
    if (auth.includes("key-alpha-1")) {
      alphaNewTargetReceivedOldKey = true;
      events.push({ endpoint: "alpha-v2", op: "leaked-old-key" });
      return jsonReply(res, 403, { error: { message: "leaked-old-key" } });
    }
    if (auth !== "Bearer key-alpha-2") {
      unexpectedCount++;
      return jsonReply(res, 401, { error: { message: "bad-key" } });
    }
    alphaNewTargetReceivedNewKey = true;
    alphaNewTargetModel = body.model || "";
    events.push({ endpoint: "alpha-v2", op: "chat", model: body.model });
    return jsonReply(res, 200, {
      choices: [{ message: { role: "assistant", content: `reply-from-alpha-v2:${body.model}` }, finish_reason: "stop" }]
    });
  }
  req.resume();
  unexpectedCount++;
  return jsonReply(res, 404, { error: "unexpected" });
});

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

console.log(JSON.stringify({ source: await listen(alphaServer), target: await listen(betaAndV2Server) }));

process.stdin.once("data", () => {
  const ok =
    unexpectedCount === 0 &&
    streamOpenedAt >= 0 &&
    streamClosedAt > streamOpenedAt &&
    betaProbedDuringStream &&
    betaSwitchedModel === "beta-pro" &&
    !alphaNewTargetReceivedOldKey &&
    alphaNewTargetReceivedNewKey &&
    alphaNewTargetModel === "alpha-chat";
  console.log(
    JSON.stringify({
      ok,
      unexpectedCount,
      streamOpenedAt,
      streamClosedAt,
      betaProbedDuringStream,
      betaSwitchedModel,
      alphaNewTargetReceivedOldKey,
      alphaNewTargetReceivedNewKey,
      alphaNewTargetModel,
      events
    })
  );
  process.exitCode = ok ? 0 : 1;
  process.stdin.destroy();
  for (const server of [alphaServer, betaAndV2Server]) {
    server.close();
    server.closeAllConnections();
  }
});
