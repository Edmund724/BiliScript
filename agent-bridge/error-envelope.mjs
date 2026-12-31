import { EXTENSION_OFFLINE_ERROR } from "./constants.mjs";
import { compactBridgePayload } from "./formatting.mjs";

export const BRIDGE_ERROR_CODES = Object.freeze({
  AUTH_REQUIRED: "AUTH_REQUIRED",
  BILI_412: "BILI_412",
  BILI_RISK_352: "BILI_RISK_352",
  NO_SUBTITLE: "NO_SUBTITLE",
  INVALID_URL: "INVALID_URL",
  TIMEOUT: "TIMEOUT",
  EXECUTION_UNKNOWN: "EXECUTION_UNKNOWN",
  TASK_NOT_FOUND: "TASK_NOT_FOUND",
  INTERNAL_ERROR: "INTERNAL_ERROR"
});

const VALID_ERROR_CODE_SET = new Set(Object.values(BRIDGE_ERROR_CODES));

const BEARER_SECRET_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const BILI_COOKIE_SECRET_RE = /\b((?:SESSDATA|bili_jct|DedeUserID__ckMd5|ac_time_value)=)[^;\s&"']+/gi;
const API_KEY_SECRET_RE = /\bsk-[A-Za-z0-9_-]{16,}\b/g;

export function isValidBridgeErrorCode(value) {
  return typeof value === "string" && VALID_ERROR_CODE_SET.has(value);
}

export function sanitizeErrorText(text, redact) {
  let out = String(text ?? "");
  if (typeof redact === "function") {
    out = String(redact(out) ?? "");
  }
  out = out
    .replace(BEARER_SECRET_RE, "$1[redacted]")
    .replace(BILI_COOKIE_SECRET_RE, "$1[redacted]")
    .replace(API_KEY_SECRET_RE, "[redacted]");
  return out.trim();
}

export function defaultRetryableForCode(errorCode) {
  return (
    errorCode === BRIDGE_ERROR_CODES.BILI_412 ||
    errorCode === BRIDGE_ERROR_CODES.BILI_RISK_352 ||
    errorCode === BRIDGE_ERROR_CODES.TIMEOUT
  );
}

export function defaultRepairHintForCode(errorCode, message = "") {
  const text = String(message || "");
  if (text.includes("BILISCRIPT_BILI_PROXY")) {
    return "检查本机网络和代理设置，修改 BILISCRIPT_BILI_PROXY 后重新启动本地 Bridge。";
  }
  switch (errorCode) {
    case BRIDGE_ERROR_CODES.TASK_NOT_FOUND:
      return "请核对 taskId、原授权和本机 Daemon。任务可能已过期，请先检查已有字幕，勿自动重新转写。";
    case BRIDGE_ERROR_CODES.AUTH_REQUIRED:
      if (/大会员|付费购买|充电专属|仅可试看/.test(text)) {
        return "当前账号无权访问完整内容，请切换已开通大会员、已购买或已充电的 B 站账号后重试。";
      }
      if (/未登录|登录 B 站|登录凭据|登录状态|(?:缺少|缺失|无效)[^\n]*bili_jct|bili_jct\s*(?:缺失|无效|为空)/i.test(text)) {
        return "请在已连接 BiliScript 扩展的浏览器中登录 B 站账号后重试。";
      }
      if (/扩展实例已断开|扩展连接已断开/.test(text)) {
        return "浏览器扩展连接已断开，请确认浏览器已打开并在扩展「设置 → 本地 Agent」重新连接后重试。";
      }
      return "请在浏览器扩展「设置 → 本地 Agent」开启连接，或通过 4 位配对码完成配对后重试。";
    case BRIDGE_ERROR_CODES.BILI_412:
      return "B 站接口触发 HTTP 412 风控拦截，请稍后重试，或刷新已登录的 B 站网页后再试。";
    case BRIDGE_ERROR_CODES.BILI_RISK_352:
      return "B 站触发 -352 风控或人机校验拦截，请在浏览器打开 B 站页面完成验证后重试。";
    case BRIDGE_ERROR_CODES.NO_SUBTITLE:
      if (/按量计费|静默扣费/.test(text)) {
        return "请在浏览器扩展内手动触发一次转写以确认按量计费，或在「设置 → 语音识别」切换为免费平台后重试，勿重复读取字幕。";
      }
      if (/无字幕自动语音转写/.test(text)) {
        return "该视频无原生字幕且未开启自动转写，请直接调用 biliscript_transcribe（CLI: transcribe）按需转写，或在扩展「设置 → 语音识别」开启自动转写，勿重复调用字幕读取。";
      }
      if (/语音识别平台|API Key|域名访问权限|请配置 ASR|no-asr-config/.test(text)) {
        return "请在浏览器扩展「设置 → 语音识别」配置并选中可用平台、填写 API Key 并点击「测试」完成域名授权后，再调用 biliscript_transcribe 重试。";
      }
      return "该视频无可用原生字幕，请调用 biliscript_transcribe（CLI: transcribe）按需语音转写，或在扩展「设置 → 语音识别」配置转写平台，勿盲目重复调用字幕读取。";
    case BRIDGE_ERROR_CODES.INVALID_URL:
      if (/未在(?:浏览器)?标签页/.test(text)) {
        return "请先在已连接的浏览器中打开该视频标签页后重试，或先调用 biliscript_tabs（CLI: tabs）查看在线标签页。";
      }
      if (/裸\s*(?:ep|ss)|存在歧义|无法区分\s*(?:ep|ss)\d+\s*属于番剧还是课堂/i.test(text)) {
        return "裸 ep/ss 编号存在歧义，请改传完整播放页链接或带 bangumi:/cheese: 前缀的目标标识后重试。";
      }
      if (/medialist|播单入口/i.test(text)) {
        return "单视频命令需传入具体视频链接或带 bvid/oid 的播单链接；若要检索片单请改用 biliscript_collections（CLI: collections）。";
      }
      if (/未找到标签页/.test(text)) {
        return "请先调用 biliscript_tabs（CLI: tabs）查看当前在线标签页 ID，再使用有效 tabId 重试。";
      }
      return "请检查视频链接、BV/av 号或工具参数格式，仅支持 B 站与 YouTube 标准视频目标及合法参数范围。";
    case BRIDGE_ERROR_CODES.EXECUTION_UNKNOWN:
      return "请先在扩展中核对转写状态和已有字幕，确认原任务未执行后再手动发起。不要自动重试或强制转写。";
    case BRIDGE_ERROR_CODES.TIMEOUT:
      return "请求超时，请稍后重试；若为多点截帧或长视频语音转写，请减少单次截帧数或调大客户端工具调用超时（建议 ≥ 180 秒）。";
    case BRIDGE_ERROR_CODES.INTERNAL_ERROR:
    default:
      if (/端口.*占用|port.*in use|拒绝连接.*占用端口/i.test(text)) {
        return "端口被其他程序或令牌不匹配的进程占用；请通过 --port 或 BILISCRIPT_BRIDGE_PORT 更换端口，或先手动停止占用该端口的进程后重试。";
      }
      if (/版本不匹配|旧版.*Bridge|协议版本过低|高于当前客户端|无法自动替换/i.test(text)) {
        return "请升级 BiliScript Agent CLI / DSH 插件或手动重启本地 Bridge Daemon 后重试。";
      }
      if (/尚未加载扩展|模块加载失败/.test(text)) {
        return "请刷新目标视频标签页以重新加载 BiliScript 扩展后重试。";
      }
      if (/版权地区限制/.test(text)) {
        return "该视频受版权地区限制，当前账号或网络地区无法访问完整内容。";
      }
      if (/本地\s*Bridge\s*(?:连接已断开|已关闭)|ECONNRESET|ECONNREFUSED|EPIPE|ENOTFOUND|EAI_AGAIN|fetch failed|HTTP 5\d\d|HTTP 429/i.test(text)) {
        return "发生瞬态网络或本地桥接连接波动，请稍后重试。";
      }
      return "发生内部异常，请先检查 biliscript_status（CLI: status）与扩展运行状态后再决定是否重试。";
  }
}

const BILI_RISK_352_RE = /(?:^|[^\d])-352(?:[^\d]|$)|风控[^\n]*352/;
const BILI_412_RE = /\bHTTP\s*412\b|状态码\s*412|风控[^\n]*412|\b412\s+Precondition\b|(?:^|[^\d])-412(?:[^\d]|$)/i;
const TIMEOUT_RE = /超时|\btimeout\b|\btimed\s*out\b|\bETIMEDOUT\b/i;
const AUTH_REQUIRED_RE = /未登录|登录\s*B\s*站|登录凭据|登录状态校验失败|(?:缺少|缺失|无效)[^\n]*bili_jct|bili_jct\s*(?:缺失|无效|为空)|大会员|付费购买|充电专属|仅可试看|扩展未连接|未配对|配对凭据|token-mismatch|扩展实例已断开|扩展连接已断开/i;
const NO_SUBTITLE_RE = /无可用字幕|没有可用字幕|字幕文件为空|未识别到语音内容|无字幕自动语音转写|语音识别平台|按量计费[^\n]*静默扣费|请配置\s*ASR|asr-disabled|no-asr-config|asr-siliconflow-paid-blocked/i;
const INVALID_URL_RE = /仅支持\s*B\s*站与\s*YouTube\s*视频页|不是支持的视频页|不是\s*B\s*站视频页|不是有效的\s*YouTube\s*视频页|当前站点不支持\s*Agent\s*桥接|未在(?:浏览器)?标签页|未知工具|未知命令|不支持的桥接命令|不支持未知参数|不能同时传入|不能重复|只能指定一个|参数必须是|必须是非空|必须是正整数|必须是布尔值|必须是字符串|必须是有限|必须是非负|必须是大于等于|必须是\s*0\s*到|必须是\s*1\s*到|必须是包含|必须是\s*"|不是有效时间|格式无效|不能小于|必须同时提供|截帧上限|单次截帧最多支持|目标时间点列表不能为空|离屏截帧必须指定|未找到标签页|收藏目录编号无效|未找到名称匹配|需提供\s*folder|请传入有效的\s*BV\s*号|裸\s*(?:ep|ss)|无法区分\s*(?:ep|ss)\d+\s*属于番剧还是课堂|播单入口|用法：|BILISCRIPT_BRIDGE_(?:PORT|GRACE_MS)\s*无效|视频信息缺少|medialist|不支持该链接|链接无效|URL\s*无效/i;
const TRANSIENT_INTERNAL_RE = /本地\s*Bridge\s*(?:连接已断开|已关闭)|ECONNRESET|ECONNREFUSED|EPIPE|ENOTFOUND|EAI_AGAIN|fetch failed|HTTP\s*5\d\d|HTTP\s*429/i;

function extractRawMessage(error, fallbackMessage) {
  if (typeof error === "string") {
    return error.trim() || fallbackMessage;
  }
  if (error && typeof error === "object") {
    const candidate = typeof error.error === "string" && error.error.trim()
      ? error.error
      : typeof error.message === "string" && error.message.trim()
        ? error.message
        : "";
    if (candidate) return candidate.trim();
  }
  return fallbackMessage;
}

const OFFLINE_COMMAND_REASONS = Object.freeze({
  tabs: "读取浏览器标签页列表需要扩展在线",
  collections: "读取登录账号的稍后再看与收藏夹需要扩展在线",
  open: "在浏览器中打开或跳播视频需要扩展在线",
  comments: "读取评论区需要扩展在线",
  frame: "视频截帧需要扩展在线",
  transcribe: "语音转写（ASR）需要扩展在线",
  parts: "查询全集目录需要扩展在线",
  "search-parts": "搜索全集字幕需要扩展在线",
  "bili-article": "读取 B 站动态/Opus/专栏需要扩展在线",
  "bili-auth-video": "访问番剧或课堂视频需要已登录扩展在线",
  "active-tab": "读取当前活动标签页需要扩展在线",
  "no-public-subtitles": "扩展离线且该公开视频没有可用的公开字幕",
  "auth-required": "该视频需要 B 站登录态或大会员/付费/充电权限"
});

const OFFLINE_COMMAND_HINTS = Object.freeze({
  tabs: "请在浏览器扩展「设置 → 本地 Agent」开启连接或点击「去连接」；若已知公开视频链接或 BV 号，可直接传给 biliscript_fetch / biliscript_subtitles。",
  collections: "收藏夹与稍后再看依赖浏览器登录态，请在已登录 B 站的浏览器扩展「设置 → 本地 Agent」开启连接或点击「去连接」。",
  open: "打开或跳播浏览器标签页需要在线扩展，请在扩展「设置 → 本地 Agent」开启连接或点击「去连接」。",
  comments: "读取评论区需要在线扩展，请在扩展「设置 → 本地 Agent」开启连接或点击「去连接」。",
  frame: "截取视频画面需要在线扩展播放器，请在扩展「设置 → 本地 Agent」开启连接或点击「去连接」。",
  transcribe: "语音转写依赖扩展内配置的 ASR 模型，请在扩展「设置 → 本地 Agent」开启连接或点击「去连接」后重试。",
  parts: "查询多 P/合集/系列目录需要在线扩展，请在扩展「设置 → 本地 Agent」开启连接或点击「去连接」。",
  "search-parts": "搜索全集字幕需要在线扩展，请在扩展「设置 → 本地 Agent」开启连接或点击「去连接」。",
  "bili-article": "读取 B 站动态/Opus/专栏需要在线扩展，请在扩展「设置 → 本地 Agent」开启连接或点击「去连接」。",
  "bili-auth-video": "番剧与课堂内容依赖登录/购买权限，请在已登录 B 站的浏览器扩展「设置 → 本地 Agent」开启连接或点击「去连接」。",
  "active-tab": "读取当前活动标签页需要在线扩展。请在扩展「设置 → 本地 Agent」开启连接或点击「去连接」，或显式传入公开视频链接/BV 号或公开网页 URL。",
  "no-public-subtitles": "请在浏览器扩展「设置 → 本地 Agent」开启连接或点击「去连接」，随后调用 biliscript_transcribe（CLI: transcribe）进行语音转写或读取登录态字幕。",
  "auth-required": "请在已登录对应账号的浏览器扩展「设置 → 本地 Agent」开启连接或点击「去连接」后重试。"
});

export function buildOfflineExtensionErrorMessage(reasonKey) {
  const reason = OFFLINE_COMMAND_REASONS[reasonKey];
  if (!reason) return EXTENSION_OFFLINE_ERROR;
  return `${reason}；${EXTENSION_OFFLINE_ERROR}`;
}

export function buildOfflineExtensionHint(reasonKey) {
  return OFFLINE_COMMAND_HINTS[reasonKey] || defaultRepairHintForCode(BRIDGE_ERROR_CODES.AUTH_REQUIRED);
}

export function classifyBridgeError(
  error,
  {
    fallbackMessage = "桥接命令执行失败",
    defaultCode = BRIDGE_ERROR_CODES.INTERNAL_ERROR,
    extensionOnline = undefined
  } = {}
) {
  const message = extractRawMessage(error, fallbackMessage);
  const obj = error && typeof error === "object" ? error : null;
  const explicitErrorCode = isValidBridgeErrorCode(obj?.error_code) ? obj.error_code : null;
  const explicitOffline =
    obj?.extensionOnline === false ||
    extensionOnline === false ||
    message.includes(EXTENSION_OFFLINE_ERROR);

  if (explicitOffline && (!explicitErrorCode || explicitErrorCode === BRIDGE_ERROR_CODES.AUTH_REQUIRED)) {
    const explicitHint = typeof obj?.repair_hint === "string" && obj.repair_hint.trim()
      ? obj.repair_hint.trim()
      : "";
    return {
      error_code: BRIDGE_ERROR_CODES.AUTH_REQUIRED,
      retryable: false,
      error: message,
      repair_hint: explicitHint || defaultRepairHintForCode(BRIDGE_ERROR_CODES.AUTH_REQUIRED, message)
    };
  }

  if (explicitErrorCode && explicitErrorCode !== BRIDGE_ERROR_CODES.INTERNAL_ERROR) {
    const retryable = typeof obj.retryable === "boolean"
      ? obj.retryable
      : defaultRetryableForCode(explicitErrorCode);
    const repairHint = typeof obj.repair_hint === "string" && obj.repair_hint.trim()
      ? obj.repair_hint.trim()
      : defaultRepairHintForCode(explicitErrorCode, message);
    return {
      error_code: explicitErrorCode,
      retryable,
      error: message,
      repair_hint: repairHint
    };
  }

  const rawCode = obj?.code;
  const rawStatus = obj?.status;
  const rawReason = typeof obj?.reason === "string" ? obj.reason : "";

  let errorCode = null;
  let retryable = null;

  if (rawCode === -32602 || obj?.name === "McpParamError") {
    errorCode = BRIDGE_ERROR_CODES.INVALID_URL;
    retryable = false;
  } else if (rawCode === -352 || rawCode === "-352") {
    errorCode = BRIDGE_ERROR_CODES.BILI_RISK_352;
    retryable = true;
  } else if (rawStatus === 412 || rawCode === 412 || rawCode === -412 || rawCode === "412") {
    errorCode = BRIDGE_ERROR_CODES.BILI_412;
    retryable = true;
  } else if (rawCode === -101 || rawCode === "-101") {
    errorCode = BRIDGE_ERROR_CODES.AUTH_REQUIRED;
    retryable = false;
  } else if (rawCode === "ETIMEDOUT") {
    errorCode = BRIDGE_ERROR_CODES.TIMEOUT;
    retryable = true;
  } else if (
    rawReason === "asr-disabled" ||
    rawReason === "asr-siliconflow-paid-blocked" ||
    rawReason === "no-asr-config"
  ) {
    errorCode = BRIDGE_ERROR_CODES.NO_SUBTITLE;
    retryable = false;
  } else if (
    rawReason === "bili-login-required" ||
    rawReason === "bili-vip-required" ||
    rawReason === "upower-exclusive" ||
    rawReason === "bili-preview-only"
  ) {
    errorCode = BRIDGE_ERROR_CODES.AUTH_REQUIRED;
    retryable = false;
  }

  if (!errorCode) {
    if (BILI_RISK_352_RE.test(message)) {
      errorCode = BRIDGE_ERROR_CODES.BILI_RISK_352;
      retryable = true;
    } else if (BILI_412_RE.test(message)) {
      errorCode = BRIDGE_ERROR_CODES.BILI_412;
      retryable = true;
    } else if (TIMEOUT_RE.test(message)) {
      errorCode = BRIDGE_ERROR_CODES.TIMEOUT;
      retryable = true;
    } else if (AUTH_REQUIRED_RE.test(message)) {
      errorCode = BRIDGE_ERROR_CODES.AUTH_REQUIRED;
      retryable = false;
    } else if (NO_SUBTITLE_RE.test(message)) {
      errorCode = BRIDGE_ERROR_CODES.NO_SUBTITLE;
      retryable = false;
    } else if (INVALID_URL_RE.test(message)) {
      errorCode = BRIDGE_ERROR_CODES.INVALID_URL;
      retryable = false;
    } else if (
      TRANSIENT_INTERNAL_RE.test(message) ||
      rawCode === "ECONNRESET" ||
      rawCode === "ECONNREFUSED" ||
      rawCode === "EPIPE" ||
      rawCode === "ENOTFOUND" ||
      rawCode === "EAI_AGAIN"
    ) {
      errorCode = BRIDGE_ERROR_CODES.INTERNAL_ERROR;
      retryable = true;
    } else {
      errorCode = explicitErrorCode ?? (isValidBridgeErrorCode(defaultCode) ? defaultCode : BRIDGE_ERROR_CODES.INTERNAL_ERROR);
      retryable =
        explicitErrorCode && typeof obj?.retryable === "boolean"
          ? obj.retryable
          : defaultRetryableForCode(errorCode);
    }
  }

  const preserveExplicitHint =
    explicitErrorCode === errorCode &&
    typeof obj?.repair_hint === "string" &&
    obj.repair_hint.trim().length > 0;

  return {
    error_code: errorCode,
    retryable: typeof retryable === "boolean" ? retryable : defaultRetryableForCode(errorCode),
    error: message,
    repair_hint: preserveExplicitHint ? obj.repair_hint.trim() : defaultRepairHintForCode(errorCode, message)
  };
}

export function attachBridgeErrorMeta(error, meta = {}) {
  if (!error || typeof error !== "object") return error;
  if (isValidBridgeErrorCode(meta.error_code)) {
    error.error_code = meta.error_code;
  }
  if (typeof meta.retryable === "boolean") {
    error.retryable = meta.retryable;
  }
  if (typeof meta.repair_hint === "string" && meta.repair_hint.trim()) {
    error.repair_hint = meta.repair_hint.trim();
  }
  if (meta.remote === true) {
    error.remote = true;
  }
  if (meta.extensionOnline === false) {
    error.extensionOnline = false;
  }
  if (meta.requiresExtension === true) {
    error.requiresExtension = true;
  }
  if (typeof meta.fallback === "string" && meta.fallback.trim()) {
    error.fallback = meta.fallback.trim();
  }
  if (typeof meta.subtitleStatus === "string" && meta.subtitleStatus.trim()) {
    error.subtitleStatus = meta.subtitleStatus.trim();
  }
  if (meta.video && typeof meta.video === "object" && !Array.isArray(meta.video)) {
    error.video = meta.video;
  }
  if (meta.untrusted_content === true) {
    error.untrusted_content = true;
  }
  return error;
}

function sanitizeExtraValue(value, redact) {
  if (typeof value === "string") {
    return sanitizeErrorText(value, redact);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeExtraValue(item, redact));
  }
  if (value && typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        if (v !== undefined) {
          out[k] = sanitizeExtraValue(v, redact);
        }
      }
      return out;
    }
  }
  return value;
}

export function buildBridgeErrorEnvelope(
  error,
  {
    fallbackMessage = "桥接命令执行失败",
    defaultCode = BRIDGE_ERROR_CODES.INTERNAL_ERROR,
    extensionOnline = undefined,
    repairHint = undefined,
    extra = undefined,
    redact = undefined
  } = {}
) {
  const classified = classifyBridgeError(error, {
    fallbackMessage,
    defaultCode,
    extensionOnline
  });
  const sanitizedError = sanitizeErrorText(classified.error, redact) || fallbackMessage;
  const rawRepairHint = typeof repairHint === "string" && repairHint.trim()
    ? repairHint.trim()
    : classified.repair_hint;
  const sanitizedHint = sanitizeErrorText(rawRepairHint, redact)
    || defaultRepairHintForCode(classified.error_code, sanitizedError);

  const sanitizedExtra = {};
  if (extra && typeof extra === "object") {
    for (const [key, value] of Object.entries(extra)) {
      if (value === undefined) continue;
      if (key === "ok" || key === "error_code" || key === "retryable" || key === "error" || key === "repair_hint") {
        continue;
      }
      sanitizedExtra[key] = sanitizeExtraValue(value, redact);
    }
  }

  return compactBridgePayload({
    ok: false,
    error_code: classified.error_code,
    retryable: classified.retryable,
    error: sanitizedError,
    repair_hint: sanitizedHint,
    ...sanitizedExtra
  });
}
