import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

const [directory = ".scratch/p19-results", snapshot] = process.argv.slice(2);
const labels = [10000, 50000, 100000].flatMap(size => ["before-" + size, "after-" + size]);
if (snapshot !== undefined && !labels.includes(snapshot)) throw new Error("未知通用索引快照：" + snapshot);
const output = "apps/android/native/app/src/androidTest/assets/general-index";
await mkdir(output, { recursive: true });

function field(value) {
  const bytes = Buffer.byteLength(value);
  const buffer = Buffer.allocUnsafe(4 + bytes);
  buffer.writeInt32BE(bytes);
  buffer.write(value, 4);
  return buffer;
}

async function* records(label) {
  yield field(await readFile(join(directory, label + ".js"), "utf8"));
  const input = createReadStream(join(directory, label + ".jsonl"), { encoding: "utf8" });
  const batch = [];
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    const [key, value] = JSON.parse(line);
    batch.push(field(key), field(value));
    if (batch.length >= 1024) {
      yield Buffer.concat(batch);
      batch.length = 0;
    }
  }
  yield Buffer.concat([...batch, Buffer.alloc(4)]);
}

for (const label of snapshot ? [snapshot] : labels) {
  const file = join(output, label + ".bin");
  await pipeline(records(label), createGzip({ level: 1 }), createWriteStream(file, { flags: "wx" }));
  console.log(file);
}
