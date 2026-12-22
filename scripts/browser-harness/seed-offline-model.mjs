import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { REPO_ROOT } from "./harness.mjs";

export async function seedModel(worker, modelId = "pp-ocrv6-tiny") {
  const voice = modelId === "sensevoice-small-int8";
  const folder = voice ? process.env.BILISCRIPT_SENSEVOICE_DIR : path.join(REPO_ROOT, "eval/out/ocr/input");
  if (!folder) throw Error("请用 BILISCRIPT_SENSEVOICE_DIR 指定本机 SenseVoice 模型目录");
  const files = [];
  for (const name of voice ? ["model_quant.onnx", "tokens.json", "am.mvn", "config.yaml"] : ["det.onnx", "tiny.onnx", "tiny.yml"]) {
    const bytes = await readFile(path.join(folder, name));
    files.push({ name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    const size = 4 * 1024 * 1024;
    const setup = `
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle("biliscript-offline-models", {create:true});
      const model = await dir.getDirectoryHandle("${modelId}", {create:true});
      const parts = await root.getDirectoryHandle("test-model-parts", {create:true});
    `;
    for (let offset = 0; offset < bytes.length; offset += size) {
      const chunk = bytes.subarray(offset, offset + size).toString("base64");
      await worker.evaluate(`(async () => {
        ${setup}
        const part = await parts.getFileHandle("${offset}", {create:true});
        const stream = await part.createWritable();
        await stream.write(Uint8Array.fromBase64("${chunk}"));
        await stream.close();
        return true;
      })()`);
    }
    await worker.evaluate(`(async () => {
      ${setup}
      const file = await model.getFileHandle("${name}", {create:true});
      const stream = await file.createWritable();
      for (let offset = 0; offset < ${bytes.length}; offset += ${size}) {
        const part = await parts.getFileHandle(String(offset));
        await stream.write(await part.getFile());
        await parts.removeEntry(String(offset));
      }
      await stream.close();
      return true;
    })()`);
  }
  const manifest = { version: 1, modelId, files, sourceId: "huggingface", totalBytes: files.reduce((n,f)=>n+f.bytes,0), installedAt: Date.now() };
  await worker.evaluate(`(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("biliscript-offline-models");
    const model = await dir.getDirectoryHandle("${modelId}");
    const stream = await (await model.getFileHandle("manifest.json", {create:true})).createWritable();
    await stream.write(${JSON.stringify(JSON.stringify(manifest))});
    await stream.close();
    return true;
  })()`);
}
