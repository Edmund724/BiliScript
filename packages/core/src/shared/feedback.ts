import config from "./feedback.json";
import { isRecord } from "./record.js";

export const FEEDBACK = config;

export interface FeedbackEvent {
  feature: keyof typeof config.features;
  stage?: keyof typeof config.stages;
  outcome: keyof typeof config.outcomes;
  retries?: number;
  code?: number | string;
  provider?: { presetId?: string; baseUrl?: string; model?: string };
}

export type FeedbackCatalog = Readonly<Record<string, {
  name: string;
  baseUrl: string;
  alternateUrls?: string[];
  models: string[];
}>>;

export interface FeedbackRecord {
  at: number;
  feature: FeedbackEvent["feature"];
  stage?: keyof typeof config.stages;
  outcome: FeedbackEvent["outcome"];
  retries: number;
  code: string;
  provider?: string;
  model?: string;
}

function isKey<T extends object>(map: T, value: unknown): value is Extract<keyof T, string> {
  return typeof value === "string" && Object.hasOwn(map, value);
}

function fields(raw: unknown, at: unknown): FeedbackRecord | null {
  if (!isRecord(raw) || typeof at !== "number" || !Number.isSafeInteger(at) || at <= 0 || at > 8.64e15) return null;
  const { feature, outcome, code, retries } = raw;
  if (!isKey(config.features, feature) || !isKey(config.outcomes, outcome)) return null;
  const http = (typeof code === "string" || typeof code === "number") && /^[1-5]\d\d$/.test(String(code));
  return {
    at, feature, outcome,
    ...(isKey(config.stages, raw.stage) && { stage: raw.stage }),
    retries: typeof retries === "number" && Number.isSafeInteger(retries) && retries > 0 ? retries : 0,
    code: http ? String(code) : isKey(config.codes, code) ? code : "unknown"
  };
}

export function prepareFeedbackEvent(event: FeedbackEvent, catalog: FeedbackCatalog): FeedbackRecord | null {
  const record = fields(event, Date.now());
  if (!record || !event.provider) return record;
  const { presetId, baseUrl, model } = event.provider;
  const preset = isKey(catalog, presetId) ? catalog[presetId] : undefined;
  const url = typeof baseUrl === "string" ? baseUrl.replace(/\/+$/, "") : undefined;
  if (!preset || url === undefined || (!url && baseUrl !== "") || (url !== preset.baseUrl && !preset.alternateUrls?.includes(url))) {
    return { ...record, provider: "自定义" };
  }
  record.provider = preset.name;
  if (model) record.model = preset.models.includes(model) ? model : "自定义";
  return record;
}

export function sanitizeFeedbackRecord(raw: unknown, catalog: FeedbackCatalog): FeedbackRecord | null {
  if (!isRecord(raw)) return null;
  const { at, provider, model } = raw;
  const record = fields(raw, at);
  if (!record || !provider) return record;
  const matches = Object.values(catalog).filter(entry => entry.name === provider);
  if (typeof provider !== "string" || !matches.length) return { ...record, provider: "自定义" };
  record.provider = provider;
  if (typeof model === "string" && model) record.model = matches.some(entry => entry.models.includes(model)) ? model : "自定义";
  return record;
}

export function formatFeedbackRecord(record: FeedbackRecord): string {
  const { at, feature, outcome, code, provider, model, retries } = record;
  return [
    new Date(at).toISOString(), config.features[feature], config.outcomes[outcome],
    record.stage ? config.stages[record.stage] : "",
    isKey(config.codes, code) ? config.codes[code] : `HTTP ${code}`,
    retries ? `重试 ${retries} 次` : "", provider, model
  ].filter(Boolean).join(" · ");
}

export function feedbackMailto(summary: string): string {
  const subject = encodeURIComponent("BiliScript 问题反馈");
  const body = summary ? "&body=" + encodeURIComponent("\r\n\r\n" + summary.replace(/\r?\n/g, "\r\n")) : "";
  return `mailto:${config.email}?subject=${subject}${body}`;
}
