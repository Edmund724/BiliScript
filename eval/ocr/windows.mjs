import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { build } from "esbuild";
import { REPO_ROOT, attachPage, waitFor, withBrowser } from "../../scripts/browser-harness/harness.mjs";

const data = join(REPO_ROOT, "eval/out/ocr");
const bundle = await build({
  stdin: {
    resolveDir: join(REPO_ROOT, "apps/extension/src"),
    contents: `
      export { BufferSource, Input, MP4, VideoSampleSink } from "mediabunny";
      export { scanOcr } from "./ocr/engine.ts";
      export { createOnnxRuntimeManager } from "./asr/onnx-runtime-manager.ts";
    `
  },
  bundle: true, format: "esm", write: false, target: "chrome120"
});
const files = new Map([
  ["/", "<!doctype html><title>OCR windows</title>"],
  ["/scan.mjs", bundle.outputFiles[0].contents],
  ["/alphabet", await readFile(join(data, "baseline/tiny.json"))]
]);
for (const name of ["det.onnx", "tiny.onnx"]) files.set("/" + name, await readFile(join(data, "input", name)));
for (const key of ["R", "S", "T"]) files.set("/" + key, await readFile(join(data, "validation", key + ".mp4")));
for (const name of ["ort.wasm.bundle.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]) {
  files.set("/" + name, await readFile(join(REPO_ROOT, "dist/entry/ort", name)));
}

async function scan(packed) {
  const { BufferSource, Input, MP4, VideoSampleSink, scanOcr, createOnnxRuntimeManager } = await import("/scan.mjs");
  const runtime = createOnnxRuntimeManager({
    ortLoader: () => import("/ort.wasm.bundle.min.mjs"), getWasmPaths: () => location.origin + "/"
  });
  const inferenceCounts = {};
  const calls = [];
  const measured = {
    ...runtime,
    async acquireSession(config) {
      const session = await runtime.acquireSession(config);
      return {
        ...session,
        run(feeds) {
          const height = feeds[session.inputNames[0]].dims[2];
          if (height === 352) calls.at(-1).full++;
          const key = session.modelId + "/" + height;
          inferenceCounts[key] = (inferenceCounts[key] ?? 0) + 1;
          return session.run(feeds);
        }
      };
    }
  };
  const bytes = async name => new Uint8Array(await (await fetch(name)).arrayBuffer());
  const model = {
    detector: await bytes("/det.onnx"), recognizer: await bytes("/tiny.onnx"),
    alphabet: await (await fetch("/alphabet")).json()
  };
  const inputs = [];
  const formats = {};
  const rgbFormats = ["BGRX", "RGBA", "BGRA", "RGBX"];
  let frames = 0;
  async function packedFrame(frame) {
    const format = rgbFormats[frames++ % rgbFormats.length];
    const { width: codedWidth, height: codedHeight } = frame.visibleRect;
    const pixels = new Uint8Array(codedWidth * codedHeight * 4);
    await frame.copyTo(pixels, { format });
    return new VideoFrame(pixels, { format, codedWidth, codedHeight, timestamp: frame.timestamp });
  }
  const choices = [];
  const preview = [];
  try {
    const sinks = [];
    for (const key of ["T", "R", "S"]) {
      const input = new Input({ source: new BufferSource(await bytes("/" + key)), formats: [MP4] });
      inputs.push(input);
      sinks.push(new VideoSampleSink(await input.getPrimaryVideoTrack()));
    }
    const start = performance.now();
    const lines = await scanOcr({
      model, runtime: measured, signal: new AbortController().signal, duration: 90, target: "detect",
      async read(times, visit) {
        calls.push({ start: times[0], count: times.length, full: 0 });
        const offset = Math.floor(times[0] / 30) * 30;
        let index = 0;
        for await (const sample of sinks[offset / 30].samplesAtTimestamps(times.map(t => t - offset))) {
          const frame = sample.toVideoFrame();
          let converted;
          try {
            if (packed) converted = await packedFrame(frame);
            const video = converted ?? frame;
            formats[video.format] = (formats[video.format] ?? 0) + 1;
            await visit(video, times[index++]);
          } finally {
            converted?.close();
            frame.close();
            sample.close();
          }
        }
      },
      async choose(from) { choices.push(from); return null; },
      preview: batch => preview.push(...batch), progress() {}
    });
    const elapsedMs = performance.now() - start;
    if (packed && !rgbFormats.every(format => formats[format])) throw Error("未覆盖所有 RGB 帧格式");
    return { calls, choices, lines, formats, elapsedMs, inferenceCounts, previewMatches: JSON.stringify(lines) === JSON.stringify(preview) };
  } finally {
    for (const input of inputs) input.dispose();
    await runtime.releaseAll();
  }
}

const server = createServer((req, res) => {
  const body = files.get(req.url);
  if (!body) return res.writeHead(404).end();
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  if (req.url.endsWith(".mjs")) res.setHeader("Content-Type", "text/javascript");
  if (req.url.endsWith(".wasm")) res.setHeader("Content-Type", "application/wasm");
  res.end(body);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  await withBrowser({ headless: true, loadExtension: false }, async ctx => {
    const { cdp } = await attachPage(ctx.browser);
    ctx.cdps = [cdp];
    await cdp.send("Page.navigate", { url: "http://127.0.0.1:" + server.address().port });
    await waitFor("样片服务器", () => cdp.evaluate('document.title === "OCR windows"'));
    const result = await cdp.evaluate(`(${scan})(${process.argv.includes("--packed")})`, { timeoutMs: 120000 });
    const boundaries = JSON.parse(await readFile(join(data, "validation/boundaries.json"), "utf8")).P;
    const labels = (await readFile(join(data, "validation/truth.tsv"), "utf8")).split(/\r?\n/)
      .filter(row => row.startsWith("P\t")).map(row => row.split("\t")[3]);
    if (!labels.length || labels.length !== boundaries.length) throw Error("样片 P 的文字和时间标注不完整");
    const norm = text => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const expected = [0, 30].flatMap(offset => labels.map((text, i) => ({ from: offset + boundaries[i][0], text })));
    const matched = expected.filter(({ from, text }, i) => {
      const line = result.lines?.[i];
      return line && Math.abs(line.from - from) <= 0.25 && norm(line.content) === norm(text);
    }).length;
    const out = join(data, "windows", new Date().toISOString().replaceAll(":", "-"));
    await mkdir(out, { recursive: true });
    const { calls, choices, lines, previewMatches, elapsedMs, inferenceCounts } = result;
    const frames = [0, 30, 60].map(from => calls.filter(c => c.start >= from && c.start < from + 30)
      .reduce((n, c) => n + c.count, 0));
    await writeFile(join(out, "report.json"), JSON.stringify({
      browser: ctx.browser.version.Browser, ...result, frames, expected, matched
    }, null, 2));
    console.log({ out, frames, formats: result.formats, choices, lines: lines?.length, matched, previewMatches, elapsedMs, inferenceCounts });
    const stable = calls.find(call => call.start >= 30);
    const covered = calls.filter(call => call.start >= 60);
    if (!previewMatches || frames[1] >= frames[0] || stable?.full !== 0 ||
        covered[0]?.full !== 0 || !covered.some(call => call.full === 12) ||
        choices.length !== 1 || choices[0] !== 60 ||
        matched !== expected.length || lines?.length !== matched) process.exitCode = 1;
  });
} finally {
  server.close();
  server.closeAllConnections();
}
