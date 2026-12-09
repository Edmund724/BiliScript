import { sendRuntimeMessage, sendRuntimeMessagePromise } from "../shared/messaging.js";
import type { CheckProviderOriginMessage, CheckProviderOriginResponse } from "../shared/messaging-protocol.js";

export const HOST_PERMISSION_HINT = "该平台域名未授权，请在保存时允许权限";
export const HOST_INVALID_ORIGIN_HINT = "请求地址不合法，请检查平台 baseUrl 配置";
export const HOST_IPC_ERROR_HINT = "扩展后台连接中断（可能刚完成更新），请刷新当前页面后重试";

export type HostPermissionStatus = "granted" | "denied" | "invalid-origin" | "ipc-error";
export type HostPermissionFailureStatus = Exclude<HostPermissionStatus, "granted">;
export type HostPermissionResult =
  | { granted: true; status: "granted" }
  | { granted: false; status: HostPermissionFailureStatus };

export function hostPermissionErrorMessage(status: HostPermissionFailureStatus): string {
  switch (status) {
    case "invalid-origin":
      return HOST_INVALID_ORIGIN_HINT;
    case "ipc-error":
      return HOST_IPC_ERROR_HINT;
    case "denied":
      return HOST_PERMISSION_HINT;
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

export interface HostPermissionGateError extends Error {
  readonly hostPermissionStatus: HostPermissionFailureStatus;
}

export function makeHostPermissionGateError(status: HostPermissionFailureStatus): HostPermissionGateError {
  return Object.assign(new Error(hostPermissionErrorMessage(status)), {
    hostPermissionStatus: status
  });
}

export function getHostPermissionGateStatus(error: unknown): HostPermissionFailureStatus | null {
  if (error && typeof error === "object" && "hostPermissionStatus" in error) {
    const status = (error as { hostPermissionStatus?: unknown }).hostPermissionStatus;
    if (status === "denied" || status === "invalid-origin" || status === "ipc-error") {
      return status;
    }
  }
  const message =
    error instanceof Error
      ? error.message
      : error && typeof error === "object" && "message" in error && typeof error.message === "string"
        ? error.message
        : typeof error === "string"
          ? error
          : "";
  const trimmed = message.trim();
  if (trimmed === HOST_PERMISSION_HINT) return "denied";
  if (trimmed === HOST_INVALID_ORIGIN_HINT) return "invalid-origin";
  if (trimmed === HOST_IPC_ERROR_HINT) return "ipc-error";
  return null;
}

export function isHostPermissionGateError(error: unknown): boolean {
  return getHostPermissionGateStatus(error) !== null;
}

export const PERMISSION_GRANT_PAGE_PATH = "entry/permission-grant.html" as const;
export const PERMISSION_GRANT_KEEPALIVE_PORT_NAME = "permission-grant-keepalive" as const;
export const ALL_URLS_MATCH_PATTERN = "<all_urls>" as const;
export const SCREENSHOT_CAPTURE_PERMISSION_DENIED_MESSAGE = "未授予页面截图权限，已取消截图提问";

export type OptionalApiPermission = "downloads";
export const ALLOWED_OPTIONAL_API_PERMISSIONS: readonly OptionalApiPermission[] = Object.freeze(["downloads"]);

export interface PermissionGrantParams {
  reqId: string;
  origins: string[];
  permissions?: OptionalApiPermission[];
}

export function normalizeOptionalApiPermission(input: unknown): OptionalApiPermission | null {
  if (typeof input !== "string") {
    return null;
  }
  const normalized = input.trim();
  return ALLOWED_OPTIONAL_API_PERMISSIONS.find((permission) => permission === normalized) ?? null;
}

export function collectOptionalApiPermissions(input: unknown): OptionalApiPermission[] {
  const list = Array.isArray(input) ? input : [input];
  const collected: OptionalApiPermission[] = [];
  for (const item of list) {
    const normalized = normalizeOptionalApiPermission(item);
    if (normalized && !collected.includes(normalized)) {
      collected.push(normalized);
    }
  }
  return collected;
}

function readErrorDetail(error: unknown): unknown {
  if (error && typeof error === "object" && "message" in error && error.message) {
    return error.message;
  }
  return error;
}

export function formatPermissionRequestError(error: unknown): string {
  return `申请域名权限失败：${readErrorDetail(error)}`;
}

export function formatOptionalPermissionRequestError(error: unknown): string {
  return `申请可选权限失败：${readErrorDetail(error)}`;
}

export function optionalPermissionDeniedErrorMessage(permissions: readonly string[]): string {
  return `未授权 ${permissions.join("、")} 权限，操作已中止：请在权限弹窗中选择允许后重试`;
}

export function buildPermissionGrantQuery(
  reqId: string,
  origins: readonly string[],
  permissions?: readonly OptionalApiPermission[]
): string {
  const query = new URLSearchParams({
    reqId,
    origins: JSON.stringify(origins)
  });
  const validPermissions = collectOptionalApiPermissions(permissions);
  if (validPermissions.length > 0) {
    query.set("permissions", JSON.stringify(validPermissions));
  }
  return query.toString();
}

export function parsePermissionGrantParams(search: string): PermissionGrantParams {
  const params = new URLSearchParams(search);
  const reqId = (params.get("reqId") || "").trim();
  let origins: string[] = [];
  const rawOrigins = params.get("origins");
  if (rawOrigins) {
    try {
      origins = collectPermissionMatchPatterns(JSON.parse(rawOrigins));
    } catch {
      origins = [];
    }
  }
  let permissions: OptionalApiPermission[] = [];
  const rawPermissions = params.get("permissions");
  if (rawPermissions) {
    try {
      permissions = collectOptionalApiPermissions(JSON.parse(rawPermissions));
    } catch {
      permissions = [];
    }
  }
  return permissions.length > 0 ? { reqId, origins, permissions } : { reqId, origins };
}

export function extractOriginFromBaseUrl(baseUrl: unknown): string | null {
  const text = String(baseUrl || "").trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "ws:" && url.protocol !== "wss:") {
      return null;
    }
    return `${url.origin}/*`;
  } catch {
    return null;
  }
}

const WILDCARD_SUBDOMAIN_PATTERN = /^(https?):\/\/\*\.([^/\s?#]+)(?:\/.*)?$/i;
const VALID_DOMAIN_LABEL_PATTERN = /^[a-z0-9-]+$/i;

function parseWildcardSubdomainPattern(text: string): string | null {
  const match = WILDCARD_SUBDOMAIN_PATTERN.exec(text);
  const rawProtocol = match?.[1];
  const rawHost = match?.[2];
  if (!rawProtocol || !rawHost) return null;
  const protocol = `${rawProtocol.toLowerCase()}:`;
  if (rawHost.includes("*") || rawHost.includes("@")) {
    return null;
  }
  try {
    const parsed = new URL(`${protocol}//wildcard.${rawHost}`);
    if (!parsed.hostname.startsWith("wildcard.")) {
      return null;
    }
    const suffix = parsed.hostname.slice("wildcard.".length);
    const labels = suffix.split(".");
    const lastLabel = labels[labels.length - 1] ?? "";
    if (
      labels.length < 2 ||
      labels.some(
        (label) =>
          !label ||
          !VALID_DOMAIN_LABEL_PATTERN.test(label) ||
          label.startsWith("-") ||
          label.endsWith("-")
      )
    ) {
      return null;
    }
    if (/^\d+$/.test(lastLabel)) {
      return null;
    }
    return `${protocol}//*.${suffix}/*`;
  } catch {
    return null;
  }
}

export function toPermissionMatchPattern(input: unknown): string | null {
  const text = String(input || "").trim();
  if (!text) return null;
  if (text === ALL_URLS_MATCH_PATTERN) {
    return ALL_URLS_MATCH_PATTERN;
  }
  if (/^https?:\/\/\*\./i.test(text)) {
    return parseWildcardSubdomainPattern(text);
  }
  try {
    const url = new URL(text);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "ws:" && url.protocol !== "wss:") ||
      !url.hostname ||
      url.hostname.includes("*")
    ) {
      return null;
    }
    return `${url.protocol}//${url.hostname}/*`;
  } catch {
    return null;
  }
}

export function collectPermissionMatchPatterns(baseUrls: unknown): string[] {
  const patterns: string[] = [];
  for (const baseUrl of Array.isArray(baseUrls) ? baseUrls : []) {
    const pattern = toPermissionMatchPattern(baseUrl);
    if (pattern && !patterns.includes(pattern)) {
      patterns.push(pattern);
    }
  }
  return patterns;
}

export const permissionDeniedErrorMessage = (origins: string[]): string =>
  `未授权 ${origins.join("、")}，操作已中止：请在权限弹窗中选择允许后重试`;

interface RequestResult {
  ok: boolean;
  origins: string[];
  error?: string;
}

export async function requestProviderOrigins(
  baseUrls: unknown,
  requestPermissions: typeof chrome.permissions.request | undefined = globalThis.chrome?.permissions?.request
): Promise<RequestResult> {
  const origins = collectPermissionMatchPatterns(baseUrls);
  if (origins.length === 0) {
    return { ok: true, origins };
  }
  if (typeof requestPermissions !== "function") {
    return { ok: false, error: "当前环境不支持申请权限", origins };
  }
  let granted = false;
  try {
    granted = await requestPermissions({ origins });
  } catch (error) {
    return { ok: false, error: formatPermissionRequestError(error), origins };
  }
  if (!granted) {
    return {
      ok: false,
      error: permissionDeniedErrorMessage(origins),
      origins
    };
  }
  return { ok: true, origins };
}

export interface ProviderOriginsProxyResult {
  ok: boolean;
  error?: string;
}

export async function requestProviderOriginsViaBackground(baseUrls: string[]): Promise<ProviderOriginsProxyResult> {
  if (typeof globalThis.chrome?.permissions?.request === "function") {
    const result = await requestProviderOrigins(baseUrls);
    return result.error !== undefined ? { ok: result.ok, error: result.error } : { ok: result.ok };
  }
  const resp = await sendRuntimeMessage({ type: "request-provider-origins", baseUrls });
  return resp?.ok ? { ok: true } : { ok: false, ...(resp?.error !== undefined ? { error: resp.error } : {}) };
}

export async function checkOptionalPermissionViaBackground(permission: OptionalApiPermission): Promise<boolean> {
  const valid = normalizeOptionalApiPermission(permission);
  if (!valid) {
    return false;
  }
  if (typeof globalThis.chrome?.permissions?.contains === "function") {
    try {
      return Boolean(await globalThis.chrome.permissions.contains({ permissions: [valid] }));
    } catch {
      return false;
    }
  }
  if (typeof globalThis.chrome?.runtime?.sendMessage !== "function") {
    return false;
  }
  try {
    const resp = await sendRuntimeMessage({ type: "check-optional-permission", permission: valid });
    return resp?.granted === true;
  } catch {
    return false;
  }
}

export async function requestOptionalPermissionViaBackground(
  permission: OptionalApiPermission
): Promise<ProviderOriginsProxyResult> {
  const valid = normalizeOptionalApiPermission(permission);
  if (!valid) {
    return { ok: false, error: "不支持的可选权限" };
  }
  if (typeof globalThis.chrome?.permissions?.request === "function") {
    try {
      const granted = await globalThis.chrome.permissions.request({ permissions: [valid] });
      return granted ? { ok: true } : { ok: false, error: optionalPermissionDeniedErrorMessage([valid]) };
    } catch (error) {
      return { ok: false, error: formatOptionalPermissionRequestError(error) };
    }
  }
  const resp = await sendRuntimeMessage({ type: "request-optional-permission", permission: valid });
  return resp?.ok ? { ok: true } : { ok: false, ...(resp?.error !== undefined ? { error: resp.error } : {}) };
}

export async function checkHostPermission(
  target: unknown,
  contains: typeof chrome.permissions.contains | undefined = globalThis.chrome?.permissions?.contains
): Promise<HostPermissionResult> {
  const origin = toPermissionMatchPattern(target);
  if (!origin) {
    return { granted: false, status: "invalid-origin" };
  }
  if (typeof contains !== "function") {
    return { granted: true, status: "granted" };
  }
  try {
    return (await contains({ origins: [origin] }))
      ? { granted: true, status: "granted" }
      : { granted: false, status: "denied" };
  } catch {
    return { granted: false, status: "ipc-error" };
  }
}

export async function hasHostPermission(
  target: unknown,
  contains: typeof chrome.permissions.contains | undefined = globalThis.chrome?.permissions?.contains
): Promise<boolean> {
  return (await checkHostPermission(target, contains)).granted;
}

type CheckProviderOriginSender = (
  message: CheckProviderOriginMessage
) => Promise<Partial<CheckProviderOriginResponse> | null | undefined>;

async function checkProviderOriginViaSW(target: unknown, send: CheckProviderOriginSender): Promise<HostPermissionResult> {
  const origin = toPermissionMatchPattern(target);
  if (!origin) {
    return { granted: false, status: "invalid-origin" };
  }
  try {
    const resp = await send({ type: "check-provider-origin", origin });
    if (resp?.granted === true) {
      return { granted: true, status: "granted" };
    }
    if (resp?.granted === false) {
      if (resp.status === "invalid-origin") {
        return { granted: false, status: "invalid-origin" };
      }
      if (resp.status === "ipc-error") {
        return { granted: false, status: "ipc-error" };
      }
      return { granted: false, status: "denied" };
    }
    return { granted: false, status: "ipc-error" };
  } catch {
    return { granted: false, status: "ipc-error" };
  }
}

export async function checkHostPermissionViaBackground(target: unknown): Promise<HostPermissionResult> {
  if (!toPermissionMatchPattern(target)) {
    return { granted: false, status: "invalid-origin" };
  }
  if (typeof globalThis.chrome?.permissions?.contains === "function") {
    return checkHostPermission(target);
  }
  if (typeof globalThis.chrome?.runtime?.sendMessage !== "function") {
    return { granted: true, status: "granted" };
  }
  return checkProviderOriginViaSW(target, sendRuntimeMessage);
}

export async function hasHostPermissionViaBackground(target: unknown): Promise<boolean> {
  return (await checkHostPermissionViaBackground(target)).granted;
}

export async function checkHostPermissionFromOffscreen(target: unknown): Promise<HostPermissionResult> {
  if (!toPermissionMatchPattern(target)) {
    return { granted: false, status: "invalid-origin" };
  }
  if (typeof globalThis.chrome?.runtime?.sendMessage !== "function") {
    return { granted: true, status: "granted" };
  }
  return checkProviderOriginViaSW(target, sendRuntimeMessagePromise);
}

export async function hasHostPermissionFromOffscreen(target: unknown): Promise<boolean> {
  return (await checkHostPermissionFromOffscreen(target)).granted;
}

interface ProviderLike {
  id?: string | number;
  baseUrl?: unknown;
}

interface RevokeResult {
  origins: string[];
  revoked: boolean;
}

interface RevokeDependencies {
  contains?: typeof chrome.permissions.contains;
  remove?: typeof chrome.permissions.remove;
  staticHostPermissions?: readonly string[];
}

function readManifestHostPermissions(): readonly string[] {
  try {
    const manifest = globalThis.chrome?.runtime?.getManifest?.();
    return Array.isArray(manifest?.host_permissions)
      ? manifest.host_permissions.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

export function isStaticHostPermission(
  pattern: string,
  staticHostPermissions: readonly string[] = readManifestHostPermissions()
): boolean {
  const normalizedTarget = toPermissionMatchPattern(pattern);
  if (!normalizedTarget) {
    return false;
  }
  return staticHostPermissions.some((entry) => {
    const trimmed = String(entry || "").trim();
    if (!trimmed) return false;
    return trimmed === normalizedTarget || toPermissionMatchPattern(trimmed) === normalizedTarget;
  });
}

export async function revokeOriginPermission(
  origin: unknown,
  {
    contains = globalThis.chrome?.permissions?.contains,
    remove = globalThis.chrome?.permissions?.remove,
    staticHostPermissions = readManifestHostPermissions()
  }: RevokeDependencies = {}
): Promise<RevokeResult> {
  const pattern = toPermissionMatchPattern(origin);
  if (!pattern || isStaticHostPermission(pattern, staticHostPermissions)) {
    return { origins: [], revoked: false };
  }
  const origins = [pattern];
  if (typeof contains === "function") {
    try {
      if (!(await contains({ origins }))) {
        return { origins: [], revoked: false };
      }
    } catch {}
  }
  if (typeof remove !== "function") {
    return { origins, revoked: false };
  }
  try {
    return { origins, revoked: Boolean(await remove({ origins })) };
  } catch {
    return { origins, revoked: false };
  }
}

function resolveOrphanPattern(deleted: ProviderLike, providers: unknown): string | null {
  const deletedId = String(deleted?.id || "");
  const survivors = (Array.isArray(providers) ? providers : []).filter((provider) => {
    const id = provider && typeof provider === "object" && "id" in provider ? provider.id : undefined;
    return String(id || "") !== deletedId;
  });
  const pattern = toPermissionMatchPattern(deleted?.baseUrl);
  if (!pattern) {
    return null;
  }
  const stillUsed = survivors.some((provider) => {
    const baseUrl =
      provider && typeof provider === "object" && "baseUrl" in provider ? provider.baseUrl : undefined;
    return toPermissionMatchPattern(baseUrl) === pattern;
  });
  return stillUsed ? null : pattern;
}

export async function revokeOrphanOriginViaBackground(
  deleted: ProviderLike,
  providers: unknown
): Promise<RevokeResult> {
  const pattern = resolveOrphanPattern(deleted, providers);
  if (!pattern || isStaticHostPermission(pattern)) {
    return { origins: [], revoked: false };
  }
  if (typeof globalThis.chrome?.permissions?.remove === "function") {
    return revokeOriginPermission(pattern);
  }
  if (typeof globalThis.chrome?.runtime?.sendMessage !== "function") {
    return { origins: [pattern], revoked: false };
  }
  try {
    const resp = await sendRuntimeMessage({ type: "revoke-provider-origin", origin: pattern });
    if (resp && Array.isArray(resp.origins)) {
      return { origins: resp.origins, revoked: Boolean(resp.revoked) };
    }
    return { origins: [pattern], revoked: false };
  } catch {
    return { origins: [pattern], revoked: false };
  }
}

export const permissionRevokeErrorMessage = (origins: string[]): string =>
  `已删除平台，但回收域名权限失败（${origins.join("、")}），不影响使用，可到浏览器扩展权限设置手动移除`;
