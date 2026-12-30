import { describe, expect, it } from "vitest";
import {
  MAGPIE_THINKING_LEVELS_STORAGE,
  lookupMagpieModelThinkingLevels,
  readMagpieModelThinkingLevels,
  readMagpieThinkingLevelsMap,
  saveMagpieModelThinkingLevels
} from "../../apps/extension/src/ai/magpie-thinking-levels.js";

function createMemoryStorage() {
  const store: Record<string, unknown> = {};
  return {
    store,
    get: async (keys?: string | string[] | Record<string, unknown> | null) => {
      if (typeof keys === "string") return { [keys]: store[keys] };
      if (Array.isArray(keys)) {
        return Object.fromEntries(keys.map((key) => [key, store[key]]));
      }
      return { ...store };
    },
    set: async (items: Record<string, unknown>) => {
      Object.assign(store, items);
    }
  };
}

describe("Magpie 模型思考档位本地缓存", () => {
  it("统一 OpenAI/Anthropic 网关键（忽略尾部 /v1），并在新结果为空时清理旧缓存", async () => {
    const storage = createMemoryStorage();
    await saveMagpieModelThinkingLevels(
      "http://127.0.0.1:3425/v1/",
      { "group/chat": ["off", "low", "high", "max"] },
      storage
    );
    expect(await readMagpieModelThinkingLevels("http://127.0.0.1:3425", "group/chat", storage)).toEqual([
      "off",
      "low",
      "high",
      "max"
    ]);
    const map = await readMagpieThinkingLevelsMap(storage);
    expect(lookupMagpieModelThinkingLevels(map, "http://127.0.0.1:3425/v1", "group/chat")).toEqual([
      "off",
      "low",
      "high",
      "max"
    ]);

    await saveMagpieModelThinkingLevels("http://127.0.0.1:3425/v1", undefined, storage);
    expect(storage.store[MAGPIE_THINKING_LEVELS_STORAGE]).toEqual({});
    expect(await readMagpieModelThinkingLevels("http://127.0.0.1:3425", "group/chat", storage)).toBeUndefined();
  });
});
