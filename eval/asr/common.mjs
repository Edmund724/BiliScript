import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export function loadAishell() {
  const input = resolve(import.meta.dirname, "../audio/aishell-1");
  const reference = readFileSync(join(input, "reference.json"));
  const pcm = readFileSync(join(input, "speech.pcm"));
  const dataset = createHash("sha256").update(reference).update(pcm).digest("hex");
  if (dataset !== "7a62634db2db77470f5937822f8a975c29a47a265109dae3151a2f04c656d70d") {
    throw new Error("AISHELL-1 标注或音频与基线不符，请检查 eval/audio/aishell-1 并重新准备语料。");
  }
  return { reference, pcm, dataset };
}

export function loadModelFiles(model, spec) {
  const files = new Map();
  for (const { name, sha256 } of spec.files) {
    const bytes = readFileSync(join(model, name));
    if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
      throw new Error(`模型文件 ${name} 校验失败，请使用扩展登记的模型。`);
    }
    files.set(name, bytes);
  }
  return files;
}

export function characters(text) {
  return Array.from(text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""));
}

export function distance(reference, hypothesis) {
  const row = Array.from({ length: hypothesis.length + 1 }, (_, i) => i);
  for (let i = 1; i <= reference.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= hypothesis.length; j++) {
      const above = row[j];
      row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + Number(reference[i - 1] !== hypothesis[j - 1]));
      diagonal = above;
    }
  }
  return row.at(-1);
}
