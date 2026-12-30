import { once } from "node:events";
import { createServer } from "node:http";

const sampleRate = 16000;
const dataSize = 5 * sampleRate * 2;
const wave = Buffer.alloc(44 + dataSize);
wave.write("RIFF");
wave.writeUInt32LE(dataSize + 36, 4);
wave.write("WAVEfmt ", 8);
wave.writeUInt32LE(16, 16);
wave.writeUInt16LE(1, 20);
wave.writeUInt16LE(1, 22);
wave.writeUInt32LE(sampleRate, 24);
wave.writeUInt32LE(sampleRate * 2, 28);
wave.writeUInt16LE(2, 32);
wave.writeUInt16LE(16, 34);
wave.write("data", 36);
wave.writeUInt32LE(dataSize, 40);

let accepted = 0;
let unexpected = 0;
const server = createServer(async (req, res) => {
  try {
    if (req.method !== "POST" || req.url !== "/v1/audio/speech" || req.headers.cookie ||
        !req.headers.authorization?.startsWith("Bearer ")) throw new Error("route");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (payload.speed !== 1.5 || payload.voice !== "fixture" || payload.instructions !== "轻声" ||
        payload.model !== "speech-test" || payload.input !== "读到百分之五十。") throw new Error("payload");
    accepted++;
    res.writeHead(200, { "Content-Type": "audio/wav", Connection: "close" });
    res.end(wave);
  } catch {
    unexpected++;
    res.writeHead(400, { Connection: "close" });
    res.end();
  }
});

server.listen(0, "127.0.0.1");
await once(server, "listening");
console.log(JSON.stringify({ port: server.address().port }));
process.stdin.once("data", () => {
  const ok = accepted === 1 && unexpected === 0;
  console.log(JSON.stringify({ ok, accepted, unexpected, requestedSpeed: 1.5, fixedDurationMs: 5000 }));
  process.exitCode = ok ? 0 : 1;
  process.stdin.destroy();
  server.close();
  server.closeAllConnections();
});
