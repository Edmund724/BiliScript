import { build } from "esbuild";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { REPO_ROOT, attachPage, waitFor, withBrowser } from "../../scripts/browser-harness/harness.mjs";

const data = join(REPO_ROOT, "eval/out/ocr");
const lab = join(REPO_ROOT, "apps/extension");
if (!existsSync(join(data, "validation/R.mp4"))) throw Error("请先恢复 eval/out/ocr/validation 下的定位对照样片");
const files = new Map();
const requests = new Map();
const ranges = JSON.parse(await readFile(join(data, "validation/boundaries.json"), "utf8")).P;
const points = Array.from({ length: 240 }, (_, i) => i / 8);
const report = { points, ranges, results: [] };
const pkg = JSON.parse(await readFile(join(lab, "node_modules/mediabunny/package.json")));
report.mediabunny = pkg.version;
const bundle = await build({
  stdin: { contents: 'export { Input, MP4, UrlSource, VideoSampleSink } from "mediabunny"', resolveDir: lab },
  bundle: true, format: "esm", write: false, target: "chrome120", minify: true
});
const code = bundle.outputFiles[0].contents;
report.bundle = { bytes: code.byteLength, gzip: gzipSync(code).byteLength };
for (const key of ["R", "T"]) files.set(key, await readFile(join(data, "validation", key + ".mp4")));
const server = createServer((req, res) => {
  const path = req.url;
  if (path === "/" || path === "/reader.mjs") {
    res.setHeader("Content-Type", path === "/" ? "text/html" : "text/javascript");
    res.end(path === "/" ? "<!doctype html><title>OCR frames</title>" : code);
    return;
  }
  const file = files.get(path[1]);
  if (!file) return res.writeHead(404).end();
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  const start = Number(range?.[1] ?? 0);
  const end = Math.min(file.length, range?.[2] ? Number(range[2]) + 1 : file.length);
  if (start >= end) return res.writeHead(416).end();
  const record = requests.get(path) ?? [];
  requests.set(path, record);
  record.push([start, end]);
  res.setHeader("Content-Type", "video/mp4");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Length", end - start);
  if (range) {
    res.statusCode = 206;
    res.setHeader("Content-Range", `bytes ${start}-${end - 1}/${file.length}`);
  }
  res.end(file.subarray(start, end));
});

async function sample(mode, url, times) {
  const { Input, MP4, UrlSource, VideoSampleSink } = await import("/reader.mjs");
  const ctx = new OffscreenCanvas(160, 90).getContext("2d", { willReadFrequently: true });
  const frames = [];
  const capture = (frame) => {
    try {
      ctx.drawImage(frame, 0, 0, 160, 90);
      const pixels = ctx.getImageData(0, 0, 160, 90).data;
      let hash = 0;
      for (let i = 0; i < pixels.length; i += 4) hash = Math.imul(hash, 31) + pixels[i + 1] | 0;
      frames.push([frame.timestamp / 1e6, hash]);
    } finally {
      frame.close();
    }
  };
  const start = performance.now();
  if (mode === "seek") {
    const video = document.createElement("video");
    const wait = event => new Promise((resolve, reject) => {
      video.onerror = () => reject(Error(video.error.message));
      video.addEventListener(event, resolve, { once: true });
    });
    try {
      video.muted = true;
      document.body.append(video);
      const presented = new Promise(resolve => video.requestVideoFrameCallback(resolve));
      video.src = url;
      await Promise.all([wait("loadeddata"), presented]);
      for (const t of times) {
        if (t > 0) {
          video.currentTime = t;
          await wait("seeked");
        }
        try { capture(new VideoFrame(video)); }
        catch (error) { throw Error(t + "s " + video.readyState + " " + error.message); }
      }
    } finally {
      video.onerror = null;
      video.removeAttribute("src");
      video.load();
      video.remove();
    }
  } else {
    const input = new Input({ source: new UrlSource(url), formats: [MP4] });
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track || !await track.canDecode()) throw Error("视频无法解码");
      const sink = new VideoSampleSink(track);
      for await (const s of sink.samplesAtTimestamps(times)) {
        if (!s) throw Error("缺少采样帧");
        try { capture(s.toVideoFrame()); } finally { s.close(); }
      }
    } finally {
      input.dispose();
    }
  }
  return { elapsed: performance.now() - start, frames };
}

server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
const out = join(data, "frames", new Date().toISOString().replaceAll(":", "-"));
await mkdir(out, { recursive: true });
try {
  await withBrowser({ headless: true, autoplay: true }, async ctx => {
    const { cdp } = await attachPage(ctx.browser);
    ctx.cdps = [cdp];
    report.browser = ctx.browser.version.Browser;
    const paths = new Map();
    const received = new Map();
    cdp.on("Network.requestWillBeSent", ({request, requestId}) => {
      if (request.url.startsWith(origin)) paths.set(requestId, request.url.slice(origin.length));
    });
    cdp.on("Network.dataReceived", ({requestId, dataLength}) => {
      const path = paths.get(requestId);
      if (path) received.set(path, (received.get(path) ?? 0) + dataLength);
    });
    await cdp.send("Page.navigate", { url: origin });
    await waitFor("样片服务器", () => cdp.evaluate('document.title === "OCR frames"'));
    for (let round = 0; round < 3; round++) {
      for (const [key, bytes] of files) {
        const modes = ["seek", "decoder"];
        if ((round + Number(key === "T")) % 2) modes.reverse();
        for (const mode of modes) {
          const path = "/" + key + ".mp4?" + mode + round;
          const result = await cdp.evaluate(`(${sample})("${mode}", "${origin + path}", ${JSON.stringify(points)})`, { timeoutMs: 90000 });
          const offsets = result.frames.map(([pts], i) => Math.abs(pts - points[i]));
          const hits = ranges.map(([a, b]) => result.frames.filter(([pts]) => {
            const time = Math.round(pts * 1e4) / 1e4;
            return time >= a && time < b;
          }).length);
          const requested = requests.get(path);
          const stats = { round, key, mode, ms: Math.round(result.elapsed), sourceBytes: bytes.length,
            receivedBytes: received.get(path),
            missing: points.length - offsets.filter(o => o <= .034).length,
            meanMs: offsets.reduce((a,b) => a + b, 0) * 1000 / offsets.length,
            short: hits[13], lines: hits.filter(Boolean).length };
          console.log(stats);
          report.results.push({ ...stats, requested, hits, frames: result.frames });
          await writeFile(join(out, "report.json"), JSON.stringify(report));
          if (!stats.receivedBytes || stats.missing || !stats.short || stats.lines !== ranges.length) process.exitCode = 1;
        }
      }
    }
  });
} finally {
  server.close();
  server.closeAllConnections();
  console.log(out, report.bundle);
}
