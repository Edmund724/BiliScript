import { resolvePlatformId } from "./platform-identity.js";
import { resolveThinkingProfile, type ThinkingResolution } from "./thinking-profiles.js";
import { THINKING_WIRE_MAPS, type ThinkingWireOutput } from "./thinking-wire-map.js";
import type { AiProtocol } from "./protocol-vocab.js";
import type { ThinkingLevel, ThinkingLevelInput } from "./thinking-levels.js";

export interface ThinkingRequestFacts {
  protocol: AiProtocol;
  model: string;
  presetId?: string;
  baseUrl?: string;
  level?: ThinkingLevelInput;
  stream: boolean;
  probe: boolean;
  declaredThinkingLevels?: readonly ThinkingLevel[];
}

interface ThinkingPlanInput {
  facts: ThinkingRequestFacts;
  thinking: ThinkingResolution;
}

function planOpenAiRow({ thinking }: ThinkingPlanInput): ThinkingWireOutput {
  return THINKING_WIRE_MAPS.openai({
    vocabulary: thinking.vocabulary,
    ...(thinking.tokenParam !== undefined ? { tokenParam: thinking.tokenParam } : {})
  });
}

function planAnthropicRow({ facts, thinking }: ThinkingPlanInput): ThinkingWireOutput {
  const platformId =
    resolvePlatformId(facts.presetId, facts.baseUrl) ??
    (facts.presetId === "magpie" ? "magpie" : undefined);
  return THINKING_WIRE_MAPS.anthropic({
    vocabulary: thinking.vocabulary,
    probe: facts.probe,
    ...(platformId !== undefined ? { platformId } : {})
  });
}

function planGeminiRow({ thinking }: ThinkingPlanInput): ThinkingWireOutput {
  return THINKING_WIRE_MAPS.gemini({
    vocabulary: thinking.vocabulary,
    requestedLevel: thinking.requestedLevel
  });
}

const PLANNING_ROWS: Record<AiProtocol, (input: ThinkingPlanInput) => ThinkingWireOutput> = {
  openai: planOpenAiRow,
  "openai-responses": ({ thinking, facts }) => THINKING_WIRE_MAPS["openai-responses"]({
    vocabulary: thinking.vocabulary, probe: facts.probe
  }),
  anthropic: planAnthropicRow,
  gemini: planGeminiRow
};

export function planThinkingWire(facts: ThinkingRequestFacts): ThinkingWireOutput {
  const thinking = resolveThinkingProfile({
    ...(facts.presetId !== undefined ? { presetId: facts.presetId } : {}),
    ...(facts.baseUrl !== undefined ? { baseUrl: facts.baseUrl } : {}),
    model: facts.model,
    level: facts.level,
    stream: facts.stream,
    ...(facts.declaredThinkingLevels !== undefined ? { declaredThinkingLevels: facts.declaredThinkingLevels } : {})
  });
  return PLANNING_ROWS[facts.protocol]({ facts, thinking });
}
