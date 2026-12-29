import { once } from "node:events";
import { createServer } from "node:http";
import { isDeepStrictEqual } from "node:util";
import fixture from "../../../tests/fixtures/mobile-replay/stream.json" with { type: "json" };

const bytes = Buffer.from(fixture.response.sse);
const cuts = [...fixture.response.cuts, bytes.indexOf("料") + 1].sort((a, b) => a - b);
const offsets = [0, ...cuts, bytes.length];
const calls = [];
let stream;
let part;
let attempts = 0;

function record(name, req) {
  calls.push({ name, authorization: "authorization" in req.headers, cookie: "cookie" in req.headers });
}

function next() {
  const chunk = bytes.subarray(offsets[part], offsets[++part]);
  if (part === offsets.length - 1) stream.end(chunk);
  else stream.write(chunk);
}

function handle(req, res) {
  req.resume();
  res.setHeader("Connection", "close");
  switch (req.url) {
    case "/anonymous":
      record("anonymous", req);
      return res.end(JSON.stringify({ cuts }));
    case "/v1/models":
      record("authorized", req);
      res.writeHead(302, { Location: "http://127.0.0.1:19272/target", "Set-Cookie": "test=1; Path=/" });
      return res.end();
    case "/v1/chat/completions":
      if (req.method !== "POST") break;
      record(++attempts === 1 ? "cancel" : "retry", req);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      stream = res;
      part = 0;
      next();
      return;
    case "/advance":
      if (!stream || stream.writableEnded || part >= offsets.length - 1) break;
      next();
      return res.end("ok");
    case "/timeout":
    case "/destroy":
      record(req.url.slice(1), req);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(bytes.subarray(0, cuts[0]));
      return;
  }
  record("unexpected", req);
  res.writeHead(400).end();
}

const source = createServer(handle);
const target = createServer((req, res) => {
  record(req.url === "/target" ? "redirected" : "unexpected", req);
  res.end("redirected");
});
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
console.log(JSON.stringify({ source: await listen(source), target: await listen(target) }));
process.stdin.once("data", () => {
  const expected = ["anonymous", "authorized", "redirected", "cancel", "retry", "timeout", "destroy"]
    .map(name => ({ name, authorization: ["authorized", "cancel", "retry"].includes(name), cookie: false }));
  const ok = isDeepStrictEqual(calls, expected);
  console.log(JSON.stringify({ ok, calls, cuts }));
  process.exitCode = ok ? 0 : 1;
  process.stdin.destroy();
  for (const server of [source, target]) {
    server.close();
    server.closeAllConnections();
  }
});
