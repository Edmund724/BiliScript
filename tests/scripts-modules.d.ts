declare module "*/skills/biliscript/scripts/biliscript.mjs" {
  export * from "*/agent-bridge/cli-entry.mjs";
}

declare module "*/agent-bridge/cli-entry.mjs" {
  import type * as http from "node:http";
  export { BRIDGE_VERSION, BRIDGE_PROTOCOL_VERSION } from "*/agent-bridge/constants.mjs";
  export {
    parseBridgeVersion, compareBridgeVersions, checkDaemonVersionCompatibility, ensureCompatibleDaemon
  } from "*/agent-bridge/client.mjs";
  export { runDoctor, formatDoctorReport } from "*/agent-bridge/doctor.mjs";

  export type BridgeWebSocketMessageHandler = {
    handle(message: Record<string, unknown>): void;
  }["handle"];

  export interface BridgeWebSocketPeer {
    onMessage: BridgeWebSocketMessageHandler | null | undefined;
    onClose: (() => void) | null | undefined;
    sendJSON(payload: unknown): void;
    close(): void;
  }

  export interface ExpandedFrameTarget {
    anchorTime: number;
    targetTime: number;
  }

  export const SUBTITLE_INLINE_MAX_BYTES: number;
  export const MCP_SUBTITLE_INLINE_MAX_BYTES: number;
  export const MCP_SUBTITLE_RANGE_MAX_BYTES: number;
  export const MCP_SUBTITLE_PREVIEW_SECONDS: number;
  export const MCP_SUBTITLE_PREVIEW_MAX_BYTES: number;
  export const MCP_SUBTITLE_BUCKET_SECONDS: number;
  export const MAX_MCP_FRAMES: number;
  export const MAX_CLI_FRAMES: number;
  export const MAX_FRAME_SPAN_SECONDS: number;
  export const FRAME_DEDUPE_TOLERANCE_SECONDS: number;
  export const DEFAULT_FRAME_TIMEOUT_MS: number;

  export function connectWebSocket(options: {
    port?: number;
    protocol: string;
    origin?: string;
    timeoutMs?: number;
  }): Promise<BridgeWebSocketPeer>;

  export function requestDaemon(
    command: string,
    options?: {
      port?: number;
      timeoutMs?: number;
      options?: Record<string, unknown>;
    }
  ): Promise<Record<string, unknown>>;

  export function agentTokenPath(): string;
  export function computeAgentClientProof(agentToken: string, nonce: string): string;
  export function computeAgentServerAck(agentToken: string, nonce: string): string;
  export function ensureAgentToken(options?: { quiet?: boolean }): string;
  export function normalizePairingCode(value: unknown): string | null;
  export function formatPairingCode(value: unknown): string;
  export function createPairingKeyPair(): {
    ecdh: { computeSecret(otherPublicKey: Uint8Array): Uint8Array };
    publicKeyHex: string;
  };
  export function derivePairingKeys(
    sharedSecret: Uint8Array,
    clientNonce: string,
    serverNonce: string,
    pairCode: string
  ): { macKey: Uint8Array; encKey: Uint8Array };
  export function computePairingClientProof(
    macKey: Uint8Array,
    clientNonce: string,
    serverNonce: string
  ): string;
  export function computePairingServerProof(
    macKey: Uint8Array,
    clientNonce: string,
    serverNonce: string
  ): string;
  export function encryptPairedAgentToken(
    encKey: Uint8Array,
    agentToken: string,
    clientNonce: string,
    serverNonce: string
  ): { iv: string; ciphertext: string };
  export function decryptPairedAgentToken(
    encKey: Uint8Array,
    ivHex: string,
    ciphertextHex: string,
    clientNonce: string,
    serverNonce: string
  ): string;

  export interface DaemonHandle {
    server: {
      once(event: "shutdown", listener: (payload: { drained: boolean; remainingRequests: number }) => void): http.Server;
    } & http.Server;
    executeLocal(
      command: string,
      options?: Record<string, unknown>,
      callOptions?: { signal?: AbortSignal }
    ): Promise<Record<string, unknown>>;
    executeHost(
      command: string,
      options?: Record<string, unknown>,
      callOptions?: { ownerKey?: string; requestId?: string; signal?: AbortSignal }
    ): Promise<Record<string, unknown>>;
    hostRouter: {
      hub: {
        getPath(): string;
        getActiveCallCount(): number;
        getActiveServerNames(): string[];
        getServerPid(name: string): number | null;
        closeAll(): Promise<void>;
      };
      getActiveCount(): number;
      close(): Promise<void>;
    };
    startPairing(options?: { force?: boolean }): Record<string, unknown>;
    getDiagnostics(): {
      extensionCount: number;
      lastHandshakeFailure: { reason: string; at: number } | null;
      pairingWindowOpen: boolean;
      mcpActiveServers?: string[];
    };
    close(): Promise<void>;
  }

  export function createDaemon(options?: {
    port?: number;
    danmakuLimit?: number;
    token?: string;
    agentToken?: string;
    frameTimeoutMs?: number;
    shutdownGraceMs?: number;
    extensionGraceMs?: number;
    pairingTtlMs?: number;
    idleMs?: number;
    exitOnIdle?: boolean;
    mcpConfigPath?: string;
    hostFetchImpl?: typeof fetch;
    hostDnsLookup?: (
      hostname: string,
      options?: Record<string, unknown>
    ) => Promise<Array<{ address: string; family: number }>>;
    hostRawRequest?: (
      resolved: { parsed: URL; hostname: string; address: string; family: number },
      options: Record<string, unknown>
    ) => Promise<{
      status: number;
      headers: Record<string, string>;
      body: string;
      redirectLocation?: string;
    }>;
    mcpKillGraceMs?: number;
    mcpServerIdleMs?: number;
  }): Promise<DaemonHandle>;

  export function startDaemon(options?: {
    port?: number;
    token?: string;
    agentToken?: string;
    frameTimeoutMs?: number;
    extensionGraceMs?: number;
    pairingTtlMs?: number;
    idleMs?: number;
    mcpConfigPath?: string;
  }): Promise<http.Server>;

  export const MCP_SECRET_MASK: string;
  export const MCP_TOOLS: Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown> & { properties?: Record<string, Record<string, unknown>> };
    annotations: {
      readOnlyHint: boolean;
      destructiveHint: boolean;
      openWorldHint: boolean;
    };
  }>;
  export function buildDshToolSpecs(options?: { maxFrames?: number }): Array<{
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  }>;
  export const MCP_SERVER_INSTRUCTIONS: string;
  export const UNTRUSTED_CONTENT_COMMANDS: readonly string[];
  export function isUntrustedContentCommand(command: unknown): boolean;
  export function applyUntrustedContentMarker<T>(
    result: T,
    options?: { command?: string }
  ): T;
  export function executeBridgeTool(
    name: string,
    rawArgs: Record<string, unknown>,
    transport: (command: string, options?: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>,
    options?: {
      maxFrames?: number;
      surfaceLabel?: string;
      signal?: AbortSignal;
      invalidArgsMessage?: string;
      subtitleDelivery?: "windowed" | "spillover";
      frameDelivery?: "memory" | "files";
      out?: string;
    }
  ): Promise<Record<string, unknown>>;
  type McpContent = [
    { type: "text"; text: string },
    ...Array<{ type: "image"; data: string; mimeType: string }>
  ];
  export function executeMcpToolCall(
    name: string,
    rawArgs: Record<string, unknown>,
    executeDaemon: (command: string, options: Record<string, unknown> | undefined) => Promise<unknown>
  ): Promise<{ isError?: boolean; content: McpContent }>;
  export function parseCliArgs(args: string[]): Record<string, unknown> | null;
  export const ALLOWED_HOST_COMMANDS: string[];
  export const HOST_BRIDGE_CAPABILITIES: string[];
  export const HOST_BRIDGE_PROTOCOL_VERSION: number;
  export const DEFAULT_WEB_FETCH_TIMEOUT_MS: number;
  export const DEFAULT_WEB_FETCH_MAX_CHARS: number;
  export const MAX_WEB_FETCH_CHARS: number;

  export function mcpServersConfigPath(customPath?: string): string;
  export function createMcpConfigStore(options?: { configPath?: string }): {
    getPath(): string;
    loadRaw(): { path: string; exists: boolean; servers: Record<string, Record<string, unknown>> };
    getRedactedConfig(): Record<string, unknown>;
    importConfig(input: unknown, options?: { mode?: "merge" | "replace" }): Record<string, unknown>;
    upsertServer(input: Record<string, unknown>): Record<string, unknown>;
    deleteServer(name: string): Record<string, unknown>;
    toggleServer(name: string, enabled: boolean): Record<string, unknown>;
  };
  export function createMcpHub(options?: {
    configPath?: string;
    fetchImpl?: typeof fetch;
    killGraceMs?: number;
    serverIdleMs?: number;
  }): {
    getPath(): string;
    getConfig(): Record<string, unknown>;
    importConfig(options?: Record<string, unknown>): Promise<Record<string, unknown>>;
    upsertServer(options?: Record<string, unknown>): Promise<Record<string, unknown>>;
    deleteServer(options?: Record<string, unknown>): Promise<Record<string, unknown>>;
    toggleServer(options?: Record<string, unknown>): Promise<Record<string, unknown>>;
    checkHealth(options?: Record<string, unknown>, context?: { signal?: AbortSignal }): Promise<Record<string, unknown>>;
    listTools(
      options?: import("../apps/extension/src/agent-bridge/host-protocol.js").McpToolsListInput,
      context?: { signal?: AbortSignal }
    ): Promise<{
      tools: Array<import("../apps/extension/src/agent-bridge/host-protocol.js").AggregatedMcpTool & { namespace: string }>;
      servers: import("../apps/extension/src/agent-bridge/host-protocol.js").McpToolsListServerSummary[];
    }>;
    callTool(
      options: import("../apps/extension/src/agent-bridge/host-protocol.js").McpToolCallInput,
      context?: { signal?: AbortSignal }
    ): Promise<import("../apps/extension/src/agent-bridge/host-protocol.js").McpToolCallResult>;
    closeAll(): Promise<void>;
    getActiveCallCount(): number;
    getActiveServerNames(): string[];
    getServerPid(name: string): number | null;
  };
  export function buildQualifiedMcpToolName(serverName: string, toolName: string, usedNames?: Set<string>): string;
  export function normalizeToolAnnotations(raw: unknown): {
    readOnlyHint: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
    title?: string;
  };
  export function isBlockedIpAddress(rawIp: string): boolean;
  export function isBlockedHostname(rawHost: string): boolean;
  export function validateAndResolvePublicUrl(
    rawUrl: string,
    options?: {
      dnsLookup?: (
        hostname: string,
        opts?: Record<string, unknown>
      ) => Promise<Array<{ address: string; family: number }>>;
      allowedHosts?: ((hostname: string) => boolean) | null;
    }
  ): Promise<{ parsed: URL; hostname: string; address: string; family: number }>;
  export function extractReadableHtml(html: string): { title: string; text: string };
  export function fetchExternalWebPage(
    options?: Record<string, unknown>,
    deps?: {
      signal?: AbortSignal;
      dnsLookup?: (
        hostname: string,
        opts?: Record<string, unknown>
      ) => Promise<Array<{ address: string; family: number }>>;
      rawRequest?: (
        resolved: { parsed: URL; hostname: string; address: string; family: number },
        opts: Record<string, unknown>
      ) => Promise<{
        status: number;
        headers: Record<string, string>;
        body: string;
        redirectLocation?: string;
      }>;
    }
  ): Promise<Record<string, unknown>>;
  export function fetchPublicVideoSubtitles(
    options?: Record<string, unknown>,
    deps?: {
      signal?: AbortSignal;
      dnsLookup?: (
        hostname: string,
        opts?: Record<string, unknown>
      ) => Promise<Array<{ address: string; family: number }>>;
      rawRequest?: (
        resolved: { parsed: URL; hostname: string; address: string; family: number },
        opts: Record<string, unknown>
      ) => Promise<{
        status: number;
        headers: Record<string, string>;
        body: string;
        redirectLocation?: string;
      }>;
    }
  ): Promise<Record<string, unknown>>;

  export function formatSubtitleClock(seconds: number, withHours?: boolean): string;
  export function parseTimestampSeconds(value: unknown): number | null;
  export function expandFrameTargets(
    times: readonly number[] | undefined,
    options?: { spanSeconds?: number; dedupeToleranceSeconds?: number }
  ): ExpandedFrameTarget[];

  interface SubtitleRequest {
    mode?: "index" | "inline";
    segment?: number | string;
    from?: number;
    to?: number;
  }
  export function prepareCliSubtitlePayload(
    result: Record<string, unknown>,
    requestOptions?: SubtitleRequest,
    limits?: { bucketSeconds?: number }
  ): Record<string, unknown>;
  export function formatMcpSubtitlePayload(
    result: Record<string, unknown>,
    requestOptions?: SubtitleRequest,
    limits?: {
      maxInlineBytes?: number;
      maxRangeBytes?: number;
      previewSeconds?: number;
      previewMaxBytes?: number;
      bucketSeconds?: number;
    }
  ): Record<string, unknown>;

  export function formatMcpFrameContent(
    result: Record<string, unknown>,
    options?: {
      requestedTimes?: readonly number[];
      spanSeconds?: number;
      maxFrames?: number;
      detail?: "low" | "high";
    }
  ): McpContent;

  export function applySubtitleSpillover(
    result: Record<string, unknown>,
    out?: string,
    options?: { maxInlineBytes?: number }
  ): Record<string, unknown>;

  export function formatUntrustedCommunityContext(options?: {
    comments?: unknown[];
    commentsStatus?: string;
    commentsError?: string;
  }): string;

  export function formatBridgeCommentsPayload(
    result: Record<string, unknown>
  ): Record<string, unknown>;

  export interface BridgeEvidenceProvenance {
    subtitleSource: "native_cc" | "ai_subtitle" | "offscreen_asr" | "none";
    timestampsReliable: boolean;
    tagsStatus: "present" | "empty" | "fetch_failed" | "unsupported";
    commentsStatus: "present" | "empty" | "fetch_failed" | "disabled" | "unsupported";
  }

  export interface BridgeFrameProvenance {
    detail: "low" | "high";
    sourceResolution?: { width: number; height: number };
    outputResolution?: { width: number; height: number };
    qualityWarning?: "source_below_720p";
  }

  export function normalizeBridgeFrameProvenance(
    result: Record<string, unknown>,
    options?: {
      selectedFrames?: readonly Record<string, unknown>[];
      requestedDetail?: "low" | "high";
    }
  ): BridgeFrameProvenance;

  export function normalizeBridgeProvenance(
    result: Record<string, unknown>,
    options?: { command?: string }
  ): BridgeEvidenceProvenance;

  export function formatBridgeProvenancePayload(
    result: Record<string, unknown>,
    options?: { command?: string }
  ): Record<string, unknown>;

  export function compactBridgePayload<T>(value: T): T;

  export function isSubtitleContinuationRequest(
    requestOptions?: Record<string, unknown>
  ): boolean;

  export function isCollectionsContinuationRequest(
    result: Record<string, unknown> | undefined,
    requestOptions?: Record<string, unknown>
  ): boolean;

  export function projectBridgeSubtitleEnvelope(
    result: Record<string, unknown>,
    requestOptions?: Record<string, unknown>
  ): Record<string, unknown>;

  export function projectBridgeCollectionsEnvelope(
    result: Record<string, unknown>,
    requestOptions?: Record<string, unknown>
  ): Record<string, unknown>;
}

declare module "*/scripts/models-dev-upstream-providers.mjs" {
  export interface UpstreamProviderEntry {
    preset: string;
    id: string;
  }

  export const DEFAULT_SOURCE: string;
  export const UPSTREAM_PRESET_ORDER: string[];
  export const UPSTREAM_PROVIDERS: UpstreamProviderEntry[];
  export function readPresetCatalogProviders(presetsPath?: string): Map<string, string | undefined>;
}

declare module "*/scripts/build-mermaid-theme.js" {
  export const mermaidThemePlugin: import("esbuild").Plugin;
}

declare module "*/scripts/build-guards.js" {
  export type TargetPlatform = "chromium" | "firefox";

  export interface ForbiddenInputViolation {
    output: string;
    hits: string[];
  }

  export interface DualInstanceDiff {
    unexpected: string[];
    missing: string[];
  }

  export const BUILD_TARGET: string;
  export const BUILD_TARGETS: Readonly<Record<TargetPlatform, string>>;

  export function resolveTargetPlatform(argv?: readonly string[]): TargetPlatform;
  export function getEsbuildTarget(platform?: string): string;
  export function getTargetDefine(platform?: string): Record<string, string>;
  export function getDistDirName(platform?: string): string;
  export function shouldEnforceSizeBudget(
    argv?: readonly string[],
    env?: Readonly<Record<string, string | undefined>>
  ): boolean;
  export interface ExtraSourceRoot {
    readonly prefix?: string;
    readonly root: string;
  }

  export function createLocalImportGuard(
    extensionRoot: string,
    extraRoots?: readonly (string | ExtraSourceRoot)[]
  ): {
    name: string;
    setup(build: unknown): void;
  };
  export function sourcesFromMap(
    mapJson: { sources: readonly string[] },
    mapDir: string,
    extensionRoot: string,
    extraRoots?: readonly (string | ExtraSourceRoot)[]
  ): string[];
  export function findForbiddenInputs(
    meta: {
      outputs?: Record<
        string,
        {
          inputs?: Record<string, unknown>;
          imports?: Array<{ path?: string; kind?: string; external?: boolean }>;
        }
      >;
    } | null | undefined,
    options: {
      seed: string;
      forbidden: readonly string[];
      outputExtensions?: readonly string[];
    }
  ): ForbiddenInputViolation[];
  export function diffDualInstanceAllowlist(
    actualSources: Iterable<string>,
    allowlistSources: Iterable<string>
  ): DualInstanceDiff;
}

declare module "*/scripts/firefox-manifest.js" {
  export interface FirefoxGeckoSettings {
    readonly id: string;
    readonly strict_min_version: string;
    readonly data_collection_permissions: {
      readonly required: readonly string[];
    };
  }

  export interface DerivedFirefoxManifest {
    minimum_chrome_version?: string;
    commands?: Record<string, { suggested_key: { default: string } }>;
    sidebar_action: { default_panel: string; default_title: string; open_at_install: boolean };
    permissions: string[];
    optional_permissions?: string[];
    host_permissions: string[];
    optional_host_permissions?: string[];
    background: {
      service_worker?: string;
      scripts: string[];
      type: string;
    };
    content_scripts: Array<{
      matches: string[];
      js?: string[];
      css?: string[];
      [key: string]: unknown;
    }>;
    web_accessible_resources?: Array<{
      resources: string[];
      matches: string[];
      [key: string]: unknown;
    }>;
    browser_specific_settings: {
      gecko: {
        id: string;
        strict_min_version: string;
        data_collection_permissions: {
          required: string[];
        };
        [key: string]: unknown;
      };
      gecko_android?: unknown;
      [key: string]: unknown;
    };
    content_security_policy: {
      extension_pages: string;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  }

  export interface PresetHostSource {
    id?: string;
    baseUrl?: string;
    protocolBaseUrls?: Record<string, string>;
  }

  export const FIREFOX_GECKO_SETTINGS: FirefoxGeckoSettings;
  export const FIREFOX_EXTENSION_PAGES_CSP: string;
  export const LIVE_MATCH_PATTERN: string;
  export function toOfficialHttpsHostPattern(rawUrl: unknown): string | null;
  export function extractOfficialHttpsHostPermissions(
    presets?: readonly PresetHostSource[],
    asrPresets?: readonly PresetHostSource[]
  ): string[];
  export function loadExtensionPresets(presetsPath?: string): {
    presets: PresetHostSource[];
    asrPresets: PresetHostSource[];
  };
  export function deriveFirefoxManifest(
    chromiumManifest: Record<string, unknown>,
    options?: {
      presets?: readonly PresetHostSource[];
      asrPresets?: readonly PresetHostSource[];
    }
  ): DerivedFirefoxManifest;
}

declare module "*/scripts/check-no-comments.mjs" {
  export interface ScannedComment {
    type: string;
    start: number;
    end: number;
    startLine: number;
    endLine: number;
    text: string;
    standalone: boolean;
  }

  export interface CommentViolation {
    file: string;
    line: number;
    text: string;
    preview: string;
  }

  export const EXCLUDED_DIRS: Set<string>;
  export const EXCLUDED_PREFIXES: string[];
  export const EXCLUDED_FILES: Set<string>;
  export const RATCHET_EXEMPT_FILES: Set<string>;
  export const RATCHET_EXEMPT_PREFIXES: string[];

  export function scanComments(src: string): ScannedComment[];
  export function scanCssComments(src: string): ScannedComment[];
  export function scanHtmlComments(src: string, options?: { scanEmbedded?: boolean }): ScannedComment[];
  export function scanSvgComments(src: string): ScannedComment[];
  export function scanPythonComments(src: string): ScannedComment[];
  export function isAllowedDirective(comment: Partial<ScannedComment> & { type: string; text: string }): boolean;
  export function isRatchetExempt(
    relPath: string,
    exemptFiles?: Set<string>,
    exemptPrefixes?: readonly string[]
  ): boolean;
  export function checkNoComments(
    rootDir?: string,
    options?: {
      exemptFiles?: Set<string>;
      exemptPrefixes?: readonly string[];
    }
  ): {
    filesChecked: number;
    violations: CommentViolation[];
  };
}

declare module "*/scripts/check-ts-best-practices.mjs" {
  export type RatchetMetric = "doubleAs" | "literalAs" | "otherAs" | "nonNull";
  export type RatchetFileEntry = Partial<Record<RatchetMetric, number>>;
  export type RatchetCountsByFile = Record<string, RatchetFileEntry>;

  export interface TsBestPracticeViolation {
    file: string;
    line: number;
    rule: string;
    message: string;
  }

  export const RATCHET_FILE_REL: string;
  export const RATCHET_METRICS: RatchetMetric[];
  export const CONSOLE_ALLOWED_FILES: Set<string>;

  export function loadRatchetBaseline(
    rootDir?: string,
    ratchetPath?: string
  ): RatchetCountsByFile;

  export function diffRatchetCounts(
    actualByFile: RatchetCountsByFile,
    baselineByFile: RatchetCountsByFile
  ): TsBestPracticeViolation[];

  export function checkTsBestPractices(options?: {
    rootDir?: string;
    tsconfigPath?: string;
    ratchet?: RatchetCountsByFile;
    enforceRatchet?: boolean;
  }): {
    filesChecked: number;
    violations: TsBestPracticeViolation[];
    ratchetCounts: RatchetCountsByFile;
  };
}

declare module "*/scripts/build-content.js" {
  export const ALL_GROUPS: Readonly<Record<string, { readonly entries: readonly string[] }>>;
}

declare module "*/scripts/b2-shared-closure.js" {
  export interface GroupMetafileLike {
    inputs?: Record<
      string,
      { imports?: Array<{ path?: string; kind?: string; external?: boolean }> }
    >;
    outputs?: Record<
      string,
      { entryPoint?: string; inputs?: Record<string, { bytesInOutput?: number }> }
    >;
  }
  export interface CrossGroupDuplicateItem {
    moduleId: string;
    duplicateBytes: number;
    groups: Array<{ group: string; bytes: number }>;
  }
  export const CORE_FORBIDDEN_PATTERNS: readonly RegExp[];
  export const CORE_PACKAGE_PREFIX: string;
  export const CORE_SRC_META_PREFIX: string;
  export const EXTENSION_SRC_META_PREFIX: string;
  export function viewModuleId(rel: string): string;
  export function metaInputToModuleId(rawInputPath: string): string | null;
  export function moduleIdToAbsPath(
    moduleId: string,
    extensionRoot: string
  ): string;
  export function isCoreForbiddenModule(relPath: string): boolean;
  export function findCoreForbiddenSources(sources: readonly string[]): string[];
  export function computeCrossGroupDuplicateBytes(
    groupMetafiles: Record<string, GroupMetafileLike>
  ): {
    totalDuplicateBytes: number;
    duplicates: CrossGroupDuplicateItem[];
  };
  export function findShortestStaticImportChain(
    metafile: GroupMetafileLike | undefined,
    moduleId: string
  ): string[] | null;
  export function formatCrossGroupDuplicateReport(params: {
    totalDuplicateBytes: number;
    duplicates: readonly CrossGroupDuplicateItem[];
    maxBytes: number;
    groupMetafiles?: Record<string, GroupMetafileLike>;
    topN?: number;
  }): string;
}

declare module "*/scripts/bundle-size-diff.mjs" {
  export interface BundleMetaEntry {
    bytes: number;
    attributedBytes?: number;
    overheadBytes?: number;
    modules: Record<string, number>;
  }

  export interface BundleSnapshot {
    target: string;
    bundles: Record<string, BundleMetaEntry>;
  }

  export interface ModuleDiffEntry {
    module: string;
    baseBytes: number;
    currentBytes: number;
    deltaBytes: number;
    status: "added" | "removed" | "changed";
  }

  export interface BundleDiffEntry {
    baseBytes: number;
    currentBytes: number;
    deltaBytes: number;
    limit: number | null;
    headroom: number | null;
    overLimit: boolean;
    overheadBase: number;
    overheadCurrent: number;
    overheadDelta: number;
    moduleDiffs: ModuleDiffEntry[];
    topModules: Array<{ module: string; bytes: number }>;
  }

  export interface SnapshotDiffReport {
    target: string;
    baseLabel: string;
    currentLabel: string;
    sameAsCurrent: boolean;
    orderedNames: string[];
    bundles: Record<string, BundleDiffEntry>;
  }

  export const CORE_BUNDLES: readonly string[];
  export function getBundleLimits(target?: string): Record<string, number>;
  export function normalizeOutputName(
    rawOutKey: string,
    cwd: string,
    workDir: string,
    distDirName: string
  ): { name: string; absPath: string; aggregate: boolean } | null;
  export function normalizeInputPath(rawInputKey: string, cwd: string, workDir: string): string;
  export function parseMetaLog(
    jsonlText: string,
    workDir: string,
    target?: string,
    statSizeFn?: ((absPath: string) => number | null) | null
  ): BundleSnapshot;
  export function computeBundleDiff(
    baseBundle: BundleMetaEntry | null,
    currentBundle: BundleMetaEntry | null,
    options?: { limit?: number | null; minDelta?: number }
  ): BundleDiffEntry;
  export function resolveBundleFilter(
    filterTokens: readonly string[] | undefined,
    allBundleNames: readonly string[]
  ): Set<string> | null;
  export function computeSnapshotDiff(
    baseSnapshot: BundleSnapshot,
    currentSnapshot: BundleSnapshot,
    options?: {
      baseLabel?: string;
      currentLabel?: string;
      sameAsCurrent?: boolean;
      minDelta?: number;
    }
  ): SnapshotDiffReport;
  export function formatDiffReport(
    report: SnapshotDiffReport,
    options?: {
      top?: number;
      showAll?: boolean;
      showTopModules?: boolean;
      bundleFilters?: readonly string[];
    }
  ): string;
}

declare module "*/scripts/build.js" {
  export function findFirefoxSidePanelViolations(options?: {
    relativeFiles?: readonly string[];
    manifest?: { permissions?: readonly string[]; [key: string]: unknown } | null;
    backgroundText?: string;
  }): string[];
  export function findFirefoxWasmViolations(relativeFiles?: readonly string[]): string[];
}

declare module "*/apps/harmony/replay/unicode-regex.mjs" {
  export function prepareJsvmRegex(source: string): Promise<string>;
}

declare module "*/apps/android/scripts/run-android-tests.mjs" {
  export interface ParsedAndroidTestCliOptions {
    serial: string | null;
    classes: string[];
    args: Array<[string, string]>;
    install: boolean;
    idleTimeoutSec: number;
    loadLimit: number;
    allowDegraded: boolean;
    skipHealth: boolean;
    help: boolean;
  }

  export interface ParsedAdbDevices {
    online: string[];
    offline: string[];
    unauthorized: string[];
    transports: ReadonlyMap<string, string>;
  }

  export interface DeviceHealthResult {
    ok: boolean;
    warnings: string[];
    errors: string[];
    metrics: {
      bootCompleted: boolean;
      load1m: number | null;
      load5m: number | null;
      load15m: number | null;
      memTotalMb: number | null;
      memFreeMb: number | null;
      swapUsedMb: number | null;
    };
  }

  export interface InstrumentFailureRecord {
    className: string;
    testName: string;
    fullName: string;
    stack: string;
  }

  export interface InstrumentSummary {
    passed: number;
    failed: number;
    skipped: number;
    okReported: boolean;
    okCount: number | null;
    crashReason: string | null;
    lastStarted: {
      className: string;
      testName: string;
      current: number | null;
      numtests: number | null;
    } | null;
    failures: InstrumentFailureRecord[];
    suites: Record<string, { passed: number; failed: number; skipped: number }>;
  }

  export function parseArgs(argv: readonly string[]): ParsedAndroidTestCliOptions;
  export function resolveAdbBinary(
    env?: Readonly<Record<string, string | undefined>>,
    platform?: string,
    existsFn?: (path: string) => boolean
  ): string;
  export function parseAdbDevices(stdout: string): ParsedAdbDevices;
  export function withAndroidTestLock<T>(directory: string, key: string, run: () => Promise<T>): Promise<T>;
  export function selectDeviceSerial(devices: ParsedAdbDevices, requestedSerial: string): string;
  export function selectDeviceSerial(
    devices: ParsedAdbDevices,
    requestedSerial: null,
    readAvdName: (serial: string) => string | undefined
  ): string | null;
  export function normalizeTestClasses(rawClasses: readonly string[], defaultPackage?: string): string[];
  export function parseDeviceHealth(
    shellOutput: string,
    options?: { loadLimit?: number }
  ): DeviceHealthResult;
  export function createInstrumentParser(
    onEvent?: (event: Record<string, unknown>) => void
  ): {
    feedLine(rawLine: string): void;
    feedOutput(text: string): void;
    getSummary(): InstrumentSummary;
  };
  export function diagnoseCrash(
    summary: InstrumentSummary,
    logcatText?: string
  ): {
    category: "system_server_crash" | "startup_anr" | "compose_idling_stall" | "unknown_failure";
    message: string;
  };
}

declare module "*/scripts/build-notices.mjs" {
  export function buildNotices(platform: "android" | "ios" | "harmony" | "extension", outputPath: string): Promise<void>;
}

declare module "*/scripts/prepare-assets.mjs" {
  export function prepareSettingsAssets(platform: "android" | "ios" | "harmony", out: string): Promise<void>;
}

declare module "*/scripts/check-version-sync.mjs" {
  export interface ParsedStrictSemver {
    major: number;
    minor: number;
    patch: number;
    normalized: string;
  }

  export interface VersionSyncResult {
    ok: boolean;
    version: string | null;
    expectedVersionCode: number | null;
    checkedSources: 3 | 4 | 5 | 6;
    androidChecked: boolean;
    iosChecked: boolean;
    harmonyChecked: boolean;
    errors: string[];
  }

  export function parseStrictSemver(raw: unknown): ParsedStrictSemver | null;
  export function deriveAndroidVersionCode(version: string): number;
  export function checkVersionSync(options?: {
    rootDir?: string;
    allowMissingAndroid?: boolean;
    allowMissingIos?: boolean;
    allowMissingHarmony?: boolean;
  }): VersionSyncResult;
}

declare module "*/apps/android/scripts/signing-config.mjs" {
  export const SIGNING_ENV_KEYS: Readonly<{
    storeFile: string;
    storePassword: string;
    keyAlias: string;
    keyPassword: string;
  }>;

  export interface SigningConfigResolution {
    ok: boolean;
    source: "env" | "project-properties" | "user-properties" | "none";
    configPath?: string;
    storeFile?: string;
    keyAlias?: string;
    error?: string;
  }

  export function getDefaultUserSigningDir(homeDir?: string): string;
  export function getDefaultUserSigningPropsPath(homeDir?: string): string;
  export function getDefaultUserKeystorePath(homeDir?: string): string;
  export function escapeJavaPropertiesValue(value: string): string;
  export function formatKeystoreProperties(input: {
    storeFile: string;
    storePassword: string;
    keyAlias: string;
    keyPassword?: string;
  }): string;
  export function parseSimpleProperties(text: string): Record<string, string>;
  export function resolveAndroidSigningConfig(options?: {
    env?: Readonly<Record<string, string | undefined>>;
    androidProjectDir?: string;
    userPropsPath?: string;
  }): SigningConfigResolution;
}

declare module "*/scripts/check-agent-context.mjs" {
  export type ContextBudget = Record<string, number>;
  export function unscopedSize(text: string): number;
  export function skillSize(file: string): number;
  export function measure(root: string, personal?: boolean, projectDir?: string): { rules: number; skills: number };
  export function catalogBytes(file: string, projectDir?: string): Promise<number>;
  export function verify(actual: ContextBudget, budget: ContextBudget, previous?: ContextBudget): void;
  export function check(root: string, path: string, actual: ContextBudget, base?: string): ContextBudget;
}

declare module "*/scripts/check-mcp-budget.mjs" {
  export interface McpBudgetMetrics {
    schemaBytes: number;
    longVideoFirstPageBytes: number;
    longVideoContinuationBytes: number;
    multiPageFirstPageBytes: number;
    multiPageContinuationBytes: number;
    collectionsFirstPageBytes: number;
    collectionsContinuationBytes: number;
  }

  export interface McpBudgetRatios {
    longVideo: number;
    multiPage: number;
    collections: number;
  }

  export interface McpBudgetMeasurement {
    metrics: McpBudgetMetrics;
    ratios: McpBudgetRatios;
  }

  export interface McpBudgetConfig {
    maxBytes?: Partial<McpBudgetMetrics>;
    maxContinuationRatio?: Partial<McpBudgetRatios>;
  }

  export const MCP_BUDGET_CONFIG_PATH: string;
  export function createBudgetSampleTransport(): (
    command: string,
    options?: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
  export function measureMcpBudget(): Promise<McpBudgetMeasurement>;
  export function verifyMcpBudget(
    measurement: McpBudgetMeasurement,
    budget: McpBudgetConfig
  ): McpBudgetMeasurement;
  export function checkMcpBudget(root?: string, budgetPath?: string): Promise<McpBudgetMeasurement>;
}

declare module "*/packages/dsh-plugin/src/skill.mjs" {
  export function createBiliScriptSkill(options: { maxFrames: number }): {
    name: string;
    description: string;
    whenToUse: string;
    source: string;
    provider: string;
    invocation: { modelInvocable: boolean; userInvocable: boolean };
    content: string;
  };
}

declare module "*/packages/dsh-plugin/src/index.mjs" {
  export interface DshRegisteredTool {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
    execute: (rawArgs: Record<string, unknown>, exec: Record<string, unknown>) => Promise<Record<string, unknown>>;
  }

  export function createPluginTools(
    ctx: { get?: (key: string) => unknown },
    config: {
      port: number;
      graceMs: number;
      maxFrames: number;
      frameTimeoutMs: number;
      agentTokenPath: string;
    },
    bridge: {
      execute: (command: string, options?: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
      getDiagnostics: () => { mode: string; lastHandshakeFailure: { reason: string } | null };
    },
    getKnownSecrets: () => Set<string>,
    getTokenSource: () => string
  ): DshRegisteredTool[];
}

declare module "*/apps/android/scripts/build-release-apk.mjs" {
  export interface ApkEntryInspection {
    ok: boolean;
    abis: string[];
    errors: string[];
  }

  export interface Aapt2BadgingPackage {
    name: string;
    versionCode: number;
    versionName: string;
  }

  export function listZipEntries(zipPath: string): string[];
  export function inspectApkEntries(entries: readonly string[]): ApkEntryInspection;
  export function parseAapt2BadgingPackage(output: string): Aapt2BadgingPackage | null;
}
