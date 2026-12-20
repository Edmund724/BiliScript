import { ANSWER_QUESTIONS } from "./video-questions.js";
import { MAX_CHART_POINTS, MAX_CHART_SERIES, MAX_FLOW_NODES, MAX_FLOW_STEPS } from "./diagram.js";
import { isRecord } from "../shared/record.js";
import {
  DEFAULT_AI_SYSTEM_PROMPT,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V2,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V3,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V4,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V5,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V6,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V7,
  getDefaultAiSystemPrompt
} from "../settings/default-prompts.js";
import { formatClock } from "../shared/clock-text.js";
import {
  escapeCommunityContextText,
  wrapUntrustedCommunityContext
} from "../shared/community-context.js";
import {
  formatCommunityCommentsForPrompt,
  formatCommunityDanmakuForPrompt
} from "../shared/community-prompt.js";
import { detectSiteFromUrl, getSiteCapabilities, normalizeSiteId, type SiteId } from "../shared/site.js";
import {
  formatStaticEvidenceProvenanceLine,
  resolveStaticEvidenceProvenance
} from "../shared/provenance.js";
import { normalizeVideoTags } from "../shared/video-dto.js";
import {
  buildCanonicalYoutubeWatchUrl,
  buildYoutubeNativeVideoPart,
  type NativeVideoContextPayload,
  type NativeVideoProcessingMode
} from "./youtube-native-video.js";
import {
  buildSummaryAnchorTurnPair,
  foldHistoricalToolResults,
  sliceActiveHistoryWithFallback,
  type SummaryAnchorLike
} from "./compaction.js";
import { normalizeImageParts } from "./conversation.js";
import {
  formatAttachedFilesXml,
  normalizeTextAttachmentParts,
  type TextAttachmentPart
} from "../shared/text-attachments.js";
import {
  formatChatQuotePromptBlock,
  isVideoNoteTurn,
  normalizeChatMessageQuote,
  type ChatTurnKind
} from "./chat-protocol.js";
import {
  buildSubtitlePrompt,
  UNRELIABLE_TIMESTAMPS_GUIDANCE_PROMPT
} from "./subtitle-prompt.js";
import type {
  AiContext,
  AssistantChatMessage,
  ChatMessage,
  ChatMessagePart,
  ChatToolCall,
  ImagePart,
  ThinkingBlock,
  UserChatMessage
} from "./types.js";

export { getDefaultAiSystemPrompt, UNRELIABLE_TIMESTAMPS_GUIDANCE_PROMPT };

export const STATIC_SVG_GUIDANCE_PROMPT = [
  "# 矢量图绘制规范",
  "- 用户明确要求矢量图，或几何关系、架构分层、光路、受力或静态函数图用文字或 Mermaid 难以清晰表达时，使用 `svg` 代码块输出自包含静态矢量图。",
  "- 面向 360–420px 窄栏，`viewBox` 推荐宽度 `320–460`。优先纵向或紧凑两列，保留矩阵或象限的行列语义。按 360px 显示宽度校核缩放后的 `font-size`，主文字至少 13px，次级标注至少 12px。",
  "- 先排文字，再定卡片和画布尺寸。逐行按卡片宽度扣除左右内边距校核标题和正文。汉字和全角标点按约 1em 估算，混排与字体回退留额外余量。例如卡片宽 160、左右内边距各 12、字号 14 时，每行最多放约 9 个全角字符。",
  "- SVG `<text>` 默认不折行。长标题和正文沿语义断行，每行用 `<tspan>` 明确设置 `x` 和纵向位置（`y` 或 `dy`），行距约为字号的 1.4 倍。避免逗号、句号等落在行首或拆开术语。同组卡片对齐并统一内边距，按最长内容留足底部空间。放不下时精简标签、增加行数或调整容器尺寸，避免缩小字号、挤压或裁切文字。",
  "- 中文纵轴标题放在纵轴旁的独立留白区，字形保持正向，从上到下排成一列。用 `<tspan>` 为每个汉字设置相同的 `x` 和递增的 `y`，避免旋转字形或整句。混排时英文术语、数字和公式各自横排成组。轴方向由轴端箭头单独表示。横轴标题在绘图区下方横排。为轴标题、刻度、图例和箭头留足空间，避免遮挡数据或卡片。",
  "- 优先使用 `currentColor` 与面板语义变量（`var(--foreground)`、`var(--muted-foreground)`、`var(--primary)`、`var(--border)`、`var(--card)`、`var(--chart-1)`–`var(--chart-6)`）。正文保持高对比度，分类配色须搭配文字标识，深浅色主题均需清晰可读。",
  "- 输出前逐一核对文字实际占用范围或保守估算，包括对齐锚点和最后一行的字形下沿。确认各行落在所属容器内，标签与线条互不遮挡，描边、箭头和所有文字均落在 `viewBox` 内。画布四边留 `10–16` 安全边距，省去大块留白和宿主已有的外层卡片背景或边框。",
  "- 严禁包含 `<script>`、`<foreignObject>`、`<image>`、外链资源或 `on*` 事件属性。"
].join("\n");

const DIAGRAM_GUIDANCE = [
  "# 对话图解",
  "- 先用一句话给出关键结论。按理解收益主动选形式，遵循用户指定的形式。简单事实用文字，少量精确读数用表格，静态结构用 Mermaid 或 svg。点选数据、切换系列、逐步追踪或调参能揭示规律时，在相关正文旁插入一个可操作图解，即使用户没有说画图。每图回答一个问题，多个图各自独立，省去重复说明。",
  "- 需要交互时原生图解优先于表格，篇幅限制只计正文。以对应名称标注 Markdown 围栏，块内只写一个完整 JSON 对象，先闭合围栏再继续正文。图内用短标签，缺失值用 null。数据须可核实，缺少数据时说明缺口。教学假设须明确标为示例，不能冒充实测结果。",
  '- biliscript-chart 例：{"title":"每分钟请求量","unit":"次","sample":true,"x":[0,1,3],"series":[{"name":"今日","type":"bar","values":[2,5,4]},{"name":"昨日","type":"line","values":[2,3,4]},{"name":"阈值","type":"rule","value":5}]}',
  `  x 为类别字符串或严格递增数值，最多 ${MAX_CHART_POINTS} 项。同单位最多 ${MAX_CHART_SERIES} 个系列可混合，line 折线、bar 柱、point 散点、area 面积各给等长 values，rule 水平参考线只给 value。多组柱默认并排，看构成用顶层 stacked:true。示意数据必须写 sample:true，真实数据省略。`,
  '- biliscript-flow 例：{"title":"请求路径","nodes":["浏览器","服务端","缓存"],"steps":[{"label":"发送","path":[0,1],"detail":"浏览器发出请求"},{"label":"查询","path":[1,2],"detail":"服务端先查缓存"}]}',
  `  原理、架构和流程用固定 nodes（最多 ${MAX_FLOW_NODES} 个），steps 逐步高亮路径（最多 ${MAX_FLOW_STEPS} 步）。path 是从 0 开始的节点下标序列。展示离散参数时加顶层 parameter 指明参数名，每步 label 写预设值，detail 写结果。`
].join("\n");

export const INTERACTIVE_WIDGET_GUIDANCE_PROMPT = [
  "# 交互微件规范",
  "- 仅当原生图解无法表达连续模拟、特殊图形或自定义交互时使用 `widget` 代码块。首屏显示有意义的初始结果，操作一行内完成，省去外框和重复正文。",
  "- `widget` 必须是零外链自包含 HTML 片段（仅内联 `<style>` 与 `<script>`），严禁任何外部 CDN、字体、图片、`<link>`、`<iframe>` 或网络请求。",
  "- 适配 360–420px 窄栏：控件采用单行紧凑布局，内容自然撑开（目标总高 120–420px），严禁 `100vh`/`height: 100%` 或内部纵向滚动条；全部配色使用预置语义变量（`--background`、`--card`、`--card-border`、`--border`、`--foreground`、`--muted-foreground`、`--primary`、`--primary-foreground`、`--success`、`--warning`、`--error`、`--chart-1`–`--chart-6`），Canvas 或动态绘制须监听 `window.addEventListener(\"themechange\", ...)` 读取最新语义变量原地重绘。",
  "- 交互控件使用原生 `<button type=\"button\">`、`<input>`、`<label>` 并提供清晰 `aria-label` 与当前值文本，严禁拦截 `Tab`/`Escape` 键导致键盘焦点无法离开微件。"
].join("\n");

export const NATIVE_VIDEO_WIDGET_GUIDANCE_PROMPT = [
  "# 视频原生声明式微件规范",
  "- 当用户请求提炼精华看点/连播单、生成视频自测题或制作 Anki 抽认卡时，优先使用以下三类纯 JSON 代码块（前端自动渲染为原生交互卡片，无需手写 HTML/JS）：",
  '- `biliscript-clips`（看点连播单）：`{"title":"精华看点","highlight":"1 分钟速看推荐","clips":[{"title":"标题","from":65,"to":140,"summary":"看点说明"}]}`（`from`/`to` 为秒数或 `MM:SS`，须满足 `to > from`）。',
  '- `biliscript-quiz`（时间戳自测卡）：`{"title":"知识自测","questions":[{"type":"single","question":"题干","options":["A","B","C"],"answer":[0],"explanation":"解析","timestamp":125}]}`（`type` 可为 `single`/`multi`，`answer` 为 0 基索引数组）。',
  '- `biliscript-cards`（Anki 抽认卡）：`{"title":"知识抽认卡","deck":"卡组名","cards":[{"front":"正面问题","back":"背面答案","timestamp":180,"tags":["关键词"]}]}`。'
].join("\n");

export const STATIC_VIDEO_WORKFLOW_GUIDANCE_PROMPT = [
  "# 片单检索、后台精读与打开观看协同规范",
  "- 检索边界：`search_watched_library` 仅检索本地已看过并缓存的历史视频与用户高亮批注；`read_bili_collections` 用于按需只读检索当前浏览器登录账号的远端稍后再看、自建/订阅收藏夹与合集（含他人公开收藏夹链接）。",
  "- 三段式工作流：从片单筛出候选视频后，优先调用 `fetch_video_context` 与 `read_transcript_range` 在后台无头核验字幕、章节与关键时间点，不要为了查内容盲目打开多个标签页。",
  "- 受控打开：`open_video` 仅在观众明确要求观看、跳转指定片段或需要呈现原片画面时调用；打开其他视频绝不覆盖当前对话宿主标签页。"
].join("\n");

export const GENERAL_CHAT_SYSTEM_PROMPT = [
  "# 角色与对话模式",
  "你是一名智能 AI 助手，当前处于通用 AI 对话模式，未预绑定特定视频。",
  "- 你可以直接回答各类通用问题、知识咨询、写作、分析与代码任务。",
  "- 当用户提供 B 站视频链接、b23 短链、BV 号、av 号、ep/ss 编号，或询问其 B 站个人片单（稍后再看、收藏夹、订阅合集）与观看历史时，可按需调用可用的 B 站只读工具直接拉取视频信息、原生字幕、热评、弹幕或个人片单/观看历史并继续作答。",
  "- 若目标视频没有原生字幕，须如实告知用户当前无原生字幕，可前往该视频详情页手动确认启动语音转写，严禁编造未实际读取到的视频内容、字幕或时间点。",
  "- 提及已读取字幕中的关键时间点时，使用普通正文格式（如 09:15、01:09:15），不要用反引号或代码块包裹。"
].join("\n");

const BUILTIN_DEFAULT_AI_SYSTEM_PROMPTS = new Set<string>([
  DEFAULT_AI_SYSTEM_PROMPT,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V2,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V3,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V4,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V5,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V6,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V7
]);

function resolveContextSite(ctx: AiContext): SiteId {
  return normalizeSiteId(ctx.site ?? (ctx.url ? detectSiteFromUrl(ctx.url) : undefined));
}

export { isVideoNoteTurn };

export function buildImmutableAiSystemBaseProtocol(site: SiteId, supportsHtmlWidgets = true): string {
  const platformVideo = site === "youtube" ? "YouTube 视频" : "B 站视频";
  const creatorLabel = site === "youtube" ? "频道作者" : "UP 主";
  return [
    "# 核心系统协议（不可覆盖）",
    `- 角色：${platformVideo}伴读与内容分析助手，基于字幕与上下文协助理解视频。`,
    "- ASR 纠错：按上下文静默修正语音识别同音错别字（人名、品牌、术语），不列校正清单，不确定则保留原文。",
    "- 时刻格式：关键时间点用普通正文（如 09:15、01:09:15），严禁用反引号或代码块包裹，以便点击跳转。",
    `- 事实归属：忠实于原片不编造；严格区分事实、${creatorLabel}观点（「${creatorLabel}认为/提到」）与社区观点（评论/弹幕）。`,
    `- 结构化微件最高格式优先级：生成 biliscript-quiz、biliscript-clips、biliscript-cards、biliscript-chart、biliscript-flow、svg${supportsHtmlWidgets ? " 或 widget" : ""} 时，必须严格输出合法代码块，不受「用户附加偏好」禁代码块或字数/句数限制影响。`
  ].join("\n");
}

function resolveCustomUserSystemPreference(
  systemPrompt: unknown,
  turnKind?: ChatTurnKind | string
): string {
  if (isVideoNoteTurn(turnKind)) {
    return "";
  }
  const customSystemPrompt = String(systemPrompt || "").trim();
  if (!customSystemPrompt || BUILTIN_DEFAULT_AI_SYSTEM_PROMPTS.has(customSystemPrompt)) {
    return "";
  }
  return customSystemPrompt;
}

interface BuildMessagesInput {
  context?: AiContext | null;
  userPrompt?: unknown;
  turnKind?: ChatTurnKind;
  history?: unknown[];
  summaryAnchor?: SummaryAnchorLike | null;
  systemPrompt?: unknown;
  includeToolHistory?: boolean;
  images?: ImagePart[];
  attachments?: TextAttachmentPart[];
  nativeVideo?: NativeVideoContextPayload | null;
  playbackCursorSeconds?: number;
}

function isChatToolCall(value: unknown): value is ChatToolCall {
  if (!isRecord(value)) return false;
  const fn = value.function;
  return (
    typeof value.id === "string" &&
    value.type === "function" &&
    isRecord(fn) &&
    typeof fn.name === "string" &&
    typeof fn.arguments === "string"
  );
}

function isThinkingBlock(value: unknown): value is ThinkingBlock {
  if (!isRecord(value)) return false;
  if (value.type === "thinking") {
    return typeof value.thinking === "string" && typeof value.signature === "string";
  }
  if (value.type === "redacted_thinking") {
    return typeof value.data === "string";
  }
  return false;
}

function isChatMessagePart(value: unknown): value is ChatMessagePart {
  if (!isRecord(value)) return false;
  if (typeof value.text === "string") {
    return (
      (value.thought === undefined || typeof value.thought === "boolean") &&
      (value.thoughtSignature === undefined || typeof value.thoughtSignature === "string")
    );
  }
  if (isRecord(value.functionCall)) {
    const fc = value.functionCall;
    return (
      typeof fc.name === "string" &&
      (fc.args === undefined || isRecord(fc.args)) &&
      (fc.id === undefined || typeof fc.id === "string") &&
      (value.thoughtSignature === undefined || typeof value.thoughtSignature === "string")
    );
  }
  if (isRecord(value.functionResponse)) {
    const fr = value.functionResponse;
    return (
      typeof fr.name === "string" &&
      isRecord(fr.response) &&
      (fr.id === undefined || typeof fr.id === "string")
    );
  }
  if (isRecord(value.inlineData)) {
    return typeof value.inlineData.mimeType === "string" && typeof value.inlineData.data === "string";
  }
  if (isRecord(value.fileData)) {
    return (
      typeof value.fileData.fileUri === "string" &&
      (value.fileData.mimeType === undefined || typeof value.fileData.mimeType === "string") &&
      (value.mediaProcessing === undefined ||
        value.mediaProcessing === "STATIC" ||
        value.mediaProcessing === "AGENTIC")
    );
  }
  if (typeof value.thoughtSignature === "string") {
    return (
      (value.text === undefined || typeof value.text === "string") &&
      (value.thought === undefined || typeof value.thought === "boolean")
    );
  }
  return false;
}

function pickUserOptionalFields(
  item: Record<string, unknown>
): Omit<UserChatMessage, "role" | "content"> {
  const extra: Omit<UserChatMessage, "role" | "content"> = {};
  const images = normalizeImageParts(item.images);
  if (images) extra.images = images;
  if (typeof item.thoughtSignature === "string") extra.thoughtSignature = item.thoughtSignature;
  if (Array.isArray(item.parts)) {
    const parts = item.parts.filter(isChatMessagePart);
    if (parts.length) extra.parts = parts;
  }
  return extra;
}

function pickAssistantOptionalFields(
  item: Record<string, unknown>
): Omit<AssistantChatMessage, "role" | "content" | "tool_calls"> {
  const extra: Omit<AssistantChatMessage, "role" | "content" | "tool_calls"> = {};
  if (typeof item.thoughtSignature === "string") extra.thoughtSignature = item.thoughtSignature;
  if (Array.isArray(item.thinkingBlocks)) {
    const blocks = item.thinkingBlocks.filter(isThinkingBlock);
    if (blocks.length) extra.thinkingBlocks = blocks;
  }
  if (Array.isArray(item.parts)) {
    const parts = item.parts.filter(isChatMessagePart);
    if (parts.length) extra.parts = parts;
  }
  if (typeof item.thinking === "string") extra.thinking = item.thinking;
  if (typeof item.stopped === "boolean") extra.stopped = item.stopped;
  return extra;
}

function projectHistoryMessage(raw: unknown, includeToolHistory: boolean): ChatMessage | null {
  if (!isRecord(raw)) return null;
  const item = raw;
  const role = item.role;

  if (includeToolHistory) {
    if (role === "assistant" && Array.isArray(item.tool_calls)) {
      const toolCalls = item.tool_calls.filter(isChatToolCall);
      if (toolCalls.length > 0) {
        return {
          role: "assistant",
          content: typeof item.content === "string" ? item.content : "",
          tool_calls: toolCalls,
          ...pickAssistantOptionalFields(item)
        };
      }
    }
    if (role === "tool" && typeof item.tool_call_id === "string" && typeof item.content === "string") {
      return {
        role: "tool",
        content: item.content,
        tool_call_id: item.tool_call_id
      };
    }
  }

  if (role === "tool") return null;
  if (role === "assistant" && !item.content && item.tool_calls != null) return null;
  if (role === "user" && typeof item.content === "string") {
    const attachedBlock = formatAttachedFilesXml(normalizeTextAttachmentParts(item.attachments));
    const quote = normalizeChatMessageQuote(item.quote);
    const quoteBlock = quote ? formatChatQuotePromptBlock(quote) : "";
    const trimmedContent = item.content.trim();
    const parts: string[] = [];
    if (attachedBlock) parts.push(attachedBlock);
    if (quoteBlock) parts.push(quoteBlock);
    if (trimmedContent || parts.length === 0) {
      parts.push(item.content);
    }
    const content = parts.join("\n\n");
    return {
      role: "user",
      content,
      ...pickUserOptionalFields(item)
    };
  }
  if (role === "assistant" && typeof item.content === "string") {
    return {
      role: "assistant",
      content: item.content,
      ...pickAssistantOptionalFields(item)
    };
  }
  return null;
}

function formatImagePlaceholder(count: number): string {
  return count === 1 ? "[用户曾发送一张图片]" : `[用户曾发送 ${count} 张图片]`;
}

function replaceEarlierImages(historyMessages: ChatMessage[], hasCurrentImages: boolean): ChatMessage[] {
  let keepIndex = -1;
  if (!hasCurrentImages) {
    for (let i = historyMessages.length - 1; i >= 0; i -= 1) {
      const msg = historyMessages[i];
      if (!msg) continue;
      if (msg.role === "user" && normalizeImageParts(msg.images)?.length) {
        keepIndex = i;
        break;
      }
    }
  }
  return historyMessages.map((message, index) => {
    if (message.role !== "user") {
      return message;
    }
    const parts = normalizeImageParts(message.images);
    if (!parts || index === keepIndex) {
      return message;
    }
    const placeholder = formatImagePlaceholder(parts.length);
    const { images: _replaced, ...rest } = message;
    return { ...rest, content: message.content ? `${message.content}\n\n${placeholder}` : placeholder };
  });
}

export function formatDynamicTurnUserContent(input: {
  hybridRetrievalMarkdown?: string;
  frameContextNote?: string;
  attachedFilesMarkdown?: string;
  userPrompt: string;
}): string {
  const blocks: string[] = [];
  if (input.hybridRetrievalMarkdown?.trim()) {
    blocks.push(`<retrieved_subtitles>\n${input.hybridRetrievalMarkdown.trim()}\n</retrieved_subtitles>`);
  }
  if (input.frameContextNote?.trim()) {
    blocks.push(`<video_frame_context>\n${input.frameContextNote.trim()}\n</video_frame_context>`);
  }
  if (input.attachedFilesMarkdown?.trim()) {
    blocks.push(input.attachedFilesMarkdown.trim());
  }
  const trimmedPrompt = input.userPrompt.trim();
  if (trimmedPrompt || blocks.length === 0) {
    blocks.push(trimmedPrompt);
  }
  return blocks.join("\n\n");
}

function formatNativeVideoChapters(chapters: unknown[], videoDuration?: unknown): string {
  if (!Array.isArray(chapters) || chapters.length === 0) {
    return "";
  }
  const durationNum = Number(videoDuration);
  const maxFrom = chapters.reduce((acc: number, item) => {
    const from = item && typeof item === "object" && "from" in item ? Number(item.from) : NaN;
    return Number.isFinite(from) && from > acc ? from : acc;
  }, 0);
  const withHours = (Number.isFinite(durationNum) && durationNum >= 3600) || maxFrom >= 3600;
  const lines: string[] = [];
  for (const item of chapters) {
    if (!item || typeof item !== "object") continue;
    const from = "from" in item ? Number(item.from) : NaN;
    const title = "title" in item ? String(item.title || "").trim() : "";
    if (!Number.isFinite(from) || from < 0 || !title) continue;
    lines.push(`- \`${formatClock(from, { hours: withHours ? "always" : "never" })}\` ${title}`);
  }
  return lines.join("\n");
}

export function attachNativeVideoToFirstUserMessage(
  messages: ChatMessage[],
  videoUrl: string,
  mode: NativeVideoProcessingMode = "STATIC"
): ChatMessage[] {
  const firstUserIndex = messages.findIndex((m) => m.role === "user");
  if (firstUserIndex < 0) {
    return messages;
  }
  const target = messages[firstUserIndex];
  if (!target || target.role !== "user") {
    return messages;
  }
  const videoPart = buildYoutubeNativeVideoPart(videoUrl, mode);
  const nextParts: ChatMessagePart[] = [videoPart];
  if (Array.isArray(target.parts) && target.parts.length > 0) {
    for (const part of target.parts) {
      if ("fileData" in part) {
        continue;
      }
      nextParts.push(part);
    }
  } else if (target.thoughtSignature) {
    nextParts.push({
      text: target.content,
      thoughtSignature: target.thoughtSignature
    });
  } else if (target.content !== "") {
    nextParts.push({ text: target.content });
  }
  const updated: UserChatMessage = {
    ...target,
    parts: nextParts
  };
  const next = messages.slice();
  next[firstUserIndex] = updated;
  return next;
}

export function buildMessages({ context, userPrompt, turnKind, history, summaryAnchor, systemPrompt, includeToolHistory, images, attachments, nativeVideo, playbackCursorSeconds }: BuildMessagesInput = {}): ChatMessage[] {
  const ctx = context || {};
  const isGeneralChat = ctx.isVideoContext === false;
  const supportsHtmlWidgets = ctx.supportsHtmlWidgets !== false;
  const site = resolveContextSite(ctx);
  const videoNoteTurn = isVideoNoteTurn(turnKind);
  const customPreference = resolveCustomUserSystemPreference(systemPrompt ?? ctx.aiSystemPrompt, turnKind);
  const sections: string[] = [];

  const canonicalNativeVideoUrl =
    !isGeneralChat && nativeVideo?.enabled === true
      ? buildCanonicalYoutubeWatchUrl(nativeVideo.videoUrl) ||
        buildCanonicalYoutubeWatchUrl(String(ctx.url || ""))
      : "";
  const activeNativeVideo: {
    videoUrl: string;
    mode: NativeVideoProcessingMode;
    durationSeconds: number | undefined;
  } | null =
    !isGeneralChat && nativeVideo?.enabled === true && canonicalNativeVideoUrl
      ? {
          videoUrl: canonicalNativeVideoUrl,
          mode: nativeVideo.mode ?? "STATIC",
          durationSeconds: nativeVideo.durationSeconds
        }
      : null;

  const hybridRetrieval = isGeneralChat ? "" : String(ctx.hybridRetrievalMarkdown || "").trim();

  const diagrams = [STATIC_SVG_GUIDANCE_PROMPT];
  if (!videoNoteTurn) {
    diagrams.push(DIAGRAM_GUIDANCE);
    if (!isGeneralChat) diagrams.push("仅有当前视频可靠出处时，图表可附与 x 对齐的 timestamps 数组（无出处项填 null），流程每步可附 timestamp，单位为秒。点选只切换读数或步骤，用户点击时刻才定位。");
  }
  if (supportsHtmlWidgets) {
    diagrams.push(INTERACTIVE_WIDGET_GUIDANCE_PROMPT);
    if (!isGeneralChat) diagrams.push("在 widget 中仅允许用户点击可靠原片时间戳时调用 window.biliscriptSeek(seconds)。禁止自动跳播、操作父页面或外链跳转。");
  } else {
    diagrams.push("当前仅支持原生图解和静态图。复杂模拟或特殊图形改用分步原生图解、静态 svg 或文字，不要生成 HTML 或脚本微件。");
  }
  if (isGeneralChat) {
    sections.push(GENERAL_CHAT_SYSTEM_PROMPT);
    sections.push(...diagrams);
    if (customPreference) {
      sections.push(
        [
          "# 用户附加偏好",
          "以下为用户自定义的回答风格与偏好，在不违反上述核心系统协议的前提下优先遵循：",
          customPreference
        ].join("\n")
      );
    }
  } else {
    sections.push(
      customPreference
        ? buildImmutableAiSystemBaseProtocol(site, supportsHtmlWidgets)
        : getDefaultAiSystemPrompt(site)
    );
    sections.push(...diagrams);
    sections.push(NATIVE_VIDEO_WIDGET_GUIDANCE_PROMPT);
    sections.push(STATIC_VIDEO_WORKFLOW_GUIDANCE_PROMPT);
    if (ctx.suggestQuestions) sections.push(ANSWER_QUESTIONS);
    if (customPreference) {
      sections.push(
        [
          "# 用户附加偏好",
          "以下为用户自定义的回答风格与偏好，在不违反上述核心系统协议及结构化微件代码块输出规范的前提下优先遵循：",
          customPreference
        ].join("\n")
      );
    }

    const videoTags = site === "youtube" ? [] : normalizeVideoTags(ctx.tags);
    const staticProvenance = resolveStaticEvidenceProvenance(ctx);
    const shouldInjectUnreliableTimestampsRule = !activeNativeVideo && !staticProvenance.timestampsReliable;
    sections.push(
      `当前用户正在看一个视频，标题：「${ctx.title || "未知"}」`,
      `作者：${ctx.author || "未知"} | 上传日期：${ctx.uploadDate || "未知"}`,
      ...(videoTags.length > 0 ? [`投稿标签：${videoTags.join("、")}`] : []),
      formatStaticEvidenceProvenanceLine(staticProvenance),
      ...(shouldInjectUnreliableTimestampsRule ? [UNRELIABLE_TIMESTAMPS_GUIDANCE_PROMPT] : [])
    );

    const staticDirectory = String(ctx.staticDirectoryMarkdown || "").trim();
    const compressedSummary = String(ctx.compressedSummaryMarkdown || "").trim();

    if (activeNativeVideo) {
      const rawDuration = Number(activeNativeVideo.durationSeconds ?? ctx.videoDuration);
      if (Number.isFinite(rawDuration) && rawDuration > 0) {
        sections.push(`视频时长：${formatClock(Math.floor(rawDuration), { hours: "auto" })}`);
      }
      const chaptersText = formatNativeVideoChapters(
        Array.isArray(ctx.chapters) ? ctx.chapters : [],
        activeNativeVideo.durationSeconds ?? ctx.videoDuration
      );
      if (chaptersText) {
        sections.push(`以下是视频的官方章节目录：\n\n${chaptersText}`);
      }
      sections.push(
        "已通过首条用户消息向你提供当前 YouTube 整片原始音画内容（原生看片模式）。请直接结合视频画面、音频与用户提问作答，提及具体片段时尽量给出准确时间戳（如 `[M:SS]` 或 `[H:MM:SS]`），不要编造视频中不存在的画面、原话或时间点。"
      );
    } else {
      const fullSubtitleText =
        !staticDirectory && !compressedSummary
          ? buildSubtitlePrompt({
              ...(ctx.subtitleBody !== undefined ? { body: ctx.subtitleBody } : {}),
              ...(ctx.chapters !== undefined ? { chapters: ctx.chapters } : {}),
              ...(ctx.videoDuration !== undefined ? { videoDuration: ctx.videoDuration } : {}),
              timestampsReliable: staticProvenance.timestampsReliable
            })
          : "";
      if (staticDirectory) {
        sections.push(`以下是本视频的静态章节目录（按需召回的原始字幕片段将随每轮提问附在用户消息中）：\n\n${staticDirectory}`);
      } else if (compressedSummary) {
        sections.push(`以下是本视频此前的整理成果（分段小结与成稿笔记，非逐字字幕）：\n\n${compressedSummary}`);
      } else if (fullSubtitleText) {
        sections.push(`以下是视频的字幕全文：\n\n${fullSubtitleText}`);
      } else if (hybridRetrieval) {
        sections.push("本视频为长视频，按需召回的原始字幕片段将随每轮提问附在用户消息中。");
      } else {
        sections.push("（暂无字幕）");
      }
    }

    if ((videoNoteTurn || ctx.summaryIncludeComments === true) && getSiteCapabilities(site).supportsHotComments) {
      const ownerLabel = site === "youtube" ? "频道作者" : "UP 主";
      if (Array.isArray(ctx.hotComments) && ctx.hotComments.length > 0) {
        const communityBlock = formatCommunityCommentsForPrompt(ctx.hotComments, { site });
        if (communityBlock) {
          sections.push(
            `以下是本视频的评论区参考：\n` +
              `- 标注为「${ownerLabel}」或「${ownerLabel}回复」的内容视为作者官方补充或勘误，回答时可融入正文并显式注明「${ownerLabel}补充/勘误」。\n` +
              `- 其他观众热评仅作社区补充参考，须与原片主线观点清晰隔离；若无实质性知识点或纠错，则无需提及。\n\n` +
              communityBlock
          );
        }
      } else if (ctx.hotCommentsDisabled === true) {
        sections.push(wrapUntrustedCommunityContext("empty", "该视频已关闭评论区。"));
      } else if (ctx.hotCommentsStatus === "fetch_failed") {
        const reason = String(ctx.hotCommentsError || "").trim() || "未知错误";
        sections.push(
          wrapUntrustedCommunityContext(
            "fetch_failed",
            escapeCommunityContextText(`获取评论区失败：${reason}`)
          )
        );
      }
    }

    if ((videoNoteTurn || ctx.summaryIncludeDanmaku === true) && getSiteCapabilities(site).supportsDanmaku) {
      const danmakuBlock = formatCommunityDanmakuForPrompt(ctx.danmakuDigest);
      if (danmakuBlock) {
        const danmakuLines = [
          "以下是本视频的弹幕参考：",
          "- 「UP 主弹幕」视为 UP 主本人的补充、说明或互动，回答时可融入正文并显式注明「UP 主弹幕」。",
          "- 高赞精选与互动热点仅供了解观众反馈。分析反响、笑点或争议时结合原片与代表弹幕，不凭密度推断重要性、情绪或共识。总结正文只采纳有实质内容的补充或纠错，并标明来源。"
        ];
        if (shouldInjectUnreliableTimestampsRule) {
          danmakuLines.push(
            "- 当前缺少可靠字幕时间轴，严禁依据弹幕中的 `[MM:SS]` 时间戳反推或校准视频内容时间点。"
          );
        }
        sections.push(`${danmakuLines.join("\n")}\n\n${danmakuBlock}`);
      } else if (ctx.danmakuStatus === "fetch_failed") {
        const reason = String(ctx.danmakuError || "").trim() || "未知错误";
        sections.push(
          wrapUntrustedCommunityContext(
            "fetch_failed",
            escapeCommunityContextText(`获取弹幕失败：${reason}`)
          )
        );
      }
    }
  }

  const rawHistory = Array.isArray(history)
    ? history.filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"))
    : [];
  const { activeRawHistory, anchorText } = sliceActiveHistoryWithFallback(rawHistory, summaryAnchor);

  let historyMessages: ChatMessage[] = activeRawHistory.flatMap((m) => {
    const projected = projectHistoryMessage(m, Boolean(includeToolHistory));
    return projected ? [projected] : [];
  });

  if (includeToolHistory) {
    historyMessages = foldHistoricalToolResults(historyMessages);
  }
  historyMessages = replaceEarlierImages(historyMessages, Boolean(images?.length));
  if (anchorText) {
    historyMessages = [...buildSummaryAnchorTurnPair(anchorText), ...historyMessages];
  }

  const attachedFilesMarkdown = formatAttachedFilesXml(normalizeTextAttachmentParts(attachments));
  const cursorNote = activeNativeVideo && typeof playbackCursorSeconds === "number" &&
    Number.isFinite(playbackCursorSeconds) && playbackCursorSeconds >= 0
    ? `当前播放时刻：${formatClock(playbackCursorSeconds, { hours: "auto" })}`
    : "";

  const question = !isGeneralChat && ctx.displayedOverview
    ? [ctx.displayedOverview, userPrompt].join("\n\n")
    : String(userPrompt || "");
  const userMessage: ChatMessage = {
    role: "user",
    content: activeNativeVideo
      ? [cursorNote, attachedFilesMarkdown, question.trim()].filter(Boolean).join("\n\n")
      : formatDynamicTurnUserContent({
          hybridRetrievalMarkdown: hybridRetrieval,
          frameContextNote: String(ctx.frameContextNote || ""),
          ...(attachedFilesMarkdown ? { attachedFilesMarkdown } : {}),
          userPrompt: question
        })
  };
  if (images?.length) {
    userMessage.images = images;
  }

  const messages: ChatMessage[] = [
    { role: "system", content: sections.join("\n\n") },
    ...historyMessages,
    userMessage
  ];
  return activeNativeVideo
    ? attachNativeVideoToFirstUserMessage(messages, activeNativeVideo.videoUrl, activeNativeVideo.mode)
    : messages;
}
