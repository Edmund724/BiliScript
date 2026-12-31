import { getErrorMessage } from "@biliscript/core/shared/error-helpers";

export type AgentBridgeErrorCode =
  | "AUTH_REQUIRED"
  | "BILI_412"
  | "BILI_RISK_352"
  | "NO_SUBTITLE"
  | "INVALID_URL"
  | "TIMEOUT"
  | "EXECUTION_UNKNOWN"
  | "INTERNAL_ERROR";

export interface AgentBridgeErrorMeta {
  error_code: AgentBridgeErrorCode;
  retryable: boolean;
  repair_hint: string;
}

export interface AgentBridgeErrorFields extends AgentBridgeErrorMeta {
  error: string;
}

const VALID_ERROR_CODES: ReadonlySet<string> = new Set<AgentBridgeErrorCode>([
  "AUTH_REQUIRED",
  "BILI_412",
  "BILI_RISK_352",
  "NO_SUBTITLE",
  "INVALID_URL",
  "TIMEOUT",
  "EXECUTION_UNKNOWN",
  "INTERNAL_ERROR"
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isValidAgentBridgeErrorCode(value: unknown): value is AgentBridgeErrorCode {
  return typeof value === "string" && VALID_ERROR_CODES.has(value);
}

export function defaultRetryableForCode(code: AgentBridgeErrorCode): boolean {
  return code === "BILI_412" || code === "BILI_RISK_352" || code === "TIMEOUT";
}

export function defaultRepairHintForCode(code: AgentBridgeErrorCode, message = ""): string {
  if (message.includes("BILISCRIPT_BILI_PROXY")) {
    return "检查本机网络和代理设置，修改 BILISCRIPT_BILI_PROXY 后重新启动本地 Bridge。";
  }
  switch (code) {
    case "AUTH_REQUIRED":
      if (/大会员|付费购买|充电专属|仅可试看/.test(message)) {
        return "当前账号无权访问完整内容，请切换已开通大会员、已购买或已充电的 B 站账号后重试。";
      }
      return "请在已连接 BiliScript 扩展的浏览器中登录 B 站账号后重试。";
    case "BILI_412":
      return "B 站接口触发 HTTP 412 风控拦截，请稍后重试，或刷新已登录的 B 站网页后再试。";
    case "BILI_RISK_352":
      return "B 站触发 -352 风控或人机校验拦截，请在浏览器打开 B 站页面完成验证后重试。";
    case "NO_SUBTITLE":
      if (/按量计费|静默扣费/.test(message)) {
        return "请在浏览器扩展内手动触发一次转写以确认按量计费，或在「设置 → 语音识别」切换为免费平台后重试，勿重复读取字幕。";
      }
      if (/无字幕自动语音转写/.test(message)) {
        return "该视频无原生字幕且未开启自动转写，请直接调用 biliscript_transcribe（CLI: transcribe）按需转写，或在扩展「设置 → 语音识别」开启自动转写，勿重复调用字幕读取。";
      }
      if (/语音识别平台|API Key|域名访问权限/.test(message)) {
        return "请在浏览器扩展「设置 → 语音识别」配置并选中可用平台、填写 API Key 并点击「测试」完成域名授权后，再调用 biliscript_transcribe 重试。";
      }
      return "该视频无可用原生字幕，请调用 biliscript_transcribe（CLI: transcribe）按需语音转写，或在扩展「设置 → 语音识别」配置转写平台，勿盲目重复调用字幕读取。";
    case "INVALID_URL":
      if (/未在(?:浏览器)?标签页/.test(message)) {
        return "请先在已连接的浏览器中打开该视频标签页后重试，或先调用 biliscript_tabs（CLI: tabs）查看在线标签页。";
      }
      if (/裸\s*(?:ep|ss)|存在歧义|无法区分\s*(?:ep|ss)\d+\s*属于番剧还是课堂/i.test(message)) {
        return "裸 ep/ss 编号存在歧义，请改传完整播放页链接或带 bangumi:/cheese: 前缀的目标标识后重试。";
      }
      if (/medialist|播单入口/i.test(message)) {
        return "单视频命令需传入具体视频链接或带 bvid/oid 的播单链接；若要检索片单请改用 biliscript_collections（CLI: collections）。";
      }
      if (/未找到标签页/.test(message)) {
        return "请先调用 biliscript_tabs（CLI: tabs）查看当前在线标签页 ID，再使用有效 tabId 重试。";
      }
      return "请检查视频链接、BV/av 号或工具参数格式，仅支持 B 站与 YouTube 标准视频目标及合法参数范围。";
    case "EXECUTION_UNKNOWN":
      return "请先在扩展中核对转写状态和已有字幕，确认原任务未执行后再手动发起。不要自动重试或强制转写。";
    case "TIMEOUT":
      return "请求超时，请稍后重试；若为多点截帧或长视频语音转写，请减少单次截帧数或调大客户端工具调用超时（建议 ≥ 180 秒）。";
    case "INTERNAL_ERROR":
      if (/尚未加载扩展|模块加载失败/.test(message)) {
        return "请刷新目标视频标签页以重新加载 BiliScript 扩展后重试。";
      }
      if (/版权地区限制/.test(message)) {
        return "该视频受版权地区限制，当前账号或网络地区无法访问完整内容。";
      }
      return "扩展执行遇到内部异常，请检查扩展运行状态或刷新视频页后重试。";
    default: {
      const _exhaustive: never = code;
      return _exhaustive;
    }
  }
}

export function attachBridgeErrorMeta<T extends Error>(
  error: T,
  meta: Partial<AgentBridgeErrorMeta>
): T & Partial<AgentBridgeErrorMeta> {
  const patch: Partial<AgentBridgeErrorMeta> = {};
  if (isValidAgentBridgeErrorCode(meta.error_code)) {
    patch.error_code = meta.error_code;
  }
  if (typeof meta.retryable === "boolean") {
    patch.retryable = meta.retryable;
  }
  if (typeof meta.repair_hint === "string" && meta.repair_hint.trim()) {
    patch.repair_hint = meta.repair_hint.trim();
  }
  return Object.assign(error, patch);
}

export function createBridgeError(
  message: string,
  error_code: AgentBridgeErrorCode,
  options: { retryable?: boolean; repair_hint?: string; reason?: string } = {}
): Error & AgentBridgeErrorMeta & { reason?: string } {
  const extra: AgentBridgeErrorMeta & { reason?: string } = {
    error_code,
    retryable: options.retryable ?? defaultRetryableForCode(error_code),
    repair_hint: options.repair_hint?.trim() || defaultRepairHintForCode(error_code, message),
    ...(options.reason ? { reason: options.reason } : {})
  };
  return Object.assign(new Error(message), extra);
}

export function unknownTranscriptionError() {
  return createBridgeError("未收到执行结果，转写可能已启动，已停止重派。", "EXECUTION_UNKNOWN");
}

export function extractBridgeErrorMeta(value: unknown): Partial<AgentBridgeErrorMeta> | undefined {
  if (!isRecord(value)) return undefined;
  const meta: Partial<AgentBridgeErrorMeta> = {};
  if (isValidAgentBridgeErrorCode(value.error_code)) {
    meta.error_code = value.error_code;
  }
  if (typeof value.retryable === "boolean") {
    meta.retryable = value.retryable;
  }
  if (typeof value.repair_hint === "string" && value.repair_hint.trim()) {
    meta.repair_hint = value.repair_hint.trim();
  }
  return Object.keys(meta).length > 0 ? meta : undefined;
}

export function classifyExtensionBridgeError(error: unknown): AgentBridgeErrorMeta {
  const message = getErrorMessage(error);
  const existing = extractBridgeErrorMeta(error);
  if (existing?.error_code) {
    return {
      error_code: existing.error_code,
      retryable: existing.retryable ?? defaultRetryableForCode(existing.error_code),
      repair_hint: existing.repair_hint || defaultRepairHintForCode(existing.error_code, message)
    };
  }

  const record = isRecord(error) ? error : null;
  const code = record?.code;
  const status = record?.status;
  const reason = typeof record?.reason === "string" ? record.reason : "";

  let errorCode: AgentBridgeErrorCode | null = null;
  let retryable: boolean | null = null;

  if (code === -352 || code === "-352") {
    errorCode = "BILI_RISK_352";
    retryable = true;
  } else if (status === 412 || code === 412 || code === -412 || code === "412") {
    errorCode = "BILI_412";
    retryable = true;
  } else if (code === -101 || code === "-101") {
    errorCode = "AUTH_REQUIRED";
    retryable = false;
  } else if (code === "ETIMEDOUT") {
    errorCode = "TIMEOUT";
    retryable = true;
  } else if (reason === "asr-disabled" || reason === "asr-siliconflow-paid-blocked" || reason === "no-asr-config") {
    errorCode = "NO_SUBTITLE";
    retryable = false;
  } else if (
    reason === "bili-login-required" ||
    reason === "bili-vip-required" ||
    reason === "upower-exclusive" ||
    reason === "bili-preview-only"
  ) {
    errorCode = "AUTH_REQUIRED";
    retryable = false;
  }

  if (!errorCode) {
    if (/(?:^|[^\d])-352(?:[^\d]|$)|风控[^\n]*352/.test(message)) {
      errorCode = "BILI_RISK_352";
      retryable = true;
    } else if (/\bHTTP\s*412\b|状态码\s*412|风控[^\n]*412|\b412\s+Precondition\b|(?:^|[^\d])-412(?:[^\d]|$)/i.test(message)) {
      errorCode = "BILI_412";
      retryable = true;
    } else if (/超时|\btimeout\b|\btimed\s*out\b|\bETIMEDOUT\b/i.test(message)) {
      errorCode = "TIMEOUT";
      retryable = true;
    } else if (/未登录|登录\s*B\s*站|登录凭据|登录状态校验失败|(?:缺少|缺失|无效)[^\n]*bili_jct|bili_jct\s*(?:缺失|无效|为空)|大会员|付费购买|充电专属|仅可试看/i.test(message)) {
      errorCode = "AUTH_REQUIRED";
      retryable = false;
    } else if (/无可用字幕|没有可用字幕|字幕文件为空|未识别到语音内容|无字幕自动语音转写|语音识别平台|按量计费[^\n]*静默扣费/.test(message)) {
      errorCode = "NO_SUBTITLE";
      retryable = false;
    } else if (
      /仅支持\s*B\s*站与\s*YouTube\s*视频页|不是支持的视频页|不是有效的\s*YouTube\s*视频页|当前站点不支持\s*Agent\s*桥接|未在(?:浏览器)?标签页|未找到标签页|不支持的桥接命令|请传入有效的\s*BV\s*号|格式无效|必须是|不能小于|不能为空|最多支持|裸\s*(?:ep|ss)|无法区分\s*(?:ep|ss)\d+\s*属于番剧还是课堂|medialist|播单入口|收藏目录编号无效|未找到名称匹配|需提供\s*folder|视频信息缺少/i.test(
        message
      )
    ) {
      errorCode = "INVALID_URL";
      retryable = false;
    } else {
      errorCode = "INTERNAL_ERROR";
      retryable = /HTTP\s*5\d\d|HTTP\s*429|fetch failed/i.test(message);
    }
  }

  return {
    error_code: errorCode,
    retryable: retryable ?? defaultRetryableForCode(errorCode),
    repair_hint: existing?.repair_hint || defaultRepairHintForCode(errorCode, message)
  };
}

export function serializeBridgeErrorFields(error: unknown): AgentBridgeErrorFields {
  const message = getErrorMessage(error);
  const meta = classifyExtensionBridgeError(error);
  return {
    error: message,
    error_code: meta.error_code,
    retryable: meta.retryable,
    repair_hint: meta.repair_hint
  };
}

export function createErrorFromBridgeResponse(
  response: { error?: string; error_code?: AgentBridgeErrorCode; retryable?: boolean; repair_hint?: string; reason?: string } | undefined,
  fallbackMessage: string
): Error & Partial<AgentBridgeErrorMeta> & { reason?: string } {
  const meta = extractBridgeErrorMeta(response);
  return Object.assign(new Error(response?.error || fallbackMessage), {
    ...(response?.reason ? { reason: response.reason } : {}),
    ...(meta ?? {})
  });
}
