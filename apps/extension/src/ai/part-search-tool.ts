import { createPartSearchTool as createTool } from "@biliscript/core/ai/part-search-tool";
import { fetchBiliPartDirectory } from "@biliscript/core/bilibili/part-directory";
import { findPartHits } from "../bilibili/part-search.js";
import type { CreateCrossVideoToolRuntimeDeps } from "./cross-video-tools.js";

export function createPartSearchTool(bvid: string, deps: CreateCrossVideoToolRuntimeDeps) {
  return createTool(async ({ scope, ...query }, signal) => {
    const directory = await fetchBiliPartDirectory(deps.biliTransport, { kind: scope, bvid }, signal);
    return findPartHits(deps.biliTransport, {
      ...query, directory, ...(signal ? { signal } : {})
    }, (bv, cid) => deps.store.getPageRecord(bv, cid));
  }, deps.signal);
}
