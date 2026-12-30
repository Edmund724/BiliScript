import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { serveAudio } from "./audio-source.mjs";

const bvid = "BV1mAam6tEL8";
const attempts = ["short", "seed", "service", "audio", "resume", "expired", "restore"];
const interrupted = new Set(["seed", "service", "audio"]);
const counts = () => Object.fromEntries(attempts.map(name => [name, 0]));
const playRequests = counts();
const rangeRequests = counts();
const uploads = counts();
const accepted = counts();
const first = new Map();
const credentials = new Map();
let hitsReuploaded = 0;
let authenticatedProbes = 0;
const failures = [];

function json(res, data, status = 200) {
  res.writeHead(status, { "content-type": "application/json", connection: "close" });
  res.end(JSON.stringify(data));
}

function invalid(res, reason, phase) {
  failures.push({ reason, phase });
  json(res, { error: "invalid replay request" }, 400);
}

function fingerprint(data) {
  return createHash("sha256").update(data).digest("hex");
}

async function upload(req, res, name) {
  const key = req.headers.authorization ?? "";
  if (!key.startsWith("Bearer ") || !req.headers["content-type"]?.startsWith("multipart/form-data;")) {
    return invalid(res, "upload headers", name);
  }
  const parts = [];
  let size = 0;
  for await (const block of req) {
    size += block.length;
    if (size > 4 * 1024 * 1024) return invalid(res, "upload size", name);
    parts.push(block);
  }
  const body = Buffer.concat(parts);
  const start = body.indexOf("RIFF");
  if (start < 0 || start + 44 >= size || !body.includes("whisper-1") ||
      body.readUInt16LE(start + 22) !== 1 || body.readUInt32LE(start + 24) !== 16000 ||
      body.readUInt16LE(start + 34) !== 16) return invalid(res, "wav format", name);
  const length = 8 + body.readUInt32LE(start + 4);
  if (start + length > size) return invalid(res, "wav length", name);
  const signature = fingerprint(body.subarray(start, start + length));
  uploads[name]++;
  if (name === "resume" && signature === first.get("seed")) hitsReuploaded++;
  if (interrupted.has(name) && uploads[name] > 1) {
    return;
  }
  if (!first.has(name)) {
    first.set(name, signature);
    credentials.set(name, fingerprint(key));
  }
  accepted[name]++;
  const text = "分段转写样本 " + accepted[name] + "。";
  json(res, { text, segments: [{ start: 0.1, end: 1.5, text }] });
}

// 保留长音轨中间的数据，直到解码器交付首块 PCM。尾部索引仍可跳读。
const { promise: firstPcm, resolve: release } = Promise.withResolvers();
const decoding = { short: 0, long: 0 };
const server = createServer((req, res) => {
  if (req.url === "/first-pcm") {
    release();
    res.writeHead(204).end();
    return;
  }
  if (!req.headers.cookie && serveAudio(req, res, firstPcm)) {
    if (req.url === "/short.m4a") decoding.short++;
    if (req.url === "/long.m4a") decoding.long++;
    return;
  }
  const url = new URL(req.url, "http://127.0.0.1");
  const name = url.pathname.split("/")[1];
  if (!attempts.includes(name)) return invalid(res, "route");
  const path = url.pathname.slice(name.length + 1);
  const authenticated = name === "expired" && [
    "/x/web-interface/nav", "/x/player/v2", "/x/player/wbi/v2", "/x/player/playurl"
  ].includes(path);
  if (Boolean(req.headers.cookie) !== authenticated) {
    return invalid(res, authenticated ? "missing cookie" : "unexpected cookie", name);
  }
  if (path === "/v1/audio/transcriptions" && req.method === "POST") {
    upload(req, res, name).catch(() => {
      if (!req.destroyed) invalid(res, "upload stream", name);
    });
    return;
  }
  if (req.method !== "GET" || req.headers.authorization) return invalid(res, "read headers", name);
  if (path.endsWith(".m4a")) {
    req.url = path;
    rangeRequests[name]++;
    if (req.headers.range && serveAudio(req, res)) return;
    return invalid(res, "range", name);
  }
  switch (path) {
    case "/x/web-interface/view":
      return json(res, { code: 0, data: {
        bvid, aid: 117370433574328, title: "转写样本", owner: { name: "BiliScript" },
        pages: [
          { cid: 42393338874, page: 1, part: "短音轨", duration: 8 },
          { cid: 42393338875, page: 2, part: "长音轨", duration: 240 }
        ]
      } });
    case "/x/web-interface/nav":
      if (authenticated) authenticatedProbes++;
      return json(res, { code: 0, data: authenticated ? { isLogin: true, mid: 10001 } : { isLogin: false } });
    case "/x/tag/archive/tags":
      return json(res, { code: 0, data: [] });
    case "/x/v2/dm/view":
    case "/x/player/v2":
    case "/x/player/wbi/v2":
      return json(res, { code: 0, data: { subtitle: { subtitles: [] } } });
    case "/x/player/playurl": {
      const short = name === "short";
      if (url.searchParams.get("cid") !== (short ? "42393338874" : "42393338875") ||
          url.searchParams.get("bvid") !== bvid) return invalid(res, "playback parameters", name);
      playRequests[name]++;
      if (name === "expired") return json(res, { code: -101 });
      const audio = short ? "short" : name === "audio" ? "other" : "long";
      const baseUrl = "https://audio.bilivideo.com/" + audio + ".m4a";
      return json(res, { code: 0, data: { dash: { audio: [{ id: 30216, baseUrl }] } } });
    }
    default:
      return invalid(res, "unknown path", name);
  }
});

server.listen(0, "127.0.0.1");
await once(server, "listening");
console.log(JSON.stringify({ port: server.address().port }));
process.stdin.once("data", () => {
  const changedService = credentials.get("service") !== credentials.get("seed") &&
    first.get("service") === first.get("seed");
  const changedAudio = credentials.get("audio") === credentials.get("seed") &&
    first.get("audio") !== first.get("seed");
  const restored = credentials.get("resume") === credentials.get("seed") &&
    playRequests.restore === 0 && uploads.restore === 0;
  const expired = authenticatedProbes > 0 && playRequests.expired === 1 && rangeRequests.expired === 0 && uploads.expired === 0;
  const rejected = failures.length;
  const ok = rejected === 0 && hitsReuploaded === 0 && changedService && changedAudio && restored && expired &&
    accepted.short === 1 && accepted.resume > 0 && [...interrupted].every(name => accepted[name] === 1) &&
    ["short", "seed", "service", "audio", "resume"].every(name => playRequests[name] === 1 && rangeRequests[name] > 0);
  console.log(JSON.stringify({
    ok, decoding, playRequests, rangeRequests, uploads, accepted, hitsReuploaded, authenticatedProbes,
    changedService, changedAudio, restored, rejected, failures
  }));
  process.exitCode = ok ? 0 : 1;
  process.stdin.destroy();
  server.close();
  server.closeAllConnections();
});
