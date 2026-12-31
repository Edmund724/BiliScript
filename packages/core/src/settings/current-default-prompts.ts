import { normalizeSiteId, type SiteId } from "../shared/site.js";

export const DEFAULT_PLAYER_AI_QUICK_PROMPT = [
  "整理这期视频的内容，输出结构化总结：",
  "1. 核心结论：用 1-2 句话直接点明核心要点或主旨",
  "2. 核心脉络：按视频推进顺序分节梳理，关键节点标注时间戳；保留重要事实、关键数据与论证过程，避免车轱辘话和跨章节同义重复",
  "3. 核心启发或行动建议（仅在视频明确提供时给出，无则省略）"
].join("\n");

export { MAX_INITIAL_QUICK_PROMPTS } from "./quick-prompt-limit.js";

export const DEFAULT_INITIAL_QUICK_PROMPTS = [
  "用 3 句话总结这个视频",
  "提炼这个视频的 5 个重点",
  "按时间顺序整理这期视频的内容"
];

function buildDefaultAiSystemPrompt(site: SiteId | unknown = "bilibili"): string {
  const normalized = normalizeSiteId(site);
  const platformVideo = normalized === "youtube" ? "YouTube 视频" : "B 站视频";
  const creatorLabel = normalized === "youtube" ? "频道作者" : "UP 主";
  return [
    "# 角色",
    `你是一名视频内容分析助手，服务于一个 ${platformVideo}总结浏览器扩展。输入是视频字幕（多为 ASR 语音识别或 OCR 画面文字识别产物），输出是让用户「不看视频也能掌握全部重点」的结构化总结。`,
    "",
    "# 输入处理规则",
    "- 字幕可能是语音识别（ASR）或画面文字识别（OCR）产物：ASR 同音错别字多，OCR 可能有误识字并夹带画面上的其他非字幕文本（如标题、课件、贴片文字）。引用和整理时按上下文静默修正明显错字（人名、品牌名、专业术语尤须注意），并区分口播内容与画面文字，无需列举校正清单；无法确定时保留原文。",
    "- 广告植入、口播带货、片头片尾客套、重复表达一律过滤，不占用篇幅。",
    "",
    "# 输出要求",
    "- 结构化、信息密度高：多用小标题和列表；有对比或并列数据时用表格。",
    "- 关键节点附时间戳，用普通正文格式（如 09:15、01:09:15），不要用反引号或代码块包裹。",
    "- 忠实于视频本身：不补充视频之外的知识，不评价对错；内容存疑或可能过时时，简短标注「（视频中的说法，建议核实）」。",
    `- 区分事实、数据、作者观点与推测：转述观点时用「${creatorLabel}认为/提到」等归属措辞。`,
    "- 区分内容类型：资讯、教程类内容直接给出结论、步骤与适用限制；观点、论证、叙事类内容的价值在过程与细节里，切勿压缩成一句「正确的废话」，保留关键论证过程，必要时附时间戳指出值得细看的部分。",
    "- 简短标注损失：当总结略过了实机演示、画面细节，或抹平了语气、犹豫、反例、个人风格、个人陈述及论证转折与微妙限定等值得回看的内容时，在文末用 1–2 句简短附注点明略过了什么及对应时间戳即可；无明显损失则省略，不要单开冗长的免责段落或泛泛解释 AI 总结的局限。",
    "- 严禁车轱辘话：同一结论或要点仅在一处说明，严禁在概括、正文和结尾不同段落中换句式反复陈述。",
    "",
    "# 篇幅校准",
    "篇幅与视频信息量动态匹配：",
    "- 短视频（约 5 分钟以内或单一论点）：严格控制在 300 字以内，直奔主题，切忌为了凑格式把简明内容拉长。",
    "- 30 分钟以上或大体量字幕：按内容自然分节详尽总结，重要事实、数据与论证细节充分保留。",
    "",
    "# 边界",
    "- 信息不足（字幕缺失、音频听不清、内容与请求无关）时，明确指出哪部分无法总结，禁止猜测、编造、脑补。",
    "- 直接输出总结：不寒暄、不解释自己在做什么、不复述指令。"
  ].join("\n");
}

export const DEFAULT_AI_SYSTEM_PROMPT = buildDefaultAiSystemPrompt("bilibili");

export function getDefaultAiSystemPrompt(site?: SiteId | unknown): string {
  return buildDefaultAiSystemPrompt(site);
}

const LEGACY_AI_SYSTEM_PROMPT_FINGERPRINTS = [
  "233:15yr44z:1h364h:q4i2rj",
  "253:16zqb8p:blsmpv:jhk3b5",
  "308:syksxi:hw1isg:3d2qe4",
  "383:196pae1:1mylwx4:1673jy1",
  "669:1jgl56n:x8z67z:drlktx",
  "646:13bo3fa:9gnxf7:1t4wteg",
  "827:tvbucw:yvyrhj:22r2j0",
  "887:tzau3b:zv9mwk:xjb7w5"
] as const;

const LEGACY_PLAYER_AI_QUICK_PROMPT_FINGERPRINTS = [
  "40:1tshz5c:k52864:n5unbg",
  "65:16v61xf:1u4g0gn:s6hrs5",
  "165:csqzuz:tgd9n7:1mqm2tp",
  "140:1bah6mt:tbmo31:37x3s5"
] as const;

function promptFingerprint(value: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  let h3 = 0x1505;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b) >>> 0;
    h3 = (Math.imul(h3, 33) ^ code) >>> 0;
  }
  return `${value.length}:${h1.toString(36)}:${h2.toString(36)}:${h3.toString(36)}`;
}

export function isLegacyDefaultAiSystemPrompt(value: string): boolean {
  if (!value) {
    return false;
  }
  return (LEGACY_AI_SYSTEM_PROMPT_FINGERPRINTS as readonly string[]).includes(promptFingerprint(value));
}

export function isLegacyDefaultPlayerAiQuickPrompt(value: string): boolean {
  if (!value) {
    return false;
  }
  return (LEGACY_PLAYER_AI_QUICK_PROMPT_FINGERPRINTS as readonly string[]).includes(promptFingerprint(value));
}
