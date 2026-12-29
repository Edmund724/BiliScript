import { once } from "node:events";
import { createServer } from "node:http";

let audioTrackRequests = 0;
let recognitionRequests = 0;
let otherRequests = 0;
const observed = [];

const server = createServer((req, res) => {
  req.resume();
  const path = (req.url || "/").split("?")[0];
  observed.push({ method: req.method, path });
  if (path.includes("playurl") || path.includes("audio") || path.includes("/bfs/")) {
    audioTrackRequests++;
  } else if (
    path.includes("transcriptions") ||
    path.includes("asr") ||
    path.includes("rubick-interface") ||
    path.includes("speech")
  ) {
    recognitionRequests++;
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
  const ok = audioTrackRequests === 0 && recognitionRequests === 0 && otherRequests === 0;
  console.log(
    JSON.stringify({
      ok,
      audioTrackRequests,
      recognitionRequests,
      otherRequests,
      totalRequests: observed.length,
      observed
    })
  );
  process.exitCode = ok ? 0 : 1;
  process.stdin.destroy();
  server.close();
  server.closeAllConnections();
});
