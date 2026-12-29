import { once } from "node:events";
import { createServer } from "node:http";

let audioTrackRequests = 0;
let recognitionRequests = 0;
let otherRequests = 0;
const phases = [];

const server = createServer((req, res) => {
  req.resume();
  const path = (req.url || "/").split("?")[0];
  const report = /^\/_ctrl\/(seed|verify)\/(\d+)\/(\d+)\/(\d+)$/.exec(path);
  if (req.method === "GET" && report && report[1] === ["seed", "verify"][phases.length]) {
    const [, phase, audio, recognition, other] = report;
    phases.push({ phase, audio: Number(audio), recognition: Number(recognition), other: Number(other) });
    audioTrackRequests += Number(audio);
    recognitionRequests += Number(recognition);
    otherRequests += Number(other);
    res.writeHead(200, { Connection: "close" });
    res.end("ok");
    return;
  }
  if (
    path.includes("transcriptions") ||
    path.includes("asr") ||
    path.includes("rubick-interface") ||
    path.includes("speech")
  ) {
    recognitionRequests++;
  } else if (path.includes("playurl") || path.includes("audio") || path.includes("/bfs/")) {
    audioTrackRequests++;
  } else {
    otherRequests++;
  }
  res.writeHead(403, { "Content-Type": "application/json", Connection: "close" });
  res.end(JSON.stringify({ error: "unexpected-upload-during-asr-config" }));
});

server.listen(0, "127.0.0.1");
await once(server, "listening");
console.log(JSON.stringify({ port: server.address().port }));

process.stdin.once("data", () => {
  const totalRequests = audioTrackRequests + recognitionRequests + otherRequests;
  const ok = phases.length === 2 && totalRequests === 0;
  console.log(
    JSON.stringify({
      ok,
      audioTrackRequests,
      recognitionRequests,
      otherRequests,
      totalRequests,
      phases
    })
  );
  process.exitCode = ok ? 0 : 1;
  process.stdin.destroy();
  server.close();
  server.closeAllConnections();
});
