import {
  agentTokenPath as resolveDefaultAgentTokenPath,
  ensureAgentToken,
  redactSecretText
} from "../../../agent-bridge/auth.mjs";
import { createAdaptiveBridgeClient, executeFrameRequest } from "../../../agent-bridge/client.mjs";
import {
  DEFAULT_EXTENSION_GRACE_MS,
  DEFAULT_FRAME_TIMEOUT_MS,
  DEFAULT_PORT,
  EXTENSION_OFFLINE_ERROR,
  MAX_CLI_FRAMES,
  MAX_MCP_FRAMES
} from "../../../agent-bridge/constants.mjs";
import {
  extractFramePayload,
  formatBridgeCommentsPayload,
  formatBridgeProvenancePayload,
  formatMcpSubtitlePayload
} from "../../../agent-bridge/formatting.mjs";
import {
  assertAllowedKeys,
  buildDshToolSpecs,
  isPlainObject,
  parseFrameToolArgs,
  parseTargetAndRangeArgs
} from "../../../agent-bridge/tool-schema.mjs";
import {
  normalizePluginConfig,
  PLUGIN_CREDENTIAL_KEY,
  PLUGIN_CREDENTIAL_REF
} from "./config.mjs";
import { createBiliScriptSkill } from "./skill.mjs";

export const name = "biliscript";
export const inject = ["tools"];

let Config;
try {
  const mod = await import("@deepseek-ai/schemastery");
  const z = mod?.default ?? mod;
  if (z && typeof z.object === "function") {
    Config = z.object({
      port: z.number().step(1).min(1).max(65535).default(DEFAULT_PORT).description("本地 Bridge WebSocket 监听与连接端口（默认 18492）。"),
      graceMs: z.number().min(0).default(DEFAULT_EXTENSION_GRACE_MS).description("冷启动等待浏览器扩展重连的宽限时间（毫秒，默认 35000）。"),
      maxFrames: z.number().step(1).min(1).max(MAX_CLI_FRAMES).default(MAX_MCP_FRAMES).description("单次 biliscript_frame 允许返回的最大帧数（1–12，默认 6）。"),
      frameTimeoutMs: z.number().min(1000).default(DEFAULT_FRAME_TIMEOUT_MS).description("单次截帧等待超时时间（毫秒，默认 95000）。"),
      agentTokenPath: z.string().default("").description("可选自定义本机桥接凭据文件路径；留空默认使用 ~/.biliscript/agent-token。")
    });
  }
} catch {
  Config = undefined;
}
export { Config };

function extractRecordToken(record) {
  if (!record || typeof record !== "object") return "";
  if (record.kind === "api-key" && typeof record.key === "string") {
    return record.key.trim();
  }
  if (record.kind === "grant" && record.payload && typeof record.payload === "object") {
    const token = record.payload.token;
    if (typeof token === "string") return token.trim();
  }
  return "";
}

async function resolveAgentTokenFromContext(ctx, config) {
  const credentials = typeof ctx.get === "function" ? ctx.get("credentials") : ctx.credentials;
  const secrets = [];
  if (credentials) {
    try {
      if (typeof credentials.readRecord === "function") {
        const record = await credentials.readRecord(PLUGIN_CREDENTIAL_KEY);
        const recordToken = extractRecordToken(record);
        if (recordToken) {
          secrets.push(recordToken);
          return { token: recordToken, source: "dsh-credentials-record", secrets };
        }
      }
    } catch {
    }
    try {
      if (typeof credentials.resolve === "function") {
        const resolved = await credentials.resolve(PLUGIN_CREDENTIAL_REF);
        const refToken = typeof resolved?.value === "string" ? resolved.value.trim() : "";
        if (refToken) {
          secrets.push(refToken);
          return { token: refToken, source: `dsh-credentials-ref:${resolved.source || "env"}`, secrets };
        }
      }
    } catch {
    }
  }
  const envToken = String(process.env.BILISCRIPT_AGENT_TOKEN || "").trim();
  if (envToken) {
    secrets.push(envToken);
    return { token: envToken, source: "env", secrets };
  }
  const filePath = resolveDefaultAgentTokenPath(config.agentTokenPath || undefined);
  const fileToken = ensureAgentToken({ quiet: true, tokenPath: filePath });
  if (fileToken) secrets.push(fileToken);
  return { token: fileToken, source: "file", tokenPath: filePath, secrets };
}

function buildPairingHint(config, diagnostics, pairing) {
  const code = pairing?.formattedCode || pairing?.pairingCode;
  const failureReason = diagnostics?.lastHandshakeFailure?.reason;
  if (typeof code === "string" && code.trim()) {
    const prefix = failureReason === "token-mismatch"
      ? "检测到浏览器扩展配对凭据已过期或不一致。"
      : "";
    return `${prefix}请在浏览器扩展「设置 → 本地 Agent 连接」确认端口为 ${config.port}，点击「去连接」并输入 4 位配对码 ${code.trim()}（2 分钟内有效）。`;
  }
  return `请在浏览器扩展「设置 → 本地 Agent 连接」确认端口为 ${config.port}，点击「去连接」并按提示输入 4 位配对码完成配对。`;
}

function formatSafeError(error, knownSecrets, config, diagnostics, pairing) {
  const baseMessage = redactSecretText(error?.message || "BiliScript 工具调用失败", knownSecrets);
  if (error?.extensionOnline === false || baseMessage.includes(EXTENSION_OFFLINE_ERROR)) {
    return `${baseMessage}\n${buildPairingHint(config, diagnostics, pairing)}`;
  }
  return baseMessage;
}

async function resolveImageAdmission(ctx, exec) {
  const attachments = typeof ctx.get === "function" ? ctx.get("attachments") : ctx.attachments;
  if (!attachments || typeof attachments.saveImages !== "function") {
    throw new Error("当前 DSH 环境未挂载 attachments 附件服务");
  }
  const llm = typeof ctx.get === "function" ? ctx.get("llm") : ctx.llm;
  const routed = exec?.agent?.session?.requestHeader?.()?.config;
  const provider = routed?.provider ?? exec?.agent?.options?.provider;
  const model = routed?.model ?? exec?.agent?.options?.model;
  if (llm && typeof llm.resolveModelInfo === "function" && provider && model) {
    let info;
    try {
      info = await llm.resolveModelInfo(provider, model, exec.signal);
    } catch {
      throw new Error("无法校验当前模型的图像输入能力");
    }
    if (!Array.isArray(info?.inputModalities) || !info.inputModalities.includes("image")) {
      throw new Error(`当前模型 "${model}" 未声明图像输入能力`);
    }
  }
  if (exec?.signal?.aborted) {
    throw new Error("工具调用已取消");
  }
  return attachments;
}

function buildCallTitle(toolName, args) {
  const target = typeof args?.video === "string" && args.video.trim()
    ? args.video.trim()
    : Number.isInteger(args?.tabId)
      ? `标签页 #${args.tabId}`
      : "当前视频";
  switch (toolName) {
    case "biliscript_status":
      return args?.wait ? "等待 BiliScript 扩展连接" : "检查 BiliScript 扩展状态";
    case "biliscript_tabs":
      return "列出已打开视频标签页";
    case "biliscript_fetch":
      return `拉取视频字幕与热评（${target}）`;
    case "biliscript_subtitles":
      return `拉取视频字幕（${target}）`;
    case "biliscript_transcribe":
      return `语音转写视频字幕（${target}）`;
    case "biliscript_comments":
      return `拉取视频热评（${target}）`;
    case "biliscript_frame":
      return `截取视频关键帧（${target}）`;
    default:
      return toolName;
  }
}

function assertArgsObject(rawArgs, toolName) {
  const args = rawArgs === undefined ? {} : rawArgs;
  if (!isPlainObject(args)) {
    throw new Error(`${toolName} 参数必须是对象`);
  }
  return args;
}

export function createPluginTools(ctx, config, bridge, getKnownSecrets, getTokenSource) {
  const specs = buildDshToolSpecs({ maxFrames: config.maxFrames });
  const specByName = new Map(specs.map((spec) => [spec.name, spec]));
  const frameProjections = new WeakMap();

  const tryOpenPairing = async () => {
    try {
      return await bridge.execute("pair", undefined);
    } catch {
      return null;
    }
  };

  const wrapExecution = async (fn) => {
    try {
      return await fn();
    } catch (error) {
      const needsPairHint =
        error?.extensionOnline === false ||
        String(error?.message || "").includes(EXTENSION_OFFLINE_ERROR);
      const pairing = needsPairHint ? await tryOpenPairing() : null;
      const safe = formatSafeError(
        error,
        getKnownSecrets(),
        config,
        bridge.getDiagnostics(),
        pairing
      );
      throw new Error(safe);
    }
  };

  const jsonOutput = {
    schema: {},
    render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }]
  };

  const makeTool = (
    toolName,
    { execute, output = jsonOutput, projectContent, timeoutMs, kind = "read", concurrencySafe = true }
  ) => {
    const spec = specByName.get(toolName);
    return {
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
      output,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      isConcurrencySafe: () => concurrencySafe,
      presentCall: (args) => ({
        card: "generic",
        kind,
        title: buildCallTitle(toolName, args)
      }),
      execute,
      ...(projectContent ? { projectContent } : {})
    };
  };

  const statusTool = makeTool("biliscript_status", {
    execute: (rawArgs, exec) => wrapExecution(async () => {
      const args = assertArgsObject(rawArgs, "biliscript_status");
      assertAllowedKeys(args, new Set(["wait"]), "biliscript_status");
      if (args.wait !== undefined && typeof args.wait !== "boolean") {
        throw new Error("wait 必须是布尔值");
      }
      const options = args.wait ? { wait: true } : undefined;
      const result = await bridge.execute("status", options, exec?.signal);
      const diagnostics = bridge.getDiagnostics();
      const tokenSource = getTokenSource();
      const tokenFilePath = resolveDefaultAgentTokenPath(config.agentTokenPath || undefined);
      const pairing = !result.extensionOnline ? await tryOpenPairing() : null;
      return {
        ...result,
        port: config.port,
        bridgeMode: diagnostics.mode,
        tokenSource,
        ...(tokenSource === "file" ? { agentTokenPath: tokenFilePath } : {}),
        ...(diagnostics.lastHandshakeFailure ? { lastHandshakeFailure: diagnostics.lastHandshakeFailure.reason } : {}),
        ...(pairing?.pairingCode ? { pairingCode: pairing.pairingCode, pairingExpiresAt: pairing.expiresAt } : {}),
        ...(!result.extensionOnline ? { hint: buildPairingHint(config, diagnostics, pairing) } : {})
      };
    })
  });

  const tabsTool = makeTool("biliscript_tabs", {
    execute: (rawArgs, exec) => wrapExecution(async () => {
      const args = assertArgsObject(rawArgs, "biliscript_tabs");
      assertAllowedKeys(args, new Set(), "biliscript_tabs");
      return bridge.execute("tabs", undefined, exec?.signal);
    })
  });

  const fetchTool = makeTool("biliscript_fetch", {
    execute: (rawArgs, exec) => wrapExecution(async () => {
      const args = assertArgsObject(rawArgs, "biliscript_fetch");
      assertAllowedKeys(args, new Set(["video", "tabId", "from", "to"]), "biliscript_fetch");
      const options = parseTargetAndRangeArgs(args, { allowRange: true });
      const result = await bridge.execute(
        "fetch",
        Object.keys(options).length > 0 ? options : undefined,
        exec?.signal
      );
      return formatBridgeCommentsPayload(
        formatMcpSubtitlePayload(formatBridgeProvenancePayload(result, { command: "fetch" }), options)
      );
    })
  });

  const subtitlesTool = makeTool("biliscript_subtitles", {
    execute: (rawArgs, exec) => wrapExecution(async () => {
      const args = assertArgsObject(rawArgs, "biliscript_subtitles");
      assertAllowedKeys(args, new Set(["video", "tabId", "from", "to"]), "biliscript_subtitles");
      const options = parseTargetAndRangeArgs(args, { allowRange: true });
      const result = await bridge.execute(
        "subtitles",
        Object.keys(options).length > 0 ? options : undefined,
        exec?.signal
      );
      return formatMcpSubtitlePayload(
        formatBridgeProvenancePayload(result, { command: "subtitles" }),
        options
      );
    })
  });

  const transcribeTool = makeTool("biliscript_transcribe", {
    kind: "write",
    concurrencySafe: false,
    execute: (rawArgs, exec) => wrapExecution(async () => {
      const args = assertArgsObject(rawArgs, "biliscript_transcribe");
      assertAllowedKeys(args, new Set(["video", "tabId", "from", "to", "force"]), "biliscript_transcribe");
      const options = parseTargetAndRangeArgs(args, { allowRange: true });
      if (args.force !== undefined) {
        if (typeof args.force !== "boolean") {
          throw new Error("force 必须是布尔值");
        }
        if (args.force) {
          options.force = true;
        }
      }
      const result = await bridge.execute(
        "transcribe",
        Object.keys(options).length > 0 ? options : undefined,
        exec?.signal
      );
      return formatMcpSubtitlePayload(
        formatBridgeProvenancePayload(result, { command: "transcribe" }),
        options
      );
    })
  });

  const commentsTool = makeTool("biliscript_comments", {
    execute: (rawArgs, exec) => wrapExecution(async () => {
      const args = assertArgsObject(rawArgs, "biliscript_comments");
      assertAllowedKeys(args, new Set(["video", "tabId"]), "biliscript_comments");
      const options = parseTargetAndRangeArgs(args, { allowRange: false });
      const result = await bridge.execute(
        "comments",
        Object.keys(options).length > 0 ? options : undefined,
        exec?.signal
      );
      return formatBridgeCommentsPayload(
        formatBridgeProvenancePayload(result, { command: "comments" })
      );
    })
  });

  const frameTool = makeTool("biliscript_frame", {
    timeoutMs: config.frameTimeoutMs + 5000,
    execute: (rawArgs, exec) => wrapExecution(async () => {
      const args = assertArgsObject(rawArgs, "biliscript_frame");
      const parsed = parseFrameToolArgs(args, { maxFrames: config.maxFrames, surfaceLabel: "DSH" });
      const result = await executeFrameRequest(
        (command, options) => bridge.execute(command, options, exec?.signal),
        {
          target: parsed.target,
          daemonOptions: parsed.daemonOptions,
          requestedTimes: parsed.requestedTimes,
          spanSeconds: parsed.spanSeconds,
          maxFrames: config.maxFrames
        }
      );
      const { metadata, frames } = extractFramePayload(result, {
        requestedTimes: parsed.requestedTimes,
        spanSeconds: parsed.spanSeconds,
        maxFrames: config.maxFrames,
        detail: parsed.detail
      });
      const bvidLabel = String(result?.bvid || "video").replace(/[^0-9A-Za-z_-]/g, "_");
      let projected = null;
      let imageNotice;
      try {
        const attachments = await resolveImageAdmission(ctx, exec);
        const refs = await attachments.saveImages(
          frames.map((frame, index) => ({
            data: new Uint8Array(frame.bytes),
            mediaType: "image/jpeg",
            name: `${bvidLabel}-frame-${index + 1}.jpg`
          }))
        );
        projected = [
          { type: "text", text: JSON.stringify(metadata) },
          ...refs.map((attachment) => ({ type: "image", attachment }))
        ];
      } catch (error) {
        imageNotice = redactSecretText(error?.message || "无法挂载原生图片附件", getKnownSecrets());
      }
      const value = imageNotice ? { ...metadata, imageUnavailableReason: imageNotice } : metadata;
      if (projected && exec) {
        frameProjections.set(exec, projected);
      }
      return value;
    }),
    projectContent: (exec, result) => {
      const projected = frameProjections.get(exec);
      if (projected === undefined) return undefined;
      frameProjections.delete(exec);
      if (result?.isError) return undefined;
      return projected;
    }
  });

  return [statusTool, tabsTool, fetchTool, subtitlesTool, transcribeTool, commentsTool, frameTool];
}

export async function apply(ctx, rawConfig = {}) {
  const config = normalizePluginConfig(rawConfig);
  const knownSecrets = new Set();
  let lastTokenSource = "file";

  const resolveToken = async () => {
    const resolved = await resolveAgentTokenFromContext(ctx, config);
    lastTokenSource = resolved.source;
    for (const secret of resolved.secrets) knownSecrets.add(secret);
    return resolved.token;
  };

  try {
    await resolveToken();
  } catch (error) {
    ctx.logger?.warn?.(`biliscript: initial token check failed: ${redactSecretText(error?.message, knownSecrets)}`);
  }

  const bridge = createAdaptiveBridgeClient({
    port: config.port,
    graceMs: config.graceMs,
    frameTimeoutMs: config.frameTimeoutMs,
    resolveAgentToken: resolveToken,
    onHandshakeFailure: (info) => {
      ctx.logger?.warn?.(`biliscript: extension handshake failed (${info.reason})`);
    }
  });

  let closing;
  const disposeBridge = () => {
    closing ??= bridge.close();
    return closing;
  };

  if (typeof ctx.on === "function" && ctx.fiber) {
    ctx.on("internal/plugin", (fiber) => {
      if (fiber !== ctx.fiber || fiber.uid !== null) return;
      return disposeBridge();
    }, { global: true });
  }
  ctx.effect(() => disposeBridge, "biliscript.bridge");

  const mode = await bridge.start();
  ctx.logger?.info?.(`biliscript: bridge ready in ${mode} mode on 127.0.0.1:${config.port}`);

  const tools = createPluginTools(
    ctx,
    config,
    bridge,
    () => knownSecrets,
    () => lastTokenSource
  );
  for (const tool of tools) {
    ctx.tools.register(tool);
  }

  if (typeof ctx.inject === "function") {
    ctx.inject(["skills"], (inner) => {
      const skill = createBiliScriptSkill({ maxFrames: config.maxFrames });
      inner.skills.register(skill);
      const agentDisposers = new Map();
      const registerOnAgent = (agent) => {
        const agentCtx = agent?.ctx;
        if (!agentCtx || typeof agentCtx.effect !== "function" || agentDisposers.has(agent)) return;
        const dispose = agentCtx.effect(() => {
          const agentSkills = typeof agentCtx.get === "function" ? agentCtx.get("skills") : agentCtx.skills;
          if (!agentSkills || typeof agentSkills.register !== "function") return;
          const undo = agentSkills.register(skill);
          return () => {
            agentDisposers.delete(agent);
            undo?.();
          };
        }, "biliscript.agent-skill");
        agentDisposers.set(agent, dispose);
      };
      const agents = typeof inner.get === "function" ? inner.get("agents") : ctx.get?.("agents");
      if (agents && typeof agents.list === "function") {
        for (const agent of agents.list()) registerOnAgent(agent);
      }
      if (typeof inner.on === "function") {
        inner.on("agent/created", ({ agent }) => {
          registerOnAgent(agent);
        });
      }
      inner.effect(() => () => {
        for (const dispose of [...agentDisposers.values()]) dispose?.();
        agentDisposers.clear();
      }, "biliscript.agent-skills");
    });
  }
}
