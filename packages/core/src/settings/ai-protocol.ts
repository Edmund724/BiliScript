export const AI_PROTOCOLS = ["openai", "openai-responses", "anthropic", "gemini"] as const;

export type AiProtocol = (typeof AI_PROTOCOLS)[number];

const PROTOCOL_LABELS: Record<AiProtocol, string> = {
  openai: "OpenAI Chat Completions",
  "openai-responses": "OpenAI Responses",
  anthropic: "Anthropic Messages",
  gemini: "Gemini GenerateContent"
};

export const PROTOCOL_OPTIONS = AI_PROTOCOLS.map(value => ({ value, label: PROTOCOL_LABELS[value] }));

const AI_PROTOCOL_SET: ReadonlySet<string> = new Set<string>(AI_PROTOCOLS);

export function isAiProtocol(value: unknown): value is AiProtocol {
  return typeof value === "string" && AI_PROTOCOL_SET.has(value);
}

export function storedAiProtocol(
  value: unknown,
  preset: { id: string; protocol?: string } | undefined
): AiProtocol {
  const protocol = value ?? (preset?.id === "openai" ? "openai" : preset?.protocol);
  return isAiProtocol(protocol) ? protocol : "openai";
}
