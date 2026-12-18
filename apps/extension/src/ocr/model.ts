import { OCR_MODEL_SPEC } from "../asr/offline-model-registry.js";
import { createOfflineModelStore } from "../asr/offline-model-store.js";

function parseAlphabet(config: string): readonly string[] {
  const symbols = config.split("  character_dict:\n")[1]?.trimEnd().split("\n");
  if (!symbols?.length) throw new Error("OCR 字典缺失，请在设置中删除并重新下载画面字幕模型。");
  const alphabet = [""];
  for (const row of symbols) {
    const match = /^  - (?:'(''|.)'|(.))$/u.exec(row);
    const symbol = match?.[1] ?? match?.[2];
    if (!symbol) throw new Error("OCR 字典格式错误，请在设置中删除并重新下载画面字幕模型。");
    alphabet.push(symbol === "''" ? "'" : symbol);
  }
  alphabet.push(" ");
  return alphabet;
}

export async function loadOcrModel(): Promise<{
  detector: Uint8Array;
  recognizer: Uint8Array;
  alphabet: readonly string[];
} | null> {
  const store = createOfflineModelStore();
  if (!(await store.getStatus(OCR_MODEL_SPEC)).installed) return null;
  if (!(await store.verifyIntegrity(OCR_MODEL_SPEC))) {
    throw new Error("画面字幕模型校验失败，请在设置中删除并重新下载。");
  }
  const { id, files } = OCR_MODEL_SPEC;
  const [detector, recognizer, config] = await Promise.all([
    store.readFileBytes(id, files[0].name),
    store.readFileBytes(id, files[1].name),
    store.readFileText(id, files[2].name)
  ]);
  return { detector, recognizer, alphabet: parseAlphabet(config) };
}
