export const SIDE_PANEL_ALLOWED_CHUNKS = {
  "g-core": "./entry/chunks/g-core.iife.js",
  "g-shared": "./entry/chunks/g-shared.iife.js",
  "g-subtitle": "./entry/chunks/g-subtitle.iife.js",
  "g-buttons": "./entry/chunks/g-buttons.iife.js",
  "g-app": "./entry/chunks/g-app.iife.js",
  "g-settings": "./entry/chunks/g-settings.iife.js",
  "g-mermaid": "./entry/chunks/g-mermaid.iife.js",
  "g-math": "./entry/chunks/g-math.iife.js"
} as const satisfies Record<string, string>;

export type SidePanelChunkId = keyof typeof SIDE_PANEL_ALLOWED_CHUNKS;

type ChunkModuleMap = Record<string, unknown>;
type ChunkFactoryMap = Record<string, () => unknown>;
type ChunkInflightMap = Record<string, Promise<void>>;

declare global {
  var __BILISCRIPT_CHUNKS__: ChunkModuleMap | undefined;
  var __BILISCRIPT_CHUNK_FACTORIES__: ChunkFactoryMap | undefined;
  var __BILISCRIPT_CHUNK_INFLIGHT__: ChunkInflightMap | undefined;
  var __BILISCRIPT_CORE_READY__: boolean | undefined;
  var __BILISCRIPT_SHARED_READY__: boolean | undefined;
  var __BILISCRIPT_SUBTITLE_READY__: boolean | undefined;
  var __BILISCRIPT_RESOLVE_CHUNK__: ((moduleId: string) => unknown) | undefined;
  var __BILISCRIPT_LOAD_CHUNK__:
    | ((
        groupId: string,
        moduleId: string,
        needsCore?: boolean,
        needsShared?: boolean,
        needsSubtitle?: boolean
      ) => Promise<unknown>)
    | undefined;
}

export interface SidePanelChunkLoaderOptions {
  doc?: Document;
  loadScript?: (src: string, chunkId: SidePanelChunkId) => Promise<void>;
}

export function isSidePanelChunkId(value: string): value is SidePanelChunkId {
  return Object.prototype.hasOwnProperty.call(SIDE_PANEL_ALLOWED_CHUNKS, value);
}

function defaultLoadScript(doc: Document, src: string, chunkId: SidePanelChunkId): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const script = doc.createElement("script");
    script.src = src;
    script.async = false;
    script.dataset.biliscriptChunk = chunkId;
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener(
      "error",
      () => {
        script.remove();
        reject(new Error(`Failed to load classic chunk script: ${chunkId} (${src})`));
      },
      { once: true }
    );
    const parent = doc.head || doc.documentElement || doc.body;
    if (!parent) {
      reject(new Error(`Document container unavailable for chunk: ${chunkId}`));
      return;
    }
    parent.appendChild(script);
  });
}

export function installSidePanelChunkLoader(options: SidePanelChunkLoaderOptions = {}): {
  resolveChunk: (moduleId: string) => unknown;
  loadChunk: (
    groupId: SidePanelChunkId,
    moduleId: string,
    needsCore?: boolean,
    needsShared?: boolean,
    needsSubtitle?: boolean
  ) => Promise<unknown>;
} {
  const chunks = (globalThis.__BILISCRIPT_CHUNKS__ = globalThis.__BILISCRIPT_CHUNKS__ || {});
  const factories = (globalThis.__BILISCRIPT_CHUNK_FACTORIES__ =
    globalThis.__BILISCRIPT_CHUNK_FACTORIES__ || {});
  const inflight = (globalThis.__BILISCRIPT_CHUNK_INFLIGHT__ =
    globalThis.__BILISCRIPT_CHUNK_INFLIGHT__ || {});

  const resolveChunk = (moduleId: string): unknown => {
    if (chunks[moduleId]) {
      return chunks[moduleId];
    }
    const factory = factories[moduleId];
    if (!factory) {
      return undefined;
    }
    const mod = factory();
    chunks[moduleId] = mod;
    return mod;
  };

  const loadScriptById = (chunkId: string): Promise<void> => {
    if (!isSidePanelChunkId(chunkId)) {
      return Promise.reject(new Error(`Chunk not allowed in side panel: ${chunkId}`));
    }
    const src = SIDE_PANEL_ALLOWED_CHUNKS[chunkId];
    if (options.loadScript) {
      return options.loadScript(src, chunkId);
    }
    const targetDoc = options.doc ?? (typeof document !== "undefined" ? document : undefined);
    if (!targetDoc) {
      return Promise.reject(new Error(`Document unavailable for chunk: ${chunkId}`));
    }
    return defaultLoadScript(targetDoc, src, chunkId);
  };

  const ensurePrereq = (
    flagKey: "__BILISCRIPT_CORE_READY__" | "__BILISCRIPT_SHARED_READY__" | "__BILISCRIPT_SUBTITLE_READY__",
    chunkId: SidePanelChunkId
  ): Promise<void> => {
    if (globalThis[flagKey]) {
      return Promise.resolve();
    }
    if (!inflight[chunkId]) {
      inflight[chunkId] = loadScriptById(chunkId).catch((error) => {
        delete inflight[chunkId];
        throw error;
      });
    }
    return inflight[chunkId];
  };

  const loadChunk = (
    groupId: string,
    moduleId: string,
    needsCore = false,
    needsShared = false,
    needsSubtitle = false
  ): Promise<unknown> => {
    const existing = resolveChunk(moduleId);
    if (existing) {
      return Promise.resolve(existing);
    }
    if (!inflight[groupId]) {
      inflight[groupId] = (async () => {
        if (needsCore) {
          await ensurePrereq("__BILISCRIPT_CORE_READY__", "g-core");
        }
        const prereqs: Array<Promise<void>> = [];
        if (needsShared) {
          prereqs.push(ensurePrereq("__BILISCRIPT_SHARED_READY__", "g-shared"));
        }
        if (needsSubtitle) {
          prereqs.push(ensurePrereq("__BILISCRIPT_SUBTITLE_READY__", "g-subtitle"));
        }
        if (prereqs.length > 0) {
          await Promise.all(prereqs);
        }
        await loadScriptById(groupId);
      })().catch((error) => {
        delete inflight[groupId];
        throw error;
      });
    }
    return inflight[groupId].then(() => {
      const mod = resolveChunk(moduleId);
      if (!mod) {
        throw new Error(`Chunk loaded but module missing: ${moduleId}`);
      }
      return mod;
    });
  };

  globalThis.__BILISCRIPT_RESOLVE_CHUNK__ = resolveChunk;
  globalThis.__BILISCRIPT_LOAD_CHUNK__ = loadChunk;

  return {
    resolveChunk,
    loadChunk
  };
}
