import {
  agentTokenPath as resolveDefaultAgentTokenPath,
  ensureAgentToken,
  redactSecretText
} from "../../../agent-bridge/auth.mjs";
import { createAdaptiveBridgeClient } from "../../../agent-bridge/client.mjs";
import {
  DEFAULT_EXTENSION_GRACE_MS,
  DEFAULT_FRAME_TIMEOUT_MS,
  DEFAULT_PORT,
  EXTENSION_OFFLINE_ERROR,
  MAX_CLI_FRAMES,
  MAX_MCP_FRAMES
} from "../../../agent-bridge/constants.mjs";
import {
  attachBridgeErrorMeta,
  buildBridgeErrorEnvelope
} from "../../../agent-bridge/error-envelope.mjs";
import { compactBridgePayload } from "../../../agent-bridge/formatting.mjs";
import { buildDshToolSpecs, executeBridgeTool } from "../../../agent-bridge/tool-schema.mjs";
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
  const redact = (text) => redactSecretText(text, knownSecrets);
  const baseMessage = redact(error?.message || "BiliScript 工具调用失败");
  const isOffline = error?.extensionOnline === false || baseMessage.includes(EXTENSION_OFFLINE_ERROR);
  return buildBridgeErrorEnvelope(error, {
    fallbackMessage: "BiliScript 工具调用失败",
    ...(isOffline
      ? {
          extensionOnline: false,
          repairHint: buildPairingHint(config, diagnostics, pairing)
        }
      : {}),
    redact,
    extra: {
      ...(isOffline ? { extensionOnline: false } : {}),
      ...(pairing?.pairingCode ? { pairingCode: pairing.pairingCode } : {})
    }
  });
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
      return args?.mode === "index"
        ? `读取视频字幕索引（${target}）`
        : args?.segment !== undefined
          ? `拉取视频第 ${args.segment} 段字幕（${target}）`
          : `拉取视频字幕与热评（${target}）`;
    case "biliscript_subtitles":
      return args?.mode === "index"
        ? `读取视频字幕索引（${target}）`
        : args?.segment !== undefined
          ? `拉取视频第 ${args.segment} 段字幕（${target}）`
          : `拉取视频字幕（${target}）`;
    case "biliscript_transcribe":
      return `语音转写视频字幕（${target}）`;
    case "biliscript_task_status":
      return "查询语音转写进度与字幕";
    case "biliscript_comments":
      return `拉取视频热评（${target}）`;
    case "biliscript_frame":
      return `截取视频关键帧（${target}）`;
    case "biliscript_collections": {
      const label = typeof args?.folder === "string" && args.folder.trim()
        ? args.folder.trim()
        : args?.source === "folders"
          ? "收藏目录"
          : args?.source === "all"
            ? "跨源片单"
            : "稍后再看";
      return `检索 B 站片单（${label}）`;
    }
    case "biliscript_open":
      return `打开视频（${target}）`;
    case "biliscript_parts":
      return `读取全集目录（${args?.listId || target}）`;
    case "biliscript_search_parts":
      return `搜索全集字幕（${args?.keyword}）`;
    default:
      return toolName;
  }
}

export function createPluginTools(ctx, config, bridge, getKnownSecrets, getTokenSource) {
  const specs = buildDshToolSpecs({ maxFrames: config.maxFrames });
  const frameProjections = new WeakMap();
  const transport = (command, options, signal) => bridge.execute(command, options, signal);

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
      const envelope = formatSafeError(
        error,
        getKnownSecrets(),
        config,
        bridge.getDiagnostics(),
        pairing
      );
      const wrapped = new Error(JSON.stringify(envelope));
      attachBridgeErrorMeta(wrapped, envelope);
      wrapped.envelope = envelope;
      throw wrapped;
    }
  };

  const jsonOutput = {
    schema: {},
    render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }]
  };

  const runTool = (toolName, rawArgs, exec) => executeBridgeTool(toolName, rawArgs, transport, {
    maxFrames: config.maxFrames,
    surfaceLabel: "DSH",
    signal: exec?.signal
  });

  const executeStatus = async (rawArgs, exec) => {
    const result = await runTool("biliscript_status", rawArgs, exec);
    const diagnostics = bridge.getDiagnostics();
    const tokenSource = getTokenSource();
    const tokenFilePath = resolveDefaultAgentTokenPath(config.agentTokenPath || undefined);
    const pairing = !result.extensionOnline ? await tryOpenPairing() : null;
    return compactBridgePayload({
      ...result,
      port: config.port,
      bridgeMode: diagnostics.mode,
      tokenSource,
      ...(tokenSource === "file" ? { agentTokenPath: tokenFilePath } : {}),
      ...(diagnostics.lastHandshakeFailure ? { lastHandshakeFailure: diagnostics.lastHandshakeFailure.reason } : {}),
      ...(pairing?.pairingCode ? { pairingCode: pairing.pairingCode, pairingExpiresAt: pairing.expiresAt } : {}),
      ...(!result.extensionOnline ? { hint: buildPairingHint(config, diagnostics, pairing) } : {})
    });
  };

  const executeFrame = async (rawArgs, exec) => {
    const { metadata, frames } = await runTool("biliscript_frame", rawArgs, exec);
    const bvidLabel = String(metadata?.bvid || "video").replace(/[^0-9A-Za-z_-]/g, "_");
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
    const value = compactBridgePayload(imageNotice ? { ...metadata, imageUnavailableReason: imageNotice } : metadata);
    if (projected && exec) {
      frameProjections.set(exec, projected);
    }
    return value;
  };

  return specs.map((spec) => {
    const isTranscribe = spec.name === "biliscript_transcribe";
    const isOpen = spec.name === "biliscript_open";
    const isWriteTool = isTranscribe || isOpen;
    const isFrame = spec.name === "biliscript_frame";
    const executeBody = spec.name === "biliscript_status"
      ? executeStatus
      : isFrame
        ? executeFrame
        : (rawArgs, exec) => runTool(spec.name, rawArgs, exec);

    return {
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
      output: jsonOutput,
      ...(isFrame ? { timeoutMs: config.frameTimeoutMs + 5000 } : {}),
      isConcurrencySafe: () => !isWriteTool,
      presentCall: (args) => ({
        card: "generic",
        kind: isWriteTool ? "write" : "read",
        title: buildCallTitle(spec.name, args)
      }),
      execute: (rawArgs, exec) => wrapExecution(() => executeBody(rawArgs, exec)),
      ...(isFrame
        ? {
            projectContent: (exec, result) => {
              const projected = frameProjections.get(exec);
              if (projected === undefined) return undefined;
              frameProjections.delete(exec);
              if (result?.isError) return undefined;
              return projected;
            }
          }
        : {})
    };
  });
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
