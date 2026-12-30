import { once } from "node:events";
import { createServer } from "node:http";

const uploads = { first: 0, second: 0 };
let aiRequests = 0;
const failures = [];

function json(res, data, status = 200) {
  res.writeHead(status, { "content-type": "application/json", connection: "close" });
  res.end(JSON.stringify(data));
}

function fail(res, reason, detail = "") {
  failures.push({ reason, detail });
  json(res, { error: reason }, 400);
}

async function handleAsr(req, res, target, expectedKey, expectedText) {
  const auth = req.headers.authorization ?? "";
  if (auth !== `Bearer ${expectedKey}`) {
    return fail(res, "unexpected-auth", `${target}:${auth ? "present" : "missing"}`);
  }
  if (!req.headers["content-type"]?.startsWith("multipart/form-data;")) {
    return fail(res, "invalid-content-type", target);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) return fail(res, "body-too-large", target);
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  const start = body.indexOf("RIFF");
  if (start < 0 || start + 44 >= size ||
      body.readUInt16LE(start + 22) !== 1 ||
      body.readUInt32LE(start + 24) !== 16000 ||
      body.readUInt16LE(start + 34) !== 16) {
    return fail(res, "invalid-wav", target);
  }
  uploads[target]++;
  json(res, { text: expectedText });
}

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (req.method === "POST" && url.pathname === "/first/v1/audio/transcriptions") {
    handleAsr(req, res, "first", "dictation-key-first", "第一服务听写结果").catch(() => fail(res, "first-stream"));
    return;
  }
  if (req.method === "POST" && url.pathname === "/second/v1/audio/transcriptions") {
    handleAsr(req, res, "second", "dictation-key-second", "第二服务听写结果").catch(() => fail(res, "second-stream"));
    return;
  }
  if (url.pathname.startsWith("/ai/")) {
    aiRequests++;
    fail(res, "unexpected-ai-request", url.pathname);
    return;
  }
  fail(res, "unexpected-route", `${req.method} ${url.pathname}`);
});

server.listen(0, "127.0.0.1");
await once(server, "listening");
console.log(JSON.stringify({ port: server.address().port }));

process.stdin.once("data", () => {
  const ok = failures.length === 0 && uploads.first === 2 && uploads.second === 1 && aiRequests === 0;
  console.log(JSON.stringify({ ok, uploads, aiRequests, failures }));
  process.exitCode = ok ? 0 : 1;
  process.stdin.destroy();
  server.close();
  server.closeAllConnections();
});
