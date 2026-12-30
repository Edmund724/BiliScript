import { isRecord } from "@biliscript/core/shared/record";
import { normalizeTtsSettings, resolveTtsUrl, TTS_PRESETS, type TtsProvider, type TtsSettings, type TtsVoice } from "@biliscript/core/shared/tts";

export const TTS_PORT = "biliscript-tts";
export const TTS_SETTINGS = "ttsSettings";
export const TTS_ACTIVE = "ttsActiveProvider";
export const TTS_SAMPLE = "欢迎使用语音朗读。点击朗读按钮，可以收听选中的文字。";

export type TtsDraft = { provider: TtsProvider; apiKey: string };
export type TtsUpdate =
  | { action: "save"; draft: TtsDraft }
  | { action: "settings"; activeId?: string; rate?: number; voice?: string }
  | { action: "delete"; id: string };
export type TtsCommand =
  | TtsUpdate
  | { action: "read" }
  | { action: "speak"; text: string; providerId: string }
  | { action: "sample"; draft: TtsDraft; rate: number }
  | { action: "voices"; draft: TtsDraft };

export interface TtsState {
  settings: TtsSettings;
  saved: string[];
}

export type TtsReply =
  | { type: "state"; state: TtsState }
  | { type: "voices"; voices: TtsVoice[] }
  | { type: "audio"; data: string; rate: number; speedApplied: boolean; seq?: number }
  | { type: "end" | "cancel" }
  | { type: "error"; error: string };

function isDraft(value: unknown): value is TtsDraft {
  if (!isRecord(value) || typeof value.apiKey !== "string") return false;
  const p = value.provider;
  return isRecord(p) && typeof p.id === "string" && /^[a-z0-9-]{1,80}$/i.test(p.id) &&
    TTS_PRESETS.some(item => item.kind === p.kind) && typeof p.name === "string" &&
    typeof p.baseUrl === "string" && typeof p.model === "string" && typeof p.voice === "string" &&
    (p.normalizeNumbers === undefined || typeof p.normalizeNumbers === "boolean") &&
    (p.instructions === undefined || typeof p.instructions === "string");
}

export function isTtsCommand(raw: unknown): raw is TtsCommand {
  if (!isRecord(raw)) return false;
  if (raw.action === "read") return true;
  if (raw.action === "delete") return typeof raw.id === "string";
  if (raw.action === "speak") return typeof raw.text === "string" && typeof raw.providerId === "string";
  if (raw.action === "sample") {
    return typeof raw.rate === "number" && raw.rate >= 0.5 && raw.rate <= 2 && isDraft(raw.draft);
  }
  if (raw.action === "save" || raw.action === "voices") return isDraft(raw.draft);
  if (raw.action === "settings") {
    return (raw.activeId === undefined || typeof raw.activeId === "string") &&
      (raw.rate === undefined || (typeof raw.rate === "number" && Number.isFinite(raw.rate) && raw.rate >= 0.5 && raw.rate <= 2)) &&
      (raw.voice === undefined || typeof raw.voice === "string");
  }
  return false;
}

export function parseTtsReply(raw: unknown): TtsReply | undefined {
  if (!isRecord(raw)) return;
  if (raw.type === "state" && isRecord(raw.state) && Array.isArray(raw.state.saved)) {
    const settings = normalizeTtsSettings(raw.state.settings);
    const saved = raw.state.saved.filter((id): id is string => typeof id === "string");
    return { type: "state", state: { settings, saved } };
  }
  if (
    raw.type === "audio" && typeof raw.data === "string" && typeof raw.rate === "number" &&
    (raw.speedApplied === undefined || typeof raw.speedApplied === "boolean") &&
    (raw.seq === undefined || typeof raw.seq === "number")
  ) {
    return {
      type: "audio",
      data: raw.data,
      rate: raw.rate,
      speedApplied: raw.speedApplied === true,
      ...(typeof raw.seq === "number" ? { seq: raw.seq } : {})
    };
  }
  if (raw.type === "voices" && Array.isArray(raw.voices)) {
    const voices = raw.voices.flatMap((item): TtsVoice[] => {
      if (!isRecord(item) || typeof item.id !== "string" || typeof item.name !== "string") return [];
      const scope = item.scope === "public" || item.scope === "private" ? item.scope : undefined;
      return [{ id: item.id, name: item.name, ...(scope ? { scope } : {}) }];
    });
    return { type: "voices", voices };
  }
  if (raw.type === "error" && typeof raw.error === "string") return { type: "error", error: raw.error };
  if (raw.type === "end" || raw.type === "cancel") return { type: raw.type };
  return;
}

export async function readTtsSettings(): Promise<TtsSettings> {
  const [data, local] = await Promise.all([
    globalThis.chrome?.storage?.sync?.get?.([TTS_SETTINGS]),
    globalThis.chrome?.storage?.local?.get?.([TTS_ACTIVE])
  ]);
  const settings = normalizeTtsSettings(data?.[TTS_SETTINGS]);
  settings.activeId = settings.providers.find(p => playbackId(p) === local?.[TTS_ACTIVE])?.id ?? "";
  return settings;
}

export function playbackId(provider: TtsProvider): string {
  const base: Array<string | boolean> = [provider.id, provider.kind, provider.baseUrl, provider.model, provider.voice];
  if (provider.normalizeNumbers === true) base.push(true);
  const instructions = provider.kind === "openai" && typeof provider.instructions === "string"
    ? provider.instructions.trim()
    : "";
  if (instructions) base.push(instructions);
  return JSON.stringify(base);
}

export function ttsOrigins(provider: TtsProvider): string[] {
  const { origin } = new URL(resolveTtsUrl(provider));
  return provider.kind === "sambert" ? [origin, origin.replace(/^wss:/, "https:")] : [origin];
}
